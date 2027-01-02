import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadConfig, parseHost, parseRuntimeMode, parseWebEnabled } from "../src/config.ts";
import { getConfigDir, getDataDir } from "../src/lib/paths";

describe("loadConfig", () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    delete process.env.RAVEN_PORT;
    delete process.env.RAVEN_HOST;
    delete process.env.RAVEN_API_KEY;
    delete process.env.RAVEN_TOKEN_PATH;
    delete process.env.RAVEN_DB_PATH;
    delete process.env.RAVEN_EDGE_SECRETS_PATH;
    delete process.env.RAVEN_LOG_LEVEL;
    delete process.env.RAVEN_CONFIG_DIR;
    delete process.env.RAVEN_DATA_DIR;
    delete process.env.RAVEN_MODE;
    delete process.env.RAVEN_WEB;
  });

  test("returns default values when env vars are not set", () => {
    const config = loadConfig([], process.env);

    expect(config.port).toBe(7024);
    expect(config.host).toBeUndefined();
    expect(config.apiKey).toBe("");
    expect(config.logLevel).toBe("info");
    expect(config.runtimeMode).toBe("proxy");
    expect(config.webEnabled).toBe(false);

    const expectedConfigDir = getConfigDir();
    const expectedDataDir = getDataDir();

    expect(config.tokenPath).toMatch(/github_token$/);
    expect(config.tokenPath).toContain(expectedConfigDir);
    expect(config.edgeSecretsPath).toMatch(/edge_secrets\.json$/);
    expect(config.edgeSecretsPath).toContain(expectedConfigDir);
    expect(config.dbPath).toMatch(/raven\.db$/);
    expect(config.dbPath).toContain(expectedDataDir);
  });

  test("reads values from env vars", () => {
    process.env.RAVEN_PORT = "9999";
    process.env.RAVEN_HOST = "127.0.0.1";
    process.env.RAVEN_API_KEY = "sk-test-key";
    process.env.RAVEN_TOKEN_PATH = "/tmp/token";
    process.env.RAVEN_DB_PATH = "data/raven-test.db";
    process.env.RAVEN_EDGE_SECRETS_PATH = "/tmp/edge_secrets.json";
    process.env.RAVEN_LOG_LEVEL = "debug";
    process.env.RAVEN_MODE = "hybrid";
    process.env.RAVEN_WEB = "1";

    const config = loadConfig([], process.env);

    expect(config.port).toBe(9999);
    expect(config.host).toBe("127.0.0.1");
    expect(config.apiKey).toBe("sk-test-key");
    expect(config.tokenPath).toBe("/tmp/token");
    expect(config.dbPath).toBe("data/raven-test.db");
    expect(config.edgeSecretsPath).toBe("/tmp/edge_secrets.json");
    expect(config.logLevel).toBe("debug");
    expect(config.runtimeMode).toBe("hybrid");
    expect(config.webEnabled).toBe(true);
  });

  test("RAVEN_CONFIG_DIR overrides default token and edge secrets paths", () => {
    process.env.RAVEN_CONFIG_DIR = "/custom/raven/config";

    const config = loadConfig([], process.env);
    expect(config.tokenPath).toBe("/custom/raven/config/github_token");
    expect(config.edgeSecretsPath).toBe("/custom/raven/config/edge_secrets.json");
  });

  test("RAVEN_DATA_DIR overrides default db path", () => {
    process.env.RAVEN_DATA_DIR = "/custom/raven/data";

    const config = loadConfig([], process.env);
    expect(config.dbPath).toBe("/custom/raven/data/raven.db");
  });

  test("explicit path env vars take precedence over RAVEN_CONFIG_DIR / RAVEN_DATA_DIR", () => {
    process.env.RAVEN_CONFIG_DIR = "/custom/config";
    process.env.RAVEN_TOKEN_PATH = "/explicit/token";
    process.env.RAVEN_EDGE_SECRETS_PATH = "/explicit/secrets.json";
    process.env.RAVEN_DATA_DIR = "/custom/data";
    process.env.RAVEN_DB_PATH = "/explicit/db";

    const config = loadConfig([], process.env);
    expect(config.tokenPath).toBe("/explicit/token");
    expect(config.edgeSecretsPath).toBe("/explicit/secrets.json");
    expect(config.dbPath).toBe("/explicit/db");
  });

  test("parses runtime mode with CLI > env > default precedence and fails fast on invalid values", () => {
    expect(parseRuntimeMode([], {})).toBe("proxy");
    expect(parseRuntimeMode([], { RAVEN_MODE: "edge" })).toBe("edge");
    expect(parseRuntimeMode(["--mode", "hybrid"], { RAVEN_MODE: "edge" })).toBe("hybrid");
    expect(parseRuntimeMode(["--mode=edge"], { RAVEN_MODE: "proxy" })).toBe("edge");

    expect(() => parseRuntimeMode(["--mode", "invalid"], {})).toThrow(/Invalid Raven mode/);
    expect(() => parseRuntimeMode(["--mode"], {})).toThrow(/Missing value/);
    expect(() => parseRuntimeMode(["--mode", "--web"], {})).toThrow(/Missing value/);
    expect(() => parseRuntimeMode([], { RAVEN_MODE: "bad" })).toThrow(/Invalid Raven mode/);
  });

  test("parses web launch toggle with CLI > RAVEN_WEB > default precedence", () => {
    expect(parseWebEnabled([], {}, false)).toBe(false);
    expect(parseWebEnabled([], {}, true)).toBe(true);
    expect(parseWebEnabled([], { RAVEN_WEB: "1" }, false)).toBe(true);
    expect(parseWebEnabled([], { RAVEN_WEB: "true" }, false)).toBe(true);
    expect(parseWebEnabled([], { RAVEN_WEB: "0" }, true)).toBe(false);
    expect(parseWebEnabled([], { RAVEN_WEB: "false" }, true)).toBe(false);
    expect(parseWebEnabled(["--web"], { RAVEN_WEB: "0" }, false)).toBe(true);
    expect(parseWebEnabled(["--no-web"], { RAVEN_WEB: "1" }, true)).toBe(false);
    expect(parseWebEnabled(["--web", "--no-web"], {}, false)).toBe(false);
    expect(() => parseWebEnabled([], { RAVEN_WEB: "maybe" }, false)).toThrow(/Invalid RAVEN_WEB/);
  });

  test("parses listen host with CLI > RAVEN_HOST > undefined precedence", () => {
    expect(parseHost([], {})).toBeUndefined();
    expect(parseHost([], { RAVEN_HOST: "   " })).toBeUndefined();
    expect(parseHost([], { RAVEN_HOST: "127.0.0.1" })).toBe("127.0.0.1");
    expect(parseHost(["--host", "::1"], { RAVEN_HOST: "127.0.0.1" })).toBe("::1");
    expect(parseHost(["--host=0.0.0.0"], { RAVEN_HOST: "127.0.0.1" })).toBe("0.0.0.0");

    expect(() => parseHost(["--host"], {})).toThrow(/Missing value/);
    expect(() => parseHost(["--host", "--mode"], {})).toThrow(/Missing value/);
    expect(() => parseHost(["--host="], {})).toThrow(/Missing value/);
  });

  afterEach(() => {
    process.env = originalEnv;
  });
});
