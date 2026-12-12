// Worker 入口：scheduled 取数、render 出各 surface、event 处理生命周期。
import { consumeReset } from "./reset-deadline.js";
import { refresh, syncInputs, getState, isStale } from "./store.js";
import { devicePanel } from "./ui/device.js";
import { settingsPanel } from "./ui/settings.js";
import { tray } from "./ui/tray.js";
import { notch } from "./ui/notch.js";
import { widget } from "./ui/widget.js";
import { invalidate, platform } from "./host.js";

/** 宿主当前请求的 surface；没请求的就不生成，省渲染树预算。 */
const requested = () => {
  try {
    if (typeof $metrix === "undefined" || typeof $metrix.outputs !== "function") return null;
    return $metrix.outputs();
  } catch {
    return null;
  }
};

export default {
  async scheduled(env) {
    syncInputs(env?.inputs);
    await refresh(env);
  },

  render(env) {
    syncInputs(env?.inputs);
    const { view } = getState();
    const outputs = requested();
    const families = outputs?.widget?.families ?? [];
    const out = {
      tray: tray(),
      // 设备屏跟随窗口尺寸（frameless 窗口可缩放），设置页固定宽度
      panel: view === "settings" ? settingsPanel() : devicePanel(env?.viewport),
    };
    // 只在真有小组件需求时才生成 widget 树（三档合计 0.63 MiB）：
    //   families 有值 → 只生成被请求的档位
    //   known 但没有 families → 桌面还没放小组件，只生成 small 供画廊预览
    //   无 outputs()（fixture / 旧宿主）→ 三档全出
    if (!outputs) out.widget = widget();
    else if (outputs.widget?.known) out.widget = widget(families.length ? families : ["small"]);
    // Linux 上宿主不显示刘海
    if (platform() !== "linux" && (!outputs || outputs.notch)) out.notch = notch();
    return out;
  },

  async event(name, payload) {
    if (name === "deadline" && consumeReset(payload?.id)) return refresh();
    const type = payload?.type;
    if (name === "lifecycle" && type === "expand" && isStale()) void refresh();
    if (name === "system" && type === "network.change") void refresh();
    if (name === "system" && type === "power.resume") void refresh();
    if (name === "outputs") invalidate();
  },
};
