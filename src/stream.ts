// Pure JavaScript UTF-8 chunk decoder, incremental SSE parser, and <think>/<result> extractor.
// Designed for macOS JavaScriptCore (no TextDecoder/Buffer dependency).

function decodeUtf8BytesFallback(bytes: number[]): string | undefined {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[i + 1]!;
      if ((b1 & 0xc0) !== 0x80) return undefined;
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      out += String.fromCharCode(cp);
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[i + 1]!;
      const b2 = bytes[i + 2]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return undefined;
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      out += String.fromCharCode(cp);
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[i + 1]!;
      const b2 = bytes[i + 2]!;
      const b3 = bytes[i + 3]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return undefined;
      const cp =
        ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const offset = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      i += 4;
    } else {
      return undefined;
    }
  }
  return out;
}

function getTrailingIncompleteCount(bytes: number[]): number {
  const len = bytes.length;
  if (len === 0) return 0;

  // Scan back at most 3 bytes for a UTF-8 leading byte
  for (let back = 1; back <= Math.min(3, len); back += 1) {
    const b = bytes[len - back]!;
    if ((b & 0xc0) === 0x80) continue; // continuation byte
    if ((b & 0x80) === 0) return 0; // complete ASCII
    const expectedLen =
      (b & 0xe0) === 0xc0 ? 2 : (b & 0xf0) === 0xe0 ? 3 : (b & 0xf8) === 0xf0 ? 4 : 0;
    if (expectedLen === 0) return 0; // invalid leading byte
    return back < expectedLen ? back : 0;
  }
  return 0;
}

function bytesToUtf8(bytes: number[]): string | undefined {
  if (bytes.length === 0) return "";
  if (typeof $data !== "undefined" && typeof $data.fromByteArray === "function") {
    return $data.fromByteArray(bytes).toUTF8();
  }
  return decodeUtf8BytesFallback(bytes);
}

export class Utf8ChunkDecoder {
  private pending: number[] = [];

  push(text?: string, bytes?: number[]): { text: string; invalid: boolean } {
    // Always decode from raw bytes when available so lossy text (\uFFFD) never bypasses reassembly
    if (bytes && bytes.length > 0) {
      const merged = this.pending.length > 0 ? this.pending.concat(bytes) : bytes;
      const trimCount = getTrailingIncompleteCount(merged);
      const ready = trimCount > 0 ? merged.slice(0, merged.length - trimCount) : merged;
      const tail = trimCount > 0 ? merged.slice(merged.length - trimCount) : [];

      if (ready.length === 0) {
        this.pending = tail;
        return { text: "", invalid: this.pending.length > 3 };
      }

      const decoded = bytesToUtf8(ready);
      if (typeof decoded === "string") {
        this.pending = tail;
        return { text: decoded, invalid: false };
      }

      // Fallback: probe trimming up to 3 trailing bytes in case leading bytes are partial
      for (let i = merged.length - 1; i > Math.max(0, merged.length - 4); i -= 1) {
        const probe = bytesToUtf8(merged.slice(0, i));
        if (typeof probe === "string") {
          this.pending = merged.slice(i);
          return { text: probe, invalid: false };
        }
      }

      // Reject lone/corrupt continuation sequence instead of stalling pending forever
      if (merged.length > 3 || trimCount === 0) {
        this.pending = [];
        return { text: "", invalid: true };
      }
      this.pending = merged;
      return { text: "", invalid: false };
    }

    if (text) {
      if (this.pending.length > 0) {
        this.pending = [];
      }
      return { text, invalid: false };
    }

    return { text: "", invalid: false };
  }

  hasPending(): boolean {
    return this.pending.length > 0;
  }
}

export interface SseEvent {
  event?: string;
  data: string;
}

