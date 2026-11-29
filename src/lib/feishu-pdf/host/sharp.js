// host/sharp.js — sharp 在浏览器里的替身：全部操作落在 Canvas 像素管线上。
// 飞鼠源码原样调用 sharp(input, {limitInputPixels}).rotate().flatten().grayscale().normalize().sharpen().resize().png().toFile() 等，
// 这里按 sharp 的语义逐个实现（惰性管线：构造时只记录操作，await 输出时才解码并执行）。
// 颜色通道语义与 sharp 一致：grayscale → 1 通道，removeAlpha → RGB 3 通道，ensureAlpha → 4 通道；raw() 输出按当前通道数排列。
import { Buffer } from "buffer";
import { readFileBytes, writeFileBytes } from "./vfs.js";
import { createCanvas, decodeImage, drawImage, encodeCanvas, getContext, getPixels, putPixels } from "./canvas.js";

class SharpError extends Error {
  constructor(message, code = "ERR_SHARP_HOST") {
    super(message);
    this.name = "Error";
    this.code = code;
  }
}

// ---------- 颜色 ----------
const NAMED = {
  transparent: { r: 0, g: 0, b: 0, a: 0 }, black: { r: 0, g: 0, b: 0, a: 255 }, white: { r: 255, g: 255, b: 255, a: 255 },
  red: { r: 255, g: 0, b: 0, a: 255 }, green: { r: 0, g: 128, b: 0, a: 255 }, blue: { r: 0, g: 0, b: 255, a: 255 },
  gray: { r: 128, g: 128, b: 128, a: 255 }, grey: { r: 128, g: 128, b: 128, a: 255 }, silver: { r: 192, g: 192, b: 192, a: 255 },
  yellow: { r: 255, g: 255, b: 0, a: 255 }, orange: { r: 255, g: 165, b: 0, a: 255 },
};

export function parseColor(background, fallback = { r: 0, g: 0, b: 0, a: 0 }) {
  if (background === undefined || background === null || background === "") return { ...fallback };
  if (typeof background === "object") {
    return { r: background.r ?? 0, g: background.g ?? 0, b: background.b ?? 0, a: Math.round((background.alpha ?? 1) * 255) };
  }
  const text = String(background).trim();
  const lower = text.toLowerCase();
  if (NAMED[lower]) return { ...NAMED[lower] };
  let m = /^#([0-9a-f]{3,4})$/i.exec(text);
  if (m) {
    const [r, g, b, a] = m[1].split("").map((c) => parseInt(c + c, 16));
    return { r, g, b, a: Number.isFinite(a) ? a : 255 };
  }
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text);
  if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: m[2] ? parseInt(m[2], 16) : 255 };
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(text);
  if (m) return { r: Math.round(Number(m[1])), g: Math.round(Number(m[2])), b: Math.round(Number(m[3])), a: m[4] === undefined ? 255 : Math.round(Number(m[4]) * 255) };
  // 其它 CSS 颜色名：交给画布归一化后递归解析。
  try {
    const canvas = createCanvas(1, 1);
    const ctx = getContext(canvas);
    ctx.fillStyle = "#000000";
    ctx.fillStyle = text;
    if (ctx.fillStyle !== "#000000" || /^#000000$/i.test(text)) return parseColor(ctx.fillStyle, fallback);
  } catch { /* 回退默认色 */ }
  return { ...fallback };
}

