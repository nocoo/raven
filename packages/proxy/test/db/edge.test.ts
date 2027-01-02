import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createEdgeGroup,
  createEdgeOrigin,
  DEFAULT_EDGE_CONFIG,
  deleteEdgeGroup,
  deleteEdgeOrigin,
  getEdgeConfig,
  getEdgeGroup,
  getEdgeLocalEnabled,
  getEdgeOrigin,
  isLoopbackOriginUrl,
  listEdgeGroups,
  listEdgeOrigins,
  normalizeEdgeAltUrls,
  normalizeEdgeOriginUrl,
  setEdgeConfig,
  setEdgeLocalEnabled,
  updateEdgeGroup,
  updateEdgeOrigin,
  validateGroupId,
  validateGroupModels,
  validateOriginId,
} from "../../src/db/edge";
import { initSchema } from "../../src/db/schema";

let db: Database;

beforeEach(() => {
  db = new Database(":memory:");
  initSchema(db);
});

afterEach(() => {
  db.close();
});

describe("edge URL & identifier validators", () => {
  test("normalizes valid https and loopback http origin URLs and strips trailing / and /v1", () => {
    expect(normalizeEdgeOriginUrl("https://jp4.via.mt/v1/")).toBe("https://jp4.via.mt");
    expect(normalizeEdgeOriginUrl("https://jp4.via.mt/")).toBe("https://jp4.via.mt");
    expect(normalizeEdgeOriginUrl("https://jp4.via.mt/proxy/v1/")).toBe("https://jp4.via.mt/proxy");
    expect(normalizeEdgeOriginUrl("http://127.0.0.1:7024/v1")).toBe("http://127.0.0.1:7024");
    expect(normalizeEdgeOriginUrl("http://localhost:7024/")).toBe("http://localhost:7024");
    expect(normalizeEdgeOriginUrl("http://[::1]:7024/v1/")).toBe("http://[::1]:7024");

    expect(isLoopbackOriginUrl("http://127.0.0.1:7024")).toBe(true);
    expect(isLoopbackOriginUrl("https://localhost:7024")).toBe(true);
    expect(isLoopbackOriginUrl("http://[::1]:7024")).toBe(true);
    expect(isLoopbackOriginUrl("https://jp4.via.mt")).toBe(false);
    expect(isLoopbackOriginUrl("not-a-url")).toBe(false);
  });

  test("rejects insecure non-loopback http, credentials, query, fragment, and bad schemes", () => {
    expect(() => normalizeEdgeOriginUrl("http://jp4.via.mt")).toThrow(/https/);
    expect(() => normalizeEdgeOriginUrl("ftp://jp4.via.mt")).toThrow(/https/);
    expect(() => normalizeEdgeOriginUrl("https://user:pass@jp4.via.mt")).toThrow(/credentials/);
    expect(() => normalizeEdgeOriginUrl("https://jp4.via.mt?foo=bar")).toThrow(/query/);
    expect(() => normalizeEdgeOriginUrl("https://jp4.via.mt#frag")).toThrow(/fragment/);
    expect(() => normalizeEdgeOriginUrl("not-a-url")).toThrow(/Invalid origin URL/);
  });

  test("validates origin IDs, group IDs, and group models", () => {
    expect(validateOriginId("jp4_east-1")).toBe("jp4_east-1");
    expect(() => validateOriginId("local")).toThrow(/reserved/);
    expect(() => validateOriginId("JP4")).toThrow(/match/);
    expect(() => validateOriginId("-bad")).toThrow(/match/);

    expect(validateGroupId("coding.fast_1")).toBe("coding.fast_1");
    expect(() => validateGroupId("Bad")).toThrow(/match/);

    expect(validateGroupModels(["gpt-5.6-sol", "claude-sonnet-4"])).toEqual([
      "gpt-5.6-sol",
      "claude-sonnet-4",
    ]);
    expect(() => validateGroupModels([])).toThrow(/at least one/);
    expect(() => validateGroupModels(["a", "a"])).toThrow(/Duplicate/);
    expect(() => validateGroupModels(["group/other"])).toThrow(/Nested/);
    expect(() => validateGroupModels([""])).toThrow(/empty/);
    expect(() => validateGroupModels([123])).toThrow(/strings/);
  });
});

