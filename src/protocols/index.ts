import type { ProtocolAdapter, ProtocolId } from "../types";
import { anthropicAdapter } from "./anthropic";
import { geminiAdapter } from "./gemini";
import { openaiChatAdapter } from "./openai-chat";
import { openaiResponsesAdapter } from "./openai-responses";

const ADAPTERS: Record<ProtocolId, ProtocolAdapter> = {
  "openai-chat": openaiChatAdapter,
  "openai-responses": openaiResponsesAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter
};

export function getProtocolAdapter(id: ProtocolId): ProtocolAdapter {
  return ADAPTERS[id];
}