// ---------- 格式探测 ----------
export function detectFormat(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const head = (n) => view.subarray(0, Math.min(n, view.length));
  const h = head(16);
  const latin = (s, e) => String.fromCharCode(...view.subarray(s, Math.min(e, view.length)));
  if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return { format: "png", mime: "image/png" };
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return { format: "jpeg", mime: "image/jpeg" };
  if (latin(0, 4) === "RIFF" && latin(8, 12) === "WEBP") return { format: "webp", mime: "image/webp" };
  if (latin(0, 6) === "GIF87a" || latin(0, 6) === "GIF89a") return { format: "gif", mime: "image/gif" };
  if (latin(0, 2) === "BM") return { format: "bmp", mime: "image/bmp" };
  if ((latin(0, 4) === "II*\0" || latin(0, 4) === "MM\0*")) return { format: "tiff", mime: "image/tiff" };
  if (h[0] === 0 && h[1] === 0 && h[2] === 1 && h[3] === 0) return { format: "ico", mime: "image/x-icon" };
  if (latin(4, 8) === "ftyp") return { format: /avif|avis/.test(latin(8, 32)) ? "avif" : "heif", mime: "image/avif" };
  const text = String.fromCharCode(...head(512)).replace(/^\s+/, "").toLowerCase();
  if (text.startsWith("<") && (text.includes("<svg") || text.includes("<?xml") || text.includes("<!doctype svg"))) return { format: "svg", mime: "image/svg+xml" };
  return { format: undefined, mime: "application/octet-stream" };
}

// ---------- 像素工具 ----------
function hasAlphaChannel(data) {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  return false;
}

function toCanvas(state) {
  const canvas = createCanvas(state.width, state.height);
  putPixels(canvas, state.data);
  return canvas;
}

function gaussianKernel(sigma) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  const twoSigmaSq = 2 * sigma * sigma;
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const value = Math.exp(-(i * i) / twoSigmaSq);
    kernel[i + radius] = value;
    sum += value;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  return { kernel, radius };
}

// 对单通道做可分离高斯模糊（输入 Uint8ClampedArray 按通道交错读取），返回 Float32 平面。
function blurPlane(read, width, height, { kernel, radius }) {
  const temp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  const taps = kernel.length;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let t = 0; t < taps; t += 1) {
        const sx = Math.min(width - 1, Math.max(0, x + t - radius));
        acc += kernel[t] * read(row + sx);
      }
      temp[row + x] = acc;
    }
  }
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let acc = 0;
      for (let t = 0; t < taps; t += 1) {
        const sy = Math.min(height - 1, Math.max(0, y + t - radius));
        acc += kernel[t] * temp[sy * width + x];
      }
      out[y * width + x] = acc;
    }
  }
  return out;
}

// ---------- 操作实现（state = { data: RGBA Uint8ClampedArray, width, height, channels }）----------
function luma(data, i) {
  return Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
}

function setChannels(state, channels) {
  state.channels = channels;
  return state;
}

function grayscale(state) {
  const { data } = state;
  for (let i = 0; i < data.length; i += 4) {
    const y = luma(data, i);
    data[i] = y; data[i + 1] = y; data[i + 2] = y;
  }
  return setChannels(state, state.channels === 2 || state.channels === 4 ? 2 : 1);
}

function removeAlpha(state) {
  return setChannels(state, state.channels === 2 || state.channels === 1 ? 1 : 3);
}

function ensureAlpha(state, alpha = 1) {
  const value = Math.round(alpha * 255);
  if (state.channels !== 4 && state.channels !== 2) {
    const { data } = state;
    for (let i = 3; i < data.length; i += 4) data[i] = value;
  }
  return setChannels(state, state.channels === 1 || state.channels === 2 ? 2 : 4);
}

function toSrgb(state) {
  // 任何色彩空间转换到 sRGB：灰度展开为 RGB，其余保持；通道数按是否带 alpha 变化。
  return setChannels(state, state.channels === 2 || state.channels === 4 ? 4 : 3);
}

function flatten(state, background) {
  const color = parseColor(background, { r: 0, g: 0, b: 0, a: 255 });
  const { data } = state;
  const { r, g, b } = color;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    data[i] = Math.round(data[i] * a + r * (1 - a));
    data[i + 1] = Math.round(data[i + 1] * a + g * (1 - a));
    data[i + 2] = Math.round(data[i + 2] * a + b * (1 - a));
    data[i + 3] = 255;
  }
  return removeAlpha(state);
}

