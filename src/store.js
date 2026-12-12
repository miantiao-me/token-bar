// 状态与编排：取数、翻页、显隐、外观设置、视图切换。全部显式字段，没有隐式布尔。
import { scheduleReset } from "./reset-deadline.js";
import { clamp } from "es-toolkit/math";
import { loadAllBuiltins, BUILTIN_IDS } from "./api/builtin/index.js";
import { loadRelay, loadRelayConfigs, readRelayTokens } from "./api/relay/index.js";
import { readJSON, writeJSON, readText, writeText } from "./persist.js";
import { invalidate } from "./host.js";
import { runAlerts } from "./alerts.js";
import { baseColor, DEFAULT_COLORS } from "./led/theme.js";

const KEYS = {
  hidden: "token-bar:hidden:v1",
  window: "token-bar:window:v1",
  look: "token-bar:look:v1",
};

/** 外观与告警的默认值（TokenBar 的 GERAL 面板）。 */
export const DEFAULT_LOOK = {
  colors: { ...DEFAULT_COLORS },
  round: true,
  glow: 1,
  levelColors: false,
  warnRed: true,
  tray: "both",
  alerts: { t80: true, t95: true, reset: true },
};

const STALE_MS = 5 * 60 * 1000;

const mergeLook = (stored) => ({
  ...DEFAULT_LOOK,
  ...(stored && typeof stored === "object" ? stored : {}),
  colors: { ...DEFAULT_COLORS, ...(stored?.colors ?? {}) },
  alerts: { ...DEFAULT_LOOK.alerts, ...(stored?.alerts ?? {}) },
});

const state = {
  inputs: {},
  providers: [],
  lastFetch: 0,
  inflight: null,
  page: 0,
  hidden: new Set(readJSON(KEYS.hidden, [])),
  windowMode: readText(KEYS.window, "short"),
  look: mergeLook(readJSON(KEYS.look, null)),
  view: "device", // device | settings
  settingsTab: "general", // general | sources | alerts | about
  relayDraft: null,
  /** null | { kind: "error" | "ok", text } —— 种类显式，别再靠字符串内容猜 */
  relayMessage: null,
};

export const getState = () => state;


export const syncInputs = (inputs) => {
  if (inputs) state.inputs = inputs;
};

export const isStale = () => state.lastFetch > 0 && Date.now() - state.lastFetch > STALE_MS;

// ---------- 取数 ----------

export const refresh = (env) => {
  if (state.inflight) return state.inflight;
  if (env?.inputs) state.inputs = env.inputs;
  state.inflight = (async () => {
    try {
      const relays = loadRelayConfigs();
      const tokens = readRelayTokens();
      const [builtins, relayResults] = await Promise.all([
        loadAllBuiltins({
          claudeCredentials: state.inputs.claudeCredentials,
          codexAuth: state.inputs.codexAuth,
        }),
        Promise.all(relays.map((relay) => loadRelay(relay, tokens[relay.id] ?? ""))),
      ]);
      state.providers = [...builtins, ...relayResults];
      runAlerts(state.providers, state.look.alerts, nowSeconds());
      await scheduleReset(state.providers);
    } catch {
      // 各源失败已各自落成 failedProvider（带 status + error + hint），这里只可能是
      // 读配置出错 —— 保留上一轮快照即可，不额外维护一份全局错误态。
    } finally {
      state.lastFetch = Date.now();
      state.inflight = null;
      invalidate();
    }
  })();
  return state.inflight;
};

// ---------- 源与分页 ----------

/** 内置源固定顺序在前，其余（中转站）按配置顺序。 */
export const ordered = () => {
  const have = state.providers;
  const builtins = BUILTIN_IDS.map((id) => have.find((p) => p.id === id)).filter(Boolean);
  const rest = have.filter((p) => !BUILTIN_IDS.includes(p.id));
  return [...builtins, ...rest];
};

/** 隐藏列表持久化，所以新出现的源默认可见；全隐藏时回退为全部。 */
export const visible = () => {
  const all = ordered();
  const shown = all.filter((p) => !state.hidden.has(p.id));
  return shown.length ? shown : all;
};

/** 当前页的源。纯读取：越界只做钳制，不回写 state（写回会让 getter 有副作用）。 */
/** 当前 Unix 秒。各 surface 共用，避免每处各写一遍 Math.round(Date.now()/1000)。 */
export const nowSeconds = () => Math.round(Date.now() / 1000);

/** 可见且取数成功的源：菜单栏 / 刘海 / 小组件只展示这些。 */
export const activeProviders = () => visible().filter((p) => p.status === "ok");

export const current = () => {
  const list = visible();
  return list.length ? list[clamp(state.page, 0, list.length - 1)] : null;
};

