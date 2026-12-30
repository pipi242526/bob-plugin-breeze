# Breeze · 零思考极简 Bob AI 翻译插件

零运行时依赖、MIT 协议、面向 macOS [Bob](https://bobtranslate.com/) 的极简多协议 AI 翻译插件。

> A lightweight, MIT-licensed, zero-dependency TypeScript translation plugin for Bob with automatic URL completion, true zero-thinking / minimum-effort auto-detection, upstream model discovery, native dictionary cards, and unified dark-charcoal monochrome icons.

![Breeze Preview](./docs/preview.png)

---

## 核心亮点

- **仅 7 项极简设置，开箱即用**：切换 **任务模式** 自动联动名称、图标与内置提示词（`快速翻译` / `精准翻译` / `自然润色` / `智能查词`）。流式输出、Markdown 渲染、Temperature 等进阶项全部自动优化，界面清爽。
- **统一深炭黑单色系图标**：全套 5 枚 macOS 连续曲率超椭圆深炭灰图标 + 钛银白 SF Symbols 线性图形，针对 20pt 列表尺寸光学居中，与「系统翻译」等原生服务视觉和谐。
- **真正极速的「零思考 / 最低思考档」自动探测**：
  - OpenAI / 兼容中转：自动从 `reasoning_effort: "none"` → `"minimal"` → `"low"` 探测，**解析上游 400 提示直跳最低可用档位**（例如部分模型自动直切 `low` 并记住），不盲目回退到较慢的默认 `medium`。
  - DeepSeek / Qwen / GLM / MiniMax：自动按 `thinking: { type: "disabled" }` → `enable_thinking: false` → `reasoning_effort: "none"` → `"low"` 适配。
  - Claude 原生：`thinking: { type: "disabled" }`。
  - Gemini 原生：`thinkingBudget: 0` → `thinkingLevel: "minimal"` → `"low"`。
  - 探测结果按 `(协议, 地址, 模型, 思考档位)` 独立持久化至 `$sandbox/compat-cache.json`（7 天 TTL，绝不缓存译文），高档位报错不会污染极速模式。
  - **极速模式自动隐藏思考框**：即便中转模型仍吐出少量思考内容，极速模式下也不会干扰译文界面。
- **彻底告别 URL 后缀**：
  - 留空：按模型前缀自动匹配官方接口（`claude-*` / `gemini-*` / `deepseek-*` / `glm-*` / `kimi-*` / `qwen*` / `grok-*` / `minimax-*` / `gpt-*`）。
  - 第三方只填域名或 `/v1`：自动补全路径，默认走最稳的 OpenAI Chat；末尾加 `#` 强制原样请求。
  - 本地 `localhost` / `127.0.0.1`（Ollama / LM Studio）：允许 API Key 留空。
  - 自动清理粘贴进来的零宽字符 / 全角空格，多 Key 兼容中文逗号与分号，并带失败冷却健康排序（仅保存不可逆指纹，绝不落盘明文 Key）。
- **上游模型查询 & 实测诊断**：
  - 翻译框输入 `@models`（或 `@models gpt`、`@models!` 强制刷新）实时拉取上游可用模型。
  - 输入 `@ping` 可测试延迟并查看**当前生效的思考档位**与**实测思考输出字数**。
  - 输入 `@reset` 可一键清空参数探测、模型列表与 Key 冷却缓存。
  - 输入 `@help` 可随时查看内置命令说明卡片。
  - 遇到 404 或中转站 500/503 无可用渠道时，自动拉取列表并推荐最相近模型名。
- **原生词典卡片（`toDict`）**：`智能查词` 模式下单词自动返回 Bob 原生词典卡片（音标自动去重斜杠、兼容 Markdown 加粗/列表符号、支持片假名 `ヵ・`、日语读音、常用搭配、例句、用法），整句走高速流式翻译。
- **稳定 & 隐私**：多字节 UTF-8 断包优先字节解码、大小写不敏感 `<result>`/`<think>`/`<thinking>` 提取、空流中断自动切换非流式重试、自动清理网页取词 `￼`、强化粘连标题自动分段、**零原文/Key 日志**。

*(注：Bob 默认开启「去掉 `/*#` 注释符号」会吞掉前导 `/`，因此内置推荐使用 `@models` / `@ping`，同时兼容 `/`、`!`、`:` 前缀。)*

---

## 安装方式

1. 前往 [Releases](https://github.com/pipi242526/bob-plugin-breeze/releases/latest) 下载最新的 `.bobplugin` 安装包。
2. 双击文件即可自动导入 **Bob（≥ 1.15.0）**。
3. 在 **偏好设置 → 服务 → 文本翻译 → 添加 → Breeze** 中选择任务模式，填入 API Key（以及可选的 API 地址与模型名称）即可使用。
4. 支持 Bob 应用内通过根目录 `appcast.json` 自动检查更新。

## 本地开发与验证

```bash
npm install
npm run verify   # 类型检查 + Vitest 单元测试 + 打包 .bobplugin + macOS JSC 实机冒烟测试
```

## License

[MIT](./LICENSE)