function normalize(state) {
  // 等价 libvips hist_norm：按亮度取 1% / 99% 分位，同一张线性 LUT 作用到所有颜色通道。
  const { data } = state;
  const histogram = new Uint32Array(256);
  const pixels = data.length / 4;
  for (let i = 0; i < data.length; i += 4) histogram[luma(data, i)] += 1;
  let low = 0;
  let high = 255;
  let acc = 0;
  const lowTarget = pixels * 0.01;
  const highTarget = pixels - pixels * 0.01;
  for (let v = 0; v < 256; v += 1) { acc += histogram[v]; if (acc > lowTarget) { low = v; break; } }
  acc = 0;
  for (let v = 0; v < 256; v += 1) { acc += histogram[v]; if (acc >= highTarget) { high = v; break; } }
  if (high - low < 2) return state;
  const lut = new Uint8ClampedArray(256);
  const scale = 255 / (high - low);
  for (let v = 0; v < 256; v += 1) lut[v] = Math.round((v - low) * scale);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]]; data[i + 1] = lut[data[i + 1]]; data[i + 2] = lut[data[i + 2]];
  }
  return state;
}

function sharpen(state, sigma) {
  // 反锐化掩模：out = in + amount × (in − gaussian(in))。sharp 在只给 sigma 时 amount = 1.0。
  const { data, width, height } = state;
  const g = gaussianKernel(sigma);
  const planes = state.channels === 1 ? 1 : 3;
  for (let c = 0; c < planes; c += 1) {
    const blurred = blurPlane((index) => data[index * 4 + c], width, height, g);
    for (let p = 0, i = c; p < width * height; p += 1, i += 4) {
      data[i] = Math.max(0, Math.min(255, Math.round(data[i] + (data[i] - blurred[p]))));
    }
  }
  return state;
}

function rotate(state, angle, background) {
  const normalized = ((Math.round(angle) % 360) + 360) % 360;
  if (normalized === 0) return state;
  const { width, height } = state;
  if (normalized === 180) {
    const out = new Uint8ClampedArray(state.data.length);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const src = (y * width + x) * 4;
        const dst = ((height - 1 - y) * width + (width - 1 - x)) * 4;
        out[dst] = state.data[src]; out[dst + 1] = state.data[src + 1]; out[dst + 2] = state.data[src + 2]; out[dst + 3] = state.data[src + 3];
      }
    }
    return { ...state, data: out };
  }
  if (normalized === 90 || normalized === 270) {
    const out = new Uint8ClampedArray(state.data.length);
    const outWidth = height;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const src = (y * width + x) * 4;
        const dx = normalized === 90 ? height - 1 - y : x;
        const dy = normalized === 90 ? x : width - 1 - x;
        const dst = (dy * outWidth + dx) * 4;
        out[dst] = state.data[src]; out[dst + 1] = state.data[src + 1]; out[dst + 2] = state.data[src + 2]; out[dst + 3] = state.data[src + 3];
      }
    }
    return { ...state, data: out, width: height, height: width };
  }
  // 任意角度：按 sharp 语义扩展画布以容纳整张旋转后的图，空余部分填 background（默认全透明黑）。
  const color = parseColor(background);
  const rad = (normalized * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const outWidth = Math.ceil(width * cos + height * sin);
  const outHeight = Math.ceil(width * sin + height * cos);
  const canvas = createCanvas(outWidth, outHeight);
  const ctx = getContext(canvas);
  if (color.a > 0) {
    ctx.fillStyle = `rgba(${color.r},${color.g},${color.b},${color.a / 255})`;
    ctx.fillRect(0, 0, outWidth, outHeight);
  }
  ctx.translate(outWidth / 2, outHeight / 2);
  ctx.rotate(rad);
  ctx.drawImage(toCanvas(state), -width / 2, -height / 2);
  return { ...state, ...getPixels(canvas) };
}

