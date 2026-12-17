export interface ApiErrorDetail {
  message: string;
  type?: string;
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export function apiErrorDetail(body: unknown): ApiErrorDetail | undefined {
  if (!body || typeof body !== "object" || !("error" in body)) return undefined;
  const error = body.error;
  if (typeof error === "string") return { message: error };
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    const type = "type" in error && typeof error.type === "string" ? error.type : undefined;
    return type ? { message: error.message, type } : { message: error.message };
  }
  return undefined;
}

export function errorMessage(
  error: unknown,
  fallback = "The request could not be completed.",
): string {
  return error instanceof Error ? error.message : fallback;
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  let raw: string;
  try {
    response = await fetch(path, init);
    raw = await response.text();
  } catch (cause) {
    throw new ApiClientError(errorMessage(cause));
  }
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    /* Non-JSON responses fall back to generic status messages. */
  }
  if (!response.ok) {
    const detail = apiErrorDetail(body);
    throw new ApiClientError(
      detail?.message ?? `Request failed (${response.status}).`,
      response.status,
      detail?.type,
    );
  }
  return body as T;
}

export function jsonRequest(method: "POST" | "PUT" | "DELETE", body?: unknown): RequestInit {
  return body === undefined
    ? { method }
    : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
