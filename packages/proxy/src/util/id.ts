export function generateRequestId(): string {
  const ts = Date.now().toString(36).toUpperCase().padStart(10, "0");
  const rand = Array.from({ length: 16 }, () => Math.floor(Math.random() * 36).toString(36))
    .join("")
    .toUpperCase();
  return ts + rand;
}

export function safeParseInt(value: string, min = 0): number | null {
  const n = Number(value);
  return Number.isFinite(n) && Number.isInteger(n) && n >= min ? n : null;
}
