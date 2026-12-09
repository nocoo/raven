import { isRecord } from "../protocols/shared";
import type { ResponsesPayload } from "../upstream/types";

export type NamespaceToolMapping = Map<string, { namespace: string; name: string }>;

export const COPILOT_SUPPORTED_TOOL_TYPES: ReadonlySet<string> = new Set([
  "function",
  "web_search_preview",
]);

const MAX_REWRITE_DEPTH = 20;

function rewriteTree(
  value: unknown,
  transform: (record: Record<string, unknown>) => Record<string, unknown> | undefined,
  depth = 0,
): unknown {
  if (depth > MAX_REWRITE_DEPTH) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const mapped = rewriteTree(item, transform, depth + 1);
      if (mapped !== item) changed = true;
      return mapped;
    });
    return changed ? next : value;
  }
  if (!isRecord(value)) return value;
  const transformed = transform(value);
  let next = transformed ?? value;
  let changed = transformed !== undefined;
  for (const [key, child] of Object.entries(next)) {
    const mapped = rewriteTree(child, transform, depth + 1);
    if (mapped !== child) {
      if (!changed) {
        next = { ...next };
        changed = true;
      }
      next[key] = mapped;
    }
  }
  return changed ? next : value;
}

export function prepareResponsesTools(req: ResponsesPayload): {
  payload: ResponsesPayload;
  mapping: NamespaceToolMapping;
} {
  const tools = (req as { tools?: unknown }).tools;
  const mapping: NamespaceToolMapping = new Map();
  let filteredTools: unknown[] | undefined;
  let toolsChanged = false;

  if (Array.isArray(tools)) {
    const filtered: unknown[] = [];
    for (const tool of tools) {
      if (!isRecord(tool)) {
        toolsChanged = true;
        continue;
      }
      if (tool.type === "namespace") {
        toolsChanged = true;
        if (typeof tool.name === "string" && Array.isArray(tool.tools)) {
          for (const child of tool.tools) {
            if (!isRecord(child) || child.type !== "function" || typeof child.name !== "string")
              continue;
            const flatName = `${tool.name}${child.name}`;
            filtered.push({ ...child, name: flatName });
            mapping.set(flatName, { namespace: tool.name, name: child.name });
          }
        }
      } else if (typeof tool.type === "string" && COPILOT_SUPPORTED_TOOL_TYPES.has(tool.type)) {
        filtered.push(tool);
      } else {
        toolsChanged = true;
      }
    }
    if (toolsChanged && filtered.length > 0) filteredTools = filtered;
  }

  const rewrittenInput = rewriteTree(req.input, (record) => {
    if (
      record.type !== "function_call" ||
      typeof record.namespace !== "string" ||
      typeof record.name !== "string"
    )
      return undefined;
    let flatName: string | undefined;
    for (const [flat, m] of mapping) {
      if (m.namespace === record.namespace && m.name === record.name) {
        flatName = flat;
        break;
      }
    }
    flatName ??= record.name.startsWith(record.namespace)
      ? record.name
      : `${record.namespace}${record.name}`;
    const { namespace: _omit, ...rest } = record;
    return { ...rest, name: flatName };
  });
  const inputChanged = rewrittenInput !== req.input;
  if (!toolsChanged && !inputChanged) return { payload: req, mapping };

  if (toolsChanged && filteredTools === undefined) {
    const { tools: _omit, ...rest } = req as Record<string, unknown>;
    return {
      payload: { ...rest, ...(inputChanged ? { input: rewrittenInput } : {}) } as ResponsesPayload,
      mapping,
    };
  }
  return {
    payload: {
      ...req,
      ...(inputChanged ? { input: rewrittenInput } : {}),
      ...(filteredTools ? { tools: filteredTools } : {}),
    } as ResponsesPayload,
    mapping,
  };
}

export function restoreNamespacedFunctionCalls(
  value: unknown,
  mapping: NamespaceToolMapping | undefined,
): unknown {
  if (!mapping || mapping.size === 0) return value;
  return rewriteTree(value, (record) => {
    if (record.type !== "function_call" || typeof record.name !== "string") return undefined;
    const mapped = mapping.get(record.name);
    if (!mapped || (record.namespace != null && record.namespace !== mapped.namespace))
      return undefined;
    return { ...record, name: mapped.name, namespace: mapped.namespace };
  });
}
