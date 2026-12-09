import { isRecord } from "./shared";

export { isRecord };

export interface NativeJsonPayload {
  model: string;
  [key: string]: unknown;
}

export interface SystemonePayload extends NativeJsonPayload {
  state: unknown;
  questions: Record<string, Record<string, unknown>>;
  stream?: false;
}

export class SystemoneUpstreamError extends Error {
  override name = "SystemoneUpstreamError";
}

export type ImageEndpoint = "/v1/images/generations" | "/v1/images/edits";

export function parseImageEdits(form: FormData): NativeJsonPayload {
  const models = form.getAll("model");
  if (models.length !== 1 || typeof models[0] !== "string" || !models[0].trim())
    throw new Error("Image edits requires one model");
  const prompts = form.getAll("prompt");
  if (prompts.length !== 1 || typeof prompts[0] !== "string" || !prompts[0].trim())
    throw new Error("Image edits requires one prompt");
  const images = [...form.getAll("image"), ...form.getAll("image[]")];
  if (!images.length || images.some((image) => typeof image === "string" || !image.size))
    throw new Error("Image edits requires uploaded image or image[] files");
  if (form.getAll("stream").some((stream) => stream !== "false"))
    throw new Error("Raven image edits supports non-streaming multipart only");
  return { model: models[0], form };
}

export function parseNativeJson<T extends NativeJsonPayload = NativeJsonPayload>(text: string): T {
  const json = JSON as typeof JSON & {
    rawJSON(source: string): unknown;
    parse(
      text: string,
      reviver: (key: string, value: unknown, context: { source?: string }) => unknown,
    ): unknown;
  };
  return json.parse(text, (_key: string, value: unknown, context: { source?: string }) =>
    typeof value === "number" && context.source !== undefined
      ? json.rawJSON(context.source)
      : value,
  ) as T;
}

export const parseSystemoneJson = (text: string): SystemonePayload =>
  parseNativeJson<SystemonePayload>(text);

export function decisionsInputError(value: Record<string, unknown>): string | null {
  if (value.stream !== undefined && value.stream !== false)
    return "Raven decisions supports non-streaming JSON only";
  if (!Object.hasOwn(value, "input")) return "Decisions requires input";
  if (!Array.isArray(value.questions) || value.questions.length === 0)
    return "Decisions requires a non-empty questions array";
  if (
    value.questions.some(
      (q) =>
        !isRecord(q) ||
        typeof q.name !== "string" ||
        !q.name ||
        typeof q.type !== "string" ||
        !q.type,
    )
  )
    return "Each decision question requires name and type";
  return null;
}

export function imagesInputError(value: Record<string, unknown>): string | null {
  if (value.stream !== undefined && value.stream !== false)
    return "Raven images generations supports non-streaming JSON only";
  if (typeof value.prompt !== "string" || !value.prompt.trim())
    return "Image generations requires a prompt";
  return null;
}

export function systemoneInputError(value: Record<string, unknown>): string | null {
  if (value.stream !== undefined && value.stream !== false)
    return "Raven systemone supports non-streaming JSON only";
  if (!Object.hasOwn(value, "state")) return "Systemone requires state";
  if (!isRecord(value.questions) || Object.keys(value.questions).length === 0)
    return "Systemone requires a non-empty questions object";
  if (
    Object.values(value.questions).some(
      (q) => !isRecord(q) || typeof q.type !== "string" || !q.type,
    )
  )
    return "Each systemone question requires a type";
  return null;
}

export function nativeJsonError(value: unknown): boolean {
  return isRecord(value) && value.error != null;
}

export function decisionsFailed(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.error != null) return true;
  const answers = value.answers;
  const entries = Array.isArray(answers)
    ? answers
    : isRecord(answers)
      ? Object.values(answers)
      : [];
  return entries.some((answer) => isRecord(answer) && answer.type === "refusal");
}

export const systemoneFailed = decisionsFailed;
