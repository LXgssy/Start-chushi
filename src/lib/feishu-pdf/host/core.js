// host/core.js — Node 内建模块（path / os / crypto / url / zlib / async_hooks / perf_hooks / util / events）
// 在浏览器里的替身。每个导出名与 Node 同名同义，飞鼠源码零改动即可调用。
import { Buffer } from "buffer";
import pathBrowserify from "path-browserify";
import { Transform, Readable } from "./stream.js";

// ---------- path ----------
// POSIX 语义（浏览器里没有盘符，飞鼠在非 win32 平台走的正是这套分支）。
export const path = Object.assign({}, pathBrowserify.posix, {
  posix: pathBrowserify.posix,
  win32: pathBrowserify.win32,
  sep: "/",
  delimiter: ":",
});

// ---------- os ----------
const GIB = 1024 ** 3;
function deviceMemoryBytes() {
  // navigator.deviceMemory 是近似值（上限 8 GiB）；取不到时按 8 GiB 估计。
  const gib = typeof navigator !== "undefined" && Number.isFinite(navigator.deviceMemory) ? navigator.deviceMemory : 8;
  return Math.max(4, Math.min(8, gib)) * GIB;
}
function performanceMemory() {
  // Chrome 非标 performance.memory：jsHeapSizeLimit 是 V8 堆上限，不是物理内存，仅用于 free 的保守估计。
  const mem = typeof performance !== "undefined" ? performance.memory : undefined;
  return mem && Number.isFinite(mem.jsHeapSizeLimit) ? mem : null;
}
export const os = {
  tmpdir: () => "/tmp",
  homedir: () => "/home",
  platform: () => "browser",
  type: () => "Browser",
  arch: () => (typeof navigator !== "undefined" && navigator.userAgentData?.platform ? "browser" : "browser"),
  cpus: () => Array.from({ length: os.availableParallelism() }, () => ({ model: "browser", speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } })),
  freemem: () => {
    const mem = performanceMemory();
    return mem ? Math.max(128 * 1024 * 1024, Math.floor(deviceMemoryBytes() / 2)) : Math.floor(deviceMemoryBytes() / 2);
  },
  totalmem: () => deviceMemoryBytes(),
  availableParallelism: () => {
    const n = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined;
    return Number.isFinite(n) && n > 0 ? n : 4;
  },
  EOL: "\n",
  networkInterfaces: () => ({}),
  hostname: () => "chushi-newtab",
  userInfo: () => ({ username: "user", uid: 0, gid: 0, shell: null, homedir: "/home" }),
};

// ---------- crypto（飞鼠只用 randomUUID + createHash("sha256")）----------
export function randomUUID() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function randomBytes(size) {
  const bytes = new Uint8Array(size);
  globalThis.crypto.getRandomValues(bytes);
  return Buffer.from(bytes.buffer);
}

// 纯 JS SHA-256（FIPS 180-4）：createHash 在飞鼠代码里是同步调用，WebCrypto 的 digest 是异步的，故自带实现。
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const H0 = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);

function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

