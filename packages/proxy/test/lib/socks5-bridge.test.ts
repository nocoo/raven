import net from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import {
  getBridgePort,
  getProxyUrl,
  Socks5BridgeUnavailableError,
  startBridge,
  stopBridge,
} from "../../src/lib/socks5-bridge";
import type { State } from "../../src/lib/state";
import { upstreamRecord } from "../helpers/routing";

const makeState = (overrides: Partial<State> = {}): State => ({
  githubToken: null,
  copilotToken: null,
  copilotApiBaseUrl: null,
  accountType: "individual",
  models: null,
  vsCodeVersion: null,
  copilotChatVersion: null,
  vsCodeVersionSource: null,
  copilotChatVersionSource: null,
  rateLimitWait: false,
  rateLimitSeconds: null,
  lastRequestTimestamp: null,
  optSanitizeOrphanedToolResults: false,
  optReorderToolResults: false,
  optToolCallDebug: false,
  stWebSearchEnabled: false,
  stWebSearchApiKey: null,
  ipWhitelistEnabled: false,
  ipWhitelistRanges: [],
  trustedProxyRanges: [],
  corsEnabled: false,
  corsAllowedOrigins: [],
  socks5Enabled: false,
  socks5Host: null,
  socks5Port: null,
  socks5Username: null,
  socks5Password: null,
  socks5CopilotPolicy: "default",
  socks5BridgePort: null,
  ...overrides,
});

const listen = (server: net.Server) =>
  new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
  });