function resize(state, options) {
  const fit = options.fit || "cover";
  const withoutEnlargement = options.withoutEnlargement === true;
  const targetWidth = options.width === undefined ? null : Math.round(options.width);
  const targetHeight = options.height === undefined ? null : Math.round(options.height);
  const { width, height, data } = state;
  if (!targetWidth && !targetHeight) return state;
  let outWidth = targetWidth;
  let outHeight = targetHeight;
  let scale = 1;
  if (fit === "fill") {
    if (!outWidth) outWidth = Math.round(width * (outHeight / height));
    if (!outHeight) outHeight = Math.round(height * (outWidth / width));
    scale = null; // 拉伸
  } else if (fit === "inside") {
    if (targetWidth && targetHeight) scale = Math.min(targetWidth / width, targetHeight / height);
    else if (targetWidth) scale = targetWidth / width;
    else scale = targetHeight / height;
    if (withoutEnlargement && scale > 1) scale = 1;
    outWidth = Math.max(1, Math.round(width * scale));
    outHeight = Math.max(1, Math.round(height * scale));
  } else {
    // contain / cover：目标画布固定为 width×height，图片按比例缩放并居中。
    if (!outWidth) outWidth = outHeight;
    if (!outHeight) outHeight = outWidth;
    scale = fit === "cover" ? Math.max(outWidth / width, outHeight / height) : Math.min(outWidth / width, outHeight / height);
    if (withoutEnlargement && scale > 1) {
      // sharp：不放大时 contain 输出画布缩到图片本身尺寸，不补边。
      scale = 1;
      outWidth = width;
      outHeight = height;
    }
  }
  if (outWidth === width && outHeight === height && scale !== null) return state;
  const drawWidth = scale === null ? outWidth : Math.max(1, Math.round(width * scale));
  const drawHeight = scale === null ? outHeight : Math.max(1, Math.round(height * scale));
  const background = fit === "contain" ? parseColor(options.background) : { r: 0, g: 0, b: 0, a: 0 };
  const canvas = drawImage(toCanvas(state), width, height, outWidth, outHeight, {
    dx: Math.floor((outWidth - drawWidth) / 2), dy: Math.floor((outHeight - drawHeight) / 2), dwidth: drawWidth, dheight: drawHeight,
    background,
  });
  return { ...state, ...getPixels(canvas) };
}

function extract(state, region) {
  const left = Math.max(0, Math.round(region.left || 0));
  const top = Math.max(0, Math.round(region.top || 0));
  const width = Math.min(state.width - left, Math.round(region.width));
  const height = Math.min(state.height - top, Math.round(region.height));
  if (width <= 0 || height <= 0) throw new SharpError("extract: invalid region");
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const srcStart = ((y + top) * state.width + left) * 4;
    out.set(state.data.subarray(srcStart, srcStart + width * 4), y * width * 4);
  }
  return { ...state, data: out, width, height };
}

function extend(state, options) {
  const top = Math.max(0, Math.round(options.top || 0));
  const bottom = Math.max(0, Math.round(options.bottom || 0));
  const left = Math.max(0, Math.round(options.left || 0));
  const right = Math.max(0, Math.round(options.right || 0));
  const color = parseColor(options.background);
  const canvas = drawImage(toCanvas(state), state.width, state.height, state.width + left + right, state.height + top + bottom, {
    dx: left, dy: top, dwidth: state.width, dheight: state.height, background: color,
  });
  return { ...state, ...getPixels(canvas) };
}

async function composite(state, images) {
  let current = state;
  for (const image of images || []) {
    if (!image || !image.input) continue;
    const bytes = Buffer.isBuffer(image.input) || image.input instanceof Uint8Array ? image.input : Buffer.from(image.input);
    const decoded = await decodeInput(bytes, {});
    const canvas = drawImage(toCanvas(current), current.width, current.height, current.width, current.height, {
      dx: 0, dy: 0, dwidth: current.width, dheight: current.height,
    });
    const ctx = getContext(canvas);
    ctx.drawImage(decoded.source, Math.round(image.left || 0), Math.round(image.top || 0));
    current = { ...current, ...getPixels(canvas) };
  }
  return current;
}

