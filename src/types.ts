export type ProtocolId =
  | "openai-chat"
  | "openai-responses"
  | "anthropic"
  | "gemini";

export type ProtocolOption = "auto" | ProtocolId;

export type TaskMode = "fast" | "accurate" | "polish" | "dict";

export type ReasoningLevel = "off" | "default" | "low" | "medium" | "high";

export type OutputFormat = "markdown" | "plain";

export interface BobError {
  type: "param" | "secretKey" | "network" | "api" | "unsupportedLanguage" | "unknown";
  message: string;
  addition?: string;
  troubleshootingLink?: string;
}

export interface BobPhonetic {
  type: "us" | "uk" | string;
  value: string;
}

export interface BobDictPart {
  part: string;
  means: string[];
}

export interface BobDictExchange {
  name: string;
  words: string[];
}

export interface BobDictAddition {
  name: string;
  value: string;
}

export interface BobToDict {
  word: string;
  phonetics?: BobPhonetic[];
  parts?: BobDictPart[];
  exchanges?: BobDictExchange[];
  additions?: BobDictAddition[];
}

export interface BobTranslateContent {
  format: OutputFormat | "lines";
  text: string;
}

export interface BobThinkInfo {
  content: string;
  splitThinkTag?: boolean;
}

export interface BobTranslateResult {
  from: string;
  to: string;
  content?: BobTranslateContent;
  toParagraphs?: string[];
  toDict?: BobToDict;
  thinkInfo?: BobThinkInfo;
}

export interface BobCompletionPayload {
  result?: BobTranslateResult;
  error?: BobError;
}

export interface BobValidatePayload {
  result: boolean;
  error?: BobError;
}

export interface ProbeResult extends BobValidatePayload {
  thinkChars?: number;
}

export interface BobSignal {
  readonly isCanceled?: boolean;
  cancel?: () => void;
}

export interface BobQuery {
  text: string;
  from: string;
  to: string;
  detectFrom: string;
  detectTo: string;
  onStream?: (payload: BobCompletionPayload) => void;
  onCompletion: (payload: BobCompletionPayload) => void;
  cancelSignal?: BobSignal;
}

export interface BobHttpResponse {
  response: {
    statusCode: number;
    headers?: Record<string, string>;
  };
  data?: unknown;
  rawData?: BobData;
  error?: unknown;
}

export interface BobStreamChunk {
  text?: string;
  rawData?: BobData;
}

export interface BobData {
  toByteArray(): number[];
  toUTF8(): string | undefined;
}

export interface PluginRawOptions {
  mode?: string;
  apiUrl?: string;
  apiKey?: string;
  model?: string;
  reasoning?: string;
  protocol?: string;
  stream?: string;
  outputFormat?: string;
  temperature?: string;
  customPrompt?: string;
  extraBody?: string;
  extraHeaders?: string;
}

export interface PluginConfig {
  mode: TaskMode;
  protocol: ProtocolId;
  endpoint: string;
  modelsUrl: string;
  isAzure: boolean;
  isLocal: boolean;
  apiKeys: string[];
  model: string;
  reasoning: ReasoningLevel;
  stream: boolean;
  outputFormat: OutputFormat;
  temperature: number | null;
  customPrompt: string;
  extraBody: Record<string, unknown>;
  extraHeaders: Record<string, string>;
}

export interface PromptPayload {
  system: string;
  user: string;
  expectResultTag: boolean;
  sourceText: string;
  isDictQuery: boolean;
}

export interface CompatProfile {
  dropReasoning?: boolean;
  reasoningOffValue?: "none" | "minimal" | "low";
  thinkingStyle?: "disabled" | "enable_thinking_false" | "effort_none" | "effort_low";
  geminiThinkingMode?: "budget_0" | "level_minimal" | "level_low" | "level_explicit";
  dropTemperature?: boolean;
  updatedAt: number;
}

export interface ParsedStreamChunk {
  text?: string;
  think?: string;
  done?: boolean;
  error?: BobError;
}

export interface ParsedResponse {
  text: string;
  think?: string;
  error?: BobError;
}

export interface ProtocolAdapter {
  readonly id: ProtocolId;
  getRequestUrl(config: PluginConfig, stream: boolean): string;
  buildHeaders(config: PluginConfig, apiKey: string): Record<string, string>;
  buildBody(
    config: PluginConfig,
    prompt: PromptPayload,
    opts: { stream: boolean; compat: CompatProfile }
  ): Record<string, unknown>;
  buildValidationBody(config: PluginConfig, compat: CompatProfile): Record<string, unknown>;
  parseStreamChunk(eventName: string | undefined, data: string): ParsedStreamChunk;
  parseResponse(data: unknown): ParsedResponse;
  parseModelsList(data: unknown): string[];
}

export interface BobHttpClient {
  request(req: {
    method: "GET" | "POST";
    url: string;
    header?: Record<string, string>;
    body?: Record<string, unknown>;
    cancelSignal?: BobSignal;
  }): Promise<BobHttpResponse>;
  streamRequest(req: {
    method: "POST";
    url: string;
    header?: Record<string, string>;
    body?: Record<string, unknown>;
    cancelSignal?: BobSignal;
    streamHandler: (chunk: BobStreamChunk) => void;
    handler: (resp: BobHttpResponse) => void;
  }): void;
}

export interface BobFileClient {
  exists(path: string): boolean;
  read(path: string): BobData | undefined;
  write(opts: { data: BobData; path: string }): boolean;
}

export interface BobDataFactory {
  fromUTF8(str: string): BobData;
  fromByteArray(bytes: number[]): BobData;
}

declare global {
  const $option: PluginRawOptions;
  const $http: BobHttpClient;
  const $file: BobFileClient;
  const $data: BobDataFactory;
  const $log: {
    info(message: string): void;
    error(message: string): void;
  };
}
