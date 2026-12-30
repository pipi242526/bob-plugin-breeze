import { clearAllCaches, loadCompatProfile } from "./cache";
import {
  describeActiveReasoning,
  executeTranslation,
  fetchModels,
  probeConfig,
  validateConfig
} from "./client";
import { parseConfig } from "./config";
import { normalizeUnknownError } from "./errors";
import { SUPPORTED_LANGUAGES } from "./languages";
import type { BobQuery, BobValidatePayload } from "./types";

function renderMarkdownReply(query: BobQuery, text: string): void {
  query.onCompletion({
    result: {
      from: query.detectFrom,
      to: query.detectTo,
      content: { format: "markdown", text },
      toParagraphs: [text]
    }
  });
}

async function handleModelsCommand(query: BobQuery, rawArg: string, forceRefresh: boolean): Promise<void> {
  const config = parseConfig($option, { requireModel: false });
  const { models, fromCache } = await fetchModels(config, forceRefresh, query.cancelSignal);
  const filter = rawArg.trim().toLowerCase();
  const filtered = filter
    ? models.filter((m) => m.toLowerCase().includes(filter))
    : models;

  const lines: string[] = [];
  lines.push(`### 上游可用模型（${filtered.length} / ${models.length}）`);
  lines.push(
    `- 协议：\`${config.protocol}\` · 来源：${fromCache ? "本地 5 分钟缓存（输入 `@models!` 强制刷新）" : "实时拉取"}`
  );
  if (config.model) {
    lines.push(`- 当前模型：\`${config.model}\``);
  }
  lines.push("");

  if (filtered.length === 0) {
    lines.push(filter ? `未找到包含 \`${rawArg.trim()}\` 的模型。` : "上游返回了空模型列表。");
  } else {
    const shown = filtered.slice(0, 60);
    for (const id of shown) {
      lines.push(`- \`${id}\``);
    }
    if (filtered.length > shown.length) {
      lines.push("");
      lines.push(`> 仅显示前 ${shown.length} 项，可输入 \`@models 关键词\` 缩小范围。`);
    }
  }

  renderMarkdownReply(query, lines.join("\n"));
}

async function handlePingCommand(query: BobQuery): Promise<void> {
  const config = parseConfig($option, { requireModel: true });
  const startedAt = Date.now();
  const res = await probeConfig($option);
  const elapsed = Date.now() - startedAt;

  if (!res.result) {
    query.onCompletion({ error: res.error ?? { type: "api", message: "连通性测试失败" } });
    return;
  }

  const compat = loadCompatProfile(config.protocol, config.endpoint, config.model, config.reasoning);
  const thinkChars = res.thinkChars ?? 0;
  const thinkLine =
    thinkChars === 0
      ? "0 字（真·零思考）"
      : config.reasoning === "off"
        ? `${thinkChars} 字（上游仍有少量思考，极速模式界面已自动隐藏）`
        : `${thinkChars} 字`;

  const lines = [
    "### Breeze 连通性测试通过",
    `- **接口协议**：\`${config.protocol}\``,
    `- **实际地址**：\`${config.endpoint}\``,
    `- **当前模型**：\`${config.model}\``,
    `- **思考模式**：\`${describeActiveReasoning(config, compat)}\``,
    `- **实测思考输出**：${thinkLine}`,
    `- **响应耗时**：**${elapsed} ms**`
  ];
  renderMarkdownReply(query, lines.join("\n"));
}

export function supportLanguages(): string[] {
  return SUPPORTED_LANGUAGES;
}

export function pluginTimeoutInterval(): number {
  return 120;
}

export function pluginValidate(completion: (result: BobValidatePayload) => void): void {
  validateConfig($option)
    .then((res) => completion(res))
    .catch((err) => completion({ result: false, error: normalizeUnknownError(err, "验证失败") }));
}

export function translate(query: BobQuery): void {
  const trimmed = query.text.trim();

  if (/^[/!@:]help$/i.test(trimmed)) {
    renderMarkdownReply(
      query,
      [
        "### Breeze 内置命令",
        "- `@models`：拉取上游可用模型（5 分钟缓存）",
        "- `@models 关键词`：按关键词筛选模型（如 `@models gpt`）",
        "- `@models!`：忽略缓存强制刷新上游模型列表",
        "- `@ping`：测试连通性、响应耗时、生效思考档与思考字数",
        "- `@reset`：清空参数探测、模型列表与多 Key 冷却缓存",
        "- `@help`：显示本帮助卡片",
        "",
        "> 推荐使用 `@` 前缀；同时兼容 `/`、`!`、`:`（Bob 默认会吞掉前导 `/`）。"
      ].join("\n")
    );
    return;
  }

  if (/^[/!@:]reset$/i.test(trimmed)) {
    clearAllCaches();
    renderMarkdownReply(
      query,
      [
        "### Breeze 本地缓存已重置",
        "- 已清空：参数探测缓存（`compat-cache.json`）",
        "- 已清空：模型列表缓存（`models-cache.json`）",
        "- 已清空：多 Key 冷却记录（`key-health.json`）"
      ].join("\n")
    );
    return;
  }

  const modelsMatch = /^[/!@:]models(!)?(?:\s+(.*))?$/i.exec(trimmed);
  if (modelsMatch) {
    const forceRefresh = Boolean(modelsMatch[1]);
    const filter = modelsMatch[2] ?? "";
    handleModelsCommand(query, filter, forceRefresh).catch((err) => {
      query.onCompletion({ error: normalizeUnknownError(err, "获取模型列表失败") });
    });
    return;
  }

  if (/^[/!@:]ping$/i.test(trimmed)) {
    handlePingCommand(query).catch((err) => {
      query.onCompletion({ error: normalizeUnknownError(err, "连通性测试失败") });
    });
    return;
  }

  let config;
  try {
    config = parseConfig($option, { requireModel: true });
  } catch (err) {
    query.onCompletion({ error: normalizeUnknownError(err, "配置错误") });
    return;
  }

  executeTranslation(config, query)
    .then((payload) => query.onCompletion(payload))
    .catch((err) => query.onCompletion({ error: normalizeUnknownError(err, "翻译失败") }));
}
