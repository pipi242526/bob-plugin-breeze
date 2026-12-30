import type { CompatProfile, ProtocolId, ReasoningLevel } from "./types";

const COMPAT_CACHE_PATH = "$sandbox/compat-cache.json";
const MODELS_CACHE_PATH = "$sandbox/models-cache.json";
const KEY_HEALTH_PATH = "$sandbox/key-health.json";

const COMPAT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const COMPAT_MAX_ENTRIES = 100;

const MODELS_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MODELS_MAX_ENTRIES = 20;

const KEY_HEALTH_MAX_ENTRIES = 40;
const KEY_COOLDOWN_TRANSIENT_MS = 60 * 1000; // 60 s for 429/5xx
const KEY_COOLDOWN_AUTH_MS = 5 * 60 * 1000; // 5 min for 401/403

interface ModelsCacheEntry {
  models: string[];
  updatedAt: number;
}

interface KeyHealthEntry {
  cooldownUntil: number;
  updatedAt: number;
}

function readJsonMap<T extends { updatedAt: number }>(path: string): Record<string, T> {
  try {
    if (typeof $file === "undefined" || !$file.exists(path)) return {};
    const raw = $file.read(path)?.toUTF8();
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, T>;
  } catch {
    return {};
  }
}

function writeJsonMap<T extends { updatedAt: number }>(
  path: string,
  map: Record<string, T>,
  maxEntries: number
): void {
  try {
    if (typeof $file === "undefined" || typeof $data === "undefined") return;
    const entries = Object.entries(map);
    if (entries.length > maxEntries) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
    }
    const trimmed: Record<string, T> = {};
    for (const [k, v] of entries.slice(0, maxEntries)) {
      trimmed[k] = v;
    }
    const data = $data.fromUTF8(JSON.stringify(trimmed));
    $file.write({ data, path });
  } catch {
    // Sandbox persistence errors must never break translation.
  }
}

// Non-reversible FNV-1a 32-bit fingerprint so raw API keys are never persisted to disk
export function fingerprintKey(apiKey: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < apiKey.length; i += 1) {
    hash ^= apiKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `k_${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function buildCompatKey(
  protocol: ProtocolId,
  endpoint: string,
  model: string,
  reasoning: ReasoningLevel = "off"
): string {
  return `${protocol}|${endpoint}|${model}|${reasoning}`;
}

export function loadCompatProfile(
  protocol: ProtocolId,
  endpoint: string,
  model: string,
  reasoning: ReasoningLevel = "off",
  now: number = Date.now()
): CompatProfile {
  const key = buildCompatKey(protocol, endpoint, model, reasoning);
  const map = readJsonMap<CompatProfile>(COMPAT_CACHE_PATH);
  const entry = map[key];
  if (!entry || now - entry.updatedAt > COMPAT_TTL_MS) {
    return { updatedAt: now };
  }
  return entry;
}

export function saveCompatProfile(
  protocol: ProtocolId,
  endpoint: string,
  model: string,
  reasoning: ReasoningLevel,
  profile: CompatProfile,
  now: number = Date.now()
): void {
  const hasFlag =
    profile.dropReasoning ||
    profile.dropTemperature ||
    Boolean(profile.thinkingStyle) ||
    Boolean(profile.geminiThinkingMode) ||
    Boolean(profile.reasoningOffValue);
  if (!hasFlag) return;

  const key = buildCompatKey(protocol, endpoint, model, reasoning);
  const map = readJsonMap<CompatProfile>(COMPAT_CACHE_PATH);
  map[key] = { ...profile, updatedAt: now };
  writeJsonMap(COMPAT_CACHE_PATH, map, COMPAT_MAX_ENTRIES);
}

export function loadModelsCache(
  modelsUrl: string,
  now: number = Date.now()
): string[] | null {
  const map = readJsonMap<ModelsCacheEntry>(MODELS_CACHE_PATH);
  const entry = map[modelsUrl];
  if (!entry || now - entry.updatedAt > MODELS_TTL_MS || !Array.isArray(entry.models)) {
    return null;
  }
  return entry.models;
}

export function saveModelsCache(
  modelsUrl: string,
  models: string[],
  now: number = Date.now()
): void {
  if (models.length === 0) return;
  const map = readJsonMap<ModelsCacheEntry>(MODELS_CACHE_PATH);
  map[modelsUrl] = { models, updatedAt: now };
  writeJsonMap(MODELS_CACHE_PATH, map, MODELS_MAX_ENTRIES);
}

export function recordKeyFailure(
  apiKey: string,
  statusCode: number,
  now: number = Date.now()
): void {
  if (!apiKey) return;
  const fp = fingerprintKey(apiKey);
  const ttl = statusCode === 401 || statusCode === 403 ? KEY_COOLDOWN_AUTH_MS : KEY_COOLDOWN_TRANSIENT_MS;
  const map = readJsonMap<KeyHealthEntry>(KEY_HEALTH_PATH);
  map[fp] = { cooldownUntil: now + ttl, updatedAt: now };
  writeJsonMap(KEY_HEALTH_PATH, map, KEY_HEALTH_MAX_ENTRIES);
}

export function clearKeyFailure(apiKey: string): void {
  if (!apiKey) return;
  const fp = fingerprintKey(apiKey);
  const map = readJsonMap<KeyHealthEntry>(KEY_HEALTH_PATH);
  if (!(fp in map)) return;
  delete map[fp];
  writeJsonMap(KEY_HEALTH_PATH, map, KEY_HEALTH_MAX_ENTRIES);
}

export function orderKeysByHealth(keys: readonly string[], now: number = Date.now()): string[] {
  if (keys.length <= 1) return [...keys];
  const map = readJsonMap<KeyHealthEntry>(KEY_HEALTH_PATH);
  const healthy: string[] = [];
  const cooled: Array<{ key: string; until: number }> = [];
  for (const key of keys) {
    const entry = key ? map[fingerprintKey(key)] : undefined;
    if (entry && entry.cooldownUntil > now) {
      cooled.push({ key, until: entry.cooldownUntil });
    } else {
      healthy.push(key);
    }
  }
  cooled.sort((a, b) => a.until - b.until);
  return [...healthy, ...cooled.map((c) => c.key)];
}

export function clearAllCaches(): void {
  writeJsonMap(COMPAT_CACHE_PATH, {}, COMPAT_MAX_ENTRIES);
  writeJsonMap(MODELS_CACHE_PATH, {}, MODELS_MAX_ENTRIES);
  writeJsonMap(KEY_HEALTH_PATH, {}, KEY_HEALTH_MAX_ENTRIES);
}
