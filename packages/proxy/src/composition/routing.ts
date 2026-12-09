import type { Context } from "hono";
import type { RequestContext } from "../core/context";
import { type QuotaStatus, RoutingError, type RoutingSelection } from "../core/routing-types";
import { selectRoutingTarget } from "../core/routing-selector";
import {
  createUsageCollector,
  type NormalizedUsage,
  normalizeUsage,
  type UsageProtocol,
} from "../core/usage";
import { listProviderRecords } from "../db/providers";
import { getQuotaStatus, recoverQuotaSettlements, settleQuota } from "../db/quota";
import { getRoutingRule } from "../db/routing-rules";
import { logEmitter } from "../util/logger";

export interface AttemptUsage {
  attempt_ordinal: number;
  usage: NormalizedUsage;
}

function requestsStream(init?: RequestInit): boolean {
  if (typeof init?.body !== "string") return false;
  try {
    return (JSON.parse(init.body) as { stream?: unknown }).stream === true;
  } catch {
    return false;
  }
}

export function observeModelFetch(
  protocol: UsageProtocol,
  settle: (attempt: AttemptUsage) => void,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  let ordinal = 0;
  const observed = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const attempt_ordinal = ordinal++;
    let settled = false;
    const finish = (usage: NormalizedUsage) => {
      if (settled) return;
      settled = true;
      settle({ attempt_ordinal, usage });
    };
    let response: Response;
    try {
      response = await fetchImpl(input, init);
    } catch (error) {
      finish(normalizeUsage(protocol, null));
      throw error;
    }
    if (!response.body) {
      finish(normalizeUsage(protocol, null));
      return response;
    }
    const ct = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    const json = ct === "application/json" || ct?.endsWith("+json") === true;
    const collector = createUsageCollector(
      protocol,
      ct === "text/event-stream" || (!json && response.ok && requestsStream(init)),
    );
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let cancelled = false;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        reader.releaseLock();
      }
    };
    const close = (complete: boolean) => {
      if (settled) return;
      collector.push(decoder.decode());
      finish(collector.finish(complete));
    };
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (cancelled) return;
            if (done) {
              close(true);
              release();
              controller.close();
            } else {
              collector.push(decoder.decode(value, { stream: true }));
              controller.enqueue(value);
            }
          } catch (error) {
            if (cancelled) return;
            close(false);
            release();
            controller.error(error);
          }
        },
        async cancel(reason) {
          cancelled = true;
          close(false);
          try {
            await reader.cancel(reason);
          } finally {
            release();
          }
        },
      }),
      { status: response.status, statusText: response.statusText, headers: response.headers },
    );
  };
  return Object.assign(observed, { preconnect: fetchImpl.preconnect }) as typeof globalThis.fetch;
}

export function resolveRouting(
  c: Context,
  ctx: RequestContext,
  requestedModel: string,
): RoutingSelection {
  const db = c.get("routingDb");
  const ruleId = c.get("ruleId");
  if (!db || !ruleId)
    throw new RoutingError(
      "The authenticated key has no routing rule",
      "routing_configuration_error",
      503,
    );
  const now = Date.now();
  const rule = getRoutingRule(db, ruleId);
  const upstreams = listProviderRecords(db);
  const snapshots = new (class extends Map<string, QuotaStatus> {
    override get(id: string): QuotaStatus {
      const cached = super.get(id);
      if (cached) return cached;
      recoverQuotaSettlements(db, id);
      const status = getQuotaStatus(db, id, now);
      this.set(id, status);
      return status;
    }
  })();
  const selection = selectRoutingTarget({
    rule,
    requested_model: requestedModel,
    now,
    upstreams,
    quota_status: snapshots,
  });
  ctx.routing = selection;
  ctx.admittedAt = now;
  ctx.quotaUsage = { weighted_tokens: 0, complete: true, healthy: true };
  return selection;
}

export function accountedFetch(
  c: Context,
  ctx: RequestContext,
  protocol: UsageProtocol,
): typeof fetch {
  const db = c.get("routingDb");
  const capture = ctx.routing?.quota;
  if (!capture) throw new Error("Missing routing quota capture on accounted request context");
  return observeModelFetch(protocol, ({ attempt_ordinal, usage }) => {
    const settlement = settleQuota(db, {
      request_id: ctx.requestId,
      attempt_ordinal,
      capture,
      usage,
    });
    if (settlement.error) {
      logEmitter.emitLog({
        ts: Date.now(),
        level: "error",
        type: "system",
        requestId: ctx.requestId,
        msg: "Quota settlement failed",
        data: {
          errorType: "quota_settlement_failed",
          error: settlement.error,
          upstreamId: capture.upstream_id,
          quotaWindowId: capture.window_id,
          attemptOrdinal: attempt_ordinal,
          weightedDebit: settlement.weighted_debit,
        },
      });
    }
    if (ctx.quotaUsage) {
      ctx.quotaUsage.weighted_tokens += settlement.duplicate ? 0 : settlement.weighted_debit;
      ctx.quotaUsage.complete &&= usage.complete;
      ctx.quotaUsage.healthy &&= settlement.committed;
    }
  });
}
