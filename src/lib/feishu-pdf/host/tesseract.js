// host/tesseract.js — tesseract.js 7 的浏览器宿主封装（飞鼠 ocr.js 走 require("tesseract.js") 拿到的是本模块）。
// 与飞鼠（Node 版）的差别只在三件事：
//   1. worker / core 从扩展自带资源加载（public/ocr/worker.min.js、tesseract-core-simd-lstm.wasm.js），
//      workerBlobURL:false（MV3 CSP 不允许 blob: worker）；
//   2. 语言包用 tesseract.js 默认的按语言分发的 4.0.0_best_int 模型并写入 IndexedDB（cacheMethod:"write"），
//      首次约 4.7 MB，之后离线可用（飞鼠桌面端随包携带，所以它写 cacheMethod:"none"）；
//   3. 飞鼠传给 worker.recognize() 的是 Node 文件路径；浏览器 worker 读不到 VFS，这里在调用前把路径换成字节。
// 识别参数、页分割模式、质量阈值等逻辑全部仍是飞鼠 ocr.js 的。
import { IS_NODE } from "./canvas.js";
import { readFileBytes } from "./vfs.js";
import { assetUrl } from "./assets.js";

let ocrLogger = null;

/** 进度回调：tesseract.js 的 logger 事件（加载核心 / 下载语言包进度）。 */
export function setOcrLogger(logger) { ocrLogger = typeof logger === "function" ? logger : null; }

const URL_LIKE = /^(https?:|data:|blob:|chrome-extension:|moz-extension:|file:)/i;

function toImageInput(image) {
  if (typeof image === "string" && !URL_LIKE.test(image)) return readFileBytes(image);
  if (image && typeof image === "object" && image.buffer && !(image instanceof Uint8Array)) {
    return new Uint8Array(image.buffer, image.byteOffset, image.byteLength);
  }
  return image;
}

async function loadTesseract() {
  const mod = await import("tesseract.js");
  const createWorker = mod.createWorker || mod.default?.createWorker || mod.default;
  if (typeof createWorker !== "function") throw new Error("tesseract.js createWorker is unavailable");
  return createWorker;
}

export async function createWorker(langs = "eng", oem = 1, options = {}, config = {}) {
  const create = await loadTesseract();
  const hostOptions = IS_NODE
    ? { ...options, cacheMethod: options.cacheMethod || "none" }
    : {
      ...options,
      workerPath: assetUrl("/ocr/worker.min.js"),
      corePath: assetUrl("/ocr/tesseract-core-simd-lstm.wasm.js"),
      langPath: undefined,
      cacheMethod: "write",
      workerBlobURL: false,
      gzip: true,
      logger: (event) => { try { ocrLogger?.(event); } catch { /* 进度只是诊断信息 */ } },
    };
  const worker = await create(langs, oem, hostOptions, config);
  const recognize = worker.recognize.bind(worker);
  worker.recognize = (image, params, output) => recognize(toImageInput(image), params, output);
  return worker;
}

export default { createWorker, setOcrLogger };
