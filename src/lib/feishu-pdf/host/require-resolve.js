// host/require-resolve.js — 飞鼠 ocr.js 用 require.resolve("tesseract.js-core/…") / require.resolve("tesseract.js/src/worker-script/node/index.js")
// 定位 OCR 核心与 worker 脚本。浏览器里没有 require.resolve；打包脚本把 vendor 文件里的 `require.resolve(` 在加载期改写为
// `__feishuRequireResolve(`（vendor 源文件本身不动），这里给出浏览器态的「虚拟路径」，并为它们登记 existsSync 覆盖，
// 这样 ocrAvailable() 的 5 个 fs.existsSync 探测（langPath / eng / chi_sim / corePath / workerPath）与在飞鼠桌面端一致地通过。
import { registerExistsOverride, dirname } from "./vfs.js";
import { assetUrl } from "./assets.js";
import { IS_NODE } from "./canvas.js";
import { path } from "./core.js";
import { TESSDATA_PATH } from "./config.js";

function nodeModulePath(relative) {
  return `${process.cwd().replace(/\/$/, "")}/node_modules/${relative}`;
}

function resolvedPaths() {
  if (IS_NODE) {
    return {
      "tesseract.js-core/tesseract-core.wasm.js": nodeModulePath("tesseract.js-core/tesseract-core.wasm.js"),
      "tesseract.js/src/worker-script/node/index.js": nodeModulePath("tesseract.js/src/worker-script/node/index.js"),
    };
  }
  return {
    // 显式指定 .wasm.js：tesseract.js 7 会按 relaxed SIMD 支持度选不同核心文件，扩展只随包携带 simd-lstm 这一份。
    "tesseract.js-core/tesseract-core.wasm.js": assetUrl("/ocr/tesseract-core-simd-lstm.wasm.js"),
    "tesseract.js/src/worker-script/node/index.js": assetUrl("/ocr/worker.min.js"),
  };
}

let registered = new Set();

export function feishuRequireResolve(specifier) {
  const paths = resolvedPaths();
  if (Object.prototype.hasOwnProperty.call(paths, specifier)) return paths[specifier];
  const error = new Error(`Cannot find module '${specifier}'`);
  error.code = "MODULE_NOT_FOUND";
  throw error;
}

// 在每次 VFS 重置后重新登记（VFS 的 reset 保留覆盖表；这里只在首次配置时登记一次，basePath 变化时重新登记）。
export function registerOcrHostPaths() {
  const paths = resolvedPaths();
  const coreDir = dirname(paths["tesseract.js-core/tesseract-core.wasm.js"]);
  const workerPath = paths["tesseract.js/src/worker-script/node/index.js"];
  const probes = [TESSDATA_PATH, path.join(TESSDATA_PATH, "eng.traineddata.gz"), path.join(TESSDATA_PATH, "chi_sim.traineddata.gz"), coreDir, workerPath];
  for (const probe of probes) {
    registerExistsOverride(probe, true);
    registered.add(probe);
  }
}

export function ocrHostPaths() {
  return [...registered];
}
