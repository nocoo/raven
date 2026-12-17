function safeUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "[invalid URL]";
  }
}

export function redactUpstreamText(value: string, secrets: readonly string[]): string {
  let text = value;
  const variants = new Set(
    secrets
      .filter(Boolean)
      .flatMap((secret) => [
        secret,
        encodeURIComponent(secret),
        JSON.stringify(secret).slice(1, -1),
      ]),
  );
  for (const secret of [...variants].sort((a, b) => b.length - a.length))
    text = text.replaceAll(secret, "[REDACTED]");
  return text
    .replace(/https?:\/\/[^\s<>"']+/g, safeUrl)
    .replace(/\b(Bearer|Basic|token)\s+[^\s"'<>]+/gi, "$1 [REDACTED]")
    .replace(
      /((?:api[_-]?key|authorization|proxy[_-]?authorization|access[_-]?token|refresh[_-]?token|password|client[_-]?secret|secret)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}<]+)/gi,
      '$1"[REDACTED]"',
    );
}
