import { describe, expect, test, vi } from "vitest";
import type { UpstreamOperationDetails } from "../../src/core/routing-types";
import { captureOperationFetch, redactUpstreamText } from "../../src/lib/upstream-operation";

describe("upstream operation evidence", () => {
  test("redacts credentials before bounding evidence, scrubs URL/HTML/nested JSON secrets, and preserves usage", async () => {
    const cred = "fixture-operation-credential";
    const big = JSON.stringify({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [{ type: "reasoning", text: `${"x".repeat(8140)}${cred}${"y".repeat(300)}` }],
      api_key: cred,
    });
    const d1: UpstreamOperationDetails = {
      operation: "generation_test",
      request_id: "proxy-request",
    };
    const r1 = await captureOperationFetch(
      d1,
      [],
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(big, {
          status: 200,
          headers: { "content-type": "application/json", "x-request-id": "up" },
        }),
      ) as typeof fetch,
    )("https://fixture.invalid/v1/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${cred}` },
      body: "{}",
    });
    expect(await r1.text()).toBe(big);
    expect(d1).toMatchObject({
      method: "POST",
      url: "https://fixture.invalid/v1/responses",
      upstream_status: 200,
      request_id: "proxy-request",
      response_status: "incomplete",
      finish_reason: "max_output_tokens",
      response_body_truncated: true,
    });
    expect(d1.response_body).toHaveLength(8192);
    expect(d1.response_body).not.toContain("fixture-operation");

    // HTML + URL userinfo/query/fragment redaction
    const html =
      '<p>authorization: Bearer fixture-hdr; api_key="fixture-unk" https://u1:p1@fixture.invalid/v1?token=q1#priv</p>';
    const d2: UpstreamOperationDetails = { operation: "model_discovery" };
    const r2 = await captureOperationFetch(
      d2,
      [],
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(html, {
          status: 401,
          headers: { "content-type": "text/html", "request-id": "up-id" },
        }),
      ) as typeof fetch,
    )(new URL("https://u1:p1@fixture.invalid/v1?token=q1#priv"), {
      headers: { "x-api-key": "fixture-hdr" },
    });
    expect(await r2.text()).toBe(html);
    expect(d2).toMatchObject({
      url: "https://fixture.invalid/v1",
      upstream_status: 401,
      request_id: "up-id",
    });
    for (const s of ["u1", "p1", "q1", "fixture-hdr", "fixture-unk", "#priv"]) {
      expect(JSON.stringify(d2)).not.toContain(s);
    }

    // Request metadata + nested secret fields redacted while keeping usage
    const nested = {
      choices: [{ finish_reason: "length" }],
      usage: { input_tokens: 20, output_tokens: 32 },
      debug: {
        authorization: "Basic b-tok",
        password: "pw",
        access_token: "at",
        cookie: "ck",
        nested: [{ client_secret: "cs" }],
      },
      message: "ck",
    };
    const d3: UpstreamOperationDetails = { operation: "generation_test" };
    const r3 = await captureOperationFetch(
      d3,
      [],
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(nested)) as typeof fetch,
    )(
      new Request("https://fixture.invalid/chat", {
        method: "POST",
        headers: { Cookie: "ck", Authorization: "Basic b-tok" },
        body: "{}",
      }),
    );
    expect(await r3.json()).toEqual(nested);
    expect(d3.finish_reason).toBe("length");
    expect(JSON.parse(d3.response_body!)).toMatchObject({
      usage: nested.usage,
      debug: {
        authorization: "[REDACTED]",
        password: "[REDACTED]",
        access_token: "[REDACTED]",
        cookie: "[REDACTED]",
        nested: [{ client_secret: "[REDACTED]" }],
      },
      message: "[REDACTED]",
    });

    // Boundary secret truncation & encoded/escaped credential redaction
    const bCred = "fixture-boundary-credential";
    const d4: UpstreamOperationDetails = { operation: "generation_test" };
    const r4 = await captureOperationFetch(
      d4,
      [bCred],
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(`${"x".repeat(8188)}${bCred}${"y".repeat(100)}`),
        ) as typeof fetch,
    )("https://fixture.invalid/responses");
    await r4.text();
    expect(d4.response_body?.slice(-4)).toBe("[RED");
    expect(d4.response_body).not.toContain("fixt");

    const escCred = 'fixture-credential/"\\\n';
    const safe = redactUpstreamText(
      `${escCred} ${encodeURIComponent(escCred)} ${JSON.stringify(escCred)} https://[invalid`,
      [escCred, ""],
    );
    expect(safe).not.toContain("fixture-credential");
    expect(safe).toContain("[invalid URL]");
  });

  test("handles empty 204, lazy JSON reading, JSON scalars, Anthropic stop_reason, and transport/body errors", async () => {
    // 204 empty
    const dEmpty: UpstreamOperationDetails = { operation: "model_discovery" };
    const rEmpty = await captureOperationFetch(
      dEmpty,
      [],
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 })) as typeof fetch,
    )("https://fixture.invalid/models");
    expect([rEmpty.status, rEmpty.body, await rEmpty.text()]).toEqual([204, null, ""]);
    expect(dEmpty).toMatchObject({
      upstream_status: 204,
      response_body: "",
      response_body_truncated: false,
    });

    // Lazy JSON transport (unconsumed until client reads)
    const pull = vi.fn((c: ReadableStreamDefaultController<Uint8Array>) => {
      c.enqueue(new TextEncoder().encode('{"output_text":"pong"}'));
      c.close();
    });
    const orig = new Response(new ReadableStream({ pull }, { highWaterMark: 0 }), {
      headers: { "content-type": "application/json" },
    });
    const dLazy: UpstreamOperationDetails = { operation: "generation_test" };
    const rLazy = await captureOperationFetch(
      dLazy,
      [],
      vi.fn<typeof fetch>().mockResolvedValue(orig) as typeof fetch,
    )("https://fixture.invalid/responses");
    expect([rLazy, pull.mock.calls.length, rLazy.bodyUsed, dLazy.response_body]).toEqual([
      orig,
      0,
      false,
      undefined,
    ]);
    expect(await rLazy.json()).toEqual({ output_text: "pong" });
    expect(JSON.parse(dLazy.response_body!)).toEqual({ output_text: "pong" });
    await expect(rLazy.json()).rejects.toBeInstanceOf(TypeError);

    // Scalars, Anthropic stop_reason, invalid URL transport error, body stream error
    const err = new Error("socket closed");
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(null))
      .mockResolvedValueOnce(Response.json({ stop_reason: "max_tokens" }))
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce(new Response(new ReadableStream({ start: (c) => c.error(err) })));
    const dMisc: UpstreamOperationDetails = { operation: "generation_test" };
    const cap = captureOperationFetch(dMisc, [], send as typeof fetch);
    await (await cap("https://fixture.invalid/m")).json();
    expect(dMisc.response_body).toBe("null");
    await (await cap("https://fixture.invalid/m")).json();
    expect(dMisc.finish_reason).toBe("max_tokens");
    const dErr: UpstreamOperationDetails = { operation: "generation_test" };
    const capErr = captureOperationFetch(dErr, [], send as typeof fetch);
    await expect(capErr("not a URL with secret")).rejects.toBe(err);
    expect(dErr.url).toBe("[invalid URL]");
    const rFail = await capErr("https://fixture.invalid/r");
    await expect(rFail.json()).rejects.toBe(err);
    expect(dErr.response_body).toBeUndefined();
  });

  test.each([200, 429])(
    "cancels unexpected SSE without consuming (HTTP %s) even if cancel fails",
    async (status) => {
      const pull = vi.fn();
      const cancel =
        status === 200 ? vi.fn().mockRejectedValue(new Error("already closed")) : vi.fn();
      const details: UpstreamOperationDetails = { operation: "generation_test", request_id: "r1" };
      await expect(
        captureOperationFetch(
          details,
          [],
          vi.fn<typeof fetch>().mockResolvedValue(
            new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), {
              status,
              headers: { "content-type": "Text/Event-Stream; charset=utf-8" },
            }),
          ) as typeof fetch,
        )("https://fixture.invalid/responses", { method: "POST" }),
      ).rejects.toMatchObject({
        status: status === 200 ? 502 : 429,
        message: "The diagnostic returned an unexpected stream",
        details,
      });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(pull).not.toHaveBeenCalled();
    },
  );
});
