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
import { parseStandardModelsList } from "./shared";

const THINKING_BUDGETS: Record<"low" | "medium" | "high", number> = {
  low: 1024,
  medium: 2048,
  high: 4096
};

function mapAnthropicError(errObj: unknown): BobError {
  const err = isPlainObject(errObj) ? errObj : {};
  const type = typeof err.type === "string" ? err.type : "";
  const message = typeof err.message === "string" ? err.message : "API 请求失败";
  const isAuth = type === "authentication_error" || type === "permission_error";
  return {
    type: isAuth ? "secretKey" : "api",
    message,
    ...(type ? { addition: `type: ${type}` } : {})
  };
}

function stopReasonError(reason: unknown): BobError | undefined {
  if (typeof reason === "string" && reason !== "end_turn" && reason !== "stop_sequence") {
    return { type: "api", message: `API 响应未完成（${reason}）` };
  }
  return undefined;
}

function buildThinkingConfig(
  config: PluginConfig,
  compat: CompatProfile
): { thinking?: Record<string, unknown>; enabled: boolean } {
  if (config.reasoning === "default" || compat.dropReasoning) {
    return { enabled: false };
  }
  if (config.reasoning === "off") {
    return { thinking: { type: "disabled" }, enabled: false };
  }
  return {
    thinking: {
      type: "enabled",
      budget_tokens: THINKING_BUDGETS[config.reasoning]
    },
    enabled: true
  };
}

export const anthropicAdapter: ProtocolAdapter = {
  id: "anthropic",

  getRequestUrl(config: PluginConfig): string {
    return config.endpoint;
  },

  buildHeaders(config: PluginConfig, apiKey: string): Record<string, string> {
    const auth: Record<string, string> = {};
    if (apiKey) auth["x-api-key"] = apiKey;
    return {
      "Content-Type": "application/json",
      "anthropic-version": "2023-06-01",
      ...auth,
      ...config.extraHeaders
    };
  },

  buildBody(
    config: PluginConfig,
    prompt: PromptPayload,
    opts: { stream: boolean; compat: CompatProfile }
  ): Record<string, unknown> {
    const { thinking, enabled } = buildThinkingConfig(config, opts.compat);
    const maxTokens = enabled && config.reasoning === "high" ? 16384 : 8192;
    const base: Record<string, unknown> = {
      model: config.model,
      max_tokens: maxTokens,
      stream: opts.stream,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.user }]
    };
    if (thinking) base.thinking = thinking;
    // Anthropic forbids temperature when extended thinking is enabled.
    if (!enabled && !opts.compat.dropTemperature) {
      base.temperature = getEffectiveTemperature(config);
    }
    return deepMerge(base, config.extraBody);
  },

  buildValidationBody(config: PluginConfig, compat: CompatProfile): Record<string, unknown> {
    const { thinking, enabled } = buildThinkingConfig(config, compat);
    const budget =
      enabled && config.reasoning !== "off" && config.reasoning !== "default"
        ? THINKING_BUDGETS[config.reasoning]
        : 0;
    const base: Record<string, unknown> = {
      model: config.model,
      max_tokens: enabled ? Math.max(2048, budget + 256) : 16,
      messages: [{ role: "user", content: "Reply with OK." }]
    };
    if (thinking) base.thinking = thinking;
    if (!enabled && !compat.dropTemperature) {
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

    if (parsed.type === "error") {
      return { error: mapAnthropicError(parsed.error) };
    }
    if (parsed.type === "message_stop") {
      return { done: true };
    }
    if (parsed.type === "message_delta" && isPlainObject(parsed.delta)) {
      const err = stopReasonError(parsed.delta.stop_reason);
      if (err) return { error: err, done: true };
      return {};
    }
    if (parsed.type === "content_block_delta" && isPlainObject(parsed.delta)) {
      if (parsed.delta.type === "text_delta" && typeof parsed.delta.text === "string") {
        return { text: parsed.delta.text };
      }
      if (parsed.delta.type === "thinking_delta" && typeof parsed.delta.thinking === "string") {
        return { think: parsed.delta.thinking };
      }
    }
    return {};
  },

  parseResponse(data: unknown): ParsedResponse {
    if (!isPlainObject(data)) {
      return { text: "", error: { type: "api", message: "上游返回格式无法识别" } };
    }
    if (isPlainObject(data.error)) {
      return { text: "", error: mapAnthropicError(data.error) };
    }
    const stopErr = stopReasonError(data.stop_reason);
    if (stopErr) return { text: "", error: stopErr };

    const blocks = Array.isArray(data.content) ? data.content : [];
    const texts: string[] = [];
    const thinks: string[] = [];
    for (const block of blocks) {
      if (!isPlainObject(block)) continue;
      if (block.type === "text" && typeof block.text === "string") {
        texts.push(block.text);
      } else if (block.type === "thinking" && typeof block.thinking === "string") {
        thinks.push(block.thinking);
      }
    }
    const think = thinks.join("\n").trim();
    return { text: texts.join(""), ...(think ? { think } : {}) };
  },

  parseModelsList: parseStandardModelsList
};
