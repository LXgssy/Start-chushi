// host/assets.js — 资源 URL：扩展内静态资源（public/ → 站点根）。
// basePath 由「初始」入口在运行时通过 configure() 注入（Next 的 NEXT_PUBLIC_BASE_PATH）。
// tessdataUrl = OCR 语言包来源（v8.7.180 起随包内置 public/tessdata/{eng,chi_sim}.traineddata.gz，
// tesseract.js 拼接规则：{tessdataUrl}/{lang}.traineddata.gz，gzip 自动探测解压）。
// 4.0.0_best_int = LSTM 整数化 best 模型，中英文合计约 4.7 MB——不再运行时从 CDN 下载
// （jsdelivr 在部分网络环境不可达，曾导致扫描件转换卡在「下载语言包」）；
// configure({ tessdataUrl }) 仍可改指其它来源（如自建镜像）。
let basePath = "";
let tessdataUrl = "/tessdata";

export function configureAssets(options = {}) {
  if (options.basePath !== undefined) basePath = String(options.basePath || "").replace(/\/$/, "");
  if (options.tessdataUrl) tessdataUrl = String(options.tessdataUrl).replace(/\/$/, "");
}

export function getBasePath() { return basePath; }
export function getTessdataUrl() { return tessdataUrl; }
export function assetUrl(pathname) { return `${basePath}${pathname.startsWith("/") ? "" : "/"}${pathname}`; }