export function sha256(...chunks) {
  const h = new Uint32Array(H0);
  const w = new Uint32Array(64);
  let length = 0;
  for (const chunk of chunks) length += chunk.byteLength;
  const bitLengthHi = Math.floor((length * 8) / 0x100000000);
  const bitLengthLo = (length * 8) >>> 0;
  const padLength = (length % 64 < 56 ? 56 : 120) - (length % 64);
  const total = new Uint8Array(length + padLength + 8);
  let offset = 0;
  for (const chunk of chunks) { total.set(chunk, offset); offset += chunk.byteLength; }
  total[length] = 0x80;
  const view = new DataView(total.buffer);
  view.setUint32(total.length - 8, bitLengthHi);
  view.setUint32(total.length - 4, bitLengthLo);
  for (let block = 0; block < total.length; block += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint32Array(h);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

class Hash {
  constructor(algorithm) {
    const name = String(algorithm || "").toLowerCase().replace("-", "");
    if (name !== "sha256") throw new Error(`Digest method not supported (host/crypto 仅实现飞鼠用到的 sha256): ${algorithm}`);
    this.chunks = [];
  }
  update(data) { this.chunks.push(typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength)); return this; }
  digest(encoding) {
    const bytes = new Uint8Array(sha256(...this.chunks));
    if (!encoding) return Buffer.from(bytes);
    if (encoding === "hex") return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return Buffer.from(bytes).toString(encoding);
  }
}

export function createHash(algorithm) { return new Hash(algorithm); }
export function createHmac() { throw new Error("createHmac is not available in the browser host"); }
export function timingSafeEqual(a, b) { return Buffer.from(a).equals(Buffer.from(b)); }
export const webcrypto = globalThis.crypto;
export const subtle = globalThis.crypto?.subtle;

export const crypto = {
  randomUUID, randomBytes, randomInt: (min, max) => min + Math.floor(Math.random() * (max - min)), createHash, createHmac, timingSafeEqual, webcrypto, subtle,
  getRandomValues: (arr) => globalThis.crypto.getRandomValues(arr),
};

// ---------- url ----------
export const url = {
  fileURLToPath: (u) => {
    const s = String(u);
    if (s.startsWith("file://")) {
      let p = s.slice("file://".length);
      if (p.startsWith("localhost/")) p = p.slice("localhost".length);
      try { return decodeURIComponent(p); } catch { return p; }
    }
    return s;
  },
  pathToFileURL: (p) => ({ href: `file://${String(p).startsWith("/") ? "" : "/"}${String(p).replaceAll("\\", "/")}`, toString() { return this.href; } }),
};

// ---------- zlib ----------
// 同步：deflateSync（image.js 写 PDF 图片流）/ inflateRaw（zip/xlsx 读取）。
// 流式：yazl 用 new zlib.DeflateRaw({level}) 当 Transform 串进管道，yauzl 用 zlib.createInflateRaw()。
// 回调：yazl 用 zlib.deflateRaw(buffer, {level}, cb) 压缩文件内容。
// 全部由 fflate 实现（DEFLATE = raw；Inflate 流自动识别 zlib 头，所以 Inflate/InflateRaw 共用一个类）。
import { deflateSync as fflateDeflateSync, inflateSync as fflateInflateSync, Inflate as FflateInflate, Deflate as FflateDeflate, Gzip as FflateGzip, Gunzip as FflateGunzip, Zlib as FflateZlib, zlibSync as fflateZlibSync, unzipSync as fflateUnzipSync, gunzipSync as fflateGunzipSync, gzipSync as fflateGzipSync } from "fflate";

function toU8(data) {
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
}
function fromU8(data) { return Buffer.from(data.buffer, data.byteOffset, data.byteLength); }
function levelOf(options) {
  const level = options?.level;
  return Number.isFinite(level) && level >= 0 ? level : 6;
}
function callbackForm(sync) {
  return (data, options, callback) => {
    if (typeof options === "function") { callback = options; options = undefined; }
    try { callback(null, sync(data, options)); } catch (error) { callback(error); }
  };
}

class FflateTransform extends Transform {
  constructor(Stream, options) {
    super({ readableObjectMode: false, writableObjectMode: false });
    // fflate 流式类：new Cls(cb) 或 new Cls({level}, cb)
    this.handler = options ? new Stream(options, (chunk) => this.push(Buffer.from(chunk))) : new Stream((chunk) => this.push(Buffer.from(chunk)));
  }
  _write(chunk, encoding, callback) { try { this.handler.push(toU8(chunk), false); callback(); } catch (err) { callback(err); } }
  _final(callback) { try { this.handler.push(new Uint8Array(0), true); callback(); } catch (err) { callback(err); } }
}
class DeflateTransform extends FflateTransform { constructor(options) { super(FflateDeflate, options); } }
class InflateTransform extends FflateTransform { constructor(options) { super(FflateInflate, options); } }
class GzipTransform extends FflateTransform { constructor(options) { super(FflateGzip, options); } }
class GunzipTransform extends FflateTransform { constructor(options) { super(FflateGunzip, options); } }
class ZlibTransform extends FflateTransform { constructor(options) { super(FflateZlib, options); } }

const deflateSync = (data, options) => fromU8(fflateDeflateSync(toU8(data), { level: levelOf(options) }));
const gzipSync = (data, options) => fromU8(fflateGzipSync(toU8(data), { level: levelOf(options) }));
const zlibSync = (data, options) => fromU8(fflateZlibSync(toU8(data), { level: levelOf(options) }));

export const zlib = {
  deflateSync,
  deflateRawSync: deflateSync,
  gzipSync,
  zlibSync,
  unzipSync: (data) => fromU8(fflateUnzipSync(toU8(data))),
  inflateSync: (data) => fromU8(fflateInflateSync(toU8(data))),
  inflateRawSync: (data) => fromU8(fflateInflateSync(toU8(data))),
  gunzipSync: (data) => fromU8(fflateGunzipSync(toU8(data))),
  deflate: callbackForm(deflateSync),
  deflateRaw: callbackForm(deflateSync),
  gzip: callbackForm(gzipSync),
  // 流式（Node 语义：不传 options 也可以）
  Deflate: DeflateTransform,
  DeflateRaw: DeflateTransform,
  Inflate: InflateTransform,
  InflateRaw: InflateTransform,
  Gzip: GzipTransform,
  Gunzip: GunzipTransform,
  Zlib: ZlibTransform,
  createDeflate: (options) => new DeflateTransform(options),
  createDeflateRaw: (options) => new DeflateTransform(options),
  createInflate: (options) => new InflateTransform(options),
  createInflateRaw: (options) => new InflateTransform(options),
  createGzip: (options) => new GzipTransform(options),
  createGunzip: (options) => new GunzipTransform(options),
  createZlib: (options) => new ZlibTransform(options),
  constants: { Z_NO_COMPRESSION: 0, Z_BEST_SPEED: 1, Z_BEST_COMPRESSION: 9, Z_DEFAULT_COMPRESSION: -1 },
};

// ---------- async_hooks（AsyncLocalStorage）----------
// 飞鼠 conversion-progress 用 AsyncLocalStorage 把「当前任务的进度上报函数」带进异步调用链。
// 浏览器没有 AsyncLocalStorage；「初始」宿主保证同一时刻只跑一个转换任务（host/entry.js 串行队列），
// 所以一个模块级栈即可等价：run() 入栈、回调结束出栈，getStore() 取栈顶且归属本实例。
const alsStack = [];
export class AsyncLocalStorage {
  constructor() { this.kSymbol = Symbol("als"); }
  run(store, callback, ...args) {
    alsStack.push({ store, owner: this });
    try {
      const result = callback(...args);
      if (result && typeof result.then === "function") return result.finally(() => { this._pop(); });
      this._pop();
      return result;
    } catch (err) { this._pop(); throw err; }
  }
  _pop() {
    for (let i = alsStack.length - 1; i >= 0; i -= 1) if (alsStack[i].owner === this) { alsStack.splice(i, 1); return; }
  }
  getStore() {
    for (let i = alsStack.length - 1; i >= 0; i -= 1) if (alsStack[i].owner === this) return alsStack[i].store;
    return undefined;
  }
  disable() { this._pop(); }
  enterWith(store) { alsStack.push({ store, owner: this }); }
  static bind(fn) { return fn; }
  static snapshot() { return (fn) => fn; }
}
export const async_hooks = { AsyncLocalStorage };

// ---------- perf_hooks ----------
export const performance = globalThis.performance || { now: () => Date.now() };
export const perf_hooks = { performance };

// ---------- events / util（直接复用 browserify 官方 polyfill）----------
export { default as EventEmitter, errorMonitor } from "events";
export { default as util } from "util";
export { Buffer };
