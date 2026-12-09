import type { Database } from "bun:sqlite";
import type { ApiKeyCreated, ApiKeyPublic } from "../core/api-types.ts";
import { RoutingError } from "../core/routing-types.ts";
import { initRouting } from "./routing-migration.ts";
import { createKeySchema, parseInput, updateKeySchema } from "./routing-validation.ts";

export type { ApiKeyCreated, ApiKeyPublic };

export interface ApiKeyRecord extends ApiKeyPublic {
  key_hash: string;
}

export const initApiKeys = (db: Database): void => initRouting(db);

const hashKey = (rawKey: string): string =>
  new Bun.CryptoHasher("sha256").update(rawKey).digest("hex");
const toPublic = ({ key_hash: _, ...pub }: ApiKeyRecord): ApiKeyPublic => pub;

function validateRuleReference(db: Database, ruleId: string): void {
  if (!db.query("SELECT 1 FROM routing_rules WHERE id = ?").get(ruleId)) {
    throw new RoutingError("Routing rule does not exist");
  }
}

export function createApiKey(db: Database, name: string, ruleId: string): ApiKeyCreated {
  const input = parseInput(createKeySchema, { name, rule_id: ruleId });
  return db
    .transaction(() => {
      validateRuleReference(db, input.rule_id);
      const id = crypto.randomUUID();
      const key = `rk-${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`;
      const prefix = key.slice(0, 12);
      const now = Date.now();
      db.query(
        "INSERT INTO api_keys (id, name, key_hash, key_prefix, rule_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(id, input.name, hashKey(key), prefix, input.rule_id, now);
      return {
        id,
        name: input.name,
        key,
        key_prefix: prefix,
        rule_id: input.rule_id,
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

export function updateApiKeyRule(db: Database, id: string, ruleId: string): ApiKeyPublic | null {
  const input = parseInput(updateKeySchema, { rule_id: ruleId });
  return db
    .transaction(() => {
      const row = db.query("SELECT * FROM api_keys WHERE id = ?").get(id) as ApiKeyRecord | null;
      if (!row) return null;
      validateRuleReference(db, input.rule_id);
      db.query("UPDATE api_keys SET rule_id = ? WHERE id = ?").run(input.rule_id, id);
      return toPublic({ ...row, rule_id: input.rule_id });
    })
    .immediate();
}

export const revokeApiKey = (db: Database, id: string): boolean =>
  db
    .query("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .run(Date.now(), id).changes > 0;

export const deleteApiKey = (db: Database, id: string): boolean =>
  db.query("DELETE FROM api_keys WHERE id = ?").run(id).changes > 0;
