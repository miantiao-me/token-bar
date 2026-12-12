// 一次只预约最近的窗口。宿主会在重启后重投，保留 id 以忽略旧事件。
const key = "quota.resetDeadline.v1";

function pending() {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

export async function scheduleReset(items) {
  const now = Date.now();
  let at = Infinity;
  for (const item of items) {
    for (const window of item.windows || []) {
      const time = window.resetsAt * 1000;
      if (Number.isFinite(time) && time > now && time < at) at = time;
    }
  }

  const current = pending();
  if (current?.at === at) return;
  try {
    if (current) {
      if (current.at > now) await $metrix.system("deadline.cancel", { id: current.id });
      localStorage.removeItem(key);
    }
    if (at < Infinity && at - now <= 365 * 86400000) {
      const id = await $metrix.system("deadline.set", { at });
      localStorage.setItem(key, JSON.stringify({ id, at }));
    }
  } catch {
    // 旧版宿主或权限不可用时沿用周期刷新。
  }
}

export function consumeReset(id) {
  if (!id || pending()?.id !== id) return false;
  localStorage.removeItem(key);
  return true;
}
