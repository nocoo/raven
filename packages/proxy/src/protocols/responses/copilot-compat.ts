import type { ResponsesPayload } from "../../upstream/copilot-responses";
import { isRecord, parseJsonObject } from "../shared";

const TERMINAL_RESPONSE_EVENTS = new Set([
  "response.completed",
  "response.done",
  "response.incomplete",
  "response.failed",
]);

export interface ParsedUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export function isTerminalResponseEvent(event: string | null | undefined): boolean {
  return typeof event === "string" && TERMINAL_RESPONSE_EVENTS.has(event);
}

export function nonCachedInputTokens(inputTokens: number, cachedInputTokens: number): number {
  return Math.max(0, inputTokens - cachedInputTokens);
}

export function extractResolvedModel(data: string): string | null {
  const parsed = parseJsonObject(data);
  const model = isRecord(parsed?.response) ? parsed.response.model : undefined;
  return typeof model === "string" ? model : null;
}

export function extractUsage(data: string): ParsedUsage | null {
  const parsed = parseJsonObject(data);
  const usage =
    isRecord(parsed?.response) && isRecord(parsed.response.usage) ? parsed.response.usage : null;
  if (!usage) return null;
  const details = isRecord(usage.input_tokens_details) ? usage.input_tokens_details : null;
  return {
    inputTokens: typeof usage.input_tokens === "number" ? usage.input_tokens : 0,
    outputTokens: typeof usage.output_tokens === "number" ? usage.output_tokens : 0,
    cachedInputTokens: typeof details?.cached_tokens === "number" ? details.cached_tokens : 0,
  };
}

export function extractNonStreamingMeta(
  response: unknown,
  fallbackModel: string,
): { resolvedModel: string; inputTokens: number; outputTokens: number; cachedInputTokens: number } {
  const resp = isRecord(response) ? response : {};
  const usage = isRecord(resp.usage) ? resp.usage : null;
  const details = usage && isRecord(usage.input_tokens_details) ? usage.input_tokens_details : null;
  return {
    resolvedModel: typeof resp.model === "string" ? resp.model : fallbackModel,
    inputTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : 0,
    outputTokens: typeof usage?.output_tokens === "number" ? usage.output_tokens : 0,
    cachedInputTokens: typeof details?.cached_tokens === "number" ? details.cached_tokens : 0,
  };
}

// --- GPT-5 reasoning sampling sanitizer ---
const GPT5_FAMILY = /^gpt-5(?:$|[.-])/;

export function sanitizeCopilotResponsesSampling(payload: ResponsesPayload): ResponsesPayload {
  if (!isRecord(payload) || typeof payload.model !== "string") return payload;
  const id = payload.model.split("/").pop() ?? payload.model;
  if (!GPT5_FAMILY.test(id)) return payload;
  const effort = isRecord(payload.reasoning) ? payload.reasoning.effort : undefined;
  const dropTemperature =
    payload.temperature !== undefined && effort !== "none" && payload.temperature !== 1;
  const dropTopP = payload.top_p !== undefined && effort !== "none";
  if (!dropTemperature && !dropTopP) return payload;
  const next = { ...payload };
  if (dropTemperature) delete next.temperature;
  if (dropTopP) delete next.top_p;
  return next;
}

// --- Copilot opaque item ID normalizer ---
function withItemId(item: unknown, id: string | undefined): unknown {
  if (!isRecord(item) || id === undefined || typeof item.id !== "string" || item.id === id)
    return item;
  return { ...item, id };
}

export function normalizeCopilotItemIds(
  value: unknown,
  event: string | undefined,
  ids: Map<number, string>,
): unknown {
  if (!isRecord(value)) return value;
  if (isTerminalResponseEvent(event)) {
    const response = value.response;
    if (!isRecord(response) || !Array.isArray(response.output)) return value;
    let changed = false;
    const output = response.output.map((item: unknown, index: number) => {
      const next = withItemId(item, ids.get(index));
      changed ||= next !== item;
      return next;
    });
    return changed ? { ...value, response: { ...response, output } } : value;
  }
  const index = value.output_index;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return value;
  if (event === "response.output_item.added" && isRecord(value.item)) {
    const id = value.item.id;
    if (typeof id === "string" && id.length > 0 && !ids.has(index)) ids.set(index, id);
  }
  const id = ids.get(index);
  if (id === undefined) return value;
  if (event === "response.output_item.added" || event === "response.output_item.done") {
    const item = withItemId(value.item, id);
    return item !== value.item ? { ...value, item } : value;
  }
  if (event?.startsWith("response.") && typeof value.item_id === "string" && value.item_id !== id)
    return { ...value, item_id: id };
  return value;
}

