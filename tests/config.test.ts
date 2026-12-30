import { describe, expect, it } from "vitest";
import { deepMerge, parseConfig, resolveEndpointAndProtocol } from "../src/config";

describe("resolveEndpointAndProtocol", () => {
  it("routes blank URL to official APIs by model prefix", () => {
    expect(resolveEndpointAndProtocol("", "auto", "gpt-4o-mini")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://api.openai.com/v1/chat/completions",
      modelsUrl: "https://api.openai.com/v1/models"
    });
    expect(resolveEndpointAndProtocol("", "auto", "claude-sonnet-4-6")).toMatchObject({
      protocol: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      modelsUrl: "https://api.anthropic.com/v1/models"
    });
    expect(resolveEndpointAndProtocol("", "auto", "gemini-2.5-flash")).toMatchObject({
      protocol: "gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/models",
      modelsUrl: "https://generativelanguage.googleapis.com/v1beta/models"
    });
    expect(resolveEndpointAndProtocol("", "auto", "deepseek-chat")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://api.deepseek.com/v1/chat/completions"
    });
    expect(resolveEndpointAndProtocol("", "auto", "glm-5.3-flash")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://open.bigmodel.cn/api/paas/v4/chat/completions"
    });
    expect(resolveEndpointAndProtocol("", "auto", "kimi-k3.2-flash")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://api.moonshot.cn/v1/chat/completions"
    });
    expect(resolveEndpointAndProtocol("", "auto", "qwen3.8-max")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
    });
    expect(resolveEndpointAndProtocol("", "auto", "grok-4.5")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://api.x.ai/v1/chat/completions"
    });
    expect(resolveEndpointAndProtocol("", "auto", "google/gemini-2.5-flash")).toMatchObject({
      protocol: "gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/models"
    });
    expect(resolveEndpointAndProtocol("", "auto", "anthropic/claude-sonnet-4-6")).toMatchObject({
      protocol: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages"
    });
  });

  it("auto-completes third-party domains without duplicating /v1 or /v4", () => {
    expect(resolveEndpointAndProtocol("https://relay.example.com", "auto", "claude-sonnet-4-6")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://relay.example.com/v1/chat/completions",
      modelsUrl: "https://relay.example.com/v1/models"
    });
    expect(resolveEndpointAndProtocol("https://relay.example.com/v1/", "auto", "gpt-6.1-sol")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://relay.example.com/v1/chat/completions",
      modelsUrl: "https://relay.example.com/v1/models"
    });
    expect(resolveEndpointAndProtocol("https://open.bigmodel.cn/api/paas/v4", "auto", "glm-4")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
      modelsUrl: "https://open.bigmodel.cn/api/paas/v4/models"
    });
  });

  it("respects trailing # to disable suffix completion and preserves query strings", () => {
    expect(resolveEndpointAndProtocol("https://custom.example.com/api/chat#", "auto", "m")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "https://custom.example.com/api/chat"
    });
    expect(
      resolveEndpointAndProtocol("https://my.openai.azure.com/openai/deployments/gpt?api-version=2025-01-01", "auto", "gpt")
    ).toMatchObject({
      isAzure: true,
      endpoint: "https://my.openai.azure.com/openai/deployments/gpt/v1/chat/completions?api-version=2025-01-01"
    });
  });

  it("defaults bare localhost to http and detects local host", () => {
    expect(resolveEndpointAndProtocol("localhost:11434", "auto", "qwen3:4b")).toMatchObject({
      protocol: "openai-chat",
      endpoint: "http://localhost:11434/v1/chat/completions",
      isLocal: true
    });
  });

  it("normalizes gemini action URLs cleanly", () => {
    expect(
      resolveEndpointAndProtocol(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?key=abc",
        "auto",
        "gemini-2.5-flash"
      )
    ).toMatchObject({
      protocol: "gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/models?key=abc",
      modelsUrl: "https://generativelanguage.googleapis.com/v1beta/models?key=abc"
    });
  });
});

describe("parseConfig", () => {
  it("allows empty API key for localhost Ollama and empty model when requireModel=false", () => {
    const cfg = parseConfig(
      { apiUrl: "http://127.0.0.1:11434", model: "" },
      { requireModel: false }
    );
    expect(cfg.isLocal).toBe(true);
    expect(cfg.apiKeys).toEqual([]);
    expect(cfg.endpoint).toBe("http://127.0.0.1:11434/v1/chat/completions");
  });

  it("splits comma/newline/Chinese-comma/semicolon keys and strips invisible chars", () => {
    const cfg = parseConfig({
      apiUrl: "\u200Bhttps://relay.example.com\u3000",
      apiKey: "sk-1， sk-2；\nsk-3\uFEFF",
      model: "\u200Bgpt-4o-mini\u3000",
      temperature: "0.2",
      extraBody: '{"top_p": 0.9}',
      extraHeaders: '{"X-Test": 123}'
    });
    expect(cfg.endpoint).toBe("https://relay.example.com/v1/chat/completions");
    expect(cfg.model).toBe("gpt-4o-mini");
    expect(cfg.apiKeys).toEqual(["sk-1", "sk-2", "sk-3"]);
    expect(cfg.temperature).toBe(0.2);
    expect(cfg.extraBody).toEqual({ top_p: 0.9 });
    expect(cfg.extraHeaders).toEqual({ "X-Test": "123" });
  });

  it("rejects invalid JSON, out-of-range temperature, and missing remote API key", () => {
    expect(() =>
      parseConfig({ apiUrl: "https://relay.example.com", model: "gpt-4o-mini" })
    ).toThrow();
    expect(() =>
      parseConfig({ apiUrl: "https://relay.example.com", apiKey: "k", model: "m", temperature: "3" })
    ).toThrow();
    expect(() =>
      parseConfig({ apiUrl: "https://relay.example.com", apiKey: "k", model: "m", extraBody: "[1,2]" })
    ).toThrow();
  });

  it("deep-merges nested JSON objects", () => {
    expect(
      deepMerge(
        { generationConfig: { temperature: 0.1, thinkingConfig: { thinkingBudget: 0 } } },
        { generationConfig: { topP: 0.8 } }
      )
    ).toEqual({
      generationConfig: { temperature: 0.1, thinkingConfig: { thinkingBudget: 0 }, topP: 0.8 }
    });
  });
});
