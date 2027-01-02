import { createHash } from "node:crypto";

export const CAS_ENVELOPE_VERSION = 1;
export const DEFAULT_MIN_ITEM_BYTES = 2 * 1024;
export const DEFAULT_MIN_NESTED_STRING_BYTES = 16 * 1024;
export const DEFAULT_PREFIX_GROUP_TARGET_BYTES = 16 * 1024;
export const DEFAULT_MAX_BLOB_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_REASSEMBLED_BYTES = 64 * 1024 * 1024;

const TOP_LEVEL_VALUE_KEYS = new Set(["tools", "system", "instructions"]);
const TOP_LEVEL_ARRAY_KEYS = new Set(["messages", "input", "contents"]);
const HEX_64_RE = /^[0-9a-f]{64}$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export interface ByteSlice {
  start: number;
  end: number;
}

export interface CasScanOptions {
  minItemBytes?: number;
  minNestedStringBytes?: number;
  prefixGroupTargetBytes?: number;
  maxBlobBytes?: number;
}

export type CasSeqPart = string | [string];

export interface CasEnvelope {
  v: 1;
  put: Record<string, string>;
  seq: CasSeqPart[];
}

export interface CasEncodeResult {
  envelope: CasEnvelope;
  plainSha256: string;
  putHashes: string[];
  omittedRefs: Set<string>;
}

export interface CasDecodeOptions {
  maxBlobBytes?: number;
  maxReassembledBytes?: number;
  maxMissingReport?: number;
}

export type CasDecodeResult =
  | {
      ok: true;
      bytes: Uint8Array;
      putBlobs: Map<string, Uint8Array>;
    }
  | {
      ok: false;
      kind: "invalid" | "too_large";
      message: string;
    }
  | {
      ok: false;
      kind: "miss";
      missing: string[];
    };

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function skipWhitespace(bytes: Uint8Array, pos: number): number {
  let i = pos;
  while (i < bytes.length) {
    const c = bytes[i];
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
    else break;
  }
  return i;
}

function scanStringEnd(bytes: Uint8Array, start: number): number {
  if (bytes[start] !== 0x22) return -1;
  let i = start + 1;
  while (i < bytes.length) {
    const c = bytes[i];
    if (c === undefined) return -1;
    if (c === 0x5c) {
      i += 2;
      continue;
    }
    if (c === 0x22) return i + 1;
    if (c < 0x20) return -1;
    i++;
  }
  return -1;
}

function scanValueEnd(bytes: Uint8Array, start: number, depth = 0): number {
  if (depth > 128) return -1;
  const i = skipWhitespace(bytes, start);
  const c = bytes[i];
  if (c === undefined) return -1;
  if (c === 0x22) return scanStringEnd(bytes, i);
  if (c === 0x7b) {
    let cur = skipWhitespace(bytes, i + 1);
    if (cur >= bytes.length) return -1;
    if (bytes[cur] === 0x7d) return cur + 1;
    while (cur < bytes.length) {
      const keyEnd = scanStringEnd(bytes, cur);
      if (keyEnd < 0) return -1;
      cur = skipWhitespace(bytes, keyEnd);
      if (bytes[cur] !== 0x3a) return -1;
      const valEnd = scanValueEnd(bytes, cur + 1, depth + 1);
      if (valEnd < 0) return -1;
      cur = skipWhitespace(bytes, valEnd);
      if (bytes[cur] === 0x2c) {
        cur = skipWhitespace(bytes, cur + 1);
        continue;
      }
      if (bytes[cur] === 0x7d) return cur + 1;
      return -1;
    }
    return -1;
  }
  if (c === 0x5b) {
    let cur = skipWhitespace(bytes, i + 1);
    if (cur >= bytes.length) return -1;
    if (bytes[cur] === 0x5d) return cur + 1;
    while (cur < bytes.length) {
      const elemEnd = scanValueEnd(bytes, cur, depth + 1);
      if (elemEnd < 0) return -1;
      cur = skipWhitespace(bytes, elemEnd);
      if (bytes[cur] === 0x2c) {
        cur = skipWhitespace(bytes, cur + 1);
        continue;
      }
      if (bytes[cur] === 0x5d) return cur + 1;
      return -1;
    }
    return -1;
  }
  let cur = i;
  while (cur < bytes.length) {
    const ch = bytes[cur];
    if (ch === undefined) break;
    if (
      ch === 0x2c ||
      ch === 0x5d ||
      ch === 0x7d ||
      ch === 0x20 ||
      ch === 0x09 ||
      ch === 0x0a ||
      ch === 0x0d
    ) {
      break;
    }
    cur++;
  }
  return cur > i ? cur : -1;
}

