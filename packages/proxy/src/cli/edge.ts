import { type EdgeConfig, isLoopbackHost } from "../db/edge";
import type {
  EdgeAggregatedModel,
  EdgeOriginPublicStatus,
  EdgeSessionEntry,
  EdgeStatusSnapshot,
} from "../edge/types";
import type { EdgeGroupRecord } from "../db/edge";

export interface EdgeCliDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  readStdin?: () => Promise<string>;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

const USAGE = `Usage: bun run edge -- <command> [options]

Commands:
  status [--json]
  config get [--json]
  config set [--strategy auto|order|balanced] [--compression auto|cas-zstd|zstd|off]
             [--session-ttl <sec>] [--connect-timeout <ms>] [--request-deadline <ms>]
             [--stream-idle-timeout <ms>] [--cooldown <sec>] [--rate-limit-cooldown <sec>]
  order <originId...> [--json]
  origin ls [--json]
  origin add <id> --name <name> --url <url> [--alt-url <u1,u2,...>] [--key-stdin | --key <key>] [--disabled]
  origin edit <id> [--name <name>] [--url <url>] [--alt-url <u1,u2,...>] [--key-stdin | --key <key>] [--enable|--disable]
  origin rm <id>
  origin enable <id> | disable <id> | probe <id> | reset <id> | reconnect-local
  models [refresh] [--json]
  group ls [--json]
  group add <id> --name <name> --models <m1,m2,...> [--disabled]
  group edit <id> [--name <name>] [--models <m1,m2,...>] [--enable|--disable]
  group rm <id>
  sessions [clear] [--json]

Environment:
  RAVEN_PROXY_URL      Loopback Raven proxy URL (default: http://127.0.0.1:7024)
  RAVEN_INTERNAL_KEY   Internal management key (required)`;

export function validateLoopbackBaseUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`Invalid RAVEN_PROXY_URL "${raw}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`RAVEN_PROXY_URL must use http:// or https://`);
  }
  if (!isLoopbackHost(parsed.hostname)) {
    throw new Error(`RAVEN_PROXY_URL must target a loopback host (got "${parsed.hostname}")`);
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function parseFlags(tokens: readonly string[]): {
  positionals: string[];
  flags: Map<string, string | boolean>;
} {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  const boolFlags = new Set(["json", "key-stdin", "enable", "disable", "disabled", "help", "h"]);

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    if (tok.startsWith("--")) {
      const body = tok.slice(2);
      const eq = body.indexOf("=");
      if (eq > 0) {
        flags.set(body.slice(0, eq), body.slice(eq + 1));
      } else if (boolFlags.has(body)) {
        flags.set(body, true);
      } else {
        const next = tokens[i + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new Error(`Missing value for flag "--${body}"`);
        }
        flags.set(body, next);
        i++;
      }
    } else if (tok === "-h") {
      flags.set("help", true);
    } else {
      positionals.push(tok);
    }
  }
  return { positionals, flags };
}

function flagString(flags: Map<string, string | boolean>, name: string): string | undefined {
  const val = flags.get(name);
  return typeof val === "string" ? val : undefined;
}

function flagInt(flags: Map<string, string | boolean>, name: string): number | undefined {
  const raw = flagString(flags, name);
  if (raw === undefined) return undefined;
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || String(num) !== raw.trim()) {
    throw new Error(`Invalid integer for --${name}: "${raw}"`);
  }
  return num;
}

function parseAltUrlsFlag(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
}

function formatOriginLine(o: EdgeOriginPublicStatus): string {
  const version = o.server_version ?? "legacy";
  const codec = o.legacy_no_compression ? "legacy (no compression)" : o.negotiated_codec;
  const ttft = o.ewma_ttft_ms !== null ? `${o.ewma_ttft_ms}ms` : "-";
  const err = o.last_error ? ` | err: ${o.last_error}` : "";
  const mainLine = `  ${o.id.padEnd(12)} ${o.state.padEnd(9)} ${o.transport.padEnd(10)} ver=${version.padEnd(7)} codec=${codec.padEnd(23)} models=${String(o.model_count).padEnd(3)} inflight=${o.inflight} ttft=${ttft}${err}`;
  if (o.routes && o.routes.length > 1) {
    const routeSummary = o.routes
      .map((r) => {
        const marker = r.active ? "*" : "";
        const rtt = r.ewma_rtt_ms !== null ? `${r.ewma_rtt_ms}ms` : "-";
        const st = r.state !== "ready" ? `, ${r.state}` : "";
        return `${marker}${r.url} (${rtt}${st})`;
      })
      .join(" | ");
    return `${mainLine}\n    routes: ${routeSummary}`;
  }
  return mainLine;
}

