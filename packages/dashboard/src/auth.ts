import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { isAuthEnabled } from "@/lib/auth-mode";

if (!isAuthEnabled) {
  console.info(
    "[auth] Local mode — authentication disabled. " +
      "Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and NEXTAUTH_SECRET to enable.",
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- NextAuth middleware wrapper signature is untyped
function localAuth(handler: (req: any) => any) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- NextAuth passes an untyped request object
  return (req: any) => handler(Object.assign(Object.create(req), { auth: null }));
}

const LOCAL_SESSION_RESPONSE = new Response("null", {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

const localHandlers = {
  GET: () => LOCAL_SESSION_RESPONSE.clone(),
  POST: () => LOCAL_SESSION_RESPONSE.clone(),
};

function createGoogleAuth() {
  const allowedEmails = (process.env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);

  if (allowedEmails.length === 0) {
    console.warn(
      "[auth] ⚠ ALLOWED_EMAILS is not set — all Google accounts can sign in. " +
        "Set ALLOWED_EMAILS=you@example.com to restrict access.",
    );
  }

  const secure =
    process.env.NODE_ENV === "production" ||
    process.env.NEXTAUTH_URL?.startsWith("https://") ||
    process.env.USE_SECURE_COOKIES === "true";

  const cookie = (name: string, prefix: "__Secure-" | "__Host-" = "__Secure-") => ({
    name: secure ? `${prefix}${name}` : name,
    options: { httpOnly: true, sameSite: "lax" as const, path: "/", secure },
  });

  return NextAuth({
    trustHost: true,
    providers: [
      Google({
        clientId: process.env.GOOGLE_CLIENT_ID ?? "",
        clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      }),
    ],
    pages: { signIn: "/login", error: "/login" },
    cookies: {
      pkceCodeVerifier: cookie("authjs.pkce.code_verifier"),
      state: cookie("authjs.state"),
      callbackUrl: cookie("authjs.callback-url"),
      sessionToken: cookie("authjs.session-token"),
      csrfToken: cookie("authjs.csrf-token", "__Host-"),
    },
    callbacks: {
      async signIn({ user }) {
        const email = user.email?.toLowerCase();
        if (!email) return false;
        return allowedEmails.length === 0 || allowedEmails.includes(email);
      },
    },
  });
}

const authExports = isAuthEnabled
  ? createGoogleAuth()
  : {
      handlers: localHandlers,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- must match NextAuth return type
      signIn: async () => "/" as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- must match NextAuth return type
      signOut: async () => "/" as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- must match NextAuth auth return type
      auth: localAuth as any,
    };

export const { handlers, signIn, signOut, auth } = authExports;
export { isAuthEnabled };
