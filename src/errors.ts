import { isPlainObject } from "./config";
import type { BobError } from "./types";

function truncate(text: string, maxLen: number = 220): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

export function isBobError(value: unknown): value is BobError {
  return (
    isPlainObject(value) &&
    typeof value.type === "string" &&
    typeof value.message === "string"
  );
}

export function extractRawErrorCode(raw: unknown): string {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return extractRawErrorCode(parsed);
    } catch {
      return "";
    }
  }
  if (!isPlainObject(raw)) return "";
  const errObj = isPlainObject(raw.error) ? raw.error : null;
  if (errObj && typeof errObj.code === "string") return errObj.code.trim().toLowerCase();
  if (typeof raw.code === "string") return raw.code.trim().toLowerCase();
  return "";
}

export function extractRawErrorMessage(raw: unknown): string {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return extractRawErrorMessage(parsed);
    } catch {
      return raw.startsWith("<") ? "" : truncate(raw);
    }
  }
  if (!isPlainObject(raw)) return "";
  const errObj = isPlainObject(raw.error) ? raw.error : null;
  const candidates = [
    errObj?.message,
    raw.message,
    typeof raw.error === "string" ? raw.error : undefined
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return truncate(c);
  }
  return "";
}

export function normalizeUnknownError(err: unknown, fallback = "请求失败，请稍后重试"): BobError {
  if (isBobError(err)) return err;
  if (err instanceof Error) {
    return {
      type: "network",
      message: err.message || fallback
    };
  }
  if (typeof err === "string") {
    return { type: "network", message: err || fallback };
  }
  if (isPlainObject(err)) {
    const msg =
      typeof err.localizedDescription === "string"
        ? err.localizedDescription
        : typeof err.message === "string"
          ? err.message
          : fallback;
    return { type: "network", message: msg };
  }
  return { type: "unknown", message: fallback };
}

export function formatHttpError(
  statusCode: number,
  rawBody: unknown,
  parsedError?: BobError
): BobError {
  const detail = parsedError?.message || extractRawErrorMessage(rawBody);
  const additionBase = [
    `HTTP ${statusCode}`,
    parsedError?.addition,
    detail && detail !== parsedError?.message ? detail : undefined
  ]
    .filter(Boolean)
    .join(" · ");

  if (statusCode === 401 || statusCode === 403) {
    return {
      type: "secretKey",
      message: "API Key 无效、已过期或无权访问该模型",
      addition: `${additionBase || `HTTP ${statusCode}`} · 中转站请确认该 Key 已勾选当前模型权限`
    };
  }

  if (statusCode === 404) {
    return {
      type: "api",
      message: "接口路径或模型不存在（可在翻译框输入 @models 查看可用模型）",
      addition: additionBase || `HTTP 404`
    };
  }

  if (statusCode === 429) {
    return {
      type: "api",
      message: "请求过于频繁或额度已耗尽",
      addition: additionBase || `HTTP 429`
    };
  }

  if (statusCode >= 500) {
    if (isModelNotFoundError(statusCode, rawBody)) {
      return {
        type: "api",
        message: "当前模型暂无可用渠道或不存在（可在翻译框输入 @models 查看可用模型）",
        addition: additionBase || `HTTP ${statusCode}`
      };
    }
    return {
      type: "api",
      message: "上游服务暂时异常，请稍后重试",
      addition: additionBase || `HTTP ${statusCode}`
    };
  }

  return {
    type: parsedError?.type ?? "api",
    message: detail || `HTTP ${statusCode} 请求失败`,
    ...(additionBase ? { addition: additionBase } : {})
  };
}

export function isRetryableKeyStatus(statusCode: number): boolean {
  return (
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 429 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504
  );
}

export function isModelNotFoundError(statusCode: number, rawBody: unknown): boolean {
  if (statusCode === 404) return true;
  const code = extractRawErrorCode(rawBody);
  const msg = extractRawErrorMessage(rawBody).toLowerCase();
  if (code === "model_not_found" || code === "get_channel_failed") return true;
  if (/no available channel for model|可用渠道不存在/.test(msg)) {
    return true;
  }
  if (statusCode === 400 || statusCode === 422) {
    return /model.*(?:not found|does not exist|invalid|unsupported|unknown)|unknown model|invalid model/.test(
      msg
    );
  }
  return false;
}

export type ParamFallbackKind = "temperature" | "reasoning" | "thinking" | null;

export function classifyParamFallbackError(
  statusCode: number,
  rawBody: unknown
): ParamFallbackKind {
  if (statusCode !== 400 && statusCode !== 422) return null;
  const msg = extractRawErrorMessage(rawBody).toLowerCase();
  if (!msg) return null;

  if (
    /temperature/.test(msg) &&
    /(unsupported|not support|unknown|invalid|unrecognized|not allowed|must be|only the default|cannot be set|unexpected)/.test(
      msg
    )
  ) {
    return "temperature";
  }

  if (
    /(reasoning_effort|reasoning\.effort|reasoning)/.test(msg) &&
    /(unsupported|not support|unknown|invalid|unrecognized|not allowed|unexpected|extra_forbidden|enum|none|minimal)/.test(
      msg
    )
  ) {
    return "reasoning";
  }

  if (
    /(thinking|thinkingconfig|thinking_config|thinkingbudget|thinkinglevel|budget_tokens|enable_thinking)/.test(msg) &&
    /(unsupported|not support|unknown|invalid|unrecognized|not allowed|unexpected|extra_forbidden|enum|zero)/.test(
      msg
    )
  ) {
    return "thinking";
  }

  return null;
}

export function extractMinimumAllowedEffort(rawBody: unknown): "none" | "minimal" | "low" | null {
  const msg = extractRawErrorMessage(rawBody).toLowerCase();
  if (!msg) return null;
  const match = /(?:use|supported|allowed|one of|valid)(?:\s+(?:values?|options?|are|include|:))*\s*[:;]?\s*([^\n.;)]+)/.exec(msg);
  if (!match) return null;
  const allowed = match[1] ?? "";
  if (/\bnone\b/.test(allowed)) return "none";
  if (/\bminimal\b/.test(allowed)) return "minimal";
  if (/\blow\b/.test(allowed)) return "low";
  return null;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n]!;
}

export function suggestClosestModels(
  input: string,
  candidates: readonly string[],
  limit: number = 5
): string[] {
  const target = input.trim().toLowerCase();
  if (!target || candidates.length === 0) return [];

  const tokens = target.split(/[-_./:\s]+/).filter(Boolean);
  const scored = candidates
    .map((candidate) => {
      const lower = candidate.toLowerCase();
      let score = levenshtein(target, lower);
      if (lower.includes(target) || target.includes(lower)) score -= 6;
      for (const tok of tokens) {
        if (tok.length >= 2 && lower.includes(tok)) score -= 2;
      }
      return { candidate, score };
    })
    .sort((a, b) => a.score - b.score || a.candidate.localeCompare(b.candidate));

  return scored.slice(0, limit).map((s) => s.candidate);
}