// ---------- 输入 ----------
async function decodeInput(bytes, options) {
  const { format, mime } = detectFormat(bytes);
  if (!format) throw new SharpError("Input buffer contains unsupported image format");
  if (format === "tiff" || format === "heif") {
    throw new SharpError(`Input image is of an unsupported format in the browser host (${format}).`);
  }
  const decoded = await decodeImage(bytes, mime);
  const canvas = drawImage(decoded.source, decoded.width, decoded.height, decoded.width, decoded.height);
  const pixels = getPixels(canvas);
  return { data: pixels.data, width: pixels.width, height: pixels.height, format, mime };
}

// ---------- 管线对象 ----------
export class SharpPipeline {
  constructor(input, options = {}) {
    this._input = input;
    this._options = options || {};
    this._ops = [];
    this._format = null;
    this._formatOptions = {};
    this._rawOutput = false;
    this._limitInputPixels = this._options.limitInputPixels === undefined ? 268402689 : this._options.limitInputPixels;
    this._resolved = null;
  }

  _derived() {
    const copy = new SharpPipeline(this._input, this._options);
    copy._ops = [...this._ops];
    copy._format = this._format;
    copy._formatOptions = this._formatOptions;
    copy._rawOutput = this._rawOutput;
    copy._limitInputPixels = this._limitInputPixels;
    copy._resolved = this._resolved;
    return copy;
  }

  _push(name, ...args) {
    const copy = this._derived();
    copy._ops.push([name, args]);
    return copy;
  }

  _setOutput(format, options = {}) {
    const copy = this._derived();
    copy._format = format;
    copy._formatOptions = { ...copy._formatOptions, ...options };
    copy._rawOutput = false;
    return copy;
  }

  rotate(...args) {
    if (args.length === 0) return this._push("autoOrient");
    const [angle, options] = args;
    return this._push("rotate", Number(angle) || 0, options?.background);
  }
  resize(...args) {
    const [first, second, third] = args;
    let options = {};
    if (first && typeof first === "object") options = { ...first };
    else {
      options.width = first;
      if (second && typeof second === "object") options = { ...second, width: first };
      else if (second !== undefined) options.height = second;
      if (third && typeof third === "object") options = { ...third, width: first, height: second };
    }
    return this._push("resize", options);
  }
  flatten(options = {}) { return this._push("flatten", options.background); }
  grayscale() { return this._push("grayscale"); }
  greyscale() { return this._push("grayscale"); }
  normalize() { return this._push("normalize"); }
  normalise() { return this._push("normalize"); }
  sharpen(options) {
    const sigma = typeof options === "number" ? options : options?.sigma === undefined ? 1 : Number(options.sigma);
    return this._push("sharpen", sigma || 1);
  }
  composite(images) { return this._push("composite", images); }
  extract(region) { return this._push("extract", region); }
  extend(options) { return this._push("extend", options); }
  removeAlpha() { return this._push("removeAlpha"); }
  ensureAlpha(alpha = 1) { return this._push("ensureAlpha", alpha); }
  toColourspace(space) { return this._push("toSrgb", space); }
  toColorspace(space) { return this._push("toSrgb", space); }
  png(options = {}) { return this._setOutput("png", options); }
  jpeg(options = {}) { return this._setOutput("jpeg", options); }
  jpg(options = {}) { return this._setOutput("jpeg", options); }
  webp(options = {}) { return this._setOutput("webp", options); }
  toFormat(format, options = {}) {
    const name = typeof format === "string" ? format.toLowerCase() : String(format);
    if (name === "jpg" || name === "jpeg") return this.jpeg(options);
    if (name === "png") return this.png(options);
    if (name === "webp") return this.webp(options);
    throw new SharpError(`Output format "${format}" is not supported in the browser host.`);
  }
  gif() { throw new SharpError("gif output is not supported in the browser host."); }
  tiff() { throw new SharpError("tiff output is not supported in the browser host."); }
  avif() { throw new SharpError("avif output is not supported in the browser host."); }
  raw() {
    const copy = this._derived();
    copy._rawOutput = true;
    return copy;
  }
  clone() { return this._derived(); }
  timeout() { return this._derived(); }
  withMetadata() { return this._derived(); }
  withExif() { return this._derived(); }
  withIccProfile() { return this._derived(); }