function collectNestedLargeStrings(
  bytes: Uint8Array,
  start: number,
  end: number,
  minBytes: number,
  maxBytes: number,
): ByteSlice[] {
  const out: ByteSlice[] = [];
  let i = start;
  while (i < end) {
    if (bytes[i] === 0x22) {
      const strEnd = scanStringEnd(bytes, i);
      if (strEnd < 0 || strEnd > end) return [];
      const after = skipWhitespace(bytes, strEnd);
      const isKey = after < end && bytes[after] === 0x3a;
      const len = strEnd - i;
      if (!isKey && len >= minBytes && len <= maxBytes) {
        out.push({ start: i, end: strEnd });
      }
      i = strEnd;
      continue;
    }
    i++;
  }
  return out;
}

function decodeJsonKey(bytes: Uint8Array, start: number, end: number): string | null {
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(bytes.subarray(start, end)));
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function scanReusableJsonSlices(
  bytes: Uint8Array,
  options: CasScanOptions = {},
): ByteSlice[] | null {
  const minItemBytes = options.minItemBytes ?? DEFAULT_MIN_ITEM_BYTES;
  const minNestedStringBytes = options.minNestedStringBytes ?? DEFAULT_MIN_NESTED_STRING_BYTES;
  const prefixGroupTargetBytes =
    options.prefixGroupTargetBytes ?? DEFAULT_PREFIX_GROUP_TARGET_BYTES;
  const maxBlobBytes = options.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;

  let cur = skipWhitespace(bytes, 0);
  if (bytes[cur] !== 0x7b) return null;
  cur = skipWhitespace(bytes, cur + 1);
  if (cur >= bytes.length) return null;
  if (bytes[cur] === 0x7d) {
    return skipWhitespace(bytes, cur + 1) === bytes.length ? [] : null;
  }

  const slices: ByteSlice[] = [];
  while (cur < bytes.length) {
    const keyEnd = scanStringEnd(bytes, cur);
    if (keyEnd < 0) return null;
    const key = decodeJsonKey(bytes, cur, keyEnd);
    if (key === null) return null;

    cur = skipWhitespace(bytes, keyEnd);
    if (bytes[cur] !== 0x3a) return null;
    const valStart = skipWhitespace(bytes, cur + 1);
    const valEnd = scanValueEnd(bytes, valStart, 1);
    if (valEnd < 0) return null;

    if (TOP_LEVEL_VALUE_KEYS.has(key)) {
      const len = valEnd - valStart;
      if (len >= minItemBytes && len <= maxBlobBytes) {
        slices.push({ start: valStart, end: valEnd });
      } else if (len > maxBlobBytes) {
        slices.push(
          ...collectNestedLargeStrings(bytes, valStart, valEnd, minNestedStringBytes, maxBlobBytes),
        );
      }
    } else if (TOP_LEVEL_ARRAY_KEYS.has(key) && bytes[valStart] === 0x5b) {
      let itemCur = skipWhitespace(bytes, valStart + 1);
      if (bytes[itemCur] !== 0x5d) {
        const groupItems: ByteSlice[] = [];
        let groupStart = -1;
        let groupEnd = -1;

        const flushClosedGroup = () => {
          if (groupItems.length === 0) return;
          const span = groupEnd - groupStart;
          if (span >= minItemBytes && span <= maxBlobBytes) {
            slices.push({ start: groupStart, end: groupEnd });
          }
          groupItems.length = 0;
          groupStart = -1;
          groupEnd = -1;
        };

        const flushTailGroup = () => {
          for (const it of groupItems) {
            const len = it.end - it.start;
            if (len >= minItemBytes && len <= maxBlobBytes) {
              slices.push(it);
            }
          }
          groupItems.length = 0;
          groupStart = -1;
          groupEnd = -1;
        };

        while (itemCur < valEnd) {
          const itemStart = skipWhitespace(bytes, itemCur);
          const itemEnd = scanValueEnd(bytes, itemStart, 2);
          if (itemEnd < 0 || itemEnd > valEnd) return null;
          const itemLen = itemEnd - itemStart;
          const hasLargeNested =
            itemLen >= minNestedStringBytes
              ? collectNestedLargeStrings(
                  bytes,
                  itemStart,
                  itemEnd,
                  minNestedStringBytes,
                  maxBlobBytes,
                )
              : [];

          if (hasLargeNested.length > 0) {
            flushClosedGroup();
            // When drilling into a message with a >=16 KiB string (e.g. image), also capture
            // companion >=minItemBytes text/tool strings in the same message
            const nestedMin = Math.min(minItemBytes, minNestedStringBytes);
            const allNested =
              nestedMin < minNestedStringBytes
                ? collectNestedLargeStrings(bytes, itemStart, itemEnd, nestedMin, maxBlobBytes)
                : hasLargeNested;
            slices.push(...(allNested.length > 0 ? allNested : hasLargeNested));
          } else if (prefixGroupTargetBytes <= 0 || itemLen >= prefixGroupTargetBytes) {
            flushClosedGroup();
            if (itemLen >= minItemBytes && itemLen <= maxBlobBytes) {
              slices.push({ start: itemStart, end: itemEnd });
            }
          } else {
            if (groupStart >= 0 && itemEnd - groupStart > maxBlobBytes) {
              flushClosedGroup();
            }
            if (groupStart < 0) groupStart = itemStart;
            groupEnd = itemEnd;
            groupItems.push({ start: itemStart, end: itemEnd });
            if (groupEnd - groupStart >= prefixGroupTargetBytes) {
              flushClosedGroup();
            }
          }

          itemCur = skipWhitespace(bytes, itemEnd);
          if (bytes[itemCur] === 0x2c) {
            itemCur++;
            continue;
          }
          if (bytes[itemCur] === 0x5d) break;
          return null;
        }
        flushTailGroup();
      }
    }

    cur = skipWhitespace(bytes, valEnd);
    if (bytes[cur] === 0x2c) {
      cur = skipWhitespace(bytes, cur + 1);
      continue;
    }
    if (bytes[cur] === 0x7d) {
      return skipWhitespace(bytes, cur + 1) === bytes.length ? slices : null;
    }
    return null;
  }
  return null;
}

