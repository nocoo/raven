import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  DIR_MODE,
  FILE_MODE,
  getConfigDir,
  getDataDir,
  getDefaultDbPath,
  getDefaultTokenPath,
  getPlatform,
} from "../../src/lib/paths";

const originalEnv = { ...process.env };
const originalPlatform = process.platform;
const setPlatform = (p: string) => {
  (process as { platform: string }).platform = p;
};

describe("app-dirs", () => {
  beforeEach(() => {
    for (const k of [
      "RAVEN_CONFIG_DIR",
      "RAVEN_DATA_DIR",
      "RAVEN_TOKEN_PATH",
      "RAVEN_DB_PATH",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "APPDATA",
      "LOCALAPPDATA",
    ]) {
      delete process.env[k];
    }
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    setPlatform(originalPlatform);
  });

  test("resolves platform, permissions, absolute default paths, and RAVEN_* env overrides", () => {
    expect(["darwin", "linux", "win32", "other"]).toContain(getPlatform());
    expect([DIR_MODE, FILE_MODE]).toEqual([0o700, 0o600]);
    expect(path.isAbsolute(getConfigDir())).toBe(true);
    expect(path.isAbsolute(getDataDir())).toBe(true);
    expect(getConfigDir()).toContain(os.homedir());
    expect(getDefaultTokenPath()).toMatch(/github_token$/);
    expect(getDefaultDbPath()).toMatch(/raven\.db$/);

    process.env.RAVEN_CONFIG_DIR = "/custom/config";
    process.env.RAVEN_DATA_DIR = "/custom/data";
    process.env.RAVEN_TOKEN_PATH = "/custom/token";
    process.env.RAVEN_DB_PATH = "/custom/db";
    expect([getConfigDir(), getDataDir(), getDefaultTokenPath(), getDefaultDbPath()]).toEqual([
      "/custom/config",
      "/custom/data",
      "/custom/token",
      "/custom/db",
    ]);
  });

  test("resolves darwin, linux (XDG), win32 (APPDATA), and fallback platforms", () => {
    const home = os.homedir();

    setPlatform("darwin");
    const mac = path.join(home, "Library", "Application Support", "raven");
    expect([getConfigDir(), getDataDir()]).toEqual([mac, mac]);

    setPlatform("linux");
    expect([getConfigDir(), getDataDir()]).toEqual([
      path.join(home, ".config", "raven"),
      path.join(home, ".local", "share", "raven"),
    ]);
    process.env.XDG_CONFIG_HOME = "/xdg/cfg";
    process.env.XDG_DATA_HOME = "/xdg/data";
    expect([getConfigDir(), getDataDir()]).toEqual(["/xdg/cfg/raven", "/xdg/data/raven"]);

    setPlatform("win32");
    expect([getConfigDir(), getDataDir()]).toEqual([
      path.join(home, "AppData", "Roaming", "raven"),
      path.join(home, "AppData", "Local", "raven"),
    ]);
    process.env.APPDATA = "/mock/appdata";
    process.env.LOCALAPPDATA = "/mock/local";
    expect([getConfigDir(), getDataDir()]).toEqual([
      path.join("/mock/appdata", "raven"),
      path.join("/mock/local", "raven"),
    ]);

    setPlatform("freebsd");
    expect(getPlatform()).toBe("other");
    expect([getConfigDir(), getDataDir()]).toEqual([
      path.join(home, ".config", "raven"),
      path.join(home, ".local", "share", "raven"),
    ]);
  });
});