// --- Opt-in Copilot plaintext agent task compatibility ---
const AGENT_TASK_TOOLS = new Set(["spawn_agent", "send_message", "followup_task"]);
const WIRE_NAMESPACE = "raven_agent_compat";

interface AgentToolAlias {
  name: string;
  flattened: boolean;
  encryptedParameters?: readonly string[];
}

export type AgentToolAliases = ReadonlyMap<string, AgentToolAlias>;
export type AgentArgumentState = Map<string, unknown>;

function mapArray(value: unknown, transform: (item: unknown, index: number) => unknown): unknown {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const next = value.map((item, index) => {
    const mapped = transform(item, index);
    changed ||= mapped !== item;
    return mapped;
  });
  return changed ? next : value;
}

function plaintextParameters(tool: Record<string, unknown>): Record<string, unknown> | undefined {
  if (tool.type !== "function" || typeof tool.name !== "string" || !AGENT_TASK_TOOLS.has(tool.name))
    return;
  const params = tool.parameters;
  if (!isRecord(params) || !isRecord(params.properties)) return;
  const message = params.properties.message;
  if (!isRecord(message) || message.encrypted !== true) return;
  return {
    ...params,
    properties: { ...params.properties, message: { ...message, encrypted: false } },
  };
}

function findAlias(
  value: Record<string, unknown>,
  aliases: AgentToolAliases,
  namespace: string,
): AgentToolAlias | undefined {
  if (typeof value.name !== "string") return;
  if (value.namespace === namespace) return aliases.get(value.name);
  if (value.namespace == null) {
    for (const alias of aliases.values())
      if (value.name === `${namespace}${alias.name}`) return alias;
  }
  return;
}

export function preparePlaintextAgentTasks<
  T extends { input: unknown; tools?: unknown; tool_choice?: unknown },
>(request: T): { request: T; toolNames: AgentToolAliases } {
  const toolNames = new Map<string, AgentToolAlias>();
  const declarations = [
    ...(Array.isArray(request.tools)
      ? request.tools.map((tool) => ({ tool, flattened: true }))
      : []),
    ...(Array.isArray(request.input)
      ? request.input.flatMap((item) =>
          isRecord(item) && item.type === "additional_tools" && Array.isArray(item.tools)
            ? item.tools.map((tool) => ({ tool, flattened: false }))
            : [],
        )
      : []),
  ];
  const candidates = declarations.filter(
    ({ tool }) => isRecord(tool) && tool.type === "namespace" && tool.name === "collaboration",
  );
  const candidate = candidates[0];
  if (
    candidates.length !== 1 ||
    !candidate ||
    !isRecord(candidate.tool) ||
    !Array.isArray(candidate.tool.tools)
  )
    return { request, toolNames };
  const source = candidate.tool;
  const children = candidate.tool.tools;
  if (
    !children.some((c) => isRecord(c) && plaintextParameters(c)) ||
    children.some((c) => !isRecord(c) || c.type !== "function" || typeof c.name !== "string")
  )
    return { request, toolNames };
  const names = children.map((c) => (c as Record<string, unknown>).name as string);
  if (new Set(names).size !== names.length) return { request, toolNames };
  const occupied = new Set<string>();
  for (const { tool } of declarations) {
    if (tool === source || !isRecord(tool)) continue;
    if (tool.type === "namespace") {
      if (tool.name === WIRE_NAMESPACE) return { request, toolNames };
      if (typeof tool.name === "string" && Array.isArray(tool.tools)) {
        for (const child of tool.tools)
          if (isRecord(child) && typeof child.name === "string")
            occupied.add(`${tool.name}${child.name}`);
      }
    } else if (typeof tool.name === "string") occupied.add(tool.name);
  }
  if (names.some((n) => occupied.has(`${WIRE_NAMESPACE}${n}`) || occupied.has(`collaboration${n}`)))
    return { request, toolNames };
  const tools = children.map((child: Record<string, unknown>) => {
    const parameters = plaintextParameters(child);
    const encryptedParameters =
      parameters && isRecord(parameters.properties)
        ? Object.entries(parameters.properties)
            .filter(([, schema]) => isRecord(schema) && schema.encrypted === true)
            .map(([name]) => name)
        : undefined;
    toolNames.set(child.name as string, {
      name: child.name as string,
      flattened: candidate.flattened,
      ...(encryptedParameters ? { encryptedParameters } : {}),
    });
    return parameters ? { ...child, parameters } : child;
  });
  const mapTool = (tool: unknown): unknown =>
    tool === source ? { ...source, name: WIRE_NAMESPACE, tools } : tool;
  const preparedTools = mapArray(request.tools, mapTool);
  const input = mapArray(request.input, (item) => {
    if (!isRecord(item)) return item;
    if (item.type === "additional_tools") {
      const mapped = mapArray(item.tools, mapTool);
      return mapped === item.tools ? item : { ...item, tools: mapped };
    }
    if (item.type !== "function_call") return item;
    const alias = findAlias(item, toolNames, "collaboration");
    return alias ? { ...item, namespace: WIRE_NAMESPACE, name: alias.name } : item;
  });
  const mapChoice = (value: unknown): unknown => {
    if (!isRecord(value)) return value;
    if (value.type === "allowed_tools") {
      const mapped = mapArray(value.tools, mapChoice);
      return mapped === value.tools ? value : { ...value, tools: mapped };
    }
    if (value.type !== "function") return value;
    const alias = findAlias(value, toolNames, "collaboration");
    if (!alias) return value;
    if (!alias.flattened) return { ...value, namespace: WIRE_NAMESPACE, name: alias.name };
    const { namespace: _ns, ...rest } = value;
    return { ...rest, name: `${WIRE_NAMESPACE}${alias.name}` };
  };
  const tool_choice = mapChoice(request.tool_choice);
  return {
    request: {
      ...request,
      ...(preparedTools !== request.tools ? { tools: preparedTools } : {}),
      ...(input !== request.input ? { input } : {}),
      ...(tool_choice !== request.tool_choice ? { tool_choice } : {}),
    },
    toolNames,
  };
}

