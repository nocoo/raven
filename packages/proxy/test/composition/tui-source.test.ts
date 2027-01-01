import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { createInternalApiApp } from "../../src/app";
import { createInProcessTuiSource, shouldStartTui } from "../../src/composition/tui-source";
import { initDatabase } from "../../src/db/requests";
import { initSchema } from "../../src/db/schema";
import { state } from "../../src/lib/state";
import { logEmitter } from "../../src/util/logger";

describe("tui-source composition", () => {
  it("determines shouldStartTui from TTY, argv, and env", () => {
    expect(shouldStartTui(["bun", "src/index.ts"], {}, true, true)).toBe(true);
    expect(shouldStartTui(["bun", "src/index.ts"], {}, false, true)).toBe(false);
    expect(shouldStartTui(["bun", "src/index.ts"], {}, true, false)).toBe(false);
    expect(shouldStartTui(["bun", "src/index.ts", "--no-tui"], {}, true, true)).toBe(false);
    expect(shouldStartTui(["bun", "src/index.ts"], { RAVEN_NO_TUI: "1" }, true, true)).toBe(false);
    expect(shouldStartTui(["bun", "src/index.ts"], { RAVEN_NO_TUI: "true" }, true, true)).toBe(
      false,
    );
  });

  it("bridges all management, analytics, settings, and log operations in-process", async () => {
    const savedState = { ...state };
    const db = new Database(":memory:");
    try {
      initDatabase(db);
      initSchema(db);
      const apiApp = createInternalApiApp({ db, port: 7024, baseUrl: null });
      const src = createInProcessTuiSource({ apiApp, logEmitter, port: 7024, baseUrl: null });

      expect(src.mode).toBe("in-process");
      expect(src.targetLabel).toBe(":7024");

      const live = await src.getLive();
      expect(live.status).toBe("ok");

      const summary = await src.getSummary({});
      expect(summary.total_requests).toBe(0);

      expect(await src.getTimeseries({ interval: "hour" })).toEqual([]);
      expect((await src.getPercentiles("latency_ms", {})).count).toBe(0);
      expect(await src.getBreakdown("model", { limit: 10 })).toEqual([]);
      expect((await src.getRequests({ limit: 10 })).data).toEqual([]);
      expect(await src.getSentinelStatus()).toHaveProperty("active");
      expect((await src.getConnectionInfo()).endpoints.messages).toBe("/v1/messages");
      expect(Array.isArray((await src.getCopilotModels()).data)).toBe(true);

      // Keys + IP policies CRUD
      const created = await src.createKey("tui-test-key");
      expect(created.key.startsWith("rk-")).toBe(true);
      expect((await src.listKeys()).some((k) => k.id === created.id)).toBe(true);

      const savedKeyPolicy = await src.saveKeyIPPolicy(created.id, {
        enabled: true,
        ranges: ["127.0.0.1/32"],
      });
      expect(savedKeyPolicy.enabled).toBe(true);
      expect((await src.getKeyIPPolicy(created.id)).ranges).toEqual(["127.0.0.1/32"]);

      const savedGlobal = await src.saveGlobalIPPolicy({
        enabled: true,
        ranges: ["127.0.0.1/32"],
        trusted_proxies: ["127.0.0.1"],
      });
      expect(savedGlobal.enabled).toBe(true);
      expect((await src.getGlobalIPPolicy()).ranges).toEqual(["127.0.0.1/32"]);

      await src.revokeKey(created.id);
      await src.deleteKey(created.id);

      // Settings + SOCKS5 (disabled config avoids opening upstream sockets)
      const initialSettings = await src.getSettings();
      expect(typeof initialSettings.history_retention_days).toBe("number");
      const updatedSettings = await src.updateSetting("cors_enabled", "true");
      expect(updatedSettings.cors.enabled).toBe(true);
      await src.deleteSetting("cors_enabled");

      const s5 = await src.getSocks5();
      expect(s5.bridgeStatus).toBe("stopped");
      const savedS5 = await src.saveSocks5({ enabled: false, host: "127.0.0.1", port: 1080 });
      expect(savedS5.host).toBe("127.0.0.1");

      // Edge status & mutations bridged in-process
      const edgeStatus = await src.getEdgeStatus();
      expect(edgeStatus.enabled).toBe(false);
      expect((await src.getEdgeModels()).models).toEqual([]);
      expect((await src.getEdgeGroups()).groups).toEqual([]);
      expect((await src.getEdgeSessions()).sessions).toEqual([]);
      await expect(src.updateEdgeConfig({ strategy: "order" })).rejects.toThrow(/disabled/);

      // Validation error propagation (no real external calls)
      await expect(src.updateSetting("unknown_key", "1")).rejects.toThrow(/unknown key/);
      await expect(src.lookupIP("127.0.0.1")).rejects.toThrow(/Only public IPv4/);

      // Log emitter subscription & cleanup
      logEmitter.clearBuffer();
      const seen: string[] = [];
      const statuses: boolean[] = [];
      const unsub = src.subscribeLogs(
        (ev) => seen.push(ev.msg),
        (ok) => statuses.push(ok),
      );
      logEmitter.emitLog({
        ts: Date.now(),
        level: "info",
        type: "system",
        requestId: null,
        msg: "in-proc test log",
      });
      expect(statuses[0]).toBe(true);
      expect(seen).toContain("in-proc test log");
      unsub();
      expect(statuses[statuses.length - 1]).toBe(false);
    } finally {
      Object.assign(state, savedState);
      db.close();
    }
  });
});
