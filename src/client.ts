import {
  clearKeyFailure,
  loadCompatProfile,
  loadModelsCache,
  orderKeysByHealth,
  recordKeyFailure,
  saveCompatProfile,
  saveModelsCache
} from "./cache";
import { parseConfig } from "./config";
import { formatDictPreview, parseDictOutput } from "./dict";
import {
  classifyParamFallbackError,
  extractMinimumAllowedEffort,
  formatHttpError,
  isModelNotFoundError,
  isRetryableKeyStatus,
  normalizeUnknownError,
  suggestClosestModels
} from "./errors";
import { buildPrompt } from "./prompts";
import { getProtocolAdapter } from "./protocols";
import { THINKING_DISABLED_MODEL_RE } from "./protocols/openai-chat";
import { createOutputExtractor, createSseParser, Utf8ChunkDecoder } from "./stream";
import type {
  BobCompletionPayload,
  BobError,
  BobHttpResponse,
  BobQuery,
  BobSignal,
  BobTranslateResult,
  BobValidatePayload,
  CompatProfile,
  PluginConfig,
  PluginRawOptions,
  ProbeResult
} from "./types";

const MAX_FALLBACK_RETRIES = 4;
const MAX_SSE_BUFFER_LEN = 1024 * 1024;

interface AttemptFailure {
  statusCode: number;
  rawBody: unknown;
  error: BobError;
  emittedAnswer: boolean;
  emptyStreamDrop?: boolean;
}

function isCanceled(signal?: BobSignal): boolean {
  return Boolean(signal?.isCanceled);
}

function getKeyPool(config: PluginConfig): string[] {
  return config.apiKeys.length > 0 ? orderKeysByHealth(config.apiKeys) : [""];
}

function readHttpErrorBody(rawBodyBuf: string, resp: BobHttpResponse): unknown {
  if (rawBodyBuf) return rawBodyBuf;
  if (resp.data !== undefined && resp.data !== null && resp.data !== "") return resp.data;
  try {
    return resp.rawData?.toUTF8() ?? "";
  } catch {
    return "";
  }
}

function nextCompatAfterError(
  current: CompatProfile,
  config: PluginConfig,
  statusCode: number,
  rawBody: unknown
): CompatProfile | null {
  const kind = classifyParamFallbackError(statusCode, rawBody);
  if (!kind) return null;

  if (kind === "temperature" && !current.dropTemperature) {
    return { ...current, dropTemperature: true, updatedAt: Date.now() };
  }

  if ((kind === "reasoning" || kind === "thinking") && !current.dropReasoning) {
    const now = Date.now();
    if (config.protocol === "gemini" && config.reasoning === "off") {
      if (!current.geminiThinkingMode || current.geminiThinkingMode === "budget_0") {
        return { ...current, geminiThinkingMode: "level_minimal", updatedAt: now };
      }
      if (current.geminiThinkingMode === "level_minimal") {
        return { ...current, geminiThinkingMode: "level_low", updatedAt: now };
      }
      return { ...current, dropReasoning: true, updatedAt: now };
    }

    if (
      config.protocol === "gemini" &&
      config.reasoning !== "off" &&
      config.reasoning !== "default"
    ) {
      if (current.geminiThinkingMode !== "level_explicit") {
        return { ...current, geminiThinkingMode: "level_explicit", updatedAt: now };
      }
      return { ...current, dropReasoning: true, updatedAt: now };
    }

    if (
      config.protocol === "openai-chat" &&
      THINKING_DISABLED_MODEL_RE.test(config.model) &&
      config.reasoning === "off"
    ) {
      if (!current.thinkingStyle || current.thinkingStyle === "disabled") {
        return { ...current, thinkingStyle: "enable_thinking_false", updatedAt: now };
      }
      if (current.thinkingStyle === "enable_thinking_false") {
        return { ...current, thinkingStyle: "effort_none", updatedAt: now };
      }
      if (current.thinkingStyle === "effort_none") {
        return { ...current, thinkingStyle: "effort_low", updatedAt: now };
      }
      return { ...current, dropReasoning: true, updatedAt: now };
    }

    if (
      (config.protocol === "openai-chat" || config.protocol === "openai-responses") &&
      config.reasoning === "off"
    ) {
      const hint = extractMinimumAllowedEffort(rawBody);
      if (hint && hint !== "none" && current.reasoningOffValue !== hint) {
        return { ...current, reasoningOffValue: hint, updatedAt: now };
      }
      if (!current.reasoningOffValue) {
        return { ...current, reasoningOffValue: "minimal", updatedAt: now };
      }
      if (current.reasoningOffValue === "minimal") {
        return { ...current, reasoningOffValue: "low", updatedAt: now };
      }
      return { ...current, dropReasoning: true, updatedAt: now };
    }

    return { ...current, dropReasoning: true, updatedAt: now };
  }

  return null;
}

