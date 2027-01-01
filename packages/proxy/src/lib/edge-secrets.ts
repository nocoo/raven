import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { ensureConfigDir, FILE_MODE } from "./paths";

interface SecretFilePayload {
  version: 1;
  secrets: Record<string, string>;
}

export function redactKeyPrefix(rawKey: string): string {
  const key = rawKey.trim();
  if (key.length >= 12) return `${key.slice(0, 7)}...${key.slice(-4)}`;
  if (key.length >= 5) return `${key.slice(0, 3)}...${key.slice(-2)}`;
  return "***";
}

function parsePayload(raw: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Corrupted edge_secrets.json: invalid JSON");
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    (parsed as { version?: unknown }).version !== 1 ||
    typeof (parsed as { secrets?: unknown }).secrets !== "object" ||
    (parsed as { secrets?: unknown }).secrets === null ||
    Array.isArray((parsed as { secrets?: unknown }).secrets)
  ) {
    throw new Error("Corrupted edge_secrets.json: unexpected structure");
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((parsed as SecretFilePayload).secrets)) {
    if (typeof v === "string" && v.length > 0) out[k] = v;
  }
  return out;
}

export class EdgeSecretStore {
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  getPath(): string {
    return this.filePath;
  }

  async load(): Promise<Record<string, string>> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      return parsePayload(raw);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw err;
    }
  }

  async get(originId: string): Promise<string | null> {
    const secrets = await this.load();
    return secrets[originId] ?? null;
  }

  async listIds(): Promise<string[]> {
    const secrets = await this.load();
    return Object.keys(secrets).sort();
  }

  async set(originId: string, apiKey: string): Promise<void> {
    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error("API key must not be empty");
    await this.enqueue(async () => {
      const secrets = await this.load();
      secrets[originId] = trimmed;
      await this.writeAtomic(secrets);
    });
  }

  async delete(originId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const secrets = await this.load();
      if (!(originId in secrets)) return false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(secrets)) {
        if (k !== originId) next[k] = v;
      }
      await this.writeAtomic(next);
      return true;
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task, task);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async writeAtomic(secrets: Record<string, string>): Promise<void> {
    const dir = path.dirname(this.filePath);
    await ensureConfigDir(dir);
    const tmpPath = path.join(
      dir,
      `.edge_secrets.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
    );
    const payload: SecretFilePayload = { version: 1, secrets };
    const body = `${JSON.stringify(payload, null, 2)}\n`;
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
    let handle: fs.FileHandle | null = null;
    try {
      handle = await fs.open(tmpPath, flags, FILE_MODE);
      await handle.writeFile(body, "utf8");
      await handle.chmod(FILE_MODE);
      await handle.close();
      handle = null;
      await fs.rename(tmpPath, this.filePath);
    } catch (err) {
      if (handle) await handle.close().catch(() => undefined);
      await fs.unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }
}
