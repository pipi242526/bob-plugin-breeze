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

function readResponsesError(obj: Record<string, unknown>): BobError | undefined {
  const err = readOpenAiStyleError(obj);
  if (err) return err;
  if (obj.type === "error") {
    return {
      type: "api",
      message: typeof obj.message === "string" ? obj.message : "API 流式响应错误"
    };
  }
  const resp = isPlainObject(obj.response) ? obj.response : obj;
  if (obj.type === "response.failed" || resp.status === "failed") {
    const errObj = isPlainObject(resp.error) ? resp.error : {};
    return {
      type: "api",
      message: typeof errObj.message === "string" ? errObj.message : "API 响应失败"
    };
  }
  if (obj.type === "response.incomplete" || resp.status === "incomplete") {
    const details = isPlainObject(resp.incomplete_details) ? resp.incomplete_details : {};
    const reason = typeof details.reason === "string" ? details.reason : "";
    return {
      type: "api",
      message: reason ? `API 响应未完成（${reason}）` : "API 响应未完成"
    };
  }
  return undefined;
}

function buildReasoning(
  config: PluginConfig,
  compat: CompatProfile
): Record<string, unknown> {
  if (config.reasoning === "default" || compat.dropReasoning) return {};
  if (config.reasoning === "off") {
    return { reasoning: { effort: compat.reasoningOffValue ?? "none" } };
  }
  return { reasoning: { effort: config.reasoning } };
}

export const openaiResponsesAdapter: ProtocolAdapter = {
  id: "openai-responses",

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
      instructions: prompt.system,
      input: prompt.user,
      ...buildReasoning(config, opts.compat)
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
      input: "Reply with OK.",
      ...buildReasoning(config, compat)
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
    const err = readResponsesError(parsed);
    if (err) return { error: err };

    const type = parsed.type;
    if (type === "response.output_text.delta" && typeof parsed.delta === "string") {
      return { text: parsed.delta };
    }
    if (
      (type === "response.reasoning_summary_text.delta" ||
        type === "response.reasoning_text.delta") &&
      typeof parsed.delta === "string"
    ) {
      return { think: parsed.delta };
    }
    if (type === "response.completed" || type === "response.done") {
      return { done: true };
    }
    return {};
  },

  parseResponse(data: unknown): ParsedResponse {
    if (!isPlainObject(data)) {
      return { text: "", error: { type: "api", message: "上游返回格式无法识别" } };
    }
    const err = readResponsesError(data);
    if (err) return { text: "", error: err };

    const output = Array.isArray(data.output) ? data.output : [];
    const texts: string[] = [];
    const thinks: string[] = [];

    for (const item of output) {
      if (!isPlainObject(item)) continue;
      if (item.type === "message" && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (isPlainObject(part) && part.type === "output_text" && typeof part.text === "string") {
            texts.push(part.text);
          }
        }
      } else if (item.type === "reasoning" && Array.isArray(item.summary)) {
        for (const part of item.summary) {
          if (isPlainObject(part) && typeof part.text === "string") {
            thinks.push(part.text);
          }
        }
      }
    }

    const think = thinks.join("\n").trim();
    return {
      text: texts.join(""),
      ...(think ? { think } : {})
    };
  },

  parseModelsList: parseStandardModelsList
};