function formatStatus(s: EdgeStatusSnapshot): string {
  const lines = [
    `Raven Edge ${s.edge_version} | mode=${s.runtime_mode} | enabled=${s.enabled} | ready=${s.ready}`,
    `Strategy: ${s.config.strategy} | Compression: ${s.config.compression} | Order: [${s.config.origin_order.join(", ")}]`,
    `Sessions: ${s.active_sessions} | Saved: ${s.compression_stats.saved_pct}% (${s.compression_stats.wire_bytes}/${s.compression_stats.plain_bytes} B) | CAS Hit: ${s.compression_stats.cas_hit_rate}%`,
    "Origins:",
    ...(s.origins.length > 0 ? s.origins.map(formatOriginLine) : ["  (none)"]),
  ];
  return lines.join("\n");
}

async function defaultReadStdin(): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of Bun.stdin.stream()) {
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks)).trim();
}

export async function runEdgeCli(argv: readonly string[], deps: EdgeCliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  const readStdin = deps.readStdin ?? defaultReadStdin;
  const stdout = deps.stdout ?? ((line) => console.log(line));
  const stderr = deps.stderr ?? ((line) => console.error(line));

  try {
    const { positionals, flags } = parseFlags(argv);
    const cmd = positionals[0];
    if (!cmd || cmd === "help" || flags.get("help") === true) {
      stdout(USAGE);
      return 0;
    }

    const asJson = flags.get("json") === true;
    const baseUrl = validateLoopbackBaseUrl(
      flagString(flags, "url-proxy") ?? env.RAVEN_PROXY_URL ?? "http://127.0.0.1:7024",
    );
    const internalKey = env.RAVEN_INTERNAL_KEY?.trim() ?? "";
    if (!internalKey) {
      throw new Error("RAVEN_INTERNAL_KEY environment variable is required");
    }

    const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const res = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${internalKey}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        redirect: "error",
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        const errMsg =
          parsed &&
          typeof parsed === "object" &&
          "error" in parsed &&
          parsed.error &&
          typeof (parsed.error as { message?: unknown }).message === "string"
            ? (parsed.error as { message: string }).message
            : text || `HTTP ${res.status}`;
        throw new Error(`HTTP ${res.status}: ${errMsg}`);
      }
      return parsed as T;
    };

    const emit = (data: unknown, text: string) => {
      stdout(asJson ? JSON.stringify(data, null, 2) : text);
    };

    if (cmd === "status") {
      const status = await request<EdgeStatusSnapshot>("GET", "/api/edge/status");
      emit(status, formatStatus(status));
      return 0;
    }

    if (cmd === "config") {
      const sub = positionals[1] ?? "get";
      if (sub === "get") {
        const cfg = await request<EdgeConfig>("GET", "/api/edge/config");
        emit(cfg, JSON.stringify(cfg, null, 2));
        return 0;
      }
      if (sub === "set") {
        const patch: Record<string, unknown> = {};
        const strategy = flagString(flags, "strategy");
        if (strategy !== undefined) patch.strategy = strategy;
        const compression = flagString(flags, "compression");
        if (compression !== undefined) patch.compression = compression;
        const ttl = flagInt(flags, "session-ttl");
        if (ttl !== undefined) patch.session_ttl_sec = ttl;
        const conn = flagInt(flags, "connect-timeout");
        if (conn !== undefined) patch.connect_timeout_ms = conn;
        const deadline = flagInt(flags, "request-deadline");
        if (deadline !== undefined) patch.request_deadline_ms = deadline;
        const idle = flagInt(flags, "stream-idle-timeout");
        if (idle !== undefined) patch.stream_idle_timeout_ms = idle;
        const cooldown = flagInt(flags, "cooldown");
        if (cooldown !== undefined) patch.cooldown_sec = cooldown;
        const rlCooldown = flagInt(flags, "rate-limit-cooldown");
        if (rlCooldown !== undefined) patch.rate_limit_cooldown_sec = rlCooldown;
        if (Object.keys(patch).length === 0) {
          throw new Error("Provide at least one config flag to update");
        }
        const cfg = await request<EdgeConfig>("PUT", "/api/edge/config", patch);
        emit(cfg, `Updated Edge config: strategy=${cfg.strategy}, compression=${cfg.compression}`);
        return 0;
      }
      throw new Error(`Unknown config subcommand "${sub}"`);
    }

    if (cmd === "order") {
      const ids = positionals.slice(1);
      if (ids.length === 0) throw new Error("Usage: edge order <originId...>");
      const cfg = await request<EdgeConfig>("PUT", "/api/edge/config", { origin_order: ids });
      emit(cfg, `Updated origin_order: [${cfg.origin_order.join(", ")}]`);
      return 0;
    }

    if (cmd === "origin") {
      const sub = positionals[1];
      if (sub === "ls" || !sub) {
        const res = await request<{ origins: EdgeOriginPublicStatus[] }>(
          "GET",
          "/api/edge/origins",
        );
        emit(
          res,
          res.origins.length > 0
            ? res.origins.map(formatOriginLine).join("\n")
            : "No Edge origins.",
        );
        return 0;
      }
      if (sub === "reconnect-local") {
        const res = await request<EdgeOriginPublicStatus>(
          "POST",
          "/api/edge/origins/local/reconnect",
        );
        emit(res, `Local origin reconnect: state=${res.state}`);
        return 0;
      }
      const id = positionals[2];
      if (!id) throw new Error(`Missing origin ID for "origin ${sub}"`);

      if (sub === "add") {
        const name = flagString(flags, "name") ?? id;
        const url = flagString(flags, "url");
        if (!url) throw new Error("--url is required for origin add");
        const altUrlRaw = flagString(flags, "alt-url");
        const altUrls = altUrlRaw !== undefined ? parseAltUrlsFlag(altUrlRaw) : undefined;
        let apiKey = flagString(flags, "key");
        if (flags.get("key-stdin") === true) {
          apiKey = (await readStdin()).trim();
        }
        if (!apiKey) throw new Error("Provide API key via --key-stdin or --key");
        const created = await request<EdgeOriginPublicStatus>("POST", "/api/edge/origins", {
          id,
          name,
          url,
          ...(altUrls !== undefined ? { alt_urls: altUrls } : {}),
          api_key: apiKey,
          enabled: flags.get("disabled") !== true,
        });
        emit(created, `Added origin "${created.id}" (${created.url}) key=${created.key_prefix}`);
        return 0;
      }
      if (sub === "edit") {
        const patch: Record<string, unknown> = {};
        const name = flagString(flags, "name");
        if (name !== undefined) patch.name = name;
        const url = flagString(flags, "url");
        if (url !== undefined) patch.url = url;
        const altUrlRaw = flagString(flags, "alt-url");
        if (altUrlRaw !== undefined) patch.alt_urls = parseAltUrlsFlag(altUrlRaw);
        if (flags.get("key-stdin") === true) {
          patch.api_key = (await readStdin()).trim();
        } else {
          const key = flagString(flags, "key");
          if (key !== undefined) patch.api_key = key;
        }
        if (flags.get("enable") === true) patch.enabled = true;
        if (flags.get("disable") === true) patch.enabled = false;
        const updated = await request<EdgeOriginPublicStatus>(
          "PUT",
          `/api/edge/origins/${encodeURIComponent(id)}`,
          patch,
        );
        emit(updated, `Updated origin "${updated.id}" state=${updated.state}`);
        return 0;
      }
      if (sub === "enable" || sub === "disable") {
        const updated = await request<EdgeOriginPublicStatus>(
          "PUT",
          `/api/edge/origins/${encodeURIComponent(id)}`,
          { enabled: sub === "enable" },
        );
        emit(updated, `Origin "${updated.id}" enabled=${updated.enabled} state=${updated.state}`);
        return 0;
      }
      if (sub === "rm") {
        const res = await request<{ deleted: boolean; id: string }>(
          "DELETE",
          `/api/edge/origins/${encodeURIComponent(id)}`,
        );
        emit(res, `Deleted origin "${id}"`);
        return 0;
      }
      if (sub === "probe") {
        const res = await request<EdgeOriginPublicStatus>(
          "POST",
          `/api/edge/origins/${encodeURIComponent(id)}/probe`,
        );
        emit(res, formatOriginLine(res).trim());
        return 0;
      }
      if (sub === "reset") {
        const res = await request<EdgeOriginPublicStatus>(
          "POST",
          `/api/edge/origins/${encodeURIComponent(id)}/reset`,
        );
        emit(res, `Reset origin "${res.id}" state=${res.state}`);
        return 0;
      }
      throw new Error(`Unknown origin subcommand "${sub}"`);
    }

    if (cmd === "models") {
      const sub = positionals[1];
      const res =
        sub === "refresh"
          ? await request<{ models: EdgeAggregatedModel[] }>("POST", "/api/edge/models/refresh")
          : await request<{ models: EdgeAggregatedModel[] }>("GET", "/api/edge/models");
      emit(
        res,
        res.models.length > 0
          ? res.models
              .map(
                (m) =>
                  `  ${m.id.padEnd(36)} origins=[${m.origins.join(",")}]${m.is_group ? " (group)" : ""}`,
              )
              .join("\n")
          : "No models available.",
      );
      return 0;
    }

    if (cmd === "group") {
      const sub = positionals[1];
      if (sub === "ls" || !sub) {
        const res = await request<{ groups: EdgeGroupRecord[] }>("GET", "/api/edge/groups");
        emit(
          res,
          res.groups.length > 0
            ? res.groups
                .map(
                  (g) =>
                    `  group/${g.id.padEnd(20)} enabled=${String(g.enabled).padEnd(5)} models=[${g.models.join(", ")}]`,
                )
                .join("\n")
            : "No Edge groups.",
        );
        return 0;
      }
      const id = positionals[2];
      if (!id) throw new Error(`Missing group ID for "group ${sub}"`);
      if (sub === "add") {
        const name = flagString(flags, "name") ?? id;
        const modelsRaw = flagString(flags, "models");
        if (!modelsRaw) throw new Error("--models <m1,m2,...> is required for group add");
        const models = modelsRaw
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean);
        const created = await request<EdgeGroupRecord>("POST", "/api/edge/groups", {
          id,
          name,
          models,
          enabled: flags.get("disabled") !== true,
        });
        emit(created, `Added group/${created.id}: [${created.models.join(", ")}]`);
        return 0;
      }
      if (sub === "edit") {
        const patch: Record<string, unknown> = {};
        const name = flagString(flags, "name");
        if (name !== undefined) patch.name = name;
        const modelsRaw = flagString(flags, "models");
        if (modelsRaw !== undefined) {
          patch.models = modelsRaw
            .split(",")
            .map((m) => m.trim())
            .filter(Boolean);
        }
        if (flags.get("enable") === true) patch.enabled = true;
        if (flags.get("disable") === true) patch.enabled = false;
        const updated = await request<EdgeGroupRecord>(
          "PUT",
          `/api/edge/groups/${encodeURIComponent(id)}`,
          patch,
        );
        emit(updated, `Updated group/${updated.id}: enabled=${updated.enabled}`);
        return 0;
      }
      if (sub === "rm") {
        const res = await request<{ deleted: boolean; id: string }>(
          "DELETE",
          `/api/edge/groups/${encodeURIComponent(id)}`,
        );
        emit(res, `Deleted group/${id}`);
        return 0;
      }
      throw new Error(`Unknown group subcommand "${sub}"`);
    }

    if (cmd === "sessions") {
      const sub = positionals[1];
      if (sub === "clear") {
        const res = await request<{ cleared: number }>("DELETE", "/api/edge/sessions");
        emit(res, `Cleared ${res.cleared} sticky sessions`);
        return 0;
      }
      const res = await request<{ sessions: EdgeSessionEntry[] }>("GET", "/api/edge/sessions");
      emit(
        res,
        res.sessions.length > 0
          ? res.sessions
              .map(
                (s) =>
                  `  ${s.key_hash}  origin=${s.origin_id.padEnd(10)} model=${s.model.padEnd(24)} proto=${s.protocol}`,
              )
              .join("\n")
          : "No active sticky sessions.",
      );
      return 0;
    }

    throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runEdgeCli(process.argv.slice(2));
}
