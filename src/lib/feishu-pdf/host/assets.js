// host/assets.js — 资源 URL：扩展内静态资源（public/ → 站点根）与 OCR 语言包 CDN。
// basePath 由「初始」入口在运行时通过 configure() 注入（Next 的 NEXT_PUBLIC_BASE_PATH）。
// tessdataUrl 只是「语言包来源」的标识（ocr.js 用 existsSync 探测它表示语言包可用）；
// 实际下载路径由 tesseract.js 按语言拼接：{@tessdataUrl}/{lang}/4.0.0_best_int/{lang}.traineddata.gz
// （4.0.0_best_int = tesseract.js 对 LSTM 引擎的默认模型，整数化 best 模型，中英文合计约 4.7 MB）。
let basePath = "";
let tessdataUrl = "https://cdn.jsdelivr.net/npm/@tesseract.js-data";

export function configureAssets(options = {}) {
  if (options.basePath !== undefined) basePath = String(options.basePath || "").replace(/\/$/, "");
  if (options.tessdataUrl) tessdataUrl = String(options.tessdataUrl).replace(/\/$/, "");
}

export function getBasePath() { return basePath; }
export function getTessdataUrl() { return tessdataUrl; }
export function assetUrl(pathname) { return `${basePath}${pathname.startsWith("/") ? "" : "/"}${pathname}`; }
