// host/process.js — 浏览器里的 `process` 替身（esbuild inject 注入到所有被打包模块）。
// 飞鼠源码只用到 platform / arch / env / resourcesPath / versions / kill / nextTick / stdout / stderr / cwd。
// platform 固定 "linux"：飞鼠在非 win32 平台走的正是 POSIX 路径与 signal 分支。
const listeners = new Map();

function noop() {}

export const process = {
  browser: true,
  platform: "linux",
  arch: "x64",
  version: "v20.11.1",
  versions: { node: undefined, v8: "", chrome: typeof navigator !== "undefined" ? "" : "", electron: undefined },
  env: Object.create(null),
  argv: ["/chushi-newtab", "feishu-pdf"],
  argv0: "chushi-newtab",
  execPath: "/chushi-newtab",
  execArgv: [],
  pid: 1,
  title: "chushi-newtab",
  cwd: () => "/",
  chdir: () => { throw new Error("process.chdir is not supported in the browser host"); },
  resourcesPath: "",
  nextTick(callback, ...args) {
    // 与 Node 一致：nextTick 回调在本轮微任务里、Promise 之前执行。浏览器里用 queueMicrotask 等价替代。
    queueMicrotask(() => callback(...args));
  },
  on(event, listener) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(listener);
    return this;
  },
  once(event, listener) {
    const wrapper = (...args) => { this.off(event, wrapper); listener(...args); };
    this.on(event, wrapper);
    return this;
  },
  off(event, listener) { listeners.get(event)?.delete(listener); return this; },
  addListener(event, listener) { return this.on(event, listener); },
  removeListener(event, listener) { return this.off(event, listener); },
  removeAllListeners(event) { if (event) listeners.delete(event); else listeners.clear(); return this; },
  emit(event, ...args) {
    for (const listener of listeners.get(event) || []) listener(...args);
    return false;
  },
  listeners: (event) => [...(listeners.get(event) || [])],
  kill: () => true,
  exit: () => { throw new Error("process.exit is not available in the browser host"); },
  abort: () => { throw new Error("process.abort is not available in the browser host"); },
  umask: () => 0o022,
  uptime: () => Math.floor(performance.now() / 1000),
  hrtime: (time) => {
    const now = performance.timeOrigin + performance.now();
    const ms = Number.isFinite(time) ? now - time : now;
    return [Math.floor(ms / 1000), Math.floor((ms % 1000) * 1e6)];
  },
  memoryUsage: () => {
    const mem = performance.memory;
    return { rss: mem?.usedHeapSize || 0, heapTotal: mem?.totalHeapSize || 0, heapUsed: mem?.usedHeapSize || 0, external: 0, arrayBuffers: 0 };
  },
  geteuid: () => 0,
  getegid: () => 0,
  stdout: { write: (chunk) => { console.log(String(chunk).trimEnd()); return true; }, end: noop, on: noop, once: noop, columns: 80 },
  stderr: { write: (chunk) => { console.warn(String(chunk).trimEnd()); return true; }, end: noop, on: noop, once: noop, columns: 80 },
  stdin: { on: noop, once: noop, resume: noop, pause: noop },
};

export default process;
