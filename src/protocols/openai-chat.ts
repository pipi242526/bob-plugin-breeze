import { deepMerge, getEffectiveTemperature, isPlainObject } from "../config";
import type {
  BobError,
  CompatProfile,
  ParsedResponse,
  ParsedStreamChunk,
  PluginConfig,
  PromptPayload,
  ProtocolAdapter
} from "../types";
import { buildOpenAiAuthHeaders, parseStandardModelsList, readOpenAiStyleError } from "./shared";

export const THINKING_DISABLED_MODEL_RE = /(?:^|\/)(?:deepseek|qwen|glm|kimi|moonshot|minimax|doubao|seed|mimo|hunyuan|hy\d)/i;
const BAD_FINISH_REASONS = new Set([
  "aborted",
  "content_filter",
  "error",
  "insufficient_system_resource",
  "length",
  "model_context_window_exceeded",
  "model_length",
  "network_error",
  "sensitive"
]);

function buildReasoningFields(
  config: PluginConfig,
  compat: CompatProfile
): Record<string, unknown> {
  if (config.reasoning === "default" || compat.dropReasoning) return {};
  if (config.reasoning === "off") {
    if (THINKING_DISABLED_MODEL_RE.test(config.model)) {
      switch (compat.thinkingStyle) {
        case "enable_thinking_false":
          return { enable_thinking: false };
        case "effort_none":
          return { reasoning_effort: "none" };
        case "effort_low":
          return { reasoning_effort: "low" };
        case "disabled":
        default:
          return { thinking: { type: "disabled" } };
      }
    }
    return { reasoning_effort: compat.reasoningOffValue ?? "none" };
  }
  return { reasoning_effort: config.reasoning };
}

function finishReasonError(reason: unknown): BobError | undefined {
  if (typeof reason === "string" && BAD_FINISH_REASONS.has(reason)) {
    return {
      type: "api",
      message: `API 响应未完成（${reason}）`
    };
  }
  return undefined;
}

export const openaiChatAdapter: ProtocolAdapter = {
  id: "openai-chat",

  getRequestUrl(config: PluginConfig): string {
    return config.endpoint;
  },

  buildHeaders: buildOpenAiAuthHeaders,

  buildBody(
    config: PluginConfig,
    prompt: PromptPayload,
    opts: { stream: boolean; compat: CompatProfile }
  ): Record<string, unknown> {
    const base: Record<string, unknown> = {
      model: config.model,
      stream: opts.stream,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user }
      ],
      ...buildReasoningFields(config, opts.compat)
    };
    if (!opts.compat.dropTemperature) {
      base.temperature = getEffectiveTemperature(config);
    }
    return deepMerge(base, config.extraBody);
  },

  buildValidationBody(config: PluginConfig, compat: CompatProfile): Record<string, unknown> {
    const base: Record<string, unknown> = {
      model: config.model,
      stream: false,
      messages: [{ role: "user", content: "Reply with OK." }],
      ...buildReasoningFields(config, compat)
    };
    if (!compat.dropTemperature) {
      base.temperature = getEffectiveTemperature(config);
    }
    return deepMerge(base, config.extraBody);
  },

  parseStreamChunk(_eventName: string | undefined, data: string): ParsedStreamChunk {
    if (data === "[DONE]") return { done: true };
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return { error: { type: "api", message: "SSE 数据不是合法 JSON" } };
    }
    if (!isPlainObject(parsed)) return {};
    const err = readOpenAiStyleError(parsed);
    if (err) return { error: err };

    const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
    const first = isPlainObject(choices[0]) ? choices[0] : null;
    if (!first) return {};

    const frErr = finishReasonError(first.finish_reason);
    if (frErr) return { error: frErr, done: true };

    const delta = isPlainObject(first.delta) ? first.delta : null;
    const text = delta && typeof delta.content === "string" ? delta.content : undefined;
    const rawThink =
      delta && typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : delta && typeof delta.reasoning === "string"
          ? delta.reasoning
          : undefined;
    const done = typeof first.finish_reason === "string" && first.finish_reason.length > 0;

    return {
      ...(text ? { text } : {}),
      ...(rawThink ? { think: rawThink } : {}),
      ...(done ? { done: true } : {})
    };
  },

  parseResponse(data: unknown): ParsedResponse {
    if (!isPlainObject(data)) {
      return { text: "", error: { type: "api", message: "上游返回格式无法识别" } };
    }
    const err = readOpenAiStyleError(data);
    if (err) return { text: "", error: err };

    const choices = Array.isArray(data.choices) ? data.choices : [];
    const first = isPlainObject(choices[0]) ? choices[0] : null;
    if (!first) {
      return { text: "", error: { type: "api", message: "API 没有返回可用内容" } };
    }

    const frErr = finishReasonError(first.finish_reason);
    if (frErr) return { text: "", error: frErr };

    const msg = isPlainObject(first.message) ? first.message : null;
    const text = msg && typeof msg.content === "string" ? msg.content : "";
    const think =
      msg && typeof msg.reasoning_content === "string"
        ? msg.reasoning_content
        : msg && typeof msg.reasoning === "string"
          ? msg.reasoning
          : undefined;

    return { text, ...(think ? { think } : {}) };
  },

  parseModelsList: parseStandardModelsList
};
