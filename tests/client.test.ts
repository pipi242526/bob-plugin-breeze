import { beforeEach, describe, expect, it, vi } from "vitest";
import { describeActiveReasoning, executeTranslation, fetchModels, validateConfig } from "../src/client";
import { parseConfig } from "../src/config";
import { extractMinimumAllowedEffort } from "../src/errors";
import type { BobQuery } from "../src/types";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function installBobMocks() {
  const store: Record<string, string> = {};
  const toData = (s: string) => ({
    toByteArray: () => Array.from(encoder.encode(s)),
    toUTF8: () => s
  });

  vi.stubGlobal("$data", {
    fromUTF8: toData,
    fromByteArray: (bytes: number[]) => ({
      toByteArray: () => bytes,
      toUTF8: () => {
        try {
          return decoder.decode(new Uint8Array(bytes));
        } catch {
          return undefined;
        }
      }
    })
  });
  vi.stubGlobal("$file", {
    exists: (p: string) => p in store,
    read: (p: string) => (p in store ? toData(store[p]!) : undefined),
    write: (opts: { data: { toUTF8(): string }; path: string }) => {
      store[opts.path] = opts.data.toUTF8();
      return true;
    }
  });
  vi.stubGlobal("$log", { info: vi.fn(), error: vi.fn() });
  return { store };
}

const makeQuery = (text: string): BobQuery => ({
  text,
  from: "en",
  to: "zh-Hans",
  detectFrom: "en",
  detectTo: "zh-Hans",
  onCompletion: () => {}
});

