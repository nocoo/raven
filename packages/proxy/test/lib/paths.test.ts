import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DIR_MODE,
  ensureConfigDir,
  ensureGitHubTokenFile,
  FILE_MODE,
  getDefaultEdgeSecretsPath,
} from "../../src/lib/paths";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "raven-paths-test-"));
const tmpConfigDir = path.join(tmpDir, "config");

const savedConfigDir = process.env.RAVEN_CONFIG_DIR;
const savedEdgeSecrets = process.env.RAVEN_EDGE_SECRETS_PATH;
process.env.RAVEN_CONFIG_DIR = tmpConfigDir;
delete process.env.RAVEN_EDGE_SECRETS_PATH;

afterAll(async () => {
  if (savedConfigDir !== undefined) {
    process.env.RAVEN_CONFIG_DIR = savedConfigDir;
  } else {
    delete process.env.RAVEN_CONFIG_DIR;
  }
  if (savedEdgeSecrets !== undefined) {
    process.env.RAVEN_EDGE_SECRETS_PATH = savedEdgeSecrets;
  } else {
    delete process.env.RAVEN_EDGE_SECRETS_PATH;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("ensureConfigDir & ensureGitHubTokenFile", () => {
  const tmpTokenPath = path.join(tmpConfigDir, "github_token");

  test("ensureConfigDir creates 0o700 directory without creating github_token", async () => {
    await ensureConfigDir(tmpConfigDir);

    const stat = await fs.stat(tmpConfigDir);
    expect(stat.isDirectory()).toBe(true);
    expect(stat.mode & 0o777).toBe(DIR_MODE);
    await expect(fs.access(tmpTokenPath)).rejects.toThrow();
  });

  test("ensureGitHubTokenFile creates 0o600 token file and is idempotent", async () => {
    await ensureGitHubTokenFile(tmpTokenPath);

    const stat = await fs.stat(tmpTokenPath);
    expect(stat.isFile()).toBe(true);
    expect(stat.mode & 0o777).toBe(FILE_MODE);

    await fs.writeFile(tmpTokenPath, "existing-content");
    await ensureGitHubTokenFile(tmpTokenPath);
    expect(await fs.readFile(tmpTokenPath, "utf8")).toBe("existing-content");
  });

  test("getDefaultEdgeSecretsPath defaults inside config dir and honors RAVEN_EDGE_SECRETS_PATH", () => {
    expect(getDefaultEdgeSecretsPath()).toBe(path.join(tmpConfigDir, "edge_secrets.json"));
    process.env.RAVEN_EDGE_SECRETS_PATH = path.join(tmpDir, "custom_secrets.json");
    expect(getDefaultEdgeSecretsPath()).toBe(path.join(tmpDir, "custom_secrets.json"));
    delete process.env.RAVEN_EDGE_SECRETS_PATH;
  });
});