export function describeActiveReasoning(config: PluginConfig, compat: CompatProfile): string {
  if (config.reasoning === "default") return "默认（跟随模型）";
  if (config.reasoning !== "off") {
    if (compat.dropReasoning) return "手动档位（模型不支持思考控制，已自动忽略）";
    if (config.protocol === "gemini" && compat.geminiThinkingMode === "level_explicit") {
      return `手动档位 (thinkingLevel: ${config.reasoning})`;
    }
    return `手动档位 (${config.reasoning})`;
  }
  if (compat.dropReasoning) return "极速 · 模型不支持思考控制（已自动忽略）";

  if (config.protocol === "gemini") {
    if (compat.geminiThinkingMode === "level_minimal") return "极速 · 最低思考档 (minimal)";
    if (compat.geminiThinkingMode === "level_low") return "极速 · 最低思考档 (low)";
    return "极速 · 零思考 (thinkingBudget: 0)";
  }

  if (config.protocol === "anthropic") {
    return "极速 · 零思考 (thinking: disabled)";
  }

  if (config.protocol === "openai-chat" && THINKING_DISABLED_MODEL_RE.test(config.model)) {
    if (compat.thinkingStyle === "enable_thinking_false") return "极速 · 关闭思考 (enable_thinking: false)";
    if (compat.thinkingStyle === "effort_none") return "极速 · 零思考 (none)";
    if (compat.thinkingStyle === "effort_low") return "极速 · 最低思考档 (low)";
    return "极速 · 关闭思考 (thinking: disabled)";
  }

  if (compat.reasoningOffValue === "low") {
    return "极速 · 最低思考档 (low，模型不支持 none)";
  }
  if (compat.reasoningOffValue === "minimal") {
    return "极速 · 最低思考档 (minimal，模型不支持 none)";
  }
  return "极速 · 零思考 (none)";
}

function buildResultPayload(
  query: BobQuery,
  config: PluginConfig,
  answer: string,
  think: string
): BobTranslateResult {
  const result: BobTranslateResult = {
    from: query.detectFrom,
    to: query.detectTo,
    content: {
      format: config.outputFormat,
      text: answer
    },
    toParagraphs: [answer]
  };
  // Hide residual upstream reasoning in zero-thinking ("off") mode so UI stays clean.
  if (think && config.reasoning !== "off") {
    result.thinkInfo = { content: think };
  }
  return result;
}

async function enrichModelNotFoundError(
  config: PluginConfig,
  err: BobError,
  statusCode: number,
  rawBody: unknown,
  cancelSignal?: BobSignal
): Promise<BobError> {
  if (!isModelNotFoundError(statusCode, rawBody) || isCanceled(cancelSignal)) {
    return err;
  }
  try {
    const { models } = await fetchModels(config, false, cancelSignal);
    const suggestions = suggestClosestModels(config.model, models, 5);
    if (suggestions.length > 0) {
      const tip = `相近可用模型：${suggestions.join("、")}`;
      return {
        ...err,
        addition: err.addition ? `${err.addition}\n${tip}` : tip
      };
    }
  } catch {
    // Ignore model-discovery errors during error enrichment.
  }
  return err;
}

