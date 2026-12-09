import { NextResponse } from "next/server";
import { managementConfig } from "@/lib/management-config";

export const dynamic = "force-dynamic";

const ALLOWED_PREFIXES = new Set([
  "connection-info",
  "copilot",
  "ip-lookup",
  "ip-policy",
  "keys",
  "requests",
  "routing-rules",
  "sentinel-status",
  "settings",
  "stats",
  "upstreams",
]);

// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control characters in path segments
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function isPostOnlySubpath(segments: string[]): boolean {
  const joined = segments.join("/");
  return (
    joined === "settings/socks5/test" ||
    (segments[0] === "upstreams" &&
      ((segments.length === 3 && segments[2] === "test") ||
        (segments.length === 4 && segments[2] === "models" && segments[3] === "refresh"))) ||
    (segments[0] === "keys" && segments.length === 3 && segments[2] === "revoke")
  );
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

  let body: string | undefined;
  if (method === "POST" || method === "PUT" || method === "PATCH") {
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
export const PATCH = handle;
export const DELETE = handle;
