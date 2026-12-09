import type { SSEMessage } from "hono/streaming";
import type { Strategy } from "../core/strategy";
import { normalizeUsage, type UsageProtocol } from "../core/usage";
import { isRecord, type NativeJsonPayload } from "../protocols/native-json";
import type { CopilotNativeJsonResult } from "../upstream/types";

export interface NativeJsonStrategyDeps {
  name: "copilot-systemone" | "copilot-decisions" | "copilot-images";
  send(payload: NativeJsonPayload, signal?: AbortSignal): Promise<CopilotNativeJsonResult>;
  usageProtocol: UsageProtocol;
  imageEdits?: boolean;
}

export function makeNativeJsonStrategy(
  deps: NativeJsonStrategyDeps,
): Strategy<
  NativeJsonPayload,
  NativeJsonPayload,
  CopilotNativeJsonResult,
  Response,
  never,
  SSEMessage,
  null
> {
  return {
    name: deps.name,
    prepare: (req) => req,
    dispatch: async (req, ctx) => ({ kind: "json", body: await deps.send(req, ctx.signal) }),
    adaptJson: (resp) =>
      new Response(resp.text || null, {
        status: resp.status,
        headers: { "content-type": resp.contentType },
      }),
    jsonOutcome: (resp) => (resp.failed ? "error" : "success"),
    initStreamState: () => null,
    adaptChunk: () => [],
    adaptStreamError: () => [],
    describeEndLog: (result) => {
      if (result.kind !== "json") return { model: result.req.model };
      const data = isRecord(result.resp.data) ? result.resp.data : {};
      const usage = normalizeUsage(deps.usageProtocol, data.usage);
      const error =
        result.resp.failed && deps.imageEdits
          ? "Upstream returned an image edit error"
          : result.resp.status >= 300
            ? result.resp.text.slice(0, 512)
            : result.resp.failed
              ? deps.usageProtocol === "systemone"
                ? "Upstream returned a decision error or refusal"
                : "Upstream returned a decision or image error or refusal"
              : undefined;
      return {
        model: result.req.model,
        resolvedModel: typeof data.model === "string" ? data.model : null,
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        cacheReadTokens: usage.cache_read_tokens,
        cacheWriteTokens: usage.cache_write_tokens,
        ...(error ? { error } : {}),
      };
    },
  };
}