  async _loadInput() {
    if (this._resolved) return this._resolved;
    const options = this._options;
    const raw = options.raw;
    const pending = (async () => {
      if (raw && typeof raw === "object") {
        const { width, height, channels = 3 } = raw;
        const source = this._input instanceof Uint8Array ? this._input : Buffer.from(this._input);
        const pixels = width * height;
        const data = new Uint8ClampedArray(pixels * 4);
        for (let p = 0; p < pixels; p += 1) {
          const s = p * channels;
          const d = p * 4;
          if (channels === 1) { data[d] = source[s]; data[d + 1] = source[s]; data[d + 2] = source[s]; data[d + 3] = 255; }
          else if (channels === 2) { data[d] = source[s]; data[d + 1] = source[s]; data[d + 2] = source[s]; data[d + 3] = source[s + 1]; }
          else if (channels === 3) { data[d] = source[s]; data[d + 1] = source[s + 1]; data[d + 2] = source[s + 2]; data[d + 3] = 255; }
          else { data[d] = source[s]; data[d + 1] = source[s + 1]; data[d + 2] = source[s + 2]; data[d + 3] = source[s + 3]; }
        }
        return { data, width, height, channels, format: "raw" };
      }
      let bytes;
      if (typeof this._input === "string") bytes = readFileBytes(this._input);
      else if (this._input instanceof Uint8Array) bytes = this._input;
      else bytes = Buffer.from(this._input);
      const decoded = await decodeInput(bytes, options);
      return { ...decoded, channels: hasAlphaChannel(decoded.data) ? 4 : 3 };
    })();
    this._resolved = pending;
    pending.catch(() => { this._resolved = null; });
    const state = await pending;
    if (this._limitInputPixels && state.width * state.height > this._limitInputPixels) {
      throw new SharpError("Input image exceeds pixel limit", "EPIXELTOOLARGE");
    }
    return state;
  }

  async _run() {
    let state = await this._loadInput();
    for (const [name, args] of this._ops) {
      switch (name) {
        case "autoOrient": break; // 浏览器解码已按 EXIF 方向摆正
        case "rotate": state = rotate(state, args[0], args[1]); break;
        case "resize": state = resize(state, args[0]); break;
        case "flatten": state = flatten(state, args[0]); break;
        case "grayscale": state = grayscale(state); break;
        case "normalize": state = normalize(state); break;
        case "sharpen": state = sharpen(state, args[0]); break;
        case "composite": state = await composite(state, args[0]); break;
        case "extract": state = extract(state, args[0]); break;
        case "extend": state = extend(state, args[0]); break;
        case "removeAlpha": state = removeAlpha(state); break;
        case "ensureAlpha": state = ensureAlpha(state, args[0]); break;
        case "toSrgb": state = toSrgb(state); break;
        default: throw new SharpError(`Unsupported sharp operation in the browser host: ${name}`);
      }
    }
    return state;
  }

