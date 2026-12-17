import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { ApiKeyCreated, ApiKeyPublic } from "../core/api-types";
import { ApiError } from "../lib/error";
import { initSchema } from "./schema";

export type { ApiKeyCreated, ApiKeyPublic };

export interface ApiKeyRecord extends ApiKeyPublic {
  key_hash: string;
}

const createKeySchema = z.strictObject({
  name: z.string().trim().min(1).max(64),
});

export function parseKeyName(input: unknown): string {
  const result = createKeySchema.safeParse(input);
  if (!result.success) {
    throw new ApiError(
      result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  return result.data.name;
}

export const initApiKeys = (db: Database): void => initSchema(db);

const hashKey = (rawKey: string): string =>
  new Bun.CryptoHasher("sha256").update(rawKey).digest("hex");
const toPublic = ({ key_hash: _, ...pub }: ApiKeyRecord): ApiKeyPublic => pub;

export function createApiKey(db: Database, name: string): ApiKeyCreated {
  const validName = parseKeyName({ name });
  return db
    .transaction(() => {
      const id = crypto.randomUUID();
      const key = `rk-${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`;
      const prefix = key.slice(0, 12);
      const now = Date.now();
      db.query(
        "INSERT INTO api_keys (id, name, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(id, validName, hashKey(key), prefix, now);
      return {
        id,
        name: validName,
        key,
        key_prefix: prefix,
        created_at: now,
        last_used_at: null,
        revoked_at: null,
      };
    })
    .immediate();
}

export function validateApiKey(db: Database, rawKey: string): ApiKeyPublic | null {
  const row = db
    .query("SELECT * FROM api_keys WHERE key_hash = ?")
    .get(hashKey(rawKey)) as ApiKeyRecord | null;
  if (!row || row.revoked_at !== null) return null;
  db.query("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(Date.now(), row.id);
  return toPublic(row);
}

export function listApiKeys(db: Database): ApiKeyPublic[] {
  return (
    db.query("SELECT * FROM api_keys ORDER BY created_at DESC, id").all() as ApiKeyRecord[]
  ).map(toPublic);
}

export const revokeApiKey = (db: Database, id: string): boolean =>
  db
    .query("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .run(Date.now(), id).changes > 0;

export const deleteApiKey = (db: Database, id: string): boolean =>
  db.query("DELETE FROM api_keys WHERE id = ?").run(id).changes > 0;
