import { NextResponse } from "next/server";
import { managementConfig } from "@/lib/management-config";

export const dynamic = "force-dynamic";

const ALLOWED_PREFIXES = new Set([
  "connection-info",
  "copilot",
  "edge",
  "ip-lookup",
  "ip-policy",
  "keys",
  "requests",
  "sentinel-status",
  "settings",
  "stats",
]);

// eslint-disable-next-line no-control-regex -- reject ASCII control characters in path segments
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function isPostOnlySubpath(segments: string[]): boolean {
  const joined = segments.join("/");
  return (
    joined === "settings/socks5/test" ||
    joined === "copilot/models/refresh" ||
    joined === "edge/origins/local/reconnect" ||
    joined === "edge/models/refresh" ||
    (segments[0] === "keys" && segments.length === 3 && segments[2] === "revoke") ||
    (segments[0] === "edge" &&
      segments[1] === "origins" &&
      segments.length === 4 &&
      (segments[3] === "probe" || segments[3] === "reset"))
  );
}

function isOriginSecretWrite(method: string, segments: string[]): boolean {
  if (method !== "POST" && method !== "PUT" && method !== "DELETE") return false;
  return (
    segments[0] === "edge" &&
    segments[1] === "origins" &&
    (segments.length === 2 || segments.length === 3)
  );
}

function normalizeHostForProtocol(raw: string, protocol: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\s/@\\]/.test(trimmed)) return null;
  try {
    const parsed = new URL(`${protocol}//${trimmed}`);
    if (
      parsed.pathname !== "/" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

function checkSameOriginMutation(request: Request, method: string): NextResponse | null {
  if (method !== "POST" && method !== "PUT" && method !== "DELETE") return null;
  const origin = request.headers.get("origin");
  if (!origin) return null;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return NextResponse.json(
      { error: { message: "Invalid Origin header", type: "forbidden" } },
      { status: 403 },
    );
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    return NextResponse.json(
      { error: { message: "Invalid Origin header", type: "forbidden" } },
      { status: 403 },
    );
  }
  const originHost = originUrl.host.toLowerCase();
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const rawExpectedHost =
    forwardedHost || request.headers.get("host")?.trim() || new URL(request.url).host;
  const expectedHost = normalizeHostForProtocol(rawExpectedHost, originUrl.protocol);
  if (!expectedHost || originHost !== expectedHost) {
    return NextResponse.json(
      { error: { message: "Cross-origin mutation rejected", type: "forbidden" } },
      { status: 403 },
    );
  }
  return null;
}

function isOAuthActive(): boolean {
  return (
    Boolean(process.env.GOOGLE_CLIENT_ID) &&
    Boolean(process.env.GOOGLE_CLIENT_SECRET) &&
    Boolean(process.env.NEXTAUTH_SECRET)
  );
}

async function checkOAuthOriginWriteGuard(
  method: string,
  segments: string[],
): Promise<NextResponse | null> {
  if (!isOriginSecretWrite(method, segments) || !isOAuthActive()) return null;
  const allowedEmails = (process.env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (allowedEmails.length === 0) {
    return NextResponse.json(
      {
        error: {
          message: "ALLOWED_EMAILS must be configured to modify Edge origins when OAuth is enabled",
          type: "forbidden",
        },
      },
      { status: 403 },
    );
  }
  const { auth } = await import("@/auth");
  const session = await auth();
  const email = session?.user?.email?.toLowerCase() ?? "";
  if (!email || !allowedEmails.includes(email)) {
    return NextResponse.json(
      {
        error: {
          message: "Signed-in user is not authorized to modify Edge origins",
          type: "forbidden",
        },
      },
      { status: 403 },
    );
  }
  return null;
}

async function handle(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  const { path } = await params;
  if (
    path.length === 0 ||
    !ALLOWED_PREFIXES.has(path[0] ?? "") ||
    path.some((seg) => !seg || seg === "." || seg === ".." || CONTROL_CHAR_RE.test(seg))
  ) {
    return NextResponse.json(
      { error: { message: "Not found", type: "not_found" } },
      { status: 404 },
    );
  }

  const method = request.method.toUpperCase();
  if (method === "GET" && isPostOnlySubpath(path)) {
    return NextResponse.json(
      { error: { message: "Method not allowed", type: "method_not_allowed" } },
      { status: 405 },
    );
  }

  const originDenied = checkSameOriginMutation(request, method);
  if (originDenied) return originDenied;

  const oauthDenied = await checkOAuthOriginWriteGuard(method, path);
  if (oauthDenied) return oauthDenied;

  let body: string | undefined;
  if (method === "POST" || method === "PUT") {
    const raw = await request.text();
    if (raw.length > 0) {
      try {
        body = JSON.stringify(JSON.parse(raw));
      } catch {
        return NextResponse.json(
          { error: { message: "Request body must be valid JSON.", type: "invalid_request" } },
          { status: 400 },
        );
      }
    }
  }

  const url = new URL(request.url);
  if (path.length === 2 && path[0] === "copilot" && path[1] === "models") {
    url.searchParams.delete("refresh");
  }
  const qs = url.searchParams.toString();
  const encodedPath = path.map((seg) => encodeURIComponent(seg)).join("/");

  try {
    const { url: base, key } = managementConfig();
    const res = await fetch(`${base}/api/${encodedPath}${qs ? `?${qs}` : ""}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      ...(body !== undefined ? { body } : {}),
      cache: "no-store",
      redirect: "error",
    });
    const text = await res.text();
    const contentType = res.headers.get("content-type") ?? "application/json";
    return new NextResponse(text, { status: res.status, headers: { "Content-Type": contentType } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to reach proxy";
    return NextResponse.json({ success: false, error: message }, { status: 502 });
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