export function encodeCasEnvelope(
  bytes: Uint8Array,
  knownHashes: ReadonlySet<string>,
  options: CasScanOptions = {},
): CasEncodeResult | null {
  const slices = scanReusableJsonSlices(bytes, options);
  if (!slices || slices.length === 0) return null;

  const put: Record<string, string> = {};
  const putHashes: string[] = [];
  const omittedRefs = new Set<string>();
  const seq: CasSeqPart[] = [];
  let cursor = 0;

  for (const slice of slices) {
    if (slice.start > cursor) {
      seq.push(textDecoder.decode(bytes.subarray(cursor, slice.start)));
    }
    const rawSlice = bytes.subarray(slice.start, slice.end);
    const hash = sha256Hex(rawSlice);
    if (knownHashes.has(hash)) {
      omittedRefs.add(hash);
    } else if (!(hash in put)) {
      put[hash] = textDecoder.decode(rawSlice);
      putHashes.push(hash);
    }
    seq.push([hash]);
    cursor = slice.end;
  }

  if (cursor < bytes.length) {
    seq.push(textDecoder.decode(bytes.subarray(cursor)));
  }

  return {
    envelope: { v: CAS_ENVELOPE_VERSION, put, seq },
    plainSha256: sha256Hex(bytes),
    putHashes,
    omittedRefs,
  };
}

