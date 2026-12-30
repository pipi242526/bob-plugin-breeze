import { describe, expect, it } from "vitest";
import { createOutputExtractor, createSseParser, Utf8ChunkDecoder } from "../src/stream";

describe("Utf8ChunkDecoder", () => {
  it("reconstructs multi-byte CJK characters split across TCP chunks", () => {
    const decoder = new Utf8ChunkDecoder();
    const full = Array.from(new TextEncoder().encode("截止日期🚀"));
    const c1 = decoder.push(undefined, full.slice(0, 2));
    const c2 = decoder.push(undefined, full.slice(2, 5));
    const c3 = decoder.push(undefined, full.slice(5, 13));
    const c4 = decoder.push(undefined, full.slice(13));
    expect(c1.invalid || c2.invalid || c3.invalid || c4.invalid).toBe(false);
    expect(c1.text + c2.text + c3.text + c4.text).toBe("截止日期🚀");
    expect(decoder.hasPending()).toBe(false);
  });

  it("prefers raw bytes over lossy chunk.text containing replacement chars", () => {
    const decoder = new Utf8ChunkDecoder();
    const full = Array.from(new TextEncoder().encode("截止"));
    const c1 = decoder.push("\uFFFD", full.slice(0, 2));
    const c2 = decoder.push("\uFFFD", full.slice(2));
    expect(c1.invalid || c2.invalid).toBe(false);
    expect(c1.text + c2.text).toBe("截止");
  });

  it("rejects lone invalid continuation byte instead of stalling pending", () => {
    const decoder = new Utf8ChunkDecoder();
    const c = decoder.push(undefined, [0x80]);
    expect(c.invalid).toBe(true);
    expect(decoder.hasPending()).toBe(false);
  });
});

describe("createSseParser", () => {
  it("handles CRLF, BOM, comments, multi-line data, and split events", () => {
    const events: Array<{ event?: string; data: string }> = [];
    const parser = createSseParser((e) => events.push(e));
    parser.feed("\uFEFF: ping\r\n");
    parser.feed("event: delta\r");
    parser.feed("\ndata: line1\r\ndata: line2\r\n\r\n");
    parser.feed('data: {"a":1}');
    parser.finish();

    expect(events).toEqual([
      { event: "delta", data: "line1\nline2" },
      { event: undefined, data: '{"a":1}' }
    ]);
  });
});

describe("createOutputExtractor", () => {
  it("extracts <result> cleanly and suppresses partial closing tag leaks", () => {
    const extractor = createOutputExtractor(true, "deadline");
    expect(extractor.extract("<res", "", false)).toEqual({ think: "", answer: "" });
    expect(extractor.extract("<result>截止</res", "", false)).toEqual({ think: "", answer: "截止" });
    expect(extractor.extract("<result>截止日期</result>", "", true)).toEqual({
      think: "",
      answer: "截止日期"
    });
  });

  it("separates inline <think> tags and merges with external think text", () => {
    const extractor = createOutputExtractor(true, "hello");
    const mid = extractor.extract("<think>先分析", "外部思考", false);
    expect(mid.think).toBe("外部思考\n\n先分析");
    expect(mid.answer).toBe("");

    const done = extractor.extract("<think>先分析</think>\n<result>你好</result>", "外部思考", true);
    expect(done).toEqual({ think: "外部思考\n\n先分析", answer: "你好" });
  });

  it("streams immediately when model skips <result> wrapper", () => {
    const extractor = createOutputExtractor(true, "hi");
    const out = extractor.extract("这是直接输出且没有标签的译文内容", "", false);
    expect(out.answer).toBe("这是直接输出且没有标签的译文内容");
  });

  it("handles literal <result> inside source text safely", () => {
    const extractor = createOutputExtractor(true, "keep <result> tag");
    const out = extractor.extract("<result>保留 <result> 标签</result>", "", true);
    expect(out.answer).toBe("保留 <result> 标签");
  });

  it("supports case-insensitive <Result> and <thinking> tags and rescues empty <result></result>", () => {
    const extractor = createOutputExtractor(true, "hello");
    const out = extractor.extract("<THINKING>analyze</THINKING>\n<Result>  你好  </RESULT>", "", true);
    expect(out).toEqual({ think: "analyze", answer: "你好" });

    const rescued = extractor.extract("<result></result>你好世界", "", true);
    expect(rescued.answer).toBe("你好世界");
  });
});
