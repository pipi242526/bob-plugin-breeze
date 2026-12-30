import { describe, expect, it } from "vitest";
import { formatDictPreview, isWordQuery, parseDictOutput } from "../src/dict";

describe("isWordQuery", () => {
  it("recognizes single words and short phrases across EN/JA/ZH", () => {
    expect(isWordQuery("ephemeral")).toBe(true);
    expect(isWordQuery("take off")).toBe(true);
    expect(isWordQuery("食べる")).toBe(true);
    expect(isWordQuery("こんにちは")).toBe(true);
    expect(isWordQuery("提交期限")).toBe(true);
    expect(isWordQuery("パーソナル・コンピュータ")).toBe(true);
    expect(isWordQuery("パーソナル・コンピューター")).toBe(false);
    expect(isWordQuery("パーソナル・ケア")).toBe(true);
    expect(isWordQuery("一ヶ月")).toBe(true);
  });

  it("rejects full sentences, punctuation, and multiline text", () => {
    expect(isWordQuery("This is a complete sentence.")).toBe(false);
    expect(isWordQuery("one two three four")).toBe(false);
    expect(isWordQuery("line1\nline2")).toBe(false);
    expect(isWordQuery("明日は晴れですか？")).toBe(false);
  });
});

describe("parseDictOutput", () => {
  it("maps structured lines into Bob toDict schema", () => {
    const raw = [
      "WORD: run",
      "US: /rʌn/",
      "UK: [rʌn]",
      "PART: v. | 跑; 运行",
      "PART: n. | 跑步",
      "EXCHANGE: 过去式 | ran",
      "ADD: 例句 | Run every morning."
    ].join("\n");

    expect(parseDictOutput(raw, "run")).toEqual({
      word: "run",
      phonetics: [
        { type: "us", value: "rʌn" },
        { type: "uk", value: "rʌn" }
      ],
      parts: [
        { part: "v.", means: ["跑", "运行"] },
        { part: "n.", means: ["跑步"] }
      ],
      exchanges: [{ name: "过去式", words: ["ran"] }],
      additions: [{ name: "例句", value: "Run every morning." }]
    });
  });

  it("maps READING into additions[0] as 读音", () => {
    const raw = [
      "WORD: 締切",
      "READING: しめきり (shimekiri)",
      "PART: n. | 截止日期",
      "ADD: 例句 | 締切は明日です。"
    ].join("\n");

    const parsed = parseDictOutput(raw, "締切");
    expect(parsed?.phonetics).toBeUndefined();
    expect(parsed?.additions?.[0]).toEqual({ name: "读音", value: "しめきり (shimekiri)" });
    expect(parsed?.additions?.[1]).toEqual({ name: "例句", value: "締切は明日です。" });
  });

  it("formats streaming dict preview without raw field labels or double slashes", () => {
    const preview = formatDictPreview(
      "- **WORD**: ephemeral\n- **US**: /ɪˈfɛmərəl/\n- **UK**: [ɪˈfɛmərəl]\nPART: adj. | 短暂的; 瞬息的\nADD: 例句 | ephemeral beauty"
    );
    expect(preview).toBe("**ephemeral**\n美 /ɪˈfɛmərəl/\n英 /ɪˈfɛmərəl/\nadj. 短暂的; 瞬息的\n例句：ephemeral beauty");
  });

  it("tolerates Markdown bullets and bold keys in parseDictOutput", () => {
    const parsed = parseDictOutput(
      "- **WORD**: test\n* **US**: /tɛst/\n• **PART**: n. | 测试",
      "test"
    );
    expect(parsed).toEqual({
      word: "test",
      phonetics: [{ type: "us", value: "tɛst" }],
      parts: [{ part: "n.", means: ["测试"] }]
    });
  });

  it("returns null when output lacks structured parts/additions (enabling fallback)", () => {
    expect(parseDictOutput("只是一个普通句子翻译", "hello")).toBeNull();
  });
});
