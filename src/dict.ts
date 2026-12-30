import type { BobDictAddition, BobDictExchange, BobDictPart, BobPhonetic, BobToDict } from "./types";

const SENTENCE_PUNCT_RE = /[.!?;:。！？；：、，,（）()[\]{}"'“”‘’]/;
const LATIN_WORD_RE = /^[A-Za-z][A-Za-z0-9'’-]*$/;
const KANA_RE = /[\u3040-\u30FF]/;
const HAN_RE = /^[\u4E00-\u9FFF]+$/;
const CJK_WORD_RE = /^[\u3040-\u30FF\u4E00-\u9FFFー々ヶヵ・]+$/;
const DICT_LINE_RE = /^(?:[-*•]\s*)?(?:\*\*)?(WORD|US|UK|READING|PART|EXCHANGE|ADD)(?:\*\*)?\s*[:：]\s*(.+)$/i;

function cleanPhonetic(val: string): string {
  return val.replace(/^[\s/[\]]+|[\s/[\]]+$/g, "");
}

export function isWordQuery(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("\n") || trimmed.includes("\r")) return false;
  if (SENTENCE_PUNCT_RE.test(trimmed)) return false;

  // English word or short phrase (1..3 words, <= 40 chars)
  if (/^[A-Za-z0-9'’\-\s]+$/.test(trimmed)) {
    if (trimmed.length > 40) return false;
    const words = trimmed.split(/\s+/).filter(Boolean);
    return words.length >= 1 && words.length <= 3 && words.every((w) => LATIN_WORD_RE.test(w));
  }

  // Japanese short term (contains kana or kanji, no whitespace, <= 12 chars)
  if (KANA_RE.test(trimmed) && CJK_WORD_RE.test(trimmed)) {
    return trimmed.length <= 12;
  }

  // Chinese short term (<= 6 pure Han characters)
  if (HAN_RE.test(trimmed)) {
    return trimmed.length <= 6;
  }

  return false;
}

function splitClean(raw: string, sep: RegExp): string[] {
  return raw
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseDictOutput(rawText: string, fallbackWord: string): BobToDict | null {
  const lines = rawText
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  let word = fallbackWord.trim();
  const phonetics: BobPhonetic[] = [];
  const parts: BobDictPart[] = [];
  const exchanges: BobDictExchange[] = [];
  const additions: BobDictAddition[] = [];

  for (const line of lines) {
    const match = DICT_LINE_RE.exec(line);
    if (!match) continue;
    const key = (match[1] ?? "").toUpperCase();
    const val = (match[2] ?? "").trim();
    if (!val) continue;

    switch (key) {
      case "WORD":
        word = val;
        break;
      case "US": {
        const clean = cleanPhonetic(val);
        if (clean) phonetics.push({ type: "us", value: clean });
        break;
      }
      case "UK": {
        const clean = cleanPhonetic(val);
        if (clean) phonetics.push({ type: "uk", value: clean });
        break;
      }
      case "READING":
        additions.unshift({ name: "读音", value: val });
        break;
      case "PART": {
        const pipeIdx = val.indexOf("|");
        if (pipeIdx === -1) {
          const means = splitClean(val, /[;；]/);
          if (means.length > 0) parts.push({ part: "", means });
        } else {
          const part = val.slice(0, pipeIdx).trim();
          const means = splitClean(val.slice(pipeIdx + 1), /[;；]/);
          if (means.length > 0) parts.push({ part, means });
        }
        break;
      }
      case "EXCHANGE": {
        const pipeIdx = val.indexOf("|");
        if (pipeIdx === -1) continue;
        const name = val.slice(0, pipeIdx).trim();
        const words = splitClean(val.slice(pipeIdx + 1), /[,，/]/);
        if (name && words.length > 0) exchanges.push({ name, words });
        break;
      }
      case "ADD": {
        const pipeIdx = val.indexOf("|");
        if (pipeIdx === -1) {
          additions.push({ name: "说明", value: val });
        } else {
          const name = val.slice(0, pipeIdx).trim();
          const value = val.slice(pipeIdx + 1).trim();
          if (name && value) additions.push({ name, value });
        }
        break;
      }
    }
  }

  if (parts.length === 0 && additions.length === 0) return null;

  const result: BobToDict = { word };
  if (phonetics.length > 0) result.phonetics = phonetics;
  if (parts.length > 0) result.parts = parts;
  if (exchanges.length > 0) result.exchanges = exchanges;
  if (additions.length > 0) result.additions = additions;
  return result;
}

export function formatDictPreview(rawText: string): string {
  const lines = rawText
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const out: string[] = [];
  for (const line of lines) {
    const match = DICT_LINE_RE.exec(line);
    if (!match) {
      if (!/^(?:[-*•]\s*)?(?:\*\*)?(WORD|US|UK|READING|PART|EXCHANGE|ADD)(?:\*\*)?\s*$/i.test(line)) {
        out.push(line);
      }
      continue;
    }
    const key = (match[1] ?? "").toUpperCase();
    const val = (match[2] ?? "").trim();
    if (!val) continue;
    switch (key) {
      case "WORD":
        out.push(`**${val}**`);
        break;
      case "US": {
        const clean = cleanPhonetic(val);
        if (clean) out.push(`美 /${clean}/`);
        break;
      }
      case "UK": {
        const clean = cleanPhonetic(val);
        if (clean) out.push(`英 /${clean}/`);
        break;
      }
      case "READING":
        out.push(val);
        break;
      case "PART": {
        const pipeIdx = val.indexOf("|");
        if (pipeIdx === -1) out.push(val);
        else out.push(`${val.slice(0, pipeIdx).trim()} ${val.slice(pipeIdx + 1).trim()}`.trim());
        break;
      }
      case "EXCHANGE":
      case "ADD": {
        const pipeIdx = val.indexOf("|");
        if (pipeIdx === -1) out.push(val);
        else out.push(`${val.slice(0, pipeIdx).trim()}：${val.slice(pipeIdx + 1).trim()}`);
        break;
      }
    }
  }
  return out.join("\n");
}