describe("client flows", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("auto-downgrades unsupported temperature on 400 and persists compat profile", async () => {
    const { store } = installBobMocks();
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({
        response: { statusCode: 400 },
        data: { error: { message: "Unsupported value: temperature only supports the default" } }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>你好</result>" } }] }
      });

    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const cfg = parseConfig({
      apiUrl: "https://relay.example.com",
      apiKey: "sk-test",
      model: "gpt-reasoner",
      stream: "disable"
    });
    const res = await executeTranslation(cfg, makeQuery("hello"));
    expect(res.result?.content?.text).toBe("你好");
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock.mock.calls[0]![0].body.temperature).toBe(0.1);
    expect(requestMock.mock.calls[1]![0].body.temperature).toBeUndefined();
    expect(store["$sandbox/compat-cache.json"]).toContain('"dropTemperature":true');
  });

  it("fails over across multiple API keys on 429", async () => {
    installBobMocks();
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({ response: { statusCode: 429 }, data: { error: { message: "rate limited" } } })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>成功</result>" } }] }
      });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const cfg = parseConfig({
      apiUrl: "https://relay.example.com",
      apiKey: "sk-1, sk-2",
      model: "gpt-4o-mini",
      stream: "disable"
    });
    const res = await executeTranslation(cfg, makeQuery("ok"));
    expect(res.result?.content?.text).toBe("成功");
    expect(requestMock.mock.calls[0]![0].header.Authorization).toBe("Bearer sk-1");
    expect(requestMock.mock.calls[1]![0].header.Authorization).toBe("Bearer sk-2");
  });

  it("caches /models responses and suggests closest model on 404 validate", async () => {
    installBobMocks();
    const requestMock = vi.fn().mockImplementation(async (req: { method: string }) => {
      if (req.method === "POST") {
        return { response: { statusCode: 404 }, data: { error: { message: "model not found" } } };
      }
      return {
        response: { statusCode: 200 },
        data: { data: [{ id: "gpt-4o-mini" }, { id: "claude-sonnet-4-6" }] }
      };
    });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const val = await validateConfig({
      apiUrl: "https://relay.example.com",
      apiKey: "sk-1",
      model: "gpt-4o-mni"
    });
    expect(val.result).toBe(false);
    expect(val.error?.addition).toContain("gpt-4o-mini");

    const cfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-1", model: "gpt-4o-mini" });
    const cached = await fetchModels(cfg, false);
    expect(cached.fromCache).toBe(true);
    expect(cached.models).toEqual(["claude-sonnet-4-6", "gpt-4o-mini"]);
  });

  it("jumps directly from none to low when upstream error lists allowed efforts", async () => {
    const { store } = installBobMocks();
    const errMsg = 'gpt-6.1-sol does not support reasoning effort "none"; use low, medium, high, xhigh or max';
    expect(extractMinimumAllowedEffort({ error: { message: errMsg } })).toBe("low");

    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({
        response: { statusCode: 400 },
        data: { error: { message: errMsg } }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>极速</result>" } }] }
      });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const cfg = parseConfig({
      apiUrl: "https://relay.example.com",
      apiKey: "sk-test",
      model: "gpt-6.1-sol",
      reasoning: "off",
      stream: "disable"
    });
    const res = await executeTranslation(cfg, makeQuery("fast"));
    expect(res.result?.content?.text).toBe("极速");
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock.mock.calls[0]![0].body.reasoning_effort).toBe("none");
    expect(requestMock.mock.calls[1]![0].body.reasoning_effort).toBe("low");
    const cached = JSON.parse(store["$sandbox/compat-cache.json"]!);
    const entry = cached["openai-chat|https://relay.example.com/v1/chat/completions|gpt-6.1-sol|off"];
    expect(entry.reasoningOffValue).toBe("low");
    expect(entry.dropReasoning).toBeUndefined();
    expect(describeActiveReasoning(cfg, entry)).toContain("low");
  });

  it("falls back DeepSeek/Qwen thinking:disabled -> enable_thinking:false", async () => {
    const { store } = installBobMocks();
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({
        response: { statusCode: 400 },
        data: { error: { message: "Unknown field thinking: unsupported parameter" } }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>好的</result>" } }] }
      });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const cfg = parseConfig({
      apiUrl: "https://relay.example.com",
      apiKey: "sk-test",
      model: "qwen-plus",
      reasoning: "off",
      stream: "disable"
    });
    const res = await executeTranslation(cfg, makeQuery("ok"));
    expect(res.result?.content?.text).toBe("好的");
    expect(requestMock.mock.calls[0]![0].body.thinking).toEqual({ type: "disabled" });
    expect(requestMock.mock.calls[1]![0].body.enable_thinking).toBe(false);
    expect(requestMock.mock.calls[1]![0].body.thinking).toBeUndefined();
    expect(store["$sandbox/compat-cache.json"]).toContain('"thinkingStyle":"enable_thinking_false"');
  });

  it("falls back Gemini thinkingBudget:0 -> thinkingLevel:minimal -> thinkingLevel:low", async () => {
    const { store } = installBobMocks();
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({
        response: { statusCode: 400 },
        data: { error: { message: "Invalid thinkingBudget: zero not supported" } }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 400 },
        data: { error: { message: "Invalid thinkingLevel: unsupported enum minimal" } }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { candidates: [{ content: { parts: [{ text: "<result>完成</result>" }] }, finishReason: "STOP" }] }
      });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const cfg = parseConfig({
      apiUrl: "",
      apiKey: "gem-test",
      model: "gemini-2.5-pro",
      reasoning: "off",
      stream: "disable"
    });
    const res = await executeTranslation(cfg, makeQuery("done"));
    expect(res.result?.content?.text).toBe("完成");
    expect(requestMock.mock.calls[0]![0].body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(requestMock.mock.calls[1]![0].body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "minimal" });
    expect(requestMock.mock.calls[2]![0].body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(store["$sandbox/compat-cache.json"]).toContain('"geminiThinkingMode":"level_low"');
  });

  it("falls back to plain Markdown if dict mode output isn't structured", async () => {
    installBobMocks();
    vi.stubGlobal("$http", {
      request: vi.fn().mockResolvedValue({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>瞬息万变的</result>" } }] }
      }),
      streamRequest: vi.fn()
    });
    const cfg = parseConfig({
      mode: "dict",
      apiUrl: "https://relay.example.com",
      apiKey: "sk-1",
      model: "gpt-4o-mini",
      stream: "disable"
    });
    const res = await executeTranslation(cfg, makeQuery("ephemeral"));
    expect(res.result?.toDict).toBeUndefined();
    expect(res.result?.content?.text).toBe("瞬息万变的");
  });

  it("isolates compat cache by reasoning level so high failure never poisons off", async () => {
    const { store } = installBobMocks();
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({
        response: { statusCode: 400 },
        data: { error: { message: "Unsupported reasoning_effort: high" } }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>完成</result>" } }] }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>极速完成</result>" } }] }
      });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const highCfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-1", model: "gpt-x", reasoning: "high", stream: "disable" });
    await executeTranslation(highCfg, makeQuery("a"));
    expect(store["$sandbox/compat-cache.json"]).toContain("|gpt-x|high");

    const offCfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-1", model: "gpt-x", reasoning: "off", stream: "disable" });
    await executeTranslation(offCfg, makeQuery("b"));
    expect(requestMock.mock.calls[2]![0].body.reasoning_effort).toBe("none");
  });

  it("hides residual thinkInfo when reasoning=off and keeps it when reasoning=low", async () => {
    installBobMocks();
    vi.stubGlobal("$http", {
      request: vi.fn().mockResolvedValue({
        response: { statusCode: 200 },
        data: {
          choices: [{ finish_reason: "stop", message: { content: "<result>你好</result>", reasoning_content: "internal thought" } }]
        }
      }),
      streamRequest: vi.fn()
    });

    const offRes = await executeTranslation(
      parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-1", model: "glm-5.3-flash", reasoning: "off", stream: "disable" }),
      makeQuery("hi")
    );
    expect(offRes.result?.thinkInfo).toBeUndefined();

    const lowRes = await executeTranslation(
      parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-1", model: "glm-5.3-flash", reasoning: "low", stream: "disable" }),
      makeQuery("hi")
    );
    expect(lowRes.result?.thinkInfo?.content).toBe("internal thought");
  });

  it("retries non-streamed when SSE drops with zero content", async () => {
    installBobMocks();
    const requestMock = vi.fn().mockResolvedValue({
      response: { statusCode: 200 },
      data: { choices: [{ finish_reason: "stop", message: { content: "<result>恢复成功</result>" } }] }
    });
    vi.stubGlobal("$http", {
      request: requestMock,
      streamRequest: (req: { handler: (r: { response: { statusCode: number } }) => void }) => {
        req.handler({ response: { statusCode: 200 } });
      }
    });

    const cfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-1", model: "gpt-4o-mini", stream: "enable" });
    const res = await executeTranslation(cfg, makeQuery("hi"));
    expect(res.result?.content?.text).toBe("恢复成功");
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock.mock.calls[0]![0].body.stream).toBe(false);
  });

  it("cools down failing keys using fingerprints only (never raw keys)", async () => {
    const { store } = installBobMocks();
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({ response: { statusCode: 429 }, data: { error: { message: "limit" } } })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>ok</result>" } }] }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "<result>ok2</result>" } }] }
      });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const cfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-secret-bad, sk-secret-good", model: "gpt-4o-mini", stream: "disable" });
    await executeTranslation(cfg, makeQuery("1"));
    expect(store["$sandbox/key-health.json"]).toBeDefined();
    expect(store["$sandbox/key-health.json"]).not.toContain("sk-secret-bad");
    expect(store["$sandbox/key-health.json"]).not.toContain("sk-secret-good");

    // Second request should try healthy key first!
    await executeTranslation(cfg, makeQuery("2"));
    expect(requestMock.mock.calls[2]![0].header.Authorization).toBe("Bearer sk-secret-good");
  });

  it("detects HTTP 500/503 new-api channel-not-found and suggests closest models", async () => {
    installBobMocks();
    const requestMock = vi.fn().mockImplementation(async (req: { method: string }) => {
      if (req.method === "GET") {
        return { response: { statusCode: 200 }, data: { data: [{ id: "glm-5.3-flash" }, { id: "kimi-k3" }] } };
      }
      return {
        response: { statusCode: 503 },
        data: { error: { code: "model_not_found", message: "No available channel for model kimi-k3.2-flash under group 国模" } }
      };
    });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const cfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-1", model: "kimi-k3.2-flash", stream: "disable" });
    const res = await executeTranslation(cfg, makeQuery("hi"));
    expect(res.error?.message).toContain("暂无可用渠道");
    expect(res.error?.addition).toContain("kimi-k3");
  });

  it("falls back Gemini manual reasoning level from thinkingBudget to thinkingLevel and persists cache", async () => {
    const { store } = installBobMocks();
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({
        response: { statusCode: 400 },
        data: { error: { message: "thinkingBudget is not supported for this model" } }
      })
      .mockResolvedValueOnce({
        response: { statusCode: 200 },
        data: {
          candidates: [
            { finishReason: "STOP", content: { parts: [{ text: "<result>好的</result>" }] } }
          ]
        }
      });
    vi.stubGlobal("$http", { request: requestMock, streamRequest: vi.fn() });

    const cfg = parseConfig({ apiUrl: "", apiKey: "sk-g", model: "gemini-3-flash", reasoning: "low", stream: "disable" });
    const res = await executeTranslation(cfg, makeQuery("ok"));
    expect(res.result?.content?.text).toBe("好的");
    expect(requestMock.mock.calls[0]![0].body.generationConfig.thinkingConfig).toEqual({
      thinkingBudget: 512,
      includeThoughts: true
    });
    expect(requestMock.mock.calls[1]![0].body.generationConfig.thinkingConfig).toEqual({
      thinkingLevel: "low",
      includeThoughts: true
    });
    expect(store["$sandbox/compat-cache.json"]).toContain('"geminiThinkingMode":"level_explicit"');
  });

  it("accepts legacy SSE stream EOF when </result> tag is already closed", async () => {
    installBobMocks();
    vi.stubGlobal("$http", {
      request: vi.fn(),
      streamRequest: (req: { streamHandler: (c: { text: string }) => void; handler: (r: { response: { statusCode: number } }) => void }) => {
        req.streamHandler({ text: 'data: {"choices":[{"delta":{"content":"<result>完整译文</result>"}}]}\n\n' });
        req.handler({ response: { statusCode: 200 } });
      }
    });

    const cfg = parseConfig({ apiUrl: "https://relay.example.com", apiKey: "sk-1", model: "gpt-4o-mini", stream: "enable" });
    const res = await executeTranslation(cfg, makeQuery("full"));
    expect(res.error).toBeUndefined();
    expect(res.result?.content?.text).toBe("完整译文");
  });
});