export function decodeCasEnvelope(
  rawEnvelope: unknown,
  expectedPlainSha256: string,
  lookupBlob: (hash: string) => Uint8Array | undefined,
  options: CasDecodeOptions = {},
): CasDecodeResult {
  const maxBlobBytes = options.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const maxReassembledBytes = options.maxReassembledBytes ?? DEFAULT_MAX_REASSEMBLED_BYTES;
  const maxMissingReport = options.maxMissingReport ?? 256;

  if (!HEX_64_RE.test(expectedPlainSha256)) {
    return { ok: false, kind: "invalid", message: "Invalid X-Raven-Plain-Sha256 header" };
  }
  if (!rawEnvelope || typeof rawEnvelope !== "object" || Array.isArray(rawEnvelope)) {
    return { ok: false, kind: "invalid", message: "Invalid CAS envelope" };
  }

  const env = rawEnvelope as Record<string, unknown>;
  if (env.v !== CAS_ENVELOPE_VERSION) {
    return { ok: false, kind: "invalid", message: "Unsupported CAS envelope version" };
  }
  if (!env.put || typeof env.put !== "object" || Array.isArray(env.put)) {
    return { ok: false, kind: "invalid", message: "CAS envelope requires put object" };
  }
  if (!Array.isArray(env.seq)) {
    return { ok: false, kind: "invalid", message: "CAS envelope requires seq array" };
  }

  const putBlobs = new Map<string, Uint8Array>();
  for (const [hash, value] of Object.entries(env.put as Record<string, unknown>)) {
    if (!HEX_64_RE.test(hash) || typeof value !== "string") {
      return { ok: false, kind: "invalid", message: "Invalid CAS put entry" };
    }
    const blobBytes = textEncoder.encode(value);
    if (blobBytes.byteLength > maxBlobBytes) {
      return { ok: false, kind: "too_large", message: "CAS blob exceeds max size" };
    }
    if (sha256Hex(blobBytes) !== hash) {
      return { ok: false, kind: "invalid", message: "CAS put digest mismatch" };
    }
    putBlobs.set(hash, blobBytes);
  }

  const resolvedParts: Uint8Array[] = [];
  const missingSet = new Set<string>();
  let totalBytes = 0;

  for (const item of env.seq) {
    if (typeof item === "string") {
      const litBytes = textEncoder.encode(item);
      totalBytes += litBytes.byteLength;
      if (totalBytes > maxReassembledBytes) {
        return { ok: false, kind: "too_large", message: "Reassembled payload exceeds max size" };
      }
      resolvedParts.push(litBytes);
      continue;
    }
    if (Array.isArray(item) && item.length === 1 && typeof item[0] === "string") {
      const hash = item[0];
      if (!HEX_64_RE.test(hash)) {
        return { ok: false, kind: "invalid", message: "Invalid CAS ref hash" };
      }
      const blob = putBlobs.get(hash) ?? lookupBlob(hash);
      if (!blob) {
        if (missingSet.size < maxMissingReport) missingSet.add(hash);
        continue;
      }
      totalBytes += blob.byteLength;
      if (totalBytes > maxReassembledBytes) {
        return { ok: false, kind: "too_large", message: "Reassembled payload exceeds max size" };
      }
      resolvedParts.push(blob);
      continue;
    }
    return { ok: false, kind: "invalid", message: "Invalid CAS seq element" };
  }

  if (missingSet.size > 0) {
    return { ok: false, kind: "miss", missing: [...missingSet] };
  }

  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of resolvedParts) {
    out.set(part, offset);
    offset += part.byteLength;
  }

  if (sha256Hex(out) !== expectedPlainSha256) {
    return { ok: false, kind: "invalid", message: "Reassembled payload SHA-256 mismatch" };
  }

  return { ok: true, bytes: out, putBlobs };
}
