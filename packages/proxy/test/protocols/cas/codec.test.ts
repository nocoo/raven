import { describe, expect, test } from "bun:test";
import {
  CAS_ENVELOPE_VERSION,
  decodeCasEnvelope,
  encodeCasEnvelope,
  scanReusableJsonSlices,
  sha256Hex,
} from "../../../src/protocols/cas/codec";

const enc = new TextEncoder();
const dec = new TextDecoder();

describe("cas-v1 pure codec", () => {
  test("scans non-overlapping top-level tools/system/instructions and array items", () => {
    const bigTools = JSON.stringify(
      Array.from({ length: 40 }, (_, i) => ({
        type: "function",
        name: `tool_${i}`,
        description: "x".repeat(120),
      })),
    );
    const bigTurn0 = JSON.stringify({ role: "user", content: "turn-zero-".repeat(600) });
    const smallTurn1 = JSON.stringify({ role: "user", content: "hi" });
    const raw = `{"model":"gpt-6.3-astra","tools":${bigTools},"input":[${bigTurn0},${smallTurn1}]}`;
    const bytes = enc.encode(raw);

    const slices = scanReusableJsonSlices(bytes);
    expect(slices).not.toBeNull();
    expect(slices?.length).toBe(2);
    if (!slices) throw new Error("expected slices");

    // Strict non-overlap invariant
    expect(slices[0]!.end).toBeLessThanOrEqual(slices[1]!.start);
    expect(dec.decode(bytes.subarray(slices[0]!.start, slices[0]!.end))).toBe(bigTools);
    expect(dec.decode(bytes.subarray(slices[1]!.start, slices[1]!.end))).toBe(bigTurn0);
  });

  test("extracts nested >= 16 KiB string literals instead of enclosing item (zero overlap)", () => {
    const b64Image = `"data:image/png;base64,${"A".repeat(20_000)}"`;
    const item = `{"role":"user","content":[{"type":"input_text","text":"look"},{"type":"input_image","image_url":${b64Image}}]}`;
    const raw = `{"model":"gpt-6.3-astra","input":[${item}]}`;
    const bytes = enc.encode(raw);

    const slices = scanReusableJsonSlices(bytes);
    expect(slices).not.toBeNull();
    expect(slices?.length).toBe(1);
    expect(dec.decode(bytes.subarray(slices![0]!.start, slices![0]!.end))).toBe(b64Image);
  });

  test("bypasses oversized > maxBlobBytes top-level value and drills into large nested strings", () => {
    const nested = `"${"Z".repeat(200)}"`;
    const raw = `{"system":{"a":${nested},"b":"${"y".repeat(600)}"},"input":[]}`;
    const bytes = enc.encode(raw);

    // Custom tight limits to exercise bypass without allocating 16 MiB in unit test
    const slices = scanReusableJsonSlices(bytes, {
      minItemBytes: 100,
      minNestedStringBytes: 150,
      maxBlobBytes: 500,
    });
    expect(slices).not.toBeNull();
    expect(slices?.length).toBe(1);
    expect(dec.decode(bytes.subarray(slices![0]!.start, slices![0]!.end))).toBe(nested);
  });

  test("returns null for malformed JSON without throwing", () => {
    expect(scanReusableJsonSlices(enc.encode('{"model":"a","input":['))).toBeNull();
    expect(scanReusableJsonSlices(enc.encode("not-json"))).toBeNull();
    expect(scanReusableJsonSlices(enc.encode("[1,2,3]"))).toBeNull();
  });

  test("bit-exact round-trip with Unicode, escapes, numeric lexemes, and sentinel-like text", () => {
    const trickyText =
      'Contains "$raven_ref" and ["deadbeef"] and 中文 🚀 and \\"escaped\\" quotes ' +
      "z".repeat(5000);
    const raw =
      `{\n  "model": "gpt-6.3-astra",\n  "temperature": 1.00,\n  "messages": [` +
      `{"role":"user","content":${JSON.stringify(trickyText)}},` +
      `{"role":"assistant","content":"ok"}\n]}`;
    const bytes = enc.encode(raw);
    const plainHash = sha256Hex(bytes);

    // First turn: nothing cached yet -> blobs placed in put
    const first = encodeCasEnvelope(bytes, new Set());
    expect(first).not.toBeNull();
    expect(first!.envelope.v).toBe(CAS_ENVELOPE_VERSION);
    expect(first!.putHashes.length).toBe(1);
    expect(first!.omittedRefs.size).toBe(0);
    expect(first!.plainSha256).toBe(plainHash);

    const store = new Map<string, Uint8Array>();
    const decoded1 = decodeCasEnvelope(first!.envelope, plainHash, (h) => store.get(h));
    expect(decoded1.ok).toBe(true);
    if (!decoded1.ok) throw new Error("expected ok");
    expect(dec.decode(decoded1.bytes)).toBe(raw);
    for (const [h, b] of decoded1.putBlobs) store.set(h, b);

    // Second turn: same blob known -> omitted from put, sent only as [hash]
    const raw2 = raw.replace('"ok"', '"ok"},{"role":"user","content":"follow up"');
    const bytes2 = enc.encode(raw2);
    const plainHash2 = sha256Hex(bytes2);
    const known = new Set(first!.putHashes);

    const second = encodeCasEnvelope(bytes2, known);
    expect(second).not.toBeNull();
    expect(second!.putHashes.length).toBe(0);
    expect(second!.omittedRefs.size).toBe(1);
    expect(Object.keys(second!.envelope.put).length).toBe(0);

    const decoded2 = decodeCasEnvelope(second!.envelope, plainHash2, (h) => store.get(h));
    expect(decoded2.ok).toBe(true);
    if (!decoded2.ok) throw new Error("expected ok");
    expect(dec.decode(decoded2.bytes)).toBe(raw2);
  });

  test("returns cas_miss with deduplicated missing hashes when store lacks omitted refs", () => {
    const raw = `{"input":[{"role":"user","content":"${"m".repeat(5000)}"}]}`;
    const bytes = enc.encode(raw);
    const first = encodeCasEnvelope(bytes, new Set())!;
    const known = new Set(first.putHashes);
    const second = encodeCasEnvelope(bytes, known)!;

    const result = decodeCasEnvelope(second.envelope, second.plainSha256, () => undefined);
    expect(result.ok).toBe(false);
    if (result.ok || result.kind !== "miss") throw new Error("expected miss");
    expect(result.missing).toEqual(first.putHashes);
  });

  test("rejects hash poisoning in put, plain digest mismatch, bad syntax, and expansion bomb", () => {
    const slice = `"${"a".repeat(100)}"`;
    const realHash = sha256Hex(enc.encode(slice));

    // Poisoned put hash
    const poisoned = decodeCasEnvelope(
      { v: 1, put: { [realHash]: '"tampered"' }, seq: [[realHash]] },
      realHash,
      () => undefined,
    );
    expect(poisoned).toEqual({ ok: false, kind: "invalid", message: expect.any(String) });

    // Plain sha256 mismatch
    const badDigest = decodeCasEnvelope(
      { v: 1, put: { [realHash]: slice }, seq: [[realHash]] },
      "0".repeat(64),
      () => undefined,
    );
    expect(badDigest).toEqual({ ok: false, kind: "invalid", message: expect.any(String) });

    // Pre-allocation repeated-ref expansion bomb
    const bomb = decodeCasEnvelope(
      { v: 1, put: { [realHash]: slice }, seq: Array.from({ length: 20 }, () => [realHash]) },
      realHash,
      () => undefined,
      { maxReassembledBytes: 500 },
    );
    expect(bomb).toEqual({ ok: false, kind: "too_large", message: expect.any(String) });

    // Invalid version & seq shape
    const badVersion = decodeCasEnvelope({ v: 2, put: {}, seq: [] }, realHash, () => undefined);
    expect(badVersion.ok).toBe(false);

    const badSeqItem = decodeCasEnvelope(
      { v: 1, put: {}, seq: [["not-a-64-hex"]] },
      realHash,
      () => undefined,
    );
    expect(badSeqItem.ok).toBe(false);
  });

  test("groups consecutive small history messages into deterministic prefix chunks and reuses them across turns", () => {
    const smallMessages = Array.from({ length: 80 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turn ${i}: ` + `step_detail_${i}_`.repeat(80),
    }));
    const raw1 = JSON.stringify({ model: "gemini-4-neon", messages: smallMessages });
    const bytes1 = enc.encode(raw1);

    const enc1 = encodeCasEnvelope(bytes1, new Set())!;
    expect(enc1).not.toBeNull();
    // ~100 KiB of <2 KiB messages grouped into ~16 KiB prefix chunks
    expect(enc1.putHashes.length).toBeGreaterThanOrEqual(5);

    const store = new Map<string, Uint8Array>();
    const dec1 = decodeCasEnvelope(enc1.envelope, enc1.plainSha256, (h) => store.get(h));
    expect(dec1.ok).toBe(true);
    if (!dec1.ok) throw new Error("expected ok");
    expect(dec.decode(dec1.bytes)).toBe(raw1);
    for (const [h, b] of dec1.putBlobs) store.set(h, b);

    // Append 2 new small messages: every previously sealed prefix chunk MUST hit 100%
    const raw2 = JSON.stringify({
      model: "gemini-4-neon",
      messages: [
        ...smallMessages,
        { role: "user", content: "follow-up question" },
        { role: "assistant", content: "short answer" },
      ],
    });
    const bytes2 = enc.encode(raw2);
    const enc2 = encodeCasEnvelope(bytes2, new Set(enc1.putHashes))!;
    expect(enc2.omittedRefs.size).toBe(enc1.putHashes.length);

    const wire2 = Bun.zstdCompressSync(enc.encode(JSON.stringify(enc2.envelope)));
    // >100 KiB conversation compresses to a few KiB on turn 2
    expect(wire2.byteLength).toBeLessThan(8 * 1024);

    const dec2 = decodeCasEnvelope(enc2.envelope, enc2.plainSha256, (h) => store.get(h));
    expect(dec2.ok).toBe(true);
    if (!dec2.ok) throw new Error("expected ok");
    expect(dec.decode(dec2.bytes)).toBe(raw2);
  });

  test("extracts both >=16 KiB image and companion >=2 KiB text from mixed multimodal messages", () => {
    const b64Image = `"data:image/png;base64,${"B".repeat(20_000)}"`;
    const bigText = `"${"context-line-".repeat(300)}"`;
    const item = `{"role":"user","content":[{"type":"text","text":${bigText}},{"type":"image_url","image_url":{"url":${b64Image}}}]}`;
    const raw = `{"model":"gemini-4-neon","messages":[${item}]}`;
    const bytes = enc.encode(raw);

    const slices = scanReusableJsonSlices(bytes);
    expect(slices).not.toBeNull();
    expect(slices?.length).toBe(2);
    expect(dec.decode(bytes.subarray(slices![0]!.start, slices![0]!.end))).toBe(bigText);
    expect(dec.decode(bytes.subarray(slices![1]!.start, slices![1]!.end))).toBe(b64Image);
  });
});
