import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EdgeSecretStore,
  redactKeyPrefix,
  secretMatchesDestinations,
} from "../../src/lib/edge-secrets";
import { FILE_MODE } from "../../src/lib/paths";

describe("redactKeyPrefix", () => {
  test("redacts full rk-* keys, short keys, and tiny keys without leaking secret middle", () => {
    expect(redactKeyPrefix("rk-b1234567890abcdef0a8d")).toBe("rk-b123...0a8d");
    expect(redactKeyPrefix("short99")).toBe("sho...99");
    expect(redactKeyPrefix("tiny")).toBe("***");
  });
});

describe("EdgeSecretStore", () => {
  let tmpDir: string;
  let secretsPath: string;
  let store: EdgeSecretStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "raven-edge-secrets-"));
    secretsPath = path.join(tmpDir, "nested", "edge_secrets.json");
    store = new EdgeSecretStore(secretsPath);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test("returns empty map when file does not exist", async () => {
    expect(store.getPath()).toBe(secretsPath);
    expect(await store.load()).toEqual({});
    expect(await store.get("jp4")).toBeNull();
    expect(await store.listIds()).toEqual([]);
  });

  test("writes destination-bound secrets atomically with 0o600 permissions and supports get/list/delete", async () => {
    await store.set("jp4", "rk-test-jp4-111122223333", "https://jp4.via.mt");
    await store.set("jp6", "rk-test-jp6-444455556666", "https://jp6.via.mt");

    const stat = await fs.stat(secretsPath);
    expect(stat.mode & 0o777).toBe(FILE_MODE);
    expect(await store.get("jp4")).toEqual({
      key: "rk-test-jp4-111122223333",
      url: "https://jp4.via.mt",
    });
    expect(await store.get("jp6")).toEqual({
      key: "rk-test-jp6-444455556666",
      url: "https://jp6.via.mt",
    });
    expect(await store.listIds()).toEqual(["jp4", "jp6"]);

    expect(await store.delete("missing")).toBe(false);
    expect(await store.delete("jp4")).toBe(true);
    expect(await store.get("jp4")).toBeNull();
    expect(await store.listIds()).toEqual(["jp6"]);

    // No temp files left behind
    const files = await fs.readdir(path.dirname(secretsPath));
    expect(files).toEqual(["edge_secrets.json"]);
  });

  test("serializes concurrent writes safely", async () => {
    await Promise.all([
      store.set("a", "rk-aaa-11111111", "https://a.via.mt"),
      store.set("b", "rk-bbb-22222222", "https://b.via.mt"),
      store.set("c", "rk-ccc-33333333", "https://c.via.mt"),
    ]);
    expect(await store.load()).toEqual({
      a: { key: "rk-aaa-11111111", url: "https://a.via.mt" },
      b: { key: "rk-bbb-22222222", url: "https://b.via.mt" },
      c: { key: "rk-ccc-33333333", url: "https://c.via.mt" },
    });
  });

  test("rejects empty keys/urls and throws on corrupted JSON or schema", async () => {
    await expect(store.set("jp4", "   ", "https://jp4.via.mt")).rejects.toThrow(/empty/);
    await expect(store.set("jp4", "rk-valid-1234", "  ")).rejects.toThrow(/empty/);

    await fs.mkdir(path.dirname(secretsPath), { recursive: true });
    await fs.writeFile(secretsPath, "{bad json");
    await expect(store.load()).rejects.toThrow(/invalid JSON/);

    await fs.writeFile(secretsPath, JSON.stringify({ version: 2, secrets: {} }));
    await expect(store.load()).rejects.toThrow(/unexpected structure/);
  });

  test("binds and validates alt_urls destinations alongside primary url", async () => {
    await store.set("jp4", "rk-test-jp4-11112222", "https://jp4.via.mt", [
      "https://jp4.tigon-royal.ts.net",
    ]);
    const loaded = await store.get("jp4");
    expect(loaded).toEqual({
      key: "rk-test-jp4-11112222",
      url: "https://jp4.via.mt",
      alt_urls: ["https://jp4.tigon-royal.ts.net"],
    });
    expect(
      secretMatchesDestinations(loaded, "https://jp4.via.mt", ["https://jp4.tigon-royal.ts.net"]),
    ).toBe(true);
    expect(secretMatchesDestinations(loaded, "https://jp4.via.mt", [])).toBe(false);
    expect(
      secretMatchesDestinations(loaded, "https://jp4.via.mt", ["https://evil.example.com"]),
    ).toBe(false);
    expect(secretMatchesDestinations(null, "https://jp4.via.mt", [])).toBe(false);
  });
});
