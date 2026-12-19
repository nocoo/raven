import { describe, it, expect, vi, beforeEach, afterEach } from "bun:test";

interface NextAuthConfig {
  trustHost: boolean;
  providers: Array<{ id: string; clientId?: string; clientSecret?: string }>;
  pages: { signIn: string; error: string };
  cookies: Record<
    string,
    {
      name: string;
      options: { httpOnly: boolean; sameSite: string; path: string; secure: boolean };
    }
  >;
  callbacks: {
    signIn: (params: { user: { email?: string | null | undefined } }) => Promise<boolean>;
  };
}

let lastConfig: NextAuthConfig;
const nextAuthMock = vi.fn();

vi.mock("next-auth", () => ({
  default: (config: NextAuthConfig) => {
    lastConfig = config;
    nextAuthMock(config);
    return { handlers: {}, signIn: vi.fn(), signOut: vi.fn(), auth: vi.fn() };
  },
}));

vi.mock("next-auth/providers/google", () => ({
  default: (opts: Record<string, unknown>) => ({ id: "google", ...opts }),
}));

const AUTH_ENV = {
  GOOGLE_CLIENT_ID: "test-client-id",
  GOOGLE_CLIENT_SECRET: "test-secret",
  NEXTAUTH_SECRET: "test-nextauth-secret",
};

beforeEach(() => {
  vi.resetModules();
  nextAuthMock.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

async function importAuth(envOverrides?: Record<string, string>) {
  for (const [k, v] of Object.entries(envOverrides ?? {})) vi.stubEnv(k, v);
  return import("@/auth");
}

describe("auth.ts local mode", () => {
  it("skips NextAuth, logs info, wraps handlers with auth=null, and serves null sessions", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { auth, handlers, isAuthEnabled } = await importAuth();
    expect(nextAuthMock).not.toHaveBeenCalled();
    expect(isAuthEnabled).toBe(false);
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining("Local mode"));
    infoSpy.mockRestore();

    const nextUrl = new URL("http://localhost/test");
    const wrapped = auth((req: { auth: unknown; nextUrl: URL; url: string }) => ({
      auth: req.auth,
      nextUrl: req.nextUrl,
      url: req.url,
    }));
    expect(wrapped({ nextUrl, url: "http://localhost/test" })).toEqual({
      auth: null,
      nextUrl,
      url: "http://localhost/test",
    });

    for (const method of ["GET", "POST"] as const) {
      const res = (handlers[method] as () => Response)();
      expect(res.status).toBe(200);
      expect(await res.json()).toBeNull();
    }
  });
});

describe("auth.ts OAuth mode", () => {
  it("enforces case-insensitive ALLOWED_EMAILS and warns when unset", async () => {
    await importAuth({ ...AUTH_ENV, ALLOWED_EMAILS: "alice@example.com,user@gmail.com" });
    for (const [email, expected] of [
      ["alice@example.com", true],
      ["User@GMAIL.COM", true],
      ["eve@evil.com", false],
      [null, false],
      [undefined, false],
    ] as const) {
      expect(await lastConfig.callbacks.signIn({ user: { email } })).toBe(expected);
    }

    vi.resetModules();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await importAuth({ ...AUTH_ENV, ALLOWED_EMAILS: "" });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("ALLOWED_EMAILS is not set"));
    expect(await lastConfig.callbacks.signIn({ user: { email: "any@example.com" } })).toBe(true);
    warnSpy.mockRestore();
  });

  it.each([
    ["production", { NODE_ENV: "production" }, true],
    ["https NEXTAUTH_URL", { NODE_ENV: "development", NEXTAUTH_URL: "https://dash.example" }, true],
    ["USE_SECURE_COOKIES", { NODE_ENV: "development", USE_SECURE_COOKIES: "true" }, true],
    [
      "dev http",
      { NODE_ENV: "development", NEXTAUTH_URL: "http://localhost:3000", USE_SECURE_COOKIES: "" },
      false,
    ],
  ])("configures cookies for %s (secure=%s)", async (_label, env, secure) => {
    await importAuth({ ...AUTH_ENV, ...env });
    expect(lastConfig.cookies.sessionToken?.name).toBe(
      secure ? "__Secure-authjs.session-token" : "authjs.session-token",
    );
    expect(lastConfig.cookies.csrfToken?.name).toBe(
      secure ? "__Host-authjs.csrf-token" : "authjs.csrf-token",
    );
    if (secure) {
      expect(lastConfig.cookies.state?.name).toBe("__Secure-authjs.state");
      expect(lastConfig.cookies.pkceCodeVerifier?.name).toBe("__Secure-authjs.pkce.code_verifier");
      expect(lastConfig.cookies.callbackUrl?.name).toBe("__Secure-authjs.callback-url");
    }
    for (const cookie of Object.values(lastConfig.cookies)) {
      expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: "lax", secure });
    }
  });

  it("configures Google provider, pages, trustHost, and isAuthEnabled", async () => {
    const { isAuthEnabled } = await importAuth({
      ...AUTH_ENV,
      GOOGLE_CLIENT_ID: "custom-id",
      GOOGLE_CLIENT_SECRET: "custom-secret",
    });
    expect(isAuthEnabled).toBe(true);
    expect(lastConfig.trustHost).toBe(true);
    expect(lastConfig.pages).toEqual({ signIn: "/login", error: "/login" });
    expect(lastConfig.providers[0]).toMatchObject({
      clientId: "custom-id",
      clientSecret: "custom-secret",
    });
  });
});