export async function fetchModels(
  config: PluginConfig,
  forceRefresh: boolean = false,
  cancelSignal?: BobSignal
): Promise<{ models: string[]; fromCache: boolean }> {
  if (!forceRefresh) {
    const cached = loadModelsCache(config.modelsUrl);
    if (cached && cached.length > 0) {
      return { models: cached, fromCache: true };
    }
  }

  const adapter = getProtocolAdapter(config.protocol);
  const keys = getKeyPool(config);
  let lastError: BobError | null = null;

  for (let i = 0; i < keys.length; i += 1) {
    if (isCanceled(cancelSignal)) {
      throw { type: "network", message: "请求已取消" } satisfies BobError;
    }
    const apiKey = keys[i]!;
    let resp: BobHttpResponse;
    try {
      resp = await $http.request({
        method: "GET",
        url: config.modelsUrl,
        header: adapter.buildHeaders(config, apiKey),
        cancelSignal
      });
      if (resp.error) throw resp.error;
    } catch (err) {
      lastError = normalizeUnknownError(err, "获取模型列表失败");
      if (i + 1 < keys.length) continue;
      throw lastError;
    }

    const status = resp.response?.statusCode ?? 0;
    if (status >= 400) {
      lastError = formatHttpError(status, readHttpErrorBody("", resp));
      if (isRetryableKeyStatus(status)) {
        recordKeyFailure(apiKey, status);
        if (i + 1 < keys.length) continue;
      }
      throw lastError;
    }

    clearKeyFailure(apiKey);
    const uniqueSorted = Array.from(new Set(adapter.parseModelsList(resp.data))).sort((a, b) =>
      a.localeCompare(b)
    );
    saveModelsCache(config.modelsUrl, uniqueSorted);
    return { models: uniqueSorted, fromCache: false };
  }

  throw lastError ?? { type: "api", message: "获取模型列表失败" };
}

