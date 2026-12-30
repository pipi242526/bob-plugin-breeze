import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const jscBin = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc";
const mainJsPath = path.join(rootDir, "dist/main.js");
const mainJsSource = readFileSync(mainJsPath, "utf8");

const tmpDir = mkdtempSync(path.join(os.tmpdir(), "breeze-jsc-"));
const harnessPath = path.join(tmpDir, "smoke.js");

const NL2 = "\\n\\n";
const harness = `
var logs = [];
var sandboxStore = {};
var failures = [];

function assert(cond, msg) {
  if (!cond) {
    failures.push(msg);
    print("FAIL: " + msg);
  }
}

function utf8Bytes(str) {
  var out = [];
  for (var i = 0; i < str.length; i++) {
    var code = str.charCodeAt(i);
    if (code < 0x80) out.push(code);
    else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff) {
      var next = str.charCodeAt(++i);
      var cp = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return out;
}

function decodeUtf8(bytes) {
  var out = "";
  var i = 0;
  while (i < bytes.length) {
    var b0 = bytes[i++];
    if (b0 < 0x80) out += String.fromCharCode(b0);
    else if ((b0 & 0xe0) === 0xc0) {
      var b1 = bytes[i++];
      if (b1 === undefined) return undefined;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0) {
      var b1 = bytes[i++], b2 = bytes[i++];
      if (b1 === undefined || b2 === undefined) return undefined;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else {
      var b1 = bytes[i++], b2 = bytes[i++], b3 = bytes[i++];
      if (b1 === undefined || b2 === undefined || b3 === undefined) return undefined;
      var cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function makeData(bytes) {
  return {
    toByteArray: function() { return bytes.slice(); },
    toUTF8: function() { return decodeUtf8(bytes); }
  };
}

var $data = {
  fromUTF8: function(str) { return makeData(utf8Bytes(str)); },
  fromByteArray: function(bytes) { return makeData(bytes.slice()); }
};

var $file = {
  exists: function(p) { return Object.prototype.hasOwnProperty.call(sandboxStore, p); },
  read: function(p) { return sandboxStore[p] ? $data.fromUTF8(sandboxStore[p]) : undefined; },
  write: function(opts) { sandboxStore[opts.path] = opts.data.toUTF8(); return true; }
};

var $log = {
  info: function(m) { logs.push(["info", m]); },
  error: function(m) { logs.push(["error", m]); }
};

var $option = {};
var httpRequestMock = function() { return Promise.resolve({ response: { statusCode: 500 }, data: {} }); };
var httpStreamMock = function() {};

var $http = {
  request: function(req) { return httpRequestMock(req); },
  streamRequest: function(req) { httpStreamMock(req); }
};

var module = { exports: {} };
var exports = module.exports;
${mainJsSource}
var plugin = module.exports;

assert(typeof plugin.supportLanguages === "function", "supportLanguages exported");
assert(plugin.supportLanguages().indexOf("zh-Hans") !== -1, "zh-Hans supported");
assert(plugin.pluginTimeoutInterval() === 120, "timeout interval is 120");

function runCheck1() {
  return new Promise(function(resolve) {
    var chatAttempts = 0;
    $option = {
      mode: "fast",
      apiUrl: "https://relay.example.com",
      apiKey: "sk-test-1",
      model: "gpt-custom-1",
      reasoning: "off",
      protocol: "auto",
      stream: "enable",
      outputFormat: "markdown"
    };
    httpStreamMock = function(req) {
      chatAttempts++;
      if (chatAttempts === 1) {
        assert(req.body.reasoning_effort === "none", "first attempt sends reasoning_effort=none");
        req.handler({ response: { statusCode: 400 }, data: { error: { message: "Unsupported reasoning_effort value: none" } } });
        return;
      }
      assert(req.body.reasoning_effort === "minimal", "second attempt falls back to minimal");
      var sse = 'data: {"choices":[{"delta":{"content":"<result>截止"}}]}${NL2}'
              + 'data: {"choices":[{"delta":{"content":"日期</res"}}]}${NL2}'
              + 'data: {"choices":[{"delta":{"content":"ult>"},"finish_reason":"stop"}]}${NL2}'
              + 'data: [DONE]${NL2}';
      var bytes = utf8Bytes(sse);
      var split1 = bytes.indexOf(0xe6) + 1;
      req.streamHandler({ rawData: makeData(bytes.slice(0, split1)) });
      req.streamHandler({ rawData: makeData(bytes.slice(split1)) });
      req.handler({ response: { statusCode: 200 } });
    };

    var streamed = [];
    plugin.translate({
      text: "deadline",
      from: "en",
      to: "zh-Hans",
      detectFrom: "en",
      detectTo: "zh-Hans",
      onStream: function(p) { streamed.push(p.result.content.text); },
      onCompletion: function(p) {
        assert(!p.error, "chat fallback succeeds: " + (p.error && p.error.message));
        assert(p.result && p.result.content.text === "截止日期", "chat text intact: " + (p.result && p.result.content.text));
        assert(streamed.every(function(s) { return s.indexOf("</res") === -1; }), "no partial </result> leak");
        assert(Boolean(sandboxStore["$sandbox/compat-cache.json"]), "compat cache persisted");
        resolve();
      }
    });
  });
}

function runCheck2() {
  return new Promise(function(resolve) {
    $option = {
      mode: "accurate",
      apiUrl: "https://api.anthropic.com",
      apiKey: "ant-test",
      model: "claude-sonnet-4-6",
      reasoning: "low",
      protocol: "auto",
      stream: "enable",
      outputFormat: "markdown"
    };
    httpStreamMock = function(req) {
      assert(req.url === "https://api.anthropic.com/v1/messages", "anthropic URL auto-completed");
      assert(req.body.temperature === undefined, "temperature omitted when anthropic thinking enabled");
      var sse = 'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"检查敬语"}}${NL2}'
              + 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"<result>请多关照</result>"}}${NL2}'
              + 'data: {"type":"message_stop"}${NL2}';
      req.streamHandler({ text: sse });
      req.handler({ response: { statusCode: 200 } });
    };
    plugin.translate({
      text: "よろしくお願いします",
      from: "ja",
      to: "zh-Hans",
      detectFrom: "ja",
      detectTo: "zh-Hans",
      onCompletion: function(p) {
        assert(!p.error, "anthropic succeeds");
        assert(p.result && p.result.content.text === "请多关照", "anthropic answer parsed");
        assert(p.result && p.result.thinkInfo && p.result.thinkInfo.content === "检查敬语", "anthropic thinkInfo parsed");
        resolve();
      }
    });
  });
}

function runCheck3() {
  return new Promise(function(resolve) {
    $option = {
      mode: "fast",
      apiUrl: "",
      apiKey: "gem-test",
      model: "gemini-2.5-flash",
      reasoning: "medium",
      protocol: "auto",
      stream: "enable",
      outputFormat: "markdown"
    };
    httpStreamMock = function(req) {
      assert(req.url.indexOf("gemini-2.5-flash:streamGenerateContent?alt=sse") !== -1, "gemini stream URL built");
      var sse = 'data: {"candidates":[{"content":{"parts":[{"text":"reasoning...","thought":true},{"text":"<result>你好</result>"}]},"finishReason":"STOP"}]}${NL2}';
      req.streamHandler({ text: sse });
      req.handler({ response: { statusCode: 200 } });
    };
    plugin.translate({
      text: "Hello",
      from: "en",
      to: "zh-Hans",
      detectFrom: "en",
      detectTo: "zh-Hans",
      onCompletion: function(p) {
        assert(!p.error, "gemini succeeds");
        assert(p.result && p.result.content.text === "你好", "gemini answer parsed");
        assert(p.result && p.result.thinkInfo && p.result.thinkInfo.content === "reasoning...", "gemini thinkInfo parsed");
        resolve();
      }
    });
  });
}

function runCheck4() {
  return new Promise(function(resolve) {
    $option = {
      mode: "dict",
      apiUrl: "https://relay.example.com",
      apiKey: "sk-dict",
      model: "gpt-4o-mini",
      reasoning: "off",
      protocol: "auto",
      stream: "disable"
    };
    httpRequestMock = function() {
      return Promise.resolve({
        response: { statusCode: 200 },
        data: {
          choices: [{
            finish_reason: "stop",
            message: {
              content: "<result>WORD: ephemeral\\nUS: ɪˈfɛmərəl\\nPART: adj. | 短暂的; 瞬息的\\nADD: 例句 | ephemeral beauty</result>"
            }
          }]
        }
      });
    };
    plugin.translate({
      text: "ephemeral",
      from: "en",
      to: "zh-Hans",
      detectFrom: "en",
      detectTo: "zh-Hans",
      onCompletion: function(p) {
        assert(!p.error, "dict succeeds");
        assert(p.result && p.result.toDict && p.result.toDict.word === "ephemeral", "toDict.word present");
        assert(p.result && p.result.content === undefined, "dict omits duplicate content");
        assert(p.result && p.result.toDict && p.result.toDict.parts && p.result.toDict.parts[0].part === "adj.", "toDict.parts parsed");
        resolve();
      }
    });
  });
}

function runCheck5() {
  return new Promise(function(resolve) {
    $option = {
      mode: "fast",
      apiUrl: "https://relay.example.com",
      apiKey: "sk-list",
      model: ""
    };
    httpRequestMock = function(req) {
      assert(req.method === "GET" && req.url === "https://relay.example.com/v1/models", "models GET URL");
      return Promise.resolve({
        response: { statusCode: 200 },
        data: { data: [{ id: "gpt-4o-mini" }, { id: "claude-sonnet-4-6" }] }
      });
    };
    plugin.translate({
      text: "/models gpt",
      from: "auto",
      to: "zh-Hans",
      detectFrom: "en",
      detectTo: "zh-Hans",
      onCompletion: function(p) {
        assert(!p.error, "/models succeeds");
        assert(p.result && p.result.content.text.indexOf("gpt-4o-mini") !== -1, "/models filtered gpt");
        assert(p.result && p.result.content.text.indexOf("claude-sonnet-4-6") === -1, "/models excluded claude");
        resolve();
      }
    });
  });
}

function runCheck6() {
  return new Promise(function(resolve) {
    $option = {
      mode: "fast",
      apiUrl: "https://relay.example.com",
      apiKey: "sk-val",
      model: "gpt-4o-mni"
    };
    httpRequestMock = function(req) {
      if (req.method === "POST") {
        return Promise.resolve({
          response: { statusCode: 404 },
          data: { error: { message: "model not found" } }
        });
      }
      return Promise.resolve({
        response: { statusCode: 200 },
        data: { data: [{ id: "gpt-4o-mini" }, { id: "deepseek-chat" }] }
      });
    };
    plugin.pluginValidate(function(res) {
      assert(res.result === false, "validate returns false on 404");
      assert(res.error && res.error.addition && res.error.addition.indexOf("gpt-4o-mini") !== -1, "404 suggests closest model");
      resolve();
    });
  });
}

function runCheck7() {
  return new Promise(function(resolve) {
    $option = {
      mode: "fast",
      apiUrl: "https://relay.example.com",
      apiKey: "sk-reset",
      model: "glm-5.3-flash",
      reasoning: "off"
    };
    httpRequestMock = function() {
      return Promise.resolve({
        response: { statusCode: 200 },
        data: { choices: [{ finish_reason: "stop", message: { content: "OK", reasoning_content: "hidden" } }] }
      });
    };
    plugin.translate({
      text: "@ping",
      from: "auto",
      to: "zh-Hans",
      detectFrom: "en",
      detectTo: "zh-Hans",
      onCompletion: function(p) {
        assert(!p.error, "@ping succeeds");
        assert(p.result && p.result.content.text.indexOf("实测思考输出") !== -1, "@ping shows think chars");
        assert(p.result && p.result.content.text.indexOf("自动隐藏") !== -1, "@ping notes hidden in off mode");
        plugin.translate({
          text: "@reset",
          from: "auto",
          to: "zh-Hans",
          detectFrom: "en",
          detectTo: "zh-Hans",
          onCompletion: function(rp) {
            assert(!rp.error && rp.result.content.text.indexOf("已重置") !== -1, "@reset succeeds");
            assert(sandboxStore["$sandbox/compat-cache.json"] === "{}", "compat cache cleared");
            assert(sandboxStore["$sandbox/key-health.json"] === "{}", "key health cleared");
            plugin.translate({
              text: "@help",
              from: "auto",
              to: "zh-Hans",
              detectFrom: "en",
              detectTo: "zh-Hans",
              onCompletion: function(hp) {
                var ht = hp && hp.result && hp.result.content ? hp.result.content.text : "";
                assert(!hp.error && ht.indexOf("@models") !== -1 && ht.indexOf("@ping") !== -1 && ht.indexOf("@reset") !== -1 && ht.indexOf("@help") !== -1, "@help lists all commands");
                resolve();
              }
            });
          }
        });
      }
    });
  });
}

var doneCount = 0;
runCheck1()
  .then(function() { doneCount++; return runCheck2(); })
  .then(function() { doneCount++; return runCheck3(); })
  .then(function() { doneCount++; return runCheck4(); })
  .then(function() { doneCount++; return runCheck5(); })
  .then(function() { doneCount++; return runCheck6(); })
  .then(function() { doneCount++; return runCheck7(); })
  .then(function() {
    doneCount++;
    assert(doneCount === 7, "all 7 checks completed");
    assert(logs.length === 0, "zero sensitive logs emitted");
    if (failures.length > 0) {
      throw new Error(failures.length + " JSC smoke check(s) failed");
    }
    print("OK: All 7 JSC smoke checks passed (0 errors, 0 logs).");
  });
`;

writeFileSync(harnessPath, harness, "utf8");

try {
  const out = execFileSync(jscBin, [harnessPath], { encoding: "utf8" });
  process.stdout.write(out);
  if (!out.includes("OK: All 7 JSC smoke checks passed")) {
    throw new Error("JSC smoke test did not report OK");
  }
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