function inferEncoding(
  argumentsText: unknown,
  remaining: readonly string[],
): readonly string[] | undefined {
  const args = typeof argumentsText === "string" ? parseJsonObject(argumentsText) : null;
  if (!args) return;
  const opaque =
    typeof args.message === "string" &&
    args.message.length > 80 &&
    /^(?:gAAAA|UlQC)[A-Za-z0-9_+/=-]+$/.test(args.message);
  return opaque ? [...remaining, "message"] : remaining;
}

export function markPlaintextAgentArguments(
  value: unknown,
  aliases: AgentToolAliases,
  state: AgentArgumentState = new Map(),
  event?: string,
): unknown {
  if (aliases.size === 0) return value;
  const complete =
    event === undefined || event === "response.output_item.done" || isTerminalResponseEvent(event);
  const visit = (node: unknown, outputIndex?: number): unknown => {
    if (Array.isArray(node)) return mapArray(node, (item, index) => visit(item, index));
    if (!isRecord(node)) return node;
    if (node.type === "function_call") {
      const wireAlias = findAlias(node, aliases, WIRE_NAMESPACE);
      const alias = wireAlias ?? findAlias(node, aliases, "collaboration");
      if (!alias) return node;
      const restored = wireAlias ? { ...node, namespace: "collaboration", name: alias.name } : node;
      if (!alias.encryptedParameters) return restored;
      const keys = [
        ...(typeof node.call_id === "string" ? [`call:${node.call_id}`] : []),
        ...(typeof node.id === "string" ? [`item:${node.id}`] : []),
        ...(outputIndex !== undefined ? [`index:${outputIndex}`] : []),
      ];
      const explicit = restored.encrypted_function_args;
      const rememberedKey = keys.find((k) => state.has(k));
      const metadata =
        explicit ?? (rememberedKey !== undefined ? state.get(rememberedKey) : undefined);
      if (metadata != null) for (const key of keys) state.set(key, metadata);
      const completeItem = complete && (restored.status == null || restored.status === "completed");
      const encoding =
        metadata ??
        (completeItem ? inferEncoding(restored.arguments, alias.encryptedParameters) : undefined);
      return encoding !== undefined && explicit == null
        ? { ...restored, encrypted_function_args: encoding }
        : restored;
    }
    let result = node;
    for (const key of ["item", "response", "output"] as const) {
      if (!(key in node)) continue;
      const index = typeof node.output_index === "number" ? node.output_index : outputIndex;
      const mapped = visit(node[key], index);
      if (mapped !== node[key]) result = { ...result, [key]: mapped };
    }
    return result;
  };
  return visit(value);
}