async function runStreamOnce(
  config: PluginConfig,
  query: BobQuery,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  expectResultTag: boolean,
  sourceText: string,
  isDictQuery: boolean
): Promise<{ ok: true; answer: string; think: string } | { ok: false; failure: AttemptFailure }> {
  const adapter = getProtocolAdapter(config.protocol);
  const decoder = new Utf8ChunkDecoder();
  const extractor = createOutputExtractor(expectResultTag, sourceText);

  let rawBodyBuf = "";
  let contentAccum = "";
  let thinkAccum = "";
  let streamDone = false;
  let finished = false;
  let streamErr: BobError | null = null;
  let lastEmittedAnswer = "";
  let lastEmittedThink = "";
  let emittedAnswer = false;
  const hideThink = config.reasoning === "off";

  const emitProgress = (): void => {
    if (!query.onStream || isCanceled(query.cancelSignal)) return;
    const { think, answer } = extractor.extract(contentAccum, thinkAccum, false);
    const visibleThink = hideThink ? "" : think;
    const displayAnswer = isDictQuery && answer ? formatDictPreview(answer) : answer;
    if (
      (displayAnswer && displayAnswer !== lastEmittedAnswer) ||
      (visibleThink && visibleThink !== lastEmittedThink)
    ) {
      if (displayAnswer) emittedAnswer = true;
      lastEmittedAnswer = displayAnswer;
      lastEmittedThink = visibleThink;
      query.onStream({
        result: buildResultPayload(query, config, displayAnswer, visibleThink)
      });
    }
  };

  const sseParser = createSseParser((evt) => {
    if (streamErr || isCanceled(query.cancelSignal)) return;
    const parsed = adapter.parseStreamChunk(evt.event, evt.data);
    if (parsed.error) {
      streamErr = parsed.error;
      return;
    }
    if (parsed.done) streamDone = true;
    if (parsed.text) contentAccum += parsed.text;
    if (parsed.think) thinkAccum += parsed.think;
    if (parsed.text || (!hideThink && parsed.think)) emitProgress();
  });

  let resp: BobHttpResponse;
  try {
    resp = await new Promise<BobHttpResponse>((resolve) => {
      $http.streamRequest({
        method: "POST",
        url,
        header: headers,
        body,
        cancelSignal: query.cancelSignal,
        streamHandler: (chunk) => {
          if (finished || streamErr || isCanceled(query.cancelSignal)) return;
          const bytes = chunk.rawData ? chunk.rawData.toByteArray() : undefined;
          const decoded = decoder.push(chunk.text, bytes);
          if (decoded.invalid) {
            streamErr = {
              type: "api",
              message: "流式返回包含无效 UTF-8 数据，请重试"
            };
            return;
          }
          if (!decoded.text) return;
          if (rawBodyBuf.length < MAX_SSE_BUFFER_LEN) {
            rawBodyBuf += decoded.text.slice(0, MAX_SSE_BUFFER_LEN - rawBodyBuf.length);
          }
          sseParser.feed(decoded.text);
        },
        handler: (r) => {
          finished = true;
          resolve(r);
        }
      });
    });
    if (resp.error) throw resp.error;
  } catch (err) {
    return {
      ok: false,
      failure: {
        statusCode: 0,
        rawBody: rawBodyBuf,
        error: normalizeUnknownError(err, "网络请求失败"),
        emittedAnswer
      }
    };
  }

  const statusCode = resp.response?.statusCode ?? 0;
  if (statusCode >= 400) {
    const errBody = readHttpErrorBody(rawBodyBuf, resp);
    return {
      ok: false,
      failure: {
        statusCode,
        rawBody: errBody,
        error: formatHttpError(statusCode, errBody, streamErr ?? undefined),
        emittedAnswer
      }
    };
  }

  sseParser.finish();
  if (streamErr) {
    return {
      ok: false,
      failure: {
        statusCode,
        rawBody: rawBodyBuf,
        error: streamErr,
        emittedAnswer
      }
    };
  }

  // Some proxies return plain non-SSE JSON even when stream: true. Handle gracefully if valid.
  if (!streamDone && !contentAccum && rawBodyBuf.trim().startsWith("{")) {
    try {
      const json: unknown = JSON.parse(rawBodyBuf);
      const parsed = adapter.parseResponse(json);
      if (parsed.error) {
        return {
          ok: false,
          failure: { statusCode, rawBody: rawBodyBuf, error: parsed.error, emittedAnswer }
        };
      }
      contentAccum = parsed.text;
      if (parsed.think) thinkAccum = parsed.think;
      streamDone = Boolean(contentAccum);
    } catch {
      // fall through to incomplete check below
    }
  }

  if (
    !streamDone &&
    !decoder.hasPending() &&
    expectResultTag &&
    /<\/result>\s*$/i.test(contentAccum.trim())
  ) {
    streamDone = true;
  }

  if (!streamDone || decoder.hasPending()) {
    return {
      ok: false,
      failure: {
        statusCode,
        rawBody: rawBodyBuf,
        error: {
          type: "api",
          message: "连接提前中断，译文可能不完整",
          addition: "上游流式连接意外断开，请重试或检查网络或中转站状态。"
        },
        emittedAnswer,
        emptyStreamDrop: !emittedAnswer && !contentAccum.trim()
      }
    };
  }

  const final = extractor.extract(contentAccum, thinkAccum, true);
  if (!final.answer.trim()) {
    return {
      ok: false,
      failure: {
        statusCode,
        rawBody: rawBodyBuf,
        error: { type: "api", message: "API 没有返回可用内容，请重试" },
        emittedAnswer
      }
    };
  }

  return { ok: true, answer: final.answer, think: final.think };
}

