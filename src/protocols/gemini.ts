import { deepMerge, getEffectiveTemperature, isPlainObject, joinUrl, parseUrlParts } from "../config";
import type {
  BobError,
  CompatProfile,
  ParsedResponse,
  ParsedStreamChunk,
  PluginConfig,
  PromptPayload,
  ProtocolAdapter
} from "../types";

const THINKING_BUDGETS: Record<"low" | "medium" | "high", number> = {
  low: 512,
  medium: 1024,
  high: 2048
};

function readGeminiError(obj: Record<string, unknown>): BobError | undefined {
  if (isPlainObject(obj.error)) {
    const status = typeof obj.error.status === "string" ? obj.error.status : "";
    const message = typeof obj.error.message === "string" ? obj.error.message : "API 请求失败";
    const isAuth =
      status === "UNAUTHENTICATED" ||
      status === "PERMISSION_DENIED" ||
      /api key/i.test(message);
    return {
      type: isAuth ? "secretKey" : "api",
      message,
      ...(status ? { addition: status } : {})
    };
  }
  const candidates = Array.isArray(obj.candidates) ? obj.candidates : [];
  if (candidates.length === 0 && isPlainObject(obj.promptFeedback)) {
    const blockReason =
      typeof obj.promptFeedback.blockReason === "string" ? obj.promptFeedback.blockReason : "";
    if (blockReason) {
      return {
        type: "api",
        message: `请求被上游安全策略拦截（${blockReason}）`
      };
    }
  }
  return undefined;
}

function readCandidateParts(obj: Record<string, unknown>): {
  text: string;
  think: string;
  finishReason?: string;
} {
  const candidates = Array.isArray(obj.candidates) ? obj.candidates : [];
  const first = isPlainObject(candidates[0]) ? candidates[0] : null;
  if (!first) return { text: "", think: "" };

  const content = isPlainObject(first.content) ? first.content : null;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  const texts: string[] = [];
  const thinks: string[] = [];
  for (const part of parts) {
    if (!isPlainObject(part) || typeof part.text !== "string") continue;
    if (part.thought === true) thinks.push(part.text);
    else texts.push(part.text);
  }
  return {
    text: texts.join(""),
    think: thinks.join(""),
    finishReason: typeof first.finishReason === "string" ? first.finishReason : undefined
  };
}

function buildGenerationConfig(
  config: PluginConfig,
  compat: CompatProfile
): Record<string, unknown> {
  const genCfg: Record<string, unknown> = {};
  if (!compat.dropTemperature) {
    genCfg.temperature = getEffectiveTemperature(config);
  }
  if (config.reasoning !== "default" && !compat.dropReasoning) {
    if (config.reasoning === "off") {
      switch (compat.geminiThinkingMode) {
        case "level_minimal":
          genCfg.thinkingConfig = { thinkingLevel: "minimal" };
          break;
        case "level_low":
          genCfg.thinkingConfig = { thinkingLevel: "low" };
          break;
        case "budget_0":
        default:
          genCfg.thinkingConfig = { thinkingBudget: 0 };
          break;
      }
    } else if (compat.geminiThinkingMode === "level_explicit") {
      genCfg.thinkingConfig = {
        thinkingLevel: config.reasoning,
        includeThoughts: true
      };
    } else {
      genCfg.thinkingConfig = {
        thinkingBudget: THINKING_BUDGETS[config.reasoning],
        includeThoughts: true
      };
    }
  }
  return genCfg;
}

export const geminiAdapter: ProtocolAdapter = {
  id: "gemini",

  getRequestUrl(config: PluginConfig, stream: boolean): string {
    const { base, query } = parseUrlParts(config.endpoint);
    const cleanModel = config.model.replace(/^models\//, "");
    const action = stream ? "streamGenerateContent" : "generateContent";
    const fullQuery = [query, stream ? "alt=sse" : ""].filter(Boolean).join("&");
    const targetBase = `${base}/${cleanModel}:${action}`;
    return joinUrl(targetBase, fullQuery);
  },

  buildHeaders(config: PluginConfig, apiKey: string): Record<string, string> {
    const auth: Record<string, string> = {};
    if (apiKey) auth["x-goog-api-key"] = apiKey;
    return {
      "Content-Type": "application/json",
      ...auth,
      ...config.extraHeaders
    };
  },

  buildBody(
    config: PluginConfig,
    prompt: PromptPayload,
    opts: { stream: boolean; compat: CompatProfile }
  ): Record<string, unknown> {
    const genCfg = buildGenerationConfig(config, opts.compat);
    const base: Record<string, unknown> = {
      system_instruction: { parts: [{ text: prompt.system }] },
      contents: [{ role: "user", parts: [{ text: prompt.user }] }]
    };
    if (Object.keys(genCfg).length > 0) base.generationConfig = genCfg;
    return deepMerge(base, config.extraBody);
  },

  buildValidationBody(config: PluginConfig, compat: CompatProfile): Record<string, unknown> {
    const genCfg = buildGenerationConfig(config, compat);
    const base: Record<string, unknown> = {
      contents: [{ role: "user", parts: [{ text: "Reply with OK." }] }]
    };
    if (Object.keys(genCfg).length > 0) base.generationConfig = genCfg;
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
    const err = readGeminiError(parsed);
    if (err) return { error: err };

    const { text, think, finishReason } = readCandidateParts(parsed);
    if (finishReason && finishReason !== "STOP") {
      return { error: { type: "api", message: `API 响应未完成（${finishReason}）` }, done: true };
    }
    return {
      ...(text ? { text } : {}),
      ...(think ? { think } : {}),
      ...(finishReason === "STOP" ? { done: true } : {})
    };
  },

  parseResponse(data: unknown): ParsedResponse {
    if (!isPlainObject(data)) {
      return { text: "", error: { type: "api", message: "上游返回格式无法识别" } };
    }
    const err = readGeminiError(data);
    if (err) return { text: "", error: err };

    const { text, think, finishReason } = readCandidateParts(data);
    if (finishReason && finishReason !== "STOP") {
      return { text: "", error: { type: "api", message: `API 响应未完成（${finishReason}）` } };
    }
    return {
      text,
      ...(think.trim() ? { think: think.trim() } : {})
    };
  },

  parseModelsList(data: unknown): string[] {
    if (!isPlainObject(data) || !Array.isArray(data.models)) return [];
    const ids: string[] = [];
    for (const item of data.models) {
      if (isPlainObject(item) && typeof item.name === "string" && item.name.trim()) {
        ids.push(item.name.trim().replace(/^models\//, ""));
      }
    }
    return ids;
  }
};
