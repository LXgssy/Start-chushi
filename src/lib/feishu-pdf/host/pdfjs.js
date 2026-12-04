// host/pdfjs.js — 飞鼠 pdfjs.js 的浏览器版。导出面与飞鼠完全相同（loadPdfjs / getPdfjsDocumentOptions / …），
// 飞鼠各模块 `const { loadPdfjs, getPdfjsDocumentOptions } = require("./pdfjs")` 零改动。
// 差别只在「从哪加载 PDF.js」：
//   浏览器：pdfjs-dist 6.5.438 现代构建（esbuild 内联进 bundle），worker 走 public/pdfjs/pdf.worker.min.mjs，
//           CMap / 标准字体 / wasm 走 public/pdfjs/ 下的扩展内资源（飞鼠在 Node 里不需要这些 URL）。
//   Node 测试态：与飞鼠一致的 legacy 构建（pdfjs-dist/legacy/build/pdf.mjs）。
// __FEISHU_IS_NODE__ 由打包脚本按产物模式 define（浏览器 false / Node 测试包 true），
// 且必须在使用点内联引用：中间 const 变量不会被 esbuild 常量传播，死分支就摇不掉，
// legacy pdf.js 的动态 import 会残留在浏览器包里（Turbopack 报 Module not found <dynamic>）。
import { assetUrl } from "./assets.js";
import { containsRadical, radicalMap, repairRadicals } from "./font-cmap.js";

let cachedPdfjsPromise = null;

function nodeFileUrl(relative) {
  // Node 测试态：直接读 node_modules / public 下的真实文件。
  const root = process.cwd();
  return new URL(`file://${root}${relative}`).href;
}

export function getPdfjsDocumentOptions(options = {}) {
  const common = { ...options, isEvalSupported: false };
  if (__FEISHU_IS_NODE__) {
    return {
      ...common,
      cMapUrl: options.cMapUrl || nodeFileUrl("/public/pdfjs/cmaps/"),
      cMapPacked: options.cMapPacked ?? true,
      standardFontDataUrl: options.standardFontDataUrl || nodeFileUrl("/public/pdfjs/standard_fonts/"),
      wasmUrl: options.wasmUrl || nodeFileUrl("/public/pdfjs/wasm/"),
      useWorkerFetch: false,
    };
  }
  return {
    ...common,
    cMapUrl: options.cMapUrl || assetUrl("/pdfjs/cmaps/"),
    cMapPacked: options.cMapPacked ?? true,
    standardFontDataUrl: options.standardFontDataUrl || assetUrl("/pdfjs/standard_fonts/"),
    wasmUrl: options.wasmUrl || assetUrl("/pdfjs/wasm/"),
  };
}

async function loadBrowserPdfjs() {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = assetUrl("/pdfjs/pdf.worker.min.mjs");
  return pdfjs;
}

async function loadNodePdfjs() {
  // 拼接 specifier：不能写成静态字面量 —— esbuild 会把动态 import 的字面量也打进浏览器包
  // （legacy 构建里的 await import(this.workerSrc) 会让 Turbopack 报 Module not found <dynamic>）。
  // 非字面量的动态 import 在 Node 测试包（CJS 产物）里就是运行时 require。
  const specifier = ["pdfjs-dist", "legacy", "build", "pdf.mjs"].join("/");
  const pdfjs = await import(specifier);
  pdfjs.GlobalWorkerOptions.workerSrc = nodeFileUrl("/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs");
  return pdfjs;
}

// —— 部首码位还原（见 host/font-cmap.js）——
// 包一层门面：不改 pdf.js 本体，只接管 getDocument → getPage → getTextContent 这条调用链。
export function facade(target, overrides) {
  return new Proxy(target, {
    get(object, property) {
      if (Object.prototype.hasOwnProperty.call(overrides, property)) return overrides[property];
      const value = Reflect.get(object, property, object);
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
}

// PDF.js 的加载任务对象：把 promise 换成「已修复文档」的 Promise（属性可写，才能覆盖）。
export function withPromise(task, promise) {
  Object.defineProperty(task, "promise", { value: promise, configurable: true, writable: true });
  return task;
}

function documentWithRepairedText(pdfjs, options) {
  const task = pdfjs.getDocument(options);
  let mappingPromise = null;
  const repair = async (content) => {
    const items = content?.items || [];
    // 页面上没有部首码位就不去解析字体；整份文档只解析一次。
    if (!items.some((item) => typeof item?.str === "string" && containsRadical(item.str))) return content;
    mappingPromise ||= task.promise.then((doc) => doc.getData()).then(radicalMap).catch(() => new Map());
    const mapping = await mappingPromise;
    if (typeof console !== "undefined" && globalThis.__FEISHU_MERGE_DEBUG__) {
      const restored = [...mapping].filter(([, target]) => target).map(([from, to]) => `${String.fromCodePoint(from)}→${String.fromCodePoint(to)}`);
      console.log(`[font-cmap] ${restored.length} 个部首码位可还原：${restored.join(" ")}`);
    }
    return mapping.size ? { ...content, items: items.map((item) => typeof item?.str === "string" && containsRadical(item.str) ? { ...item, str: repairRadicals(item.str, mapping) } : item) } : content;
  };
  const promise = task.promise.then((doc) => facade(doc, {
    getPage: (number) => doc.getPage(number).then((page) => facade(page, { getTextContent: (params) => page.getTextContent(params).then(repair) })),
  }));
  return withPromise(task, promise);
}

export function loadPdfjs() {
  if (!cachedPdfjsPromise) {
    cachedPdfjsPromise = (__FEISHU_IS_NODE__ ? loadNodePdfjs() : loadBrowserPdfjs()).then((pdfjs) => ({
      ...pdfjs,
      getDocument: (options) => documentWithRepairedText(pdfjs, options),
    })).catch((error) => {
      cachedPdfjsPromise = null;
      throw error;
    });
  }
  return cachedPdfjsPromise;
}

// 以下四个仅为与飞鼠 pdfjs.js 保持同名导出；浏览器宿主不走「文件入口解析」那条路。
export function normalizePdfjsEntry(value) {
  return String(value || "").replaceAll("\\", "/");
}
export function isMissingPdfjsEntry() { return false; }
export function resolvePdfjsEntrySpecifiers() {
  throw new Error("resolvePdfjsEntrySpecifiers is not used in the browser host.");
}
export function loadPdfjsModule() { return loadPdfjs(); }
export function createPdfjsLoader() { return loadPdfjs; }