describe("socks5-bridge", () => {
  afterEach(async () => {
    await stopBridge();
  });

  test("startBridge/stopBridge lifecycle, idempotency, atomic swap, and auth config", async () => {
    const p1 = await startBridge({ host: "127.0.0.1", port: 19999 });
    expect(p1).toBeGreaterThan(0);
    expect(await startBridge({ host: "127.0.0.1", port: 19999 })).toBe(p1);

    const p2 = await startBridge({ host: "127.0.0.1", port: 29999, userId: "u", password: "p" });
    expect(p2).toBeGreaterThan(0);
    expect(getBridgePort()).toBe(p2);

    await stopBridge();
    expect(getBridgePort()).toBeNull();
    await stopBridge();
    expect(getBridgePort()).toBeNull();

    const err = new Socks5BridgeUnavailableError();
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("Socks5BridgeUnavailableError");
    expect(err.message).toContain("SOCKS5 proxy is enabled");
  });

  test("getProxyUrl decision matrix (disabled, running, fail-closed)", async () => {
    const disabled = makeState({ socks5Enabled: false });
    expect(getProxyUrl("copilot", disabled)).toBeUndefined();
    expect(getProxyUrl("github", disabled)).toBeUndefined();
    expect(getProxyUrl(upstreamRecord({ use_socks5: true }), disabled)).toBeUndefined();

    // Bridge NOT running -> fail-closed when proxy required
    for (const [target, policy] of [
      ["copilot", "default"],
      ["copilot", "on"],
      ["github", "default"],
      [upstreamRecord({ use_socks5: true }), "default"],
    ] as const) {
      expect(() =>
        getProxyUrl(target, makeState({ socks5Enabled: true, socks5CopilotPolicy: policy })),
      ).toThrow(Socks5BridgeUnavailableError);
    }
    expect(
      getProxyUrl("copilot", makeState({ socks5Enabled: true, socks5CopilotPolicy: "off" })),
    ).toBeUndefined();
    expect(
      getProxyUrl(upstreamRecord({ use_socks5: null }), makeState({ socks5Enabled: true })),
    ).toBeUndefined();
    expect(
      getProxyUrl(upstreamRecord({ use_socks5: false }), makeState({ socks5Enabled: true })),
    ).toBeUndefined();
    expect(
      getProxyUrl(
        upstreamRecord({ use_socks5: undefined as unknown as null }),
        makeState({ socks5Enabled: true }),
      ),
    ).toBeUndefined();

    // Bridge running -> returns local proxy URL when enabled
    const port = await startBridge({ host: "127.0.0.1", port: 19999 });
    const url = `http://127.0.0.1:${port}`;
    expect(
      getProxyUrl("copilot", makeState({ socks5Enabled: true, socks5CopilotPolicy: "default" })),
    ).toBe(url);
    expect(
      getProxyUrl("copilot", makeState({ socks5Enabled: true, socks5CopilotPolicy: "on" })),
    ).toBe(url);
    expect(
      getProxyUrl("copilot", makeState({ socks5Enabled: true, socks5CopilotPolicy: "off" })),
    ).toBeUndefined();
    expect(
      getProxyUrl("github", makeState({ socks5Enabled: true, socks5CopilotPolicy: "default" })),
    ).toBe(url);
    expect(
      getProxyUrl(upstreamRecord({ use_socks5: true }), makeState({ socks5Enabled: true })),
    ).toBe(url);
    expect(
      getProxyUrl(upstreamRecord({ use_socks5: false }), makeState({ socks5Enabled: true })),
    ).toBeUndefined();
    expect(
      getProxyUrl(upstreamRecord({ use_socks5: null }), makeState({ socks5Enabled: true })),
    ).toBeUndefined();
  });

  test("handles non-CONNECT 400, unreachable SOCKS5 502, successful echo tunnel, and upstream destroy", async () => {
    const sendRaw = (port: number, payload: string) =>
      new Promise<string>((resolve) => {
        const c = net.createConnection({ host: "127.0.0.1", port }, () => c.write(payload));
        let data = "";
        c.on("data", (ch) => {
          data += ch.toString();
        });
        c.on("end", () => resolve(data));
        c.on("close", () => resolve(data));
      });

    const pBad = await startBridge({ host: "127.0.0.1", port: 19999 });
    expect(await sendRaw(pBad, "GET / HTTP/1.1\r\nHost: example.com\r\n\r\n")).toContain(
      "400 Bad Request",
    );
    expect(await sendRaw(pBad, "CONNECT example.com:443 HTTP/1.1\r\n\r\n")).toContain(
      "502 Bad Gateway",
    );

    // Successful SOCKS5 tunnel + echo
    const echo = net.createServer((s) => s.on("data", (d) => s.write(d)));
    const echoPort = await listen(echo);
    const socks = net.createServer((client) => {
      client.once("data", () => {
        client.write(Buffer.from([0x05, 0x00]));
        client.once("data", () => {
          const up = net.createConnection({ host: "127.0.0.1", port: echoPort }, () => {
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            up.pipe(client);
            client.pipe(up);
          });
          up.on("error", () => client.destroy());
        });
      });
    });
    const socksPort = await listen(socks);

    // Upstream destroy server
    const dropSocks = net.createServer((client) => {
      client.once("data", () => {
        client.write(Buffer.from([0x05, 0x00]));
        client.once("data", () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          setTimeout(() => client.destroy(), 30);
        });
      });
    });
    const dropPort = await listen(dropSocks);

    try {
      const bp = await startBridge({ host: "127.0.0.1", port: socksPort });
      const tunnel = await new Promise<string>((resolve, reject) => {
        const c = net.createConnection({ host: "127.0.0.1", port: bp }, () => {
          c.write(`CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\n\r\n`);
        });
        let data = "";
        c.on("data", (ch) => {
          data += ch.toString();
          if (data.includes("200 Connection Established") && !data.includes("hello-echo"))
            c.write("hello-echo");
          if (data.includes("hello-echo")) {
            c.end();
            resolve(data);
          }
        });
        c.on("error", reject);
      });
      expect(tunnel).toContain("200 Connection Established");
      expect(tunnel).toContain("hello-echo");

      const bp2 = await startBridge({ host: "127.0.0.1", port: dropPort });
      const closed = await new Promise<boolean>((resolve) => {
        const c = net.createConnection({ host: "127.0.0.1", port: bp2 }, () => {
          c.write("CONNECT example.com:443 HTTP/1.1\r\n\r\n");
        });
        c.on("data", () => undefined);
        c.on("close", () => resolve(true));
      });
      expect(closed).toBe(true);
    } finally {
      echo.close();
      socks.close();
      dropSocks.close();
    }
  }, 15000);
});