export function createSseParser(onEvent: (event: SseEvent) => void): {
  feed(chunk: string): void;
  finish(): void;
} {
  let lineBuffer = "";
  let bomHandled = false;
  let pendingCR = false;
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const dispatch = (): void => {
    if (dataLines.length > 0) {
      onEvent({
        event: currentEvent,
        data: dataLines.join("\n")
      });
    }
    currentEvent = undefined;
    dataLines = [];
  };

  const processLine = (line: string): void => {
    if (line === "") {
      dispatch();
      return;
    }
    if (line.charCodeAt(0) === 58) return; // comment line (:)
    const colonIdx = line.indexOf(":");
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
    if (value.charCodeAt(0) === 32) value = value.slice(1);

    if (field === "data") {
      dataLines.push(value);
    } else if (field === "event") {
      currentEvent = value || undefined;
    }
  };

  return {
    feed(rawChunk: string): void {
      let chunk = rawChunk;
      if (!chunk) return;

      if (!bomHandled) {
        if (chunk === "\uFEFF" || chunk === "\xEF" || chunk === "\xEF\xBB") {
          lineBuffer += chunk;
          return;
        }
        if (lineBuffer) {
          chunk = lineBuffer + chunk;
          lineBuffer = "";
        }
        chunk = chunk.replace(/^(?:\uFEFF|\xEF\xBB\xBF)/, "");
        bomHandled = true;
      }

      if (pendingCR) {
        pendingCR = false;
        if (chunk.charCodeAt(0) === 10) {
          chunk = chunk.slice(1);
          if (!chunk) return;
        }
      }

      const input = lineBuffer + chunk;
      lineBuffer = "";

      let start = 0;
      const len = input.length;
      for (let i = 0; i < len; i += 1) {
        const ch = input.charCodeAt(i);
        if (ch === 10) {
          processLine(input.slice(start, i));
          start = i + 1;
        } else if (ch === 13) {
          processLine(input.slice(start, i));
          if (i + 1 < len) {
            if (input.charCodeAt(i + 1) === 10) i += 1;
          } else {
            pendingCR = true;
          }
          start = i + 1;
        }
      }
      if (start < len) {
        lineBuffer = input.slice(start);
      }
    },

    finish(): void {
      if (lineBuffer) {
        processLine(lineBuffer);
        lineBuffer = "";
      }
      dispatch();
    }
  };
}

function stripPartialSuffix(text: string, tags: readonly string[]): string {
  const ltIdx = text.lastIndexOf("<");
  if (ltIdx === -1) return text;
  const tail = text.slice(ltIdx).toLowerCase();
  for (const tag of tags) {
    if (tag.startsWith(tail)) return text.slice(0, ltIdx);
  }
  return text;
}

function trimEdgeBlank(text: string): string {
  if (/^[ \t]*\r?\n/.test(text)) {
    return text.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
  }
  return text.trim();
}

const THINK_OPEN = "<think>";
const THINK_CLOSE = "</think>";
const THINKING_OPEN = "<thinking>";
const THINKING_CLOSE = "</thinking>";
const RESULT_OPEN = "<result>";
const RESULT_CLOSE = "</result>";
const THINK_TAGS = [THINK_OPEN, THINK_CLOSE, THINKING_OPEN, THINKING_CLOSE] as const;
const RESULT_TAGS = [RESULT_OPEN, RESULT_CLOSE] as const;

export interface ExtractedOutput {
  think: string;
  answer: string;
}

function findNextThinkOpen(
  lower: string,
  from: number
): { index: number; openLen: number; closeTag: string } | null {
  const idxThink = lower.indexOf(THINK_OPEN, from);
  const idxThinking = lower.indexOf(THINKING_OPEN, from);
  if (idxThink === -1 && idxThinking === -1) return null;
  if (idxThink !== -1 && (idxThinking === -1 || idxThink < idxThinking)) {
    return { index: idxThink, openLen: THINK_OPEN.length, closeTag: THINK_CLOSE };
  }
  return { index: idxThinking, openLen: THINKING_OPEN.length, closeTag: THINKING_CLOSE };
}

