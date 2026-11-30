// host/config.js — 飞鼠 config.js 的浏览器版：导出名与飞鼠逐一对齐，常量集合（格式分类）逐字照搬。
// 引擎路径：qpdf / pdftoppm 指向 host/engines.js 的虚拟进程（名字必须是这两个，utils.run 以此分发）；
// 飞鼠在桌面端随包携带、无法进浏览器的原生引擎（docengine / docstructure / LibreOffice / ffmpeg / dcraw）
// 一律置空 —— 飞鼠源码对「引擎缺失」都有自带的回退分支，置空即走回退。
import { IS_NODE } from "./canvas.js";
import { getTessdataUrl } from "./assets.js";
import { LIMITS } from "../vendor/resource-policy.js";

const ROOT = "/chushi/feishu-pdf";
const DEFAULT_PORT = 5177;
const RUNTIME_DIR = "/tmp/flyingmouse-format-runtime";
const UPLOAD_DIR = `${RUNTIME_DIR}/uploads`;
const OUTPUT_DIR = `${RUNTIME_DIR}/converted`;
const MAX_UPLOAD_BYTES = LIMITS.maxUploadBytes;
const PRODUCT_EXPIRY_MS = 1000 * 60 * 60 * 24;

// OCR 语言包：v8.7.180 起随包内置（public/tessdata/{eng,chi_sim}.traineddata.gz，4.0.0_best_int 模型，
// 中英合计约 4.7 MB），运行时零下载。这里是不带 basePath 的站点根相对路径；真正发给 tesseract worker 的
// URL 由 host/tesseract.js 在运行时补 basePath（TESSDATA_PATH 是模块级常量，configure() 注入 basePath 之前
// 就已求值，不能在这里拼）。ocr.js 的 ocrAvailable() 会做 fs.existsSync —— host/require-resolve.js 为它们
// 登记了「存在」。
const TESSDATA_PATH = IS_NODE ? (process.env.FEISHU_TESSDATA_DIR || "/tmp/feishu-tessdata") : getTessdataUrl();

const FFMPEG_PATH = "";
const LIBREOFFICE_PATH = "";
const PDFTOPPM_PATH = "pdftoppm";
const DCRAW_PATH = "";
const CR2_DECODER_PATH = "";
const DOCENGINE_PATH = "";
const QPDF_PATH = "qpdf";
const DOCSTRUCTURE_ENGINE_PATH = "";
const DOCSTRUCTURE_MODEL_DIR = "";

