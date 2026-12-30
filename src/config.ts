import type {
  BobError,
  OutputFormat,
  PluginConfig,
  PluginRawOptions,
  ProtocolId,
  ProtocolOption,
  ReasoningLevel,
  TaskMode
} from "./types";

const VALID_MODES = new Set<TaskMode>(["fast", "accurate", "polish", "dict"]);
const VALID_REASONING = new Set<ReasoningLevel>(["off", "default", "low", "medium", "high"]);
const VALID_PROTOCOLS = new Set<ProtocolOption>([
  "auto",
  "openai-chat",
  "openai-responses",
  "anthropic",
  "gemini"
]);
const VALID_FORMATS = new Set<OutputFormat>(["markdown", "plain"]);

const VERSION_SEGMENT_RE = /\/v\d+(?:alpha|beta)?$/i;
const SCHEME_RE = /^[a-z][a-z\d+.-]*:\/\//i;
const VALID_HTTP_URL_RE = /^https?:\/\/[^/\s?#]+(?:[/?#].*)?$/i;
const LOCAL_HOST_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const LOCAL_BARE_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const AZURE_RE = /^https?:\/\/[^/?#]+\.(?:cognitiveservices|openai|services\.ai)\.azure\.com(?::\d+)?(?:[/?#]|$)/i;
const ANTHROPIC_HOST_RE = /^https?:\/\/api\.anthropic\.com(?::\d+)?(?:[/?#]|$)/i;
const GEMINI_HOST_RE = /^https?:\/\/generativelanguage\.googleapis\.com(?::\d+)?(?:[/?#]|$)/i;

const INVISIBLE_TRIM_RE = /^[\s\u200B-\u200D\uFEFF\u3000]+|[\s\u200B-\u200D\uFEFF\u3000]+$/g;

function cleanInput(raw: string | undefined): string {
  return (raw ?? "").replace(INVISIBLE_TRIM_RE, "");
}

function paramError(message: string, addition?: string): BobError {
  return {
    type: "param",
    message: `配置错误：${message}`,
    ...(addition ? { addition } : {})
  };
}

export function isLocalHostUrl(url: string): boolean {
  return LOCAL_HOST_RE.test(url);
}

export function isAzureUrl(url: string): boolean {
  return AZURE_RE.test(url) || /^https?:\/\/[^?#]*\/openai\/deployments\//i.test(url);
}

export interface UrlParts {
  base: string;
  query: string;
  exact: boolean;
}

export function parseUrlParts(raw: string): UrlParts {
  let trimmed = cleanInput(raw);
  const exact = trimmed.endsWith("#");
  if (exact) {
    trimmed = cleanInput(trimmed.slice(0, -1));
  }
  if (!trimmed) {
    throw paramError("API 地址格式不正确", "请填写有效域名或完整 URL。");
  }

  let withScheme = trimmed;
  if (!SCHEME_RE.test(withScheme)) {
    withScheme = LOCAL_BARE_RE.test(withScheme)
      ? `http://${withScheme}`
      : `https://${withScheme}`;
  }
  if (!VALID_HTTP_URL_RE.test(withScheme)) {
    throw paramError("API 地址格式不正确", "仅支持 http:// 或 https:// 地址，且不要包含空格。");
  }

  const qIdx = withScheme.indexOf("?");
  const rawBase = qIdx === -1 ? withScheme : withScheme.slice(0, qIdx);
  const query = qIdx === -1 ? "" : withScheme.slice(qIdx + 1).replace(/#.*$/, "");
  const base = rawBase.replace(/#.*$/, "").replace(/\/+$/, "");
  return { base, query, exact };
}

export function joinUrl(base: string, query: string): string {
  return query ? `${base}?${query}` : base;
}

function getOfficialRoute(model: string): { base: string; protocol: ProtocolId } {
  const lower = cleanInput(model).toLowerCase();
  const bare = lower.replace(
    /^(?:openai|anthropic|google|deepseek|zhipu|moonshot|qwen|alibaba|x-ai|xai|minimax)\//,
    ""
  );
  if (bare.startsWith("claude-")) {
    return { base: "https://api.anthropic.com/v1/messages", protocol: "anthropic" };
  }
  if (bare.startsWith("gemini-")) {
    return { base: "https://generativelanguage.googleapis.com/v1beta/models", protocol: "gemini" };
  }
  if (bare.startsWith("deepseek-")) {
    return { base: "https://api.deepseek.com/v1/chat/completions", protocol: "openai-chat" };
  }
  if (bare.startsWith("glm-")) {
    return { base: "https://open.bigmodel.cn/api/paas/v4/chat/completions", protocol: "openai-chat" };
  }
  if (bare.startsWith("kimi-") || bare.startsWith("moonshot-")) {
    return { base: "https://api.moonshot.cn/v1/chat/completions", protocol: "openai-chat" };
  }
  if (bare.startsWith("qwen")) {
    return {
      base: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      protocol: "openai-chat"
    };
  }
  if (bare.startsWith("grok-")) {
    return { base: "https://api.x.ai/v1/chat/completions", protocol: "openai-chat" };
  }
  if (bare.startsWith("minimax-")) {
    return { base: "https://api.minimax.io/v1/chat/completions", protocol: "openai-chat" };
  }
  return { base: "https://api.openai.com/v1/chat/completions", protocol: "openai-chat" };
}

function detectProtocolFromSuffix(base: string): ProtocolId | null {
  if (base.endsWith("/chat/completions")) return "openai-chat";
  if (base.endsWith("/responses")) return "openai-responses";
  if (base.endsWith("/messages")) return "anthropic";
  if (
    base.endsWith("/models") ||
    /:(?:streamGenerateContent|generateContent)$/i.test(base)
  ) {
    return "gemini";
  }
  return null;
}

function appendProtocolPath(base: string, protocol: ProtocolId): string {
  const existing = detectProtocolFromSuffix(base);
  if (existing === protocol) return base;

  // Strip trailing Gemini action suffix when normalizing
  const clean = base.replace(/\/[^/]+:(?:streamGenerateContent|generateContent)$/i, "");
  const hasVersion = VERSION_SEGMENT_RE.test(clean);

  switch (protocol) {
    case "openai-chat":
      if (clean.endsWith("/chat/completions")) return clean;
      if (clean.endsWith("/responses")) return clean.slice(0, -"/responses".length) + "/chat/completions";
      return hasVersion ? `${clean}/chat/completions` : `${clean}/v1/chat/completions`;
    case "openai-responses":
      if (clean.endsWith("/responses")) return clean;
      if (clean.endsWith("/chat/completions")) {
        return clean.slice(0, -"/chat/completions".length) + "/responses";
      }
      return hasVersion ? `${clean}/responses` : `${clean}/v1/responses`;
    case "anthropic":
      if (clean.endsWith("/messages")) return clean;
      return hasVersion ? `${clean}/messages` : `${clean}/v1/messages`;
    case "gemini":
      if (clean.endsWith("/models")) return clean;
      return hasVersion ? `${clean}/models` : `${clean}/v1beta/models`;
  }
}

export function deriveModelsUrl(endpoint: string, protocol: ProtocolId): string {
  const { base, query } = parseUrlParts(endpoint);
  let modelsBase: string;
  switch (protocol) {
    case "openai-chat":
      if (base.endsWith("/chat/completions")) {
        modelsBase = base.slice(0, -"/chat/completions".length) + "/models";
      } else if (VERSION_SEGMENT_RE.test(base)) {
        modelsBase = `${base}/models`;
      } else {
        modelsBase = `${base}/v1/models`;
      }
      break;
    case "openai-responses":
      if (base.endsWith("/responses")) {
        modelsBase = base.slice(0, -"/responses".length) + "/models";
      } else if (VERSION_SEGMENT_RE.test(base)) {
        modelsBase = `${base}/models`;
      } else {
        modelsBase = `${base}/v1/models`;
      }
      break;
    case "anthropic":
      if (base.endsWith("/messages")) {
        modelsBase = base.slice(0, -"/messages".length) + "/models";
      } else if (VERSION_SEGMENT_RE.test(base)) {
        modelsBase = `${base}/models`;
      } else {
        modelsBase = `${base}/v1/models`;
      }
      break;
    case "gemini": {
      const stripped = base.replace(/\/[^/]+:(?:streamGenerateContent|generateContent)$/i, "");
      modelsBase = stripped.endsWith("/models")
        ? stripped
        : VERSION_SEGMENT_RE.test(stripped)
          ? `${stripped}/models`
          : `${stripped}/v1beta/models`;
      break;
    }
  }
  return joinUrl(modelsBase, query);
}

export interface ResolvedEndpoint {
  protocol: ProtocolId;
  endpoint: string;
  modelsUrl: string;
  isAzure: boolean;
  isLocal: boolean;
}

export function resolveEndpointAndProtocol(
  rawUrl: string,
  protocolOpt: ProtocolOption,
  model: string
): ResolvedEndpoint {
  const trimmedUrl = cleanInput(rawUrl);
  if (!trimmedUrl) {
    const official = getOfficialRoute(model);
    const protocol = protocolOpt === "auto" ? official.protocol : protocolOpt;
    const base =
      protocol === official.protocol ? official.base : appendProtocolPath(
        official.base.replace(/\/(?:chat\/completions|responses|messages|models)$/i, ""),
        protocol
      );
    return {
      protocol,
      endpoint: base,
      modelsUrl: deriveModelsUrl(base, protocol),
      isAzure: false,
      isLocal: false
    };
  }

  const parts = parseUrlParts(trimmedUrl);
  const suffixProtocol = detectProtocolFromSuffix(parts.base);

  let protocol: ProtocolId;
  if (protocolOpt !== "auto") {
    protocol = protocolOpt;
  } else if (suffixProtocol) {
    protocol = suffixProtocol;
  } else if (ANTHROPIC_HOST_RE.test(parts.base)) {
    protocol = "anthropic";
  } else if (GEMINI_HOST_RE.test(parts.base)) {
    protocol = "gemini";
  } else {
    // Crucial default: third-party relays default to the most compatible Chat Completions protocol.
    protocol = "openai-chat";
  }

  let finalBase = parts.base;
  if (protocol === "gemini") {
    // Always normalize Gemini action endpoint so stream/non-stream URL builders stay consistent
    finalBase = finalBase.replace(/\/[^/]+:(?:streamGenerateContent|generateContent)$/i, "");
    if (!parts.exact && !finalBase.endsWith("/models")) {
      finalBase = appendProtocolPath(finalBase, "gemini");
    }
  } else if (!parts.exact) {
    finalBase = appendProtocolPath(finalBase, protocol);
  }

  const endpoint = joinUrl(finalBase, parts.query);
  return {
    protocol,
    endpoint,
    modelsUrl: deriveModelsUrl(endpoint, protocol),
    isAzure: isAzureUrl(endpoint),
    isLocal: isLocalHostUrl(endpoint)
  };
}

function parseJsonObject<T extends Record<string, unknown>>(
  raw: string | undefined,
  fieldLabel: string
): T {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return {} as T;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw paramError(`${fieldLabel} 不是有效的 JSON`, "请检查引号、逗号和花括号格式。");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw paramError(`${fieldLabel} 必须是 JSON 对象`, '示例：{"top_p": 0.9}');
  }
  return parsed as T;
}

function parseTemperature(raw: string | undefined): number | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 2) {
    throw paramError("Temperature 须为 0 到 2 之间的数字", "留空将按任务模式自动设置。");
  }
  return num;
}

export function parseConfig(
  rawOption: PluginRawOptions,
  opts?: { requireModel?: boolean }
): PluginConfig {
  const requireModel = opts?.requireModel ?? true;
  const modeRaw = (rawOption.mode ?? "fast") as TaskMode;
  const mode: TaskMode = VALID_MODES.has(modeRaw) ? modeRaw : "fast";

  const reasoningRaw = (rawOption.reasoning ?? "off") as ReasoningLevel;
  const reasoning: ReasoningLevel = VALID_REASONING.has(reasoningRaw) ? reasoningRaw : "off";

  const protocolRaw = (rawOption.protocol ?? "auto") as ProtocolOption;
  const protocolOpt: ProtocolOption = VALID_PROTOCOLS.has(protocolRaw) ? protocolRaw : "auto";

  const outputRaw = (rawOption.outputFormat ?? "markdown") as OutputFormat;
  const outputFormat: OutputFormat = VALID_FORMATS.has(outputRaw) ? outputRaw : "markdown";

  const model = cleanInput(rawOption.model);
  if (requireModel && !model) {
    throw paramError(
      "请填写模型名称",
      "可输入如 deepseek-chat / claude-sonnet-4-6 / gemini-2.5-flash，或在翻译框输入 @models 查询可用模型。"
    );
  }

  const resolved = resolveEndpointAndProtocol(rawOption.apiUrl ?? "", protocolOpt, model);

  const apiKeys = (rawOption.apiKey ?? "")
    .split(/[\n,，;；]/)
    .map((k) => cleanInput(k))
    .filter(Boolean);
  if (apiKeys.length === 0 && !resolved.isLocal) {
    throw {
      type: "secretKey",
      message: "配置错误：请填写 API Key",
      addition: "多个 Key 可用英文逗号分隔；localhost 本地模型可留空。"
    } satisfies BobError;
  }

  const extraHeadersRaw = parseJsonObject<Record<string, unknown>>(
    rawOption.extraHeaders,
    "额外请求头 JSON"
  );
  const extraHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(extraHeadersRaw)) {
    if (v !== undefined && v !== null) {
      extraHeaders[k] = String(v);
    }
  }

  return {
    mode,
    protocol: resolved.protocol,
    endpoint: resolved.endpoint,
    modelsUrl: resolved.modelsUrl,
    isAzure: resolved.isAzure,
    isLocal: resolved.isLocal,
    apiKeys,
    model,
    reasoning,
    stream: (rawOption.stream ?? "enable") !== "disable",
    outputFormat,
    temperature: parseTemperature(rawOption.temperature),
    customPrompt: (rawOption.customPrompt ?? "").trim(),
    extraBody: parseJsonObject<Record<string, unknown>>(rawOption.extraBody, "额外请求体 JSON"),
    extraHeaders
  };
}

export function getEffectiveTemperature(config: PluginConfig): number {
  if (config.temperature !== null) return config.temperature;
  return config.mode === "polish" ? 0.3 : 0.1;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepMerge(
  target: Record<string, unknown>,
  override: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(override)) {
    const existing = out[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      out[key] = deepMerge(existing, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
