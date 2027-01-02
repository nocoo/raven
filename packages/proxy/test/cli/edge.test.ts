import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInternalApiApp } from "../../src/app";
import { runEdgeCli, validateLoopbackBaseUrl } from "../../src/cli/edge";
import { initDatabase } from "../../src/db/requests";
import { initSchema } from "../../src/db/schema";
import { EdgeService } from "../../src/edge/service";
import { EdgeSecretStore } from "../../src/lib/edge-secrets";

let db: Database;
let tmpDir: string;
let secretStore: EdgeSecretStore;

beforeEach(async () => {
  db = new Database(":memory:");
  initDatabase(db);
  initSchema(db);
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "raven-edge-cli-"));
  secretStore = new EdgeSecretStore(path.join(tmpDir, "edge_secrets.json"));
});

afterEach(async () => {
  db.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("Edge CLI", () => {
  test("validates loopback-only RAVEN_PROXY_URL and enforces required internal key", async () => {
    expect(validateLoopbackBaseUrl("http://127.0.0.1:7024/")).toBe("http://127.0.0.1:7024");
    expect(validateLoopbackBaseUrl("http://localhost:7024")).toBe("http://localhost:7024");
    expect(validateLoopbackBaseUrl("http://[::1]:7024")).toBe("http://[::1]:7024");
    expect(() => validateLoopbackBaseUrl("https://jp4.via.mt")).toThrow(/loopback/);
    expect(() => validateLoopbackBaseUrl("ftp://127.0.0.1")).toThrow(/http/);

    const errLines: string[] = [];
    const codeNoKey = await runEdgeCli(["status"], {
      env: {},
      stderr: (l) => errLines.push(l),
    });
    expect(codeNoKey).toBe(1);
    expect(errLines[0]).toContain("RAVEN_INTERNAL_KEY");

    const outLines: string[] = [];
    expect(await runEdgeCli(["--help"], { env: {}, stdout: (l) => outLines.push(l) })).toBe(0);
    expect(outLines[0]).toContain("Usage:");
  });

  test("executes full §7.3 CLI parity commands against Edge management API with --key-stdin and --json", async () => {
    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "hybrid",
      probeIntervalMs: 0,
      getLocalModels: () => [{ id: "local-gpt", supported_endpoints: ["/chat/completions"] }],
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }],
          }),
          { status: 200 },
        ),
    });
    await edgeService.start();

    const apiApp = createInternalApiApp({ db, runtimeMode: "hybrid", edgeService });
    const seenRedirects: Array<RequestRedirect | undefined> = [];

    const run = async (argv: string[], stdinText = "") => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runEdgeCli(argv, {
        env: { RAVEN_PROXY_URL: "http://127.0.0.1:7024", RAVEN_INTERNAL_KEY: "test-internal" },
        readStdin: async () => stdinText,
        stdout: (l) => out.push(l),
        stderr: (l) => err.push(l),
        fetchImpl: async (url, init) => {
          seenRedirects.push(init?.redirect);
          const parsed = new URL(url);
          return apiApp.request(`${parsed.pathname}${parsed.search}`, init);
        },
      });
      return { code, out: out.join("\n"), err: err.join("\n") };
    };

    try {
      const add = await run(
        [
          "origin",
          "add",
          "jp4",
          "--name",
          "Tokyo JP4",
          "--url",
          "https://jp4.via.mt/v1",
          "--key-stdin",
        ],
        "rk-stdin-secret-12345678",
      );
      expect(add.code).toBe(0);
      expect(add.out).toContain("rk-stdi...5678");
      expect(add.out).not.toContain("rk-stdin-secret-12345678");
      expect(seenRedirects.every((r) => r === "error")).toBe(true);

      expect((await run(["origin", "probe", "jp4"])).code).toBe(0);
      // Legacy origin (no capability headers) displays legacy hint in status
      const st = await run(["status"]);
      expect(st.code).toBe(0);
      expect(st.out).toContain("legacy (no compression)");

      const stJson = await run(["status", "--json"]);
      expect(stJson.code).toBe(0);
      expect(JSON.parse(stJson.out).runtime_mode).toBe("hybrid");

      expect((await run(["origin", "ls"])).code).toBe(0);
      expect((await run(["origin", "disable", "jp4"])).code).toBe(0);
      expect((await run(["origin", "enable", "jp4"])).code).toBe(0);
      expect((await run(["origin", "edit", "jp4", "--name", "JP4 Renamed"])).code).toBe(0);
      expect((await run(["origin", "reset", "jp4"])).code).toBe(0);
      expect((await run(["origin", "reconnect-local"])).code).toBe(0);

      expect((await run(["config", "get", "--json"])).code).toBe(0);
      expect(
        (
          await run([
            "config",
            "set",
            "--strategy",
            "balanced",
            "--compression",
            "zstd",
            "--cooldown",
            "45",
          ])
        ).code,
      ).toBe(0);
      expect((await run(["order", "local", "jp4"])).code).toBe(0);

      expect((await run(["models", "refresh"])).code).toBe(0);
      expect((await run(["models", "--json"])).code).toBe(0);

      expect(
        (await run(["group", "add", "coding", "--name", "Coding", "--models", "gpt-5.6-sol"])).code,
      ).toBe(0);
      expect((await run(["group", "ls"])).code).toBe(0);
      expect((await run(["group", "edit", "coding", "--disable"])).code).toBe(0);
      expect((await run(["group", "rm", "coding"])).code).toBe(0);

      expect((await run(["sessions"])).code).toBe(0);
      expect((await run(["sessions", "clear"])).code).toBe(0);

      expect((await run(["origin", "rm", "jp4"])).code).toBe(0);
      expect((await run(["unknown-cmd"])).code).toBe(1);
    } finally {
      edgeService.stop();
    }
  });

  test("supports --alt-url on origin add/edit and renders multi-route status lines", async () => {
    const edgeService = new EdgeService({
      db,
      secretStore,
      runtimeMode: "edge",
      probeIntervalMs: 0,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [{ id: "gpt-5.6-sol", supported_endpoints: ["/responses"] }],
          }),
          {
            status: 200,
            headers: {
              "x-raven-version": "4.1.3",
              "x-raven-capabilities": "decompress=zstd; codec=cas-v1; pre_dispatch=1",
            },
          },
        ),
    });
    await edgeService.start();

    const apiApp = createInternalApiApp({ db, runtimeMode: "edge", edgeService });
    const run = async (argv: string[], stdinText = "") => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runEdgeCli(argv, {
        env: { RAVEN_PROXY_URL: "http://127.0.0.1:7024", RAVEN_INTERNAL_KEY: "test-internal" },
        readStdin: async () => stdinText,
        stdout: (l) => out.push(l),
        stderr: (l) => err.push(l),
        fetchImpl: async (url, init) => {
          const parsed = new URL(url);
          return apiApp.request(`${parsed.pathname}${parsed.search}`, init);
        },
      });
      return { code, out: out.join("\n"), err: err.join("\n") };
    };

    try {
      const add = await run(
        [
          "origin",
          "add",
          "jp4",
          "--name",
          "Raven JP4",
          "--url",
          "https://jp4.via.mt",
          "--alt-url",
          "https://jp4.tigon-royal.ts.net",
          "--key-stdin",
        ],
        "rk-multi-cli-11112222",
      );
      expect(add.code).toBe(0);

      const probe = await run(["origin", "probe", "jp4"]);
      expect(probe.code).toBe(0);
      expect(probe.out).toContain("routes:");
      expect(probe.out).toContain("https://jp4.via.mt");
      expect(probe.out).toContain("https://jp4.tigon-royal.ts.net");

      // Clearing alt_urls works without re-entering API key
      const clearAlt = await run(["origin", "edit", "jp4", "--alt-url="]);
      expect(clearAlt.code).toBe(0);
      const stSingle = await run(["status"]);
      expect(stSingle.code).toBe(0);
      expect(stSingle.out).not.toContain("routes:");

      // Adding a new alt_url requires key rotation; passing --key-stdin succeeds
      const failNoKey = await run([
        "origin",
        "edit",
        "jp4",
        "--alt-url",
        "https://jp4.tigon-royal.ts.net",
      ]);
      expect(failNoKey.code).toBe(1);
      expect(failNoKey.err).toContain("replacement api_key");

      const okWithKey = await run(
        ["origin", "edit", "jp4", "--alt-url", "https://jp4.tigon-royal.ts.net", "--key-stdin"],
        "rk-multi-cli-33334444",
      );
      expect(okWithKey.code).toBe(0);
      const stMulti = await run(["status"]);
      expect(stMulti.code).toBe(0);
      expect(stMulti.out).toContain("routes:");
    } finally {
      edgeService.stop();
    }
  });
});