async function runNonStreamOnce(
  config: PluginConfig,
  query: BobQuery,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  expectResultTag: boolean,
  sourceText: string
): Promise<{ ok: true; answer: string; think: string } | { ok: false; failure: AttemptFailure }> {
  const adapter = getProtocolAdapter(config.protocol);
  let resp: BobHttpResponse;
  try {
    resp = await $http.request({
      method: "POST",
      url,
      header: headers,
      body,
      cancelSignal: query.cancelSignal
    });
    if (resp.error) throw resp.error;
  } catch (err) {
    return {
      ok: false,
      failure: {
        statusCode: 0,
        rawBody: "",
        error: normalizeUnknownError(err, "网络请求失败"),
        emittedAnswer: false
      }
    };
  }

  const statusCode = resp.response?.statusCode ?? 0;
  if (statusCode >= 400) {
    const errBody = readHttpErrorBody("", resp);
    return {
      ok: false,
      failure: {
        statusCode,
        rawBody: errBody,
        error: formatHttpError(statusCode, errBody),
        emittedAnswer: false
      }
    };
  }

  const parsed = adapter.parseResponse(resp.data);
  if (parsed.error) {
    return {
      ok: false,
      failure: { statusCode, rawBody: resp.data, error: parsed.error, emittedAnswer: false }
    };
  }

  const extractor = createOutputExtractor(expectResultTag, sourceText);
  const final = extractor.extract(parsed.text, parsed.think ?? "", true);
  if (!final.answer.trim()) {
    return {
      ok: false,
      failure: {
        statusCode,
        rawBody: resp.data,
        error: { type: "api", message: "API 没有返回可用内容，请重试" },
        emittedAnswer: false
      }
    };
  }
  return { ok: true, answer: final.answer, think: final.think };
}

export async function executeTranslation(
  config: PluginConfig,
  query: BobQuery
): Promise<BobCompletionPayload> {
  const adapter = getProtocolAdapter(config.protocol);
  const prompt = buildPrompt(config, query);
  const keys = getKeyPool(config);

  let compat = loadCompatProfile(config.protocol, config.endpoint, config.model, config.reasoning);
  let fallbackUsed = false;
  let fallbackCount = 0;
  let lastError: BobError | null = null;
  let lastStatus = 0;
  let lastRawBody: unknown = "";

  for (let keyIdx = 0; keyIdx < keys.length; keyIdx += 1) {
    if (isCanceled(query.cancelSignal)) {
      return { error: { type: "network", message: "请求已取消" } };
    }
    const apiKey = keys[keyIdx]!;

    while (true) {
      if (isCanceled(query.cancelSignal)) {
        return { error: { type: "network", message: "请求已取消" } };
      }

      const url = adapter.getRequestUrl(config, config.stream);
      const headers = adapter.buildHeaders(config, apiKey);
      const body = adapter.buildBody(config, prompt, { stream: config.stream, compat });

      let outcome = config.stream
        ? await runStreamOnce(
            config,
            query,
            url,
            headers,
            body,
            prompt.expectResultTag,
            prompt.sourceText,
            prompt.isDictQuery
          )
        : await runNonStreamOnce(
            config,
            query,
            url,
            headers,
            body,
            prompt.expectResultTag,
            prompt.sourceText
          );

      // If SSE dropped before emitting a single character, transparently retry once non-streamed.
      if (
        !outcome.ok &&
        config.stream &&
        outcome.failure.emptyStreamDrop &&
        !isCanceled(query.cancelSignal)
      ) {
        const nonStreamUrl = adapter.getRequestUrl(config, false);
        const nonStreamBody = adapter.buildBody(config, prompt, { stream: false, compat });
        outcome = await runNonStreamOnce(
          config,
          query,
          nonStreamUrl,
          headers,
          nonStreamBody,
          prompt.expectResultTag,
          prompt.sourceText
        );
      }

      if (outcome.ok) {
        clearKeyFailure(apiKey);
        if (fallbackUsed) {
          saveCompatProfile(config.protocol, config.endpoint, config.model, config.reasoning, compat);
        }
        if (prompt.isDictQuery) {
          const dictObj = parseDictOutput(outcome.answer, prompt.sourceText);
          if (dictObj) {
            const dictResult: BobTranslateResult = {
              from: query.detectFrom,
              to: query.detectTo,
              toDict: dictObj
            };
            if (outcome.think && config.reasoning !== "off") {
              dictResult.thinkInfo = { content: outcome.think };
            }
            return { result: dictResult };
          }
        }
        const result = buildResultPayload(query, config, outcome.answer, outcome.think);
        return { result };
      }

      lastError = outcome.failure.error;
      lastStatus = outcome.failure.statusCode;
      lastRawBody = outcome.failure.rawBody;

      // Auto-downgrade incompatible reasoning/temperature params on 400/422
      if (
        !outcome.failure.emittedAnswer &&
        fallbackCount < MAX_FALLBACK_RETRIES &&
        !isCanceled(query.cancelSignal)
      ) {
        const nextCompat = nextCompatAfterError(compat, config, lastStatus, lastRawBody);
        if (nextCompat) {
          compat = nextCompat;
          fallbackUsed = true;
          fallbackCount += 1;
          continue;
        }
      }

      // Fail over to next API key only if retryable and no partial answer was shown
      if (isRetryableKeyStatus(lastStatus) && !isModelNotFoundError(lastStatus, lastRawBody)) {
        recordKeyFailure(apiKey, lastStatus);
        if (!outcome.failure.emittedAnswer && keyIdx + 1 < keys.length && !isCanceled(query.cancelSignal)) {
          break;
        }
      }

      const finalErr = await enrichModelNotFoundError(
        config,
        lastError,
        lastStatus,
        lastRawBody,
        query.cancelSignal
      );
      return { error: finalErr };
    }
  }

  return { error: lastError ?? { type: "api", message: "请求失败，请重试" } };
}