  _rawBytes(state) {
    const pixels = state.width * state.height;
    const channels = state.channels === 2 ? 2 : state.channels === 1 ? 1 : state.channels === 4 ? 4 : 3;
    const out = new Uint8Array(pixels * channels);
    for (let p = 0; p < pixels; p += 1) {
      const s = p * 4;
      const d = p * channels;
      if (channels === 1) out[d] = state.data[s];
      else if (channels === 2) { out[d] = state.data[s]; out[d + 1] = state.data[s + 3]; }
      else if (channels === 3) { out[d] = state.data[s]; out[d + 1] = state.data[s + 1]; out[d + 2] = state.data[s + 2]; }
      else { out[d] = state.data[s]; out[d + 1] = state.data[s + 1]; out[d + 2] = state.data[s + 2]; out[d + 3] = state.data[s + 3]; }
    }
    return { data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), channels };
  }

  async _encode(state, format) {
    if (this._rawOutput || !format) return this._rawBytes(state);
    const quality = this._formatOptions.quality === undefined ? (format === "jpeg" ? 80 : format === "webp" ? 80 : 80) : Number(this._formatOptions.quality);
    let canvasState = state;
    if (format === "jpeg") {
      // JPEG 不带 alpha：sharp 直接丢弃 alpha 通道（保留非预乘 RGB）。
      canvasState = { ...state, data: new Uint8ClampedArray(state.data) };
      for (let i = 3; i < canvasState.data.length; i += 4) canvasState.data[i] = 255;
    }
    const bytes = await encodeCanvas(toCanvas(canvasState), format, quality);
    return { data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), channels: format === "jpeg" ? 3 : 4 };
  }

  async metadata() {
    const state = await this._loadInput();
    return {
      format: state.format, width: state.width, height: state.height, space: "srgb", channels: state.channels, depth: "uchar",
      density: 72, isProgressive: false, hasAlpha: state.channels === 4 || state.channels === 2, hasProfile: false,
      pages: 1, pageHeight: state.height, xmp: null, exif: null, icc: null, iptc: null,
    };
  }

  async stats() {
    const state = await this._run();
    const offsets = state.channels === 1 ? [0] : state.channels === 2 ? [0, 3] : state.channels === 4 ? [0, 1, 2, 3] : [0, 1, 2];
    const pixels = state.width * state.height;
    const result = [];
    for (const offset of offsets) {
      let sum = 0;
      let squares = 0;
      let min = 255;
      let max = 0;
      for (let p = 0; p < pixels; p += 1) {
        const value = state.data[p * 4 + offset];
        sum += value; squares += value * value;
        if (value < min) min = value;
        if (value > max) max = value;
      }
      const mean = sum / pixels;
      result.push({ min, max, sum, squaresSum: squares, mean, stdev: Math.sqrt(Math.max(0, squares / pixels - mean * mean)) });
    }
    return { channels: result, entropy: undefined, sharpness: undefined, isOpaque: !offsets.includes(3) };
  }

  _outputFormat(state) {
    if (this._rawOutput) return "raw";
    if (this._format) return this._format;
    return ["png", "jpeg", "webp"].includes(state.format) ? state.format : "raw";
  }

  async toBuffer(options = {}) {
    const state = await this._run();
    const format = this._outputFormat(state);
    const encoded = await this._encode(state, format === "raw" ? null : format);
    const info = {
      width: state.width, height: state.height, channels: encoded.channels, size: encoded.data.length,
      format, premultiplied: false,
    };
    return options && options.resolveWithObject ? { data: encoded.data, info } : encoded.data;
  }

  async toFile(filePath) {
    const state = await this._run();
    const format = this._outputFormat(state);
    const encoded = await this._encode(state, format === "raw" ? null : format);
    writeFileBytes(filePath, encoded.data);
    return { format, width: state.width, height: state.height, channels: encoded.channels, size: encoded.data.length };
  }
}

const UNSUPPORTED = ["trim", "threshold", "linear", "modulate", "gamma", "negate", "median", "blur", "convolve", "recomb", "tint", "join", "magick", "fits", "jp2", "jxl", "bmp", "heif", "tiff", "gif", "avif", "input", "output", "keepExif", "keepIccProfile", "keepMetadata", "pipelineColourspace", "useSimd", "sequentialRead", "limitInputPixels"];

export default function sharp(input, options) {
  return new SharpPipeline(input, options);
}

sharp.format = {};
sharp.cache = () => {};
sharp.concurrency = () => {};
sharp.counters = () => ({ queue: 0, process: 0 });
sharp.versions = { sharp: "0.34.5-host", vips: "canvas" };
sharp.queue = { on: () => {}, count: () => 0 };
for (const name of UNSUPPORTED) {
  if (!(name in SharpPipeline.prototype)) {
    SharpPipeline.prototype[name] = function unsupported() {
      throw new SharpError(`sharp.${name}() is not available in the browser host.`);
    };
  }
}