export function createOutputExtractor(
  expectResultTag: boolean,
  sourceText: string
): { extract(rawContent: string, externalThink: string, isFinal: boolean): ExtractedOutput } {
  const lowerSource = sourceText.toLowerCase();
  const sourceContainsResult =
    lowerSource.includes(RESULT_OPEN) || lowerSource.includes(RESULT_CLOSE);

  const splitInlineThink = (raw: string, isFinal: boolean): { think: string; body: string } => {
    const lower = raw.toLowerCase();
    let think = "";
    let body = "";
    let cursor = 0;

    while (cursor < raw.length) {
      const next = findNextThinkOpen(lower, cursor);
      if (!next) {
        const rest = raw.slice(cursor);
        body += isFinal ? rest : stripPartialSuffix(rest, THINK_TAGS);
        break;
      }
      body += raw.slice(cursor, next.index);
      const afterOpen = next.index + next.openLen;
      const closeIdx = lower.indexOf(next.closeTag, afterOpen);
      if (closeIdx === -1) {
        const restThink = raw.slice(afterOpen);
        think += isFinal ? restThink : stripPartialSuffix(restThink, [next.closeTag]);
        break;
      }
      think += raw.slice(afterOpen, closeIdx);
      cursor = closeIdx + next.closeTag.length;
    }

    return { think: think.trim(), body };
  };

  const extractResult = (body: string, isFinal: boolean): string => {
    if (!expectResultTag) {
      return isFinal ? trimEdgeBlank(body) : stripPartialSuffix(body, [THINK_OPEN, THINKING_OPEN]);
    }

    const lowerBody = body.toLowerCase();
    const openIdx = lowerBody.indexOf(RESULT_OPEN);
    if (openIdx === -1) {
      const trimmed = body.trimStart();
      if (!trimmed) return "";
      if (isFinal) {
        return trimEdgeBlank(trimmed.replace(/<\/result>\s*$/i, ""));
      }
      const lowerTrimmed = trimmed.toLowerCase();
      // Smart non-blocking fallback: if model didn't emit <result> tag and started real text,
      // stream immediately once it clearly isn't a partial "<result>" / "<think>" / "<thinking>" prefix.
      if (
        !RESULT_OPEN.startsWith(lowerTrimmed) &&
        !THINK_OPEN.startsWith(lowerTrimmed) &&
        !THINKING_OPEN.startsWith(lowerTrimmed)
      ) {
        if (trimmed.length >= 12 || !trimmed.startsWith("<")) {
          return trimEdgeBlank(stripPartialSuffix(trimmed, RESULT_TAGS));
        }
      }
      return "";
    }

    const afterOpen = body.slice(openIdx + RESULT_OPEN.length);
    const lowerAfter = lowerBody.slice(openIdx + RESULT_OPEN.length);

    if (sourceContainsResult) {
      const lastClose = lowerAfter.lastIndexOf(RESULT_CLOSE);
      if (lastClose !== -1 && (isFinal || !afterOpen.slice(lastClose + RESULT_CLOSE.length).trim())) {
        return trimEdgeBlank(afterOpen.slice(0, lastClose));
      }
      return trimEdgeBlank(isFinal ? afterOpen : stripPartialSuffix(afterOpen, RESULT_TAGS));
    }

    let closedResult = "";
    let openResult = "";
    let pos = 0;
    while (pos <= afterOpen.length) {
      const nextOpen = lowerAfter.indexOf(RESULT_OPEN, pos);
      const segEnd = nextOpen === -1 ? afterOpen.length : nextOpen;
      const part = afterOpen.slice(pos, segEnd);
      const lowerPart = lowerAfter.slice(pos, segEnd);
      const closeIdx = lowerPart.indexOf(RESULT_CLOSE);
      if (closeIdx === -1) {
        const cleaned = trimEdgeBlank(isFinal ? part : stripPartialSuffix(part, RESULT_TAGS));
        if (cleaned) openResult = cleaned;
      } else {
        const cleaned = trimEdgeBlank(part.slice(0, closeIdx));
        if (cleaned) closedResult = cleaned;
      }
      if (nextOpen === -1) break;
      pos = nextOpen + RESULT_OPEN.length;
    }

    const chosen = closedResult || openResult;
    if (chosen) return chosen;

    if (isFinal) {
      return trimEdgeBlank(body.replace(/<\/?result>/gi, ""));
    }
    return "";
  };

  return {
    extract(rawContent: string, externalThink: string, isFinal: boolean): ExtractedOutput {
      const { think: inlineThink, body } = splitInlineThink(rawContent, isFinal);
      const think = [externalThink.trim(), inlineThink].filter(Boolean).join("\n\n");
      const answer = extractResult(body, isFinal);
      return { think, answer };
    }
  };
}
