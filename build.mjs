// 构建：esbuild 打包 src/main.js，注入 .bar 模板写出 token-bar.bar。
//   node build.mjs          构建
//   node build.mjs --check  校验仓库内 token-bar.bar：XML 良构、CDATA 语法、与 src/ 构建一致
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ICON } from "./src/brand.js";

const OUT = "token-bar.bar";
const VERSION = "0.2.0";

// 声明的宿主能力（<script apis>）。build 时注入模板，check 时拿它和 src/ 的调用点比对。
const APIS = ["deadline", "app", "auth", "localStorage", "notification", "shell"];

async function bundle() {
  const result = await build({
    entryPoints: ["src/main.js"],
    bundle: true,
    format: "esm",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  const js = result.outputFiles[0].text.trimEnd();
  if (js.includes("]]>")) throw new Error("esbuild 产物包含 CDATA 结束符 ]]>，无法嵌入 .bar");
  if (/\brequire\s*\(/.test(js)) throw new Error("esbuild 产物包含 require()，应为纯 ESM");
  return js;
}

// .bar 模板：根元素全部属性 + permissions + inputs + docs + script CDATA。
const template = (js) => `<bar protocol-version="0"
     id="token-bar"
     title="TokenBar"
     version="${VERSION}"
     min-app-version="0.4.0"
     license="Apache-2.0"
     category="ai"
     refresh="5m"
     placements="menubar"
     open-mode="flyout"
     material="transparent"
     widget="true"
     notch="true"
     description="Claude, Codex, Gemini, Grok and custom AI relay usage limits on a dot-matrix LED display, with reset countdowns."
     homepage="https://github.com/0tt0/token-bar"
     icon="${ICON}">

  <locale lang="zh-Hans" title="TokenBar" description="在点阵 LED 屏上查看 Claude、Codex、Gemini、Grok 与自定义 AI 中转站的用量限额与重置倒计时。" />

  <permissions>
    <network origin="https://api.anthropic.com" />
    <network origin="https://platform.claude.com" />
    <network origin="https://chatgpt.com" />
    <network origin="https://auth.openai.com" />
    <network origin="https://cloudcode-pa.googleapis.com" />
    <network origin="https://cli-chat-proxy.grok.com" />
    <network origin="https://openrouter.ai" />
    <file path="{{ inputs.claudeCredentials }}" />
    <file path="{{ inputs.codexAuth }}" />
    <file path="~/.gemini/oauth_creds.json" />
    <file path="~/.grok/auth.json" />
    <credential service="Claude Code-credentials" account="{{ user.name }}" />
    <credential service="Claude Code-credentials" account="claude-code-user" />
  </permissions>

  <inputs>
    <input name="claudeCredentials"
           type="file"
           label="Claude credentials file"
           default="~/.claude/.credentials.json"
           help="OAuth credentials written by Claude Code. On macOS the Keychain item is read as well.">
      <locale lang="zh-Hans" label="Claude 凭据文件" help="Claude Code 写下的 OAuth 凭据。在 macOS 上也会读取钥匙串项目。" />
    </input>
    <input name="codexAuth"
           type="file"
           label="Codex auth file"
           default="~/.codex/auth.json"
           help="Login state from the Codex CLI. Run codex login first.">
      <locale lang="zh-Hans" label="Codex 认证文件" help="Codex CLI 的登录状态，先运行 codex login。" />
    </input>
    <input name="claude"
           type="secret"
           label="Claude credentials override"
           placeholder="access token or credentials JSON"
           help="Optional manual override stored in the system credential store. Takes priority over the file and the Keychain.">
      <locale lang="zh-Hans" label="Claude 凭据（手动覆盖）" placeholder="access token 或 credentials JSON" help="可选，粘贴 Claude access token 或 credentials JSON；仅保存在系统钥匙串，优先于文件与钥匙串。" />
    </input>
    <input name="relayTokens"
           type="secret"
           label="Relay API keys (managed)"
           help="Managed automatically when you add or edit custom relays in the panel.">
      <locale lang="zh-Hans" label="中转站密钥（自动管理）" help="在面板中添加或编辑自定义中转站时自动保存在系统钥匙串中，无需手动填写。" />
    </input>
  </inputs>

  <docs><![CDATA[TokenBar on a dot-matrix LED display.

Built-in sources reuse the logins you already have:
- Claude Code: macOS Keychain item or ~/.claude/.credentials.json (path configurable), or paste a token in Settings.
- Codex: ~/.codex/auth.json (path configurable); run codex login first.
- Gemini: ~/.gemini/oauth_creds.json after signing in with gemini.
- Grok: ~/.grok/auth.json after signing in with grok.

Custom relays: open Settings → SOURCES → ADD RELAY and pick sub2api, new-api / one-api, OpenRouter or a generic endpoint. Network access to the relay host is requested on demand and revoked when the relay is removed. Relay API keys live in the system credential store.

The panel shows one source per page: swipe or scroll to change source, tap a source key to hide it, tap 5H / 7D / 5H 7D to change windows. Appearance, menu bar style, language and alerts live in Settings. The panel refreshes every 5 minutes.]]></docs>

  <script apis="${APIS.join(" ")}"><![CDATA[
${js}
  ]]></script>
</bar>
`;

// ---- apis 与调用点审计 ----
// 每条规则 = 一个 <script apis> 能力名 + 会用到它的调用点。
// 缺声明 → 构建失败（宿主对未声明的能力是静默降级，只能在这里拦）；声明未用 → 只提示。
const call = (path) => new RegExp(`\\$metrix\\??\\.${path}\\b|\\b${path}\\s*\\(`);

const API_RULES = [
  { api: "deadline", patterns: [/\bdeadline\.(set|cancel)\b/] },
  { api: "shell", patterns: [call("openURL"), call("openPath"), call("showItemInFolder")] },
  { api: "app", patterns: [/\bapp\??\.locale\b/, /\$metrix\??\.app\b/] },
  { api: "auth", patterns: [call("setSecret"), call("deleteSecret"), call("secret")] },
  { api: "localStorage", patterns: [/\blocalStorage\b/] },
  { api: "notification", patterns: [/\bnew Notification\s*\(/] },
  { api: "clipboard", patterns: [/\bnavigator\.clipboard\b/] },
  { api: "intl", patterns: [/\bIntl\./] },
  { api: "sqlite", patterns: [call("sqlite")] },
  { api: "match-media", patterns: [/\bmatchMedia\b/] },
];

function sourceFiles(dir = "src") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (entry.name.endsWith(".js")) out.push(path);
  }
  return out.sort();
}

function auditApis() {
  const used = new Map();
  for (const file of sourceFiles()) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        for (const rule of API_RULES) {
          if (!rule.patterns.some((pattern) => pattern.test(line))) continue;
          const at = used.get(rule.api) ?? [];
          at.push(`${file}:${index + 1}`);
          used.set(rule.api, at);
        }
      });
  }
  const declared = new Set(APIS);
  const missing = [...used.entries()].filter(([api]) => !declared.has(api)).map(([api, at]) => ({ api, at }));
  if (missing.length) {
    const detail = missing.map(({ api, at }) => `  - ${api}：${at.join("、")}`).join("\n");
    throw new Error(`apis 缺少声明（调用点在 src/）:\n${detail}\n请在 build.mjs 的 APIS 里补上。`);
  }
  const unused = [...declared].filter((api) => !used.has(api));
  const lines = [`apis 审计：${APIS.length} 项声明，${used.size} 项在用`];
  if (unused.length) lines.push(`  提示：声明未用 ${unused.join("、")}`);
  for (const [api, at] of [...used.entries()].sort()) lines.push(`  ✓ ${api} ← ${at.length} 处`);
  console.log(lines.join("\n"));
}