describe("edge origins, config, and groups CRUD", () => {
  test("manages origin CRUD, auto-updates origin_order, bumps revision, and protects local", () => {
    expect(getEdgeConfig(db)).toEqual(DEFAULT_EDGE_CONFIG);

    const jp4 = createEdgeOrigin(db, {
      id: "jp4",
      name: "Tokyo JP4",
      url: "https://jp4.via.mt/v1/",
      key_prefix: "rk-b123...0a8d",
    });
    expect(jp4).toMatchObject({
      id: "jp4",
      name: "Tokyo JP4",
      url: "https://jp4.via.mt",
      enabled: true,
      key_prefix: "rk-b123...0a8d",
      revision: 1,
    });
    expect(getEdgeConfig(db).origin_order).toEqual(["local", "jp4"]);

    const jp6 = createEdgeOrigin(db, {
      id: "jp6",
      name: "Tokyo JP6",
      url: "https://jp6.via.mt",
      key_prefix: "rk-c456...9f0e",
      enabled: false,
    });
    expect(jp6.enabled).toBe(false);
    expect(listEdgeOrigins(db).map((o) => o.id)).toEqual(["jp4", "jp6"]);
    expect(getEdgeConfig(db).origin_order).toEqual(["local", "jp4", "jp6"]);

    expect(() =>
      createEdgeOrigin(db, {
        id: "jp4",
        name: "Dup",
        url: "https://jp4.via.mt",
        key_prefix: "rk-xxx...yyyy",
      }),
    ).toThrow(/already exists/);

    const updated = updateEdgeOrigin(db, "jp4", {
      name: "JP4 Primary",
      url: "https://jp4-new.via.mt/v1",
      key_prefix: "rk-new1...9999",
      enabled: false,
      bumpRevision: true,
    });
    expect(updated).toMatchObject({
      id: "jp4",
      name: "JP4 Primary",
      url: "https://jp4-new.via.mt",
      key_prefix: "rk-new1...9999",
      enabled: false,
      revision: 2,
    });
    expect(getEdgeOrigin(db, "jp4")?.revision).toBe(2);

    expect(() => updateEdgeOrigin(db, "local", { enabled: false })).toThrow(/local/);
    expect(() => updateEdgeOrigin(db, "missing", { name: "x" })).toThrow(/not found/);
    expect(() => deleteEdgeOrigin(db, "local")).toThrow(/local/);

    expect(deleteEdgeOrigin(db, "jp4")).toBe(true);
    expect(deleteEdgeOrigin(db, "jp4")).toBe(false);
    expect(getEdgeConfig(db).origin_order).toEqual(["local", "jp6"]);
  });

  test("validates setEdgeConfig bounds, rejects unknown/duplicate origin_order, and preserves local index in edge mode", () => {
    createEdgeOrigin(db, {
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      key_prefix: "rk-1111...2222",
    });
    createEdgeOrigin(db, {
      id: "jp6",
      name: "JP6",
      url: "https://jp6.via.mt",
      key_prefix: "rk-3333...4444",
    });

    const cfg1 = setEdgeConfig(db, {
      strategy: "order",
      origin_order: ["jp4", "local", "jp6"],
      compression: "zstd",
      cooldown_sec: 45,
    });
    expect(cfg1.strategy).toBe("order");
    expect(cfg1.origin_order).toEqual(["jp4", "local", "jp6"]);
    expect(cfg1.compression).toBe("zstd");
    expect(cfg1.cooldown_sec).toBe(45);

    // Reordering remotes in edge mode without mentioning "local" preserves local's stored index (1)
    const cfg2 = setEdgeConfig(db, { origin_order: ["jp6", "jp4"] }, { preserveLocalIndex: true });
    expect(cfg2.origin_order).toEqual(["jp6", "local", "jp4"]);

    expect(() => setEdgeConfig(db, { origin_order: ["jp4", "jp4"] })).toThrow(/Duplicate/);
    expect(() => setEdgeConfig(db, { origin_order: ["jp4", "unknown"] })).toThrow(/Unknown/);
    expect(() => setEdgeConfig(db, { session_ttl_sec: 10 })).toThrow();
    expect(() => setEdgeConfig(db, { extraField: true })).toThrow();

    expect(getEdgeLocalEnabled(db)).toBe(true);
    expect(setEdgeLocalEnabled(db, false)).toBe(false);
    expect(getEdgeLocalEnabled(db)).toBe(false);
  });

  test("manages edge groups CRUD and validation", () => {
    const g = createEdgeGroup(db, {
      id: "coding",
      name: "Coding Fast",
      models: ["gpt-5.6-sol", "claude-sonnet-4"],
    });
    expect(g).toMatchObject({
      id: "coding",
      name: "Coding Fast",
      models: ["gpt-5.6-sol", "claude-sonnet-4"],
      enabled: true,
    });
    expect(listEdgeGroups(db)).toHaveLength(1);
    expect(getEdgeGroup(db, "coding")?.models).toEqual(["gpt-5.6-sol", "claude-sonnet-4"]);

    expect(() =>
      createEdgeGroup(db, { id: "coding", name: "Dup", models: ["gpt-5.6-sol"] }),
    ).toThrow(/already exists/);

    const u = updateEdgeGroup(db, "coding", {
      name: "Coding Primary",
      models: ["claude-sonnet-4"],
      enabled: false,
    });
    expect(u).toMatchObject({
      name: "Coding Primary",
      models: ["claude-sonnet-4"],
      enabled: false,
    });

    expect(() => updateEdgeGroup(db, "missing", { enabled: true })).toThrow(/not found/);
    expect(deleteEdgeGroup(db, "coding")).toBe(true);
    expect(deleteEdgeGroup(db, "coding")).toBe(false);
    expect(listEdgeGroups(db)).toEqual([]);
  });

  test("validates and persists origin alt_urls", () => {
    expect(
      normalizeEdgeAltUrls(["https://jp4.tigon-royal.ts.net/v1/"], "https://jp4.via.mt"),
    ).toEqual(["https://jp4.tigon-royal.ts.net"]);
    expect(() => normalizeEdgeAltUrls(["https://jp4.via.mt"], "https://jp4.via.mt")).toThrow(
      /Duplicate/,
    );
    expect(() =>
      normalizeEdgeAltUrls(["https://a.example", "https://a.example/v1"], "https://jp4.via.mt"),
    ).toThrow(/Duplicate/);
    expect(() =>
      normalizeEdgeAltUrls(
        [
          "https://1.example",
          "https://2.example",
          "https://3.example",
          "https://4.example",
          "https://5.example",
        ],
        "https://jp4.via.mt",
      ),
    ).toThrow(/at most 4/);
    expect(() => normalizeEdgeAltUrls("not-array", "https://jp4.via.mt")).toThrow(/array/);
    expect(() => normalizeEdgeAltUrls([123], "https://jp4.via.mt")).toThrow(/strings/);

    const created = createEdgeOrigin(db, {
      id: "jp4",
      name: "JP4",
      url: "https://jp4.via.mt",
      alt_urls: ["https://jp4.tigon-royal.ts.net/v1"],
      key_prefix: "rk-1111...2222",
    });
    expect(created.alt_urls).toEqual(["https://jp4.tigon-royal.ts.net"]);
    expect(getEdgeOrigin(db, "jp4")?.alt_urls).toEqual(["https://jp4.tigon-royal.ts.net"]);

    const updated = updateEdgeOrigin(db, "jp4", {
      alt_urls: ["https://jp4-direct.via.mt", "https://jp4.tigon-royal.ts.net"],
      bumpRevision: true,
    });
    expect(updated.alt_urls).toEqual([
      "https://jp4-direct.via.mt",
      "https://jp4.tigon-royal.ts.net",
    ]);

    const cleared = updateEdgeOrigin(db, "jp4", { alt_urls: [] });
    expect(cleared.alt_urls).toEqual([]);
  });
});