export async function probeConfig(rawOption: PluginRawOptions): Promise<ProbeResult> {
  let config: PluginConfig;
  try {
    config = parseConfig(rawOption, { requireModel: true });
  } catch (err) {
    return { result: false, error: normalizeUnknownError(err, "配置错误") };
  }

  const adapter = getProtocolAdapter(config.protocol);
  const keys = getKeyPool(config);
  let compat = loadCompatProfile(config.protocol, config.endpoint, config.model, config.reasoning);
  let fallbackUsed = false;
  let fallbackCount = 0;
  let lastError: BobError | null = null;
  let lastStatus = 0;
  let lastRawBody: unknown = "";

  for (let keyIdx = 0; keyIdx < keys.length; keyIdx += 1) {
    const apiKey = keys[keyIdx]!;

    while (true) {
      const url = adapter.getRequestUrl(config, false);
      const headers = adapter.buildHeaders(config, apiKey);
      const body = adapter.buildValidationBody(config, compat);

      let resp: BobHttpResponse;
      try {
        resp = await $http.request({
          method: "POST",
          url,
          header: headers,
          body
        });
        if (resp.error) throw resp.error;
      } catch (err) {
        lastError = normalizeUnknownError(err, "无法连接上游服务");
        if (keyIdx + 1 < keys.length) break;
        return { result: false, error: lastError };
      }

      lastStatus = resp.response?.statusCode ?? 0;
      lastRawBody = readHttpErrorBody("", resp);
      if (lastStatus >= 400) {
        lastError = formatHttpError(lastStatus, lastRawBody);

        if (fallbackCount < MAX_FALLBACK_RETRIES) {
          const nextCompat = nextCompatAfterError(compat, config, lastStatus, lastRawBody);
          if (nextCompat) {
            compat = nextCompat;
            fallbackUsed = true;
            fallbackCount += 1;
            continue;
          }
        }

        if (isRetryableKeyStatus(lastStatus) && !isModelNotFoundError(lastStatus, lastRawBody)) {
          recordKeyFailure(apiKey, lastStatus);
          if (keyIdx + 1 < keys.length) break;
        }

        const enriched = await enrichModelNotFoundError(config, lastError, lastStatus, lastRawBody);
        return { result: false, error: enriched };
      }

      const parsed = adapter.parseResponse(resp.data);
      if (parsed.error) {
        return { result: false, error: parsed.error };
      }
      clearKeyFailure(apiKey);
      if (fallbackUsed) {
        saveCompatProfile(config.protocol, config.endpoint, config.model, config.reasoning, compat);
      }
      return {
        result: true,
        thinkChars: parsed.think ? parsed.think.length : 0
      };
    }
  }

  return {
    result: false,
    error: lastError ?? { type: "api", message: "验证失败，请检查配置" }
  };
}

export async function validateConfig(rawOption: PluginRawOptions): Promise<BobValidatePayload> {
  const probe = await probeConfig(rawOption);
  if (probe.result) return { result: true };
  return { result: false, ...(probe.error ? { error: probe.error } : {}) };
}