// <permissions> 侧的核对：src 里用到的本机文件 / 凭据 / 主机必须真的在模板里授过权，
// 否则 --check 通过、真机却静默读不到。
// 只审计取数层（src/api/）：UI 层的 URL 都是 openURL 目标，由宿主 shell 打开，不需要 <network>。
const IGNORED_HOSTS = new Set([
  "example.com",
  "www.example.com",
  "your-relay.example",
  "github.com",
  "localhost",
  // openURL 目标（USAGE_URLS）与 Grok 凭据里的 scope 键，不是 fetch 目标
  "claude.ai",
  "gemini.google.com",
  "grok.com",
  "auth.x.ai",
]);

function auditPermissions(barSource) {
  const js = sourceFiles("src/api").map((f) => readFileSync(f, "utf8")).join("\n");
  const needs = [];
  if (/\.readFile\s*\(|\.files\.read\s*\(/.test(js)) needs.push("file");
  if (/\.readCredential\s*\(/.test(js)) needs.push("credential");
  if (/\bfetch\s*\(/.test(js)) needs.push("network");
  for (const kind of needs) {
    if (!new RegExp(`<${kind}\\b`).test(barSource)) {
      throw new Error(`permissions 审计未通过：src 用了 ${kind}，但模板里没有 <${kind}> 授权`);
    }
  }
  const hosts = new Set(
    [...js.matchAll(/https:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase()).filter((h) => !IGNORED_HOSTS.has(h)),
  );
  const declared = new Set(
    [...barSource.matchAll(/<network origin="https:\/\/([a-z0-9.-]+)"/gi)].map((m) => m[1].toLowerCase()),
  );
  const missing = [...hosts].filter((h) => !declared.has(h));
  if (missing.length) {
    throw new Error(`permissions 审计未通过：这些主机没有 <network> 授权：${missing.join(", ")}`);
  }
  console.log(`permissions 审计：<${needs.join("> <")}> 已声明；${hosts.size} 个静态主机全部授权`);
}

// 从 .bar 提取 CDATA 脚本（校验用）
function extractScript(src) {
  const m = src.match(/<script[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/script>/);
  if (!m) throw new Error("script CDATA not found");
  return m[1];
}

function validate(path) {
  const src = readFileSync(path, "utf8");
  if (!/^\s*<bar\b/.test(src)) throw new Error("bar 根元素开头异常");
  if (!src.trimEnd().endsWith("</bar>")) throw new Error("bar 根元素未闭合");
  const opens = (src.match(/<bar\b/g) || []).length;
  const closes = (src.match(/<\/bar>/g) || []).length;
  if (opens !== 1 || closes !== 1) throw new Error("bar 根元素数量异常");
  const cdataOpens = (src.match(/<!\[CDATA\[/g) || []).length;
  const cdataCloses = (src.match(/\]\]>/g) || []).length;
  if (cdataOpens !== cdataCloses) throw new Error("CDATA 定界符数量不配对");
  const js = extractScript(src);
  const dir = mkdtempSync(join(tmpdir(), "bar-check-"));
  const file = join(dir, "script.mjs");
  writeFileSync(file, js);
  execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  auditApis();
  auditPermissions(src);
  return js;
}

if (process.argv.includes("--check")) {
  const current = readFileSync(OUT, "utf8");
  validate(OUT);
  const fresh = await bundle();
  if (current !== template(fresh)) {
    throw new Error("token-bar.bar 与 src/ 构建结果不一致，请重跑 node build.mjs");
  }
  console.log(`check 通过：XML 良构、CDATA 语法有效、与 src/ 构建一致（${VERSION}）`);
} else {
  const js = await bundle();
  writeFileSync(OUT, template(js));
  validate(OUT);
  console.log(`构建完成：${OUT}（脚本 ${js.split("\n").length} 行）`);
}
