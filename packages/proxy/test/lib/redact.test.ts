import { describe, expect, test } from "bun:test";
import { redactUpstreamText } from "../../src/lib/redact";

describe("redactUpstreamText", () => {
  test("scrubs secret variants, URL userinfo/query/fragment, and auth/key patterns", () => {
    const cred = 'fixture-secret-token/"\\\n';
    const input = [
      `raw=${cred}`,
      `enc=${encodeURIComponent(cred)}`,
      `json=${JSON.stringify(cred)}`,
      "https://u1:p1@fixture.invalid/v1?token=q1#priv",
      "https://[invalid",
      'authorization: Bearer hdr-tok; api_key="key-123"; password=pw',
    ].join(" ");

    const safe = redactUpstreamText(input, [cred, ""]);
    for (const leaked of [
      "fixture-secret",
      "u1",
      "p1",
      "q1",
      "#priv",
      "hdr-tok",
      "key-123",
      "pw",
    ]) {
      expect(safe).not.toContain(leaked);
    }
    expect(safe).toContain("https://fixture.invalid/v1");
    expect(safe).toContain("[invalid URL]");
    expect(safe).toContain("[REDACTED]");
  });
});