// ---- 以下格式集合逐字照搬飞鼠 config.js ----
const imageInput = new Set(["jpg", "jpeg", "jfif", "jpe", "png", "webp", "gif", "avif", "tif", "tiff", "bmp", "heic", "heif", "ico", "tga", "svg", "jp2", "j2k", "jxl", "qoi", "ppm"]);
const designInput = new Set(["ai", "psd"]);
const rawInput = new Set(["cr2", "cr3", "crw", "nef", "arw", "dng", "raf", "rw2", "orf", "pef", "srw", "3fr", "erf", "fff", "iiq", "kdc", "mef", "mrw", "x3f"]);
const imageFormatTargets = ["png", "jpg", "webp", "gif", "avif", "tiff", "ico", "bmp", "tga", "jp2", "jxl", "qoi", "ppm", "pdf"];
const imageVideoTargets = ["mp4", "webm"];
const imageOcrTargets = ["txt", "docx", "md"];
const imageTargets = [...imageFormatTargets, ...imageVideoTargets, ...imageOcrTargets];
const textInput = new Set(["txt", "md", "markdown", "html", "htm", "json", "csv", "log", "xml", "yaml", "yml", "epub", "mobi"]);
const textTargets = ["txt", "md", "html", "json", "csv", "epub"];
const documentInput = new Set(["doc", "docx", "odt", "rtf", "wps", "wpt", "wpd", "ofd"]);
const ofdOnlyPdfTargets = ["pdf"];
const documentTargets = ["pdf", "docx", "odt", "rtf", "txt", "html", "md"];
const spreadsheetInput = new Set(["xls", "xlsx", "xlsm", "ods", "csv", "tsv", "et", "ett"]);
const spreadsheetTargets = ["pdf", "xlsx", "xls", "ods", "csv", "html"];
const presentationInput = new Set(["ppt", "pptx", "odp", "dps", "dpt"]);
const presentationTargets = ["pdf", "pptx", "odp", "html", "png", "jpg"];
const pdfInput = new Set(["pdf"]);
const pdfTextTargets = ["xlsx", "txt", "html", "docx", "md"];
const subtitleInput = new Set(["srt", "vtt", "ass", "ssa"]);
const subtitleTargets = ["srt", "vtt", "ass", "ssa", "txt"];
// webp 输出经 png 二跳（poppler 只出 png/jpg；sharp 有 webp 编码器）
const pdfImageTargets = ["png", "jpg", "webp"];
const pdfTargets = [...pdfTextTargets, ...pdfImageTargets, "pdf"];
const audioInput = new Set(["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "wma"]);
const videoInput = new Set(["mp4", "mov", "mkv", "webm", "avi", "m4v", "m4s", "wmv", "flv", "mts", "m2ts", "ts", "mst"]);
const mediaAudioTargets = ["mp3", "wav", "flac", "m4a", "ogg", "aac", "opus", "wma"];
const mediaVideoTargets = ["mp4", "webm", "mkv", "mov", "gif"];
const mediaTargets = [...mediaVideoTargets, ...mediaAudioTargets];
const experimentalInputsByCategory = Object.freeze({
  image: ["heic", "heif", "tga", "ai", "psd", "jp2", "j2k", "jxl", "qoi", "ppm"],
  raw: [...rawInput],
  document: ["wpd", "wps", "wpt"],
  spreadsheet: ["et", "ett"],
  presentation: ["dps", "dpt"],
  audio: []
});
const experimentalInputSet = new Set(Object.values(experimentalInputsByCategory).flat());
const allTargets = new Set([
  ...imageTargets,
  ...textTargets,
  ...documentTargets,
  ...spreadsheetTargets,
  ...presentationTargets,
  ...pdfTargets,
  ...subtitleTargets,
  ...mediaTargets
]);

// 运行时下载登记表（飞鼠 server.js 用它登记产物；浏览器宿主里只保留同一实例语义）。
const downloads = new Map();

export {
  ROOT, DEFAULT_PORT, RUNTIME_DIR, UPLOAD_DIR, OUTPUT_DIR, MAX_UPLOAD_BYTES, PRODUCT_EXPIRY_MS,
  FFMPEG_PATH, LIBREOFFICE_PATH, PDFTOPPM_PATH, TESSDATA_PATH, DCRAW_PATH, CR2_DECODER_PATH,
  DOCENGINE_PATH, QPDF_PATH, DOCSTRUCTURE_ENGINE_PATH, DOCSTRUCTURE_MODEL_DIR,
  imageInput, designInput, rawInput, imageFormatTargets, imageVideoTargets, imageOcrTargets, imageTargets,
  textInput, textTargets, documentInput, documentTargets, ofdOnlyPdfTargets, spreadsheetInput, spreadsheetTargets,
  presentationInput, presentationTargets, pdfInput, pdfTextTargets, pdfImageTargets, pdfTargets,
  subtitleInput, subtitleTargets, audioInput, videoInput, mediaAudioTargets, mediaVideoTargets, mediaTargets,
  experimentalInputsByCategory, experimentalInputSet, allTargets, downloads
};

const config = {
  ROOT, DEFAULT_PORT, RUNTIME_DIR, UPLOAD_DIR, OUTPUT_DIR, MAX_UPLOAD_BYTES, PRODUCT_EXPIRY_MS,
  FFMPEG_PATH, LIBREOFFICE_PATH, PDFTOPPM_PATH, TESSDATA_PATH, DCRAW_PATH, CR2_DECODER_PATH,
  DOCENGINE_PATH, QPDF_PATH, DOCSTRUCTURE_ENGINE_PATH, DOCSTRUCTURE_MODEL_DIR,
  imageInput, designInput, rawInput, imageFormatTargets, imageVideoTargets, imageOcrTargets, imageTargets,
  textInput, textTargets, documentInput, documentTargets, ofdOnlyPdfTargets, spreadsheetInput, spreadsheetTargets,
  presentationInput, presentationTargets, pdfInput, pdfTextTargets, pdfImageTargets, pdfTargets,
  subtitleInput, subtitleTargets, audioInput, videoInput, mediaAudioTargets, mediaVideoTargets, mediaTargets,
  experimentalInputsByCategory, experimentalInputSet, allTargets, downloads
};
export default config;
