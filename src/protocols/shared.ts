import { isPlainObject } from "../config";
import type { BobError, PluginConfig } from "../types";

export function buildOpenAiAuthHeaders(
  config: PluginConfig,
  apiKey: string
): Record<string, string> {
  const auth: Record<string, string> = {};
  if (apiKey) {
    if (config.isAzure) auth["api-key"] = apiKey;
    else auth["Authorization"] = `Bearer ${apiKey}`;
  }
  return {
    "Content-Type": "application/json",
    ...auth,
    ...config.extraHeaders
  };
}

export function readOpenAiStyleError(obj: Record<string, unknown>): BobError | undefined {
  if (!isPlainObject(obj.error)) return undefined;
  const code = typeof obj.error.code === "string" ? obj.error.code : "";
  const type = typeof obj.error.type === "string" ? obj.error.type : "";
  const message = typeof obj.error.message === "string" ? obj.error.message : "API 请求失败";
  const isAuth = code.includes("api_key") || /authentication|permission/i.test(type);
  const meta = [code && `code: ${code}`, type && `type: ${type}`].filter(Boolean).join(", ");
  return {
    type: isAuth ? "secretKey" : "api",
    message,
    ...(meta ? { addition: meta } : {})
  };
}

export function parseStandardModelsList(data: unknown): string[] {
  if (!isPlainObject(data) || !Array.isArray(data.data)) return [];
  const ids: string[] = [];
  for (const item of data.data) {
    if (isPlainObject(item) && typeof item.id === "string" && item.id.trim()) {
      ids.push(item.id.trim());
    }
  }
  return ids;
}
