// host/tesseract.js — tesseract.js 7 的浏览器宿主封装（飞鼠 ocr.js 走 require("tesseract.js") 拿到的是本模块）。
// 与飞鼠（Node 版）的差别只在三件事：
//   1. worker / core 从扩展自带资源加载（public/ocr/worker.min.js、tesseract-core-simd-lstm.wasm.js），
//      workerBlobURL:false（MV3 CSP 不允许 blob: worker）；
//   2. 语言包 v8.7.180 起随包内置（public/tessdata/{eng,chi_sim}.traineddata.gz，4.0.0_best_int 模型，
//      中英合计约 4.7 MB），运行时零下载——jsdelivr CDN 在部分网络环境不可达，曾导致扫描件转换
//      卡在「下载语言包」。vendor 传来的 langPath（TESSDATA_PATH，站点根相对、无 basePath）在这里
//      运行时补上 basePath 再交给 worker（TESSDATA_PATH 是模块级常量，basePath 注入前已求值）。
//      cacheMethod 沿用 vendor 的 "none"（随包文件本地即取，IndexedDB 缓存已无意义）；
//   3. 飞鼠传给 worker.recognize() 的是 Node 文件路径；浏览器 worker 读不到 VFS，这里在调用前把路径换成字节。
// 识别参数、页分割模式、质量阈值等逻辑全部仍是飞鼠 ocr.js 的。
import { IS_NODE } from "./canvas.js";
import { readFileBytes } from "./vfs.js";
import { assetUrl, getBasePath } from "./assets.js";

let ocrLogger = null;

/** 进度回调：tesseract.js 的 logger 事件（加载核心 / 语言包进度）。 */
export function setOcrLogger(logger) { ocrLogger = typeof logger === "function" ? logger : null; }

const URL_LIKE = /^(https?:|data:|blob:|chrome-extension:|moz-extension:|file:)/i;

function resolveLangPath(raw) {
  const value = typeof raw === "string" && raw ? raw : assetUrl("/tessdata");
  if (URL_LIKE.test(value)) return value;
  // 站点根相对路径（以 / 开头）补 basePath；其余原样交给 worker（相对 worker 脚本解析）。
  return value.startsWith("/") ? `${getBasePath()}${value}` : value;
}

function toImageInput(image) {
  // v8.7.181：复制一份；原缓冲区之后可能被转移（transfer）而分离，再用会报错。
  if (typeof image === "string" && !URL_LIKE.test(image)) return readFileBytes(image).slice();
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
      workerPath: options.workerPath || assetUrl("/ocr/worker.min.js"),
      corePath: options.corePath || assetUrl("/ocr/tesseract-core-simd-lstm.wasm.js"),
      langPath: resolveLangPath(options.langPath),
      cacheMethod: options.cacheMethod || "none",
      workerBlobURL: false,
      gzip: options.gzip !== undefined ? options.gzip : true,
      logger: (event) => { try { ocrLogger?.(event); } catch { /* 进度只是诊断信息 */ } },
    };
  const worker = await create(langs, oem, hostOptions, config);
  const recognize = worker.recognize.bind(worker);
  worker.recognize = (image, params, output) => recognize(toImageInput(image), params, output);
  return worker;
}

export default { createWorker, setOcrLogger };