/**
 * 分页机：clamp（拖拽，到头即停）与 wrap（分页点 / 滚轮，循环）两种走法。
 * 少于 2 页时不动，避免单源设备屏上出现无意义的 invalidate。
 */
const goPage = (target, { wrap = false } = {}) => {
  const count = visible().length;
  if (count < 2) return;
  state.page = wrap ? ((target % count) + count) % count : clamp(target, 0, count - 1);
  invalidate();
};

export const setPage = (index) => goPage(index);
export const dragPage = (delta) => goPage(state.page + delta);

/** 点击 AI 键：亮 → 隐藏（可见数 > 1 才允许），灭 → 显示。 */
export const toggleHidden = (id) => {
  const all = ordered();
  // 先清洗已消失的源（上游 setter 用 all.filter { !newValue.contains }），
  // 否则陈旧 id 会让「还剩几个可见」被低估，提前禁止隐藏
  const known = new Set(all.map((p) => p.id));
  for (const hid of [...state.hidden]) if (!known.has(hid)) state.hidden.delete(hid);
  if (state.hidden.has(id)) state.hidden.delete(id);
  else if (all.length - state.hidden.size > 1) state.hidden.add(id);
  else return;
  writeJSON(KEYS.hidden, [...state.hidden]);
  // 上游不重置 index，靠 index % count 取模；我方保持当前页在可见列表里的相对位置
  state.page = clamp(state.page, 0, Math.max(0, visible().length - 1));
  invalidate();
};

/** 取消全部隐藏（设置页的「显示全部」）。 */
export const showAllSources = () => {
  if (!state.hidden.size) return;
  state.hidden = new Set();
  writeJSON(KEYS.hidden, []);
  state.page = 0;
  invalidate();
};

/** 当前被隐藏的源 id 列表。 */
export const hiddenIds = () => ordered().filter((p) => state.hidden.has(p.id)).map((p) => p.id);

/** 窗口键：5H → 7D → 5H 7D → 5H。 */
export const cycleWindow = () => {
  state.windowMode = { short: "long", long: "both", both: "short" }[state.windowMode] ?? "both";
  writeText(KEYS.window, state.windowMode);
  invalidate();
};

/**
 * 当前页要上屏的窗口：short → 第 1 个；long → 第 2 个（没有就回退第 1 个）；both → 前 2 个。
 * 余额型源返回空数组（走 BAL 布局）。
 */
export const pickWindows = (provider) => {
  if (!provider || provider.balance) return [];
  const ws = provider.windows ?? [];
  if (state.windowMode === "both") return ws.length ? ws.slice(0, 2) : [null];
  if (state.windowMode === "long") return [ws[1] ?? ws[0] ?? null];
  return [ws[0] ?? null];
};

// ---------- 外观 ----------

export const setLook = (patch) => {
  state.look = mergeLook({ ...state.look, ...patch });
  writeJSON(KEYS.look, state.look);
  invalidate();
};

export const setLookColor = (key, value) => setLook({ colors: { ...state.look.colors, [key]: value } });

export const resetLook = () => {
  state.look = mergeLook(null);
  writeJSON(KEYS.look, state.look);
  invalidate();
};

/** 传给 drawPage 的主题。 */
export const theme = () => {
  const { colors, round, glow, levelColors, warnRed } = state.look;
  return { text: colors.text, timer: colors.timer, round, glow, levelColors, warnRed };
};

/** 源的身份色：优先采用用户在外观设置中自定义的颜色，其次用源自带色，最后按 id 哈希回落。 */
export const providerColor = (provider) =>
  state.look.colors[provider.id] ?? provider.color ?? baseColor(provider.id);


// ---------- 视图与中转站表单 ----------

const EMPTY_DRAFT = { id: null, type: "sub2api", name: "", baseUrl: "", path: "", userId: "" };

/** 收起表单：离开设置页、切 tab、取消、保存完成都走这里，避免三处各清一遍。 */
const closeRelayForm = () => {
  state.relayDraft = null;
  state.relayMessage = null;
};

export const setView = (view, tab) => {
  state.view = view;
  if (tab) state.settingsTab = tab;
  if (view !== "settings") closeRelayForm();
  invalidate();
};

export const setSettingsTab = (tab) => {
  state.settingsTab = tab;
  closeRelayForm();
  invalidate();
};

/** 打开表单：传 relay 是编辑，不传是新增。 */
export const startRelayDraft = (relay) => {
  state.relayDraft = relay ? { ...relay } : { ...EMPTY_DRAFT };
  state.relayMessage = null;
  invalidate();
};

export const setRelayMessage = (kind, text) => {
  state.relayMessage = text ? { kind, text } : null;
  invalidate();
};

export const clearRelayDraft = () => {
  closeRelayForm();
  invalidate();
};
