// host/timers.js — setImmediate / clearImmediate 的浏览器实现（esbuild inject 注入；飞鼠 owned-tasks.stopAll 用到）。
// 与 Node 的 setImmediate 一样是「本轮事件循环之后」的宏任务：优先用 MessageChannel（比 setTimeout(0) 更快、不被限流到 4ms）。
const immediates = new Set();
let channel = null;

function flush() {
  for (const entry of [...immediates]) {
    immediates.delete(entry);
    if (!entry.cancelled) entry.callback();
  }
}

function schedule() {
  if (typeof MessageChannel !== "undefined") {
    if (!channel) channel = new MessageChannel();
    channel.port1.onmessage = flush;
    channel.port2.postMessage(0);
    return;
  }
  setTimeout(flush, 0);
}

export function setImmediate(callback, ...args) {
  const entry = { callback: () => callback(...args), cancelled: false };
  immediates.add(entry);
  if (immediates.size === 1) schedule();
  return entry;
}

export function clearImmediate(handle) {
  if (handle) handle.cancelled = true;
  immediates.delete(handle);
}
