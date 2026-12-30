import { beforeEach, describe, expect, it, vi } from "vitest";
import { pluginTimeoutInterval, supportLanguages, translate } from "../src/index";
import type { BobCompletionPayload } from "../src/types";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

describe("plugin entry integration", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal("$file", { exists: () => false, read: () => undefined, write: () => true });
    vi.stubGlobal("$data", {
      fromUTF8: (s: string) => ({ toByteArray: () => Array.from(encoder.encode(s)), toUTF8: () => s }),
      fromByteArray: (b: number[]) => ({
        toByteArray: () => b,
        toUTF8: () => {
          try {
            return decoder.decode(new Uint8Array(b));
          } catch {
            return undefined;
          }
        }
      })
    });
    vi.stubGlobal("$log", { info: vi.fn(), error: vi.fn() });
  });

  it("exports supportLanguages and timeout interval", () => {
    expect(supportLanguages()).toContain("ja");
    expect(supportLanguages()).toContain("zh-Hans");
    expect(pluginTimeoutInterval()).toBe(120);
  });

  it("handles /models and /ping slash commands without requiring translation prompt", async () => {
    vi.stubGlobal("$option", {
      apiUrl: "https://relay.example.com",
      apiKey: "sk-test",
      model: "gpt-4o-mini"
    });
    vi.stubGlobal("$http", {
      request: vi.fn().mockImplementation(async (req: { method: string }) => {
        if (req.method === "GET") {
          return { response: { statusCode: 200 }, data: { data: [{ id: "gpt-4o-mini" }, { id: "gemini-2.5-flash" }] } };
        }
        return {
          response: { statusCode: 200 },
          data: { choices: [{ finish_reason: "stop", message: { content: "OK" } }] }
        };
      }),
      streamRequest: vi.fn()
    });

    const modelsPayload = await new Promise<BobCompletionPayload>((resolve) => {
      translate({
        text: "/models",
        from: "auto",
        to: "zh-Hans",
        detectFrom: "en",
        detectTo: "zh-Hans",
        onCompletion: resolve
      });
    });
    expect(modelsPayload.result?.content?.text).toContain("gpt-4o-mini");
    expect(modelsPayload.result?.content?.text).toContain("gemini-2.5-flash");

    const pingPayload = await new Promise<BobCompletionPayload>((resolve) => {
      translate({
        text: "/ping",
        from: "auto",
        to: "zh-Hans",
        detectFrom: "en",
        detectTo: "zh-Hans",
        onCompletion: resolve
      });
    });
    expect(pingPayload.result?.content?.text).toContain("连通性测试通过");
    expect(pingPayload.result?.content?.text).toContain("实测思考输出");
    expect(pingPayload.result?.content?.text).toContain("真·零思考");

    const resetPayload = await new Promise<BobCompletionPayload>((resolve) => {
      translate({
        text: "@reset",
        from: "auto",
        to: "zh-Hans",
        detectFrom: "en",
        detectTo: "zh-Hans",
        onCompletion: resolve
      });
    });
    expect(resetPayload.result?.content?.text).toContain("本地缓存已重置");

    const atModelsPayload = await new Promise<BobCompletionPayload>((resolve) => {
      translate({
        text: "@models gpt",
        from: "auto",
        to: "zh-Hans",
        detectFrom: "en",
        detectTo: "zh-Hans",
        onCompletion: resolve
      });
    });
    expect(atModelsPayload.result?.content?.text).toContain("gpt-4o-mini");
    expect(atModelsPayload.result?.content?.text).not.toContain("gemini-2.5-flash");

    const atModelsRefreshPayload = await new Promise<BobCompletionPayload>((resolve) => {
      translate({
        text: "@models!",
        from: "auto",
        to: "zh-Hans",
        detectFrom: "en",
        detectTo: "zh-Hans",
        onCompletion: resolve
      });
    });
    expect(atModelsRefreshPayload.result?.content?.text).toContain("实时拉取");

    const bangPingPayload = await new Promise<BobCompletionPayload>((resolve) => {
      translate({
        text: "!ping",
        from: "auto",
        to: "zh-Hans",
        detectFrom: "en",
        detectTo: "zh-Hans",
        onCompletion: resolve
      });
    });
    expect(bangPingPayload.result?.content?.text).toContain("连通性测试通过");

    const helpPayload = await new Promise<BobCompletionPayload>((resolve) => {
      translate({
        text: "@help",
        from: "auto",
        to: "zh-Hans",
        detectFrom: "en",
        detectTo: "zh-Hans",
        onCompletion: resolve
      });
    });
    const helpText = helpPayload.result?.content?.text ?? "";
    expect(helpText).toContain("@models");
    expect(helpText).toContain("@ping");
    expect(helpText).toContain("@reset");
    expect(helpText).toContain("@help");
  });

  it("reports clear incomplete-stream error when connection drops before completion", async () => {
    vi.stubGlobal("$option", {
      apiUrl: "https://relay.example.com",
      apiKey: "sk-test",
      model: "gpt-4o-mini",
      stream: "enable"
    });
    vi.stubGlobal("$http", {
      request: vi.fn(),
      streamRequest: (req: { streamHandler: (c: { text: string }) => void; handler: (r: { response: { statusCode: number } }) => void }) => {
        req.streamHandler({ text: 'data: {"choices":[{"delta":{"content":"<result>截"}}]}\n\n' });
        req.handler({ response: { statusCode: 200 } });
      }
    });

    const payload = await new Promise<BobCompletionPayload>((resolve) => {
      translate({
        text: "deadline",
        from: "en",
        to: "zh-Hans",
        detectFrom: "en",
        detectTo: "zh-Hans",
        onCompletion: resolve
      });
    });
    expect(payload.error?.message).toContain("不完整");
    expect(payload.error?.addition).not.toContain("流式输出");
  });
});
