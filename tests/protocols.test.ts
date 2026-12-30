import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config";
import { buildPrompt } from "../src/prompts";
import { getProtocolAdapter } from "../src/protocols";
import type { BobQuery } from "../src/types";

const makeQuery = (text: string): BobQuery => ({
  text,
  from: "en",
  to: "zh-Hans",
  detectFrom: "en",
  detectTo: "zh-Hans",
  onCompletion: () => {}
});

describe("protocol adapters", () => {
  it("builds openai-chat reasoning_effort for arbitrary models and thinking:disabled for DeepSeek/Qwen/GLM", () => {
    const adapter = getProtocolAdapter("openai-chat");
    const gptCfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "k", model: "gpt-6.1-sol", reasoning: "off" });
    const prompt = buildPrompt(gptCfg, makeQuery("hello￼"));
    expect(prompt.sourceText).toBe("hello");
    const gptBody = adapter.buildBody(gptCfg, prompt, { stream: true, compat: { updatedAt: 0 } });
    expect(gptBody.reasoning_effort).toBe("none");

    const dsCfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "k", model: "deepseek-v4.1-flash", reasoning: "off" });
    const dsBody = adapter.buildBody(dsCfg, prompt, { stream: true, compat: { updatedAt: 0 } });
    expect(dsBody.thinking).toEqual({ type: "disabled" });
    expect(dsBody.reasoning_effort).toBeUndefined();

    const kimiCfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "k", model: "kimi-k3.2-flash", reasoning: "off" });
    const kimiBody = adapter.buildBody(kimiCfg, prompt, { stream: true, compat: { updatedAt: 0 } });
    expect(kimiBody.thinking).toEqual({ type: "disabled" });
    expect(kimiBody.reasoning_effort).toBeUndefined();

    const mimoCfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "k", model: "xiaomi/mimo-v2.6-pro", reasoning: "off" });
    expect(adapter.buildBody(mimoCfg, prompt, { stream: true, compat: { updatedAt: 0 } }).thinking).toEqual({ type: "disabled" });

    const hyCfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "k", model: "tencent/hy4-flash", reasoning: "off" });
    expect(adapter.buildBody(hyCfg, prompt, { stream: true, compat: { updatedAt: 0 } }).thinking).toEqual({ type: "disabled" });

    const hybridCfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "k", model: "hybrid-model", reasoning: "off" });
    expect(adapter.buildBody(hybridCfg, prompt, { stream: true, compat: { updatedAt: 0 } }).reasoning_effort).toBe("none");
  });

  it("sets anthropic validation max_tokens strictly greater than thinking budget_tokens", () => {
    const adapter = getProtocolAdapter("anthropic");
    for (const [level, budget] of [
      ["low", 1024],
      ["medium", 2048],
      ["high", 4096]
    ] as const) {
      const cfg = parseConfig({ apiUrl: "", apiKey: "k", model: "claude-sonnet-4-6", reasoning: level });
      const body = adapter.buildValidationBody(cfg, { updatedAt: 0 });
      expect(body.thinking).toEqual({ type: "enabled", budget_tokens: budget });
      expect(Number(body.max_tokens)).toBeGreaterThan(budget);
    }
  });

  it("omits (auto) suffix in polish prompt when detectFrom is auto", () => {
    const cfg = parseConfig({ apiUrl: "", apiKey: "k", model: "claude-sonnet-4-6", mode: "polish" });
    const p = buildPrompt(cfg, {
      text: "hello",
      from: "auto",
      to: "zh-Hans",
      detectFrom: "auto",
      detectTo: "zh-Hans",
      onCompletion: () => {}
    });
    expect(p.system).toContain("strictly in its original language.");
    expect(p.system).not.toContain("(auto)");
  });

  it("builds anthropic body omitting temperature when thinking is enabled", () => {
    const adapter = getProtocolAdapter("anthropic");
    const cfg = parseConfig({ apiUrl: "", apiKey: "k", model: "claude-sonnet-4-6", reasoning: "medium" });
    const body = adapter.buildBody(cfg, buildPrompt(cfg, makeQuery("hi")), {
      stream: true,
      compat: { updatedAt: 0 }
    });
    expect(body.temperature).toBeUndefined();
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
    expect(adapter.parseStreamChunk(undefined, '{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"t"}}')).toEqual({
      think: "t"
    });
  });

  it("builds gemini stream URL, deep-merges generationConfig, and strips models/ prefix", () => {
    const adapter = getProtocolAdapter("gemini");
    const cfg = parseConfig({
      apiUrl: "",
      apiKey: "k",
      model: "gemini-2.5-flash",
      reasoning: "low",
      extraBody: '{"generationConfig":{"topP":0.9}}'
    });
    expect(adapter.getRequestUrl(cfg, true)).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"
    );
    const body = adapter.buildBody(cfg, buildPrompt(cfg, makeQuery("hi")), {
      stream: true,
      compat: { updatedAt: 0 }
    });
    expect(body.generationConfig).toEqual({
      temperature: 0.1,
      thinkingConfig: { thinkingBudget: 512, includeThoughts: true },
      topP: 0.9
    });
    expect(adapter.parseModelsList({ models: [{ name: "models/gemini-2.5-flash" }] })).toEqual([
      "gemini-2.5-flash"
    ]);
    expect(
      adapter.parseResponse({ promptFeedback: { blockReason: "SAFETY" } }).error?.message
    ).toContain("SAFETY");
    expect(
      adapter.parseStreamChunk(undefined, '{"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}').error?.message
    ).toContain("PROHIBITED_CONTENT");
  });

  it("parses openai-responses deltas and reasoning summary", () => {
    const adapter = getProtocolAdapter("openai-responses");
    expect(
      adapter.parseStreamChunk(undefined, '{"type":"response.reasoning_summary_text.delta","delta":"hmm"}')
    ).toEqual({ think: "hmm" });
    expect(
      adapter.parseStreamChunk(undefined, '{"type":"response.output_text.delta","delta":"ok"}')
    ).toEqual({ text: "ok" });
    expect(adapter.parseStreamChunk(undefined, '{"type":"response.completed"}')).toEqual({
      done: true
    });
    expect(adapter.parseStreamChunk(undefined, '{"type":"response.done"}')).toEqual({
      done: true
    });
  });
});
