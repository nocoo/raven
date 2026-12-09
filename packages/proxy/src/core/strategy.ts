import type { SSEMessage } from "hono/streaming";
import type { RequestContext } from "./context";

export type StrategyName =
  | "copilot-native"
  | "copilot-translated"
  | "copilot-openai-direct"
  | "copilot-responses"
  | "copilot-systemone"
  | "copilot-decisions"
  | "copilot-images"
  | "copilot-chat-via-responses"
  | "custom-openai"
  | "custom-anthropic"
  | "protocol-converted"
  | "gemini-chat";

export type DispatchResult<UpResp, ChunkIn> =
  | { kind: "json"; body: UpResp }
  | { kind: "stream"; chunks: AsyncIterable<ChunkIn> };

export type EndLogResult<UpReq, UpResp, StreamState> =
  | { kind: "json"; req: UpReq; resp: UpResp }
  | { kind: "stream"; req: UpReq; state: StreamState }
  | { kind: "error"; req: UpReq; err: unknown };

export interface Strategy<
  ClientReq,
  UpstreamReq,
  UpstreamResp,
  ClientResp,
  ChunkIn,
  EventOut extends SSEMessage,
  StreamState,
> {
  name: StrategyName;
  prepare(req: ClientReq, ctx: RequestContext): UpstreamReq;
  dispatch(up: UpstreamReq, ctx: RequestContext): Promise<DispatchResult<UpstreamResp, ChunkIn>>;
  adaptJson(resp: UpstreamResp, req: UpstreamReq, ctx: RequestContext): ClientResp;
  jsonOutcome?(resp: UpstreamResp): "success" | "error";
  adaptChunk(chunk: ChunkIn, state: StreamState, ctx: RequestContext): EventOut[];
  adaptStreamError(err: unknown, state: StreamState, ctx: RequestContext): EventOut[];
  describeEndLog(
    result: EndLogResult<UpstreamReq, UpstreamResp, StreamState>,
    ctx: RequestContext,
  ): Record<string, unknown>;
  initStreamState(req: UpstreamReq, ctx: RequestContext): StreamState;
  finalizeStream?(state: StreamState, ctx: RequestContext): EventOut[];
  streamOutcome?(state: StreamState): "success" | "error";
  isStreamTerminal?(chunk: ChunkIn, state: StreamState): boolean;
}
