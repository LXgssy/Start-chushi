// host/entry.js — 「初始」调用飞鼠 PDF 转换的唯一入口（浏览器包 + Node 测试包共用）。
//
// 流程逐句对照飞鼠 server.js 的三个接口：
//   /api/convert（category === "pdf"）、/api/images-to-pdf、/api/merge-pdfs。
// 飞鼠是「上传落盘 → 转换函数写产物 → 登记下载」；这里没有 HTTP，所以把请求字节写进虚拟文件系统、
// 调用同一个飞鼠转换函数（convertPdf / emitPdfPageImages / convertImagesToPdf / mergePdfFiles）、
// 再把产物字节从虚拟文件系统读出来交还 UI。文件命名、可选目标、拆分/加密/解密分支、页图打包规则
// 全部沿用飞鼠 utils.js 的同一组函数，不另造一套。
import { promises as fsp } from "./fs.js";
import { readFileBytes, resetKeepingOverrides } from "./vfs.js";
import { configureAssets } from "./assets.js";
import { registerOcrHostPaths } from "./require-resolve.js";
import { setOcrLogger as bindOcrLogger } from "./tesseract.js";
import { path, randomUUID } from "./core.js";
import config from "./config.js";
import utils from "../vendor/utils.js";
import pdf from "../vendor/pdf.js";
import image from "../vendor/image.js";
import zipUtil from "../vendor/zip-util.js";
import pdfInput from "../vendor/pdf-input.js";
import ocr from "../vendor/ocr.js";
import resourcePolicy from "../vendor/resource-policy.js";
import conversionProgress from "../vendor/conversion-progress.js";
import cancellation from "../vendor/conversion-cancellation.js";
import { createNativeMerge } from "./native-text-merge.js";

const { throwIfCanceled } = cancellation;
const { withConversionProgress } = conversionProgress;
const { assertPdfInputHeader } = pdfInput;
const { zipFiles } = zipUtil;
const { convertImagesToPdf } = image;
const { ResourceLimitError, LIMITS } = resourcePolicy;

// pdfjs-dist 6 用了较新的标准库方法（Map upsert 与 Promise.try，Chrome 139+ 才有）。
// 旧一点的 Chrome 会在这里直接崩，给上等价 polyfill（语义一致）。同一组补丁也会在
// 构建资产时预置进 public/pdfjs/pdf.worker.min.mjs 的头部（worker 是独立脚本，见
// scripts/feishu-assets.mjs）——OCR/页图渲染的 executeOperatorList 跑在 worker 里。
if (typeof Promise === "function" && typeof Promise.try !== "function") {
  Object.defineProperty(Promise, "try", {
    value: function tryFn(fn, ...rest) { return new Promise((resolve) => { resolve(fn(...rest)); }); },
    writable: true, configurable: true, enumerable: false
  });
}
if (typeof Map === "function" && !Map.prototype.getOrInsert) {
  Object.defineProperty(Map.prototype, "getOrInsert", {
    value: function getOrInsert(key, value) { if (!this.has(key)) this.set(key, value); return this.get(key); },
    writable: true, configurable: true, enumerable: false
  });
}
if (typeof Map === "function" && !Map.prototype.getOrInsertComputed) {
  Object.defineProperty(Map.prototype, "getOrInsertComputed", {
    value: function getOrInsertComputed(key, callback) { if (!this.has(key)) this.set(key, callback(key)); return this.get(key); },
    writable: true, configurable: true, enumerable: false
  });
}
if (typeof WeakMap === "function" && !WeakMap.prototype.getOrInsert) {
  Object.defineProperty(WeakMap.prototype, "getOrInsert", {
    value: function getOrInsert(key, value) { if (!this.has(key)) this.set(key, value); return this.get(key); },
    writable: true, configurable: true, enumerable: false
  });
}
if (typeof WeakMap === "function" && !WeakMap.prototype.getOrInsertComputed) {
  Object.defineProperty(WeakMap.prototype, "getOrInsertComputed", {
    value: function getOrInsertComputed(key, callback) { if (!this.has(key)) this.set(key, callback(key)); return this.get(key); },
    writable: true, configurable: true, enumerable: false
  });
}


let configured = false;

/** 注入「初始」的资源前缀（NEXT_PUBLIC_BASE_PATH）与可选的语言包地址；重复调用无害。 */
export function configure(options = {}) {
  configureAssets(options);
  registerOcrHostPaths();
  configured = true;
}

/** tesseract.js 的加载/下载进度事件（{ status, progress, ... }），供 UI 显示「首次下载语言包」。 */
export function setOcrLogger(logger) { bindOcrLogger(logger); }

/** 飞鼠对 PDF 源文件开放的全部目标格式（tools.poppler = true 时的结果）。 */
export function pdfTargets() {
  return [...utils.targetsForExt("pdf", hostTools())];
}

/** 飞鼠对图片源文件开放的目标里，宿主实际承接的只有一个：PDF。 */
export function imageTargets() {
  return ["pdf"];
}

export function limits() {
  return { maxUploadBytes: config.MAX_UPLOAD_BYTES, maxBatchBytes: LIMITS.maxBatchBytes, maxUploadFiles: LIMITS.maxUploadFiles };
}

export function categoryForName(name) {
  return utils.categoryForExt(utils.extFromName(String(name || "")));
}

// 飞鼠 server.js 的 getTools() 按引擎是否存在决定可选目标。浏览器宿主里 qpdf / pdftoppm 由
// host/engines.js 虚拟化（恒存在）；ffmpeg / LibreOffice / pandoc / 结构化引擎进不了扩展（恒缺失）；
// OCR 由飞鼠自己的 ocrAvailable() 判定（语言包走网络分发时已登记为「存在」）。
function hostTools() {
  return {
    ffmpeg: false,
    libreoffice: false,
    pandoc: false,
    poppler: true,
    ocr: ocr.ocrAvailable(),
    pdf: true,
    pdfStructure: false,
    sharp: true
  };
}

// 飞鼠的 AsyncLocalStorage 进度上下文是「一个请求一个 scope」；浏览器里同一时刻只跑一个任务，
// 任务排队执行，进度回调在任务结束即失效。这样 host/core.js 的栈式 AsyncLocalStorage 语义才成立。
let queue = Promise.resolve();
function serialize(task) {
  const run = queue.then(task, task);
  queue = run.then(() => undefined, () => undefined);
  return run;
}

async function withWorkspace(task) {
  if (!configured) configure();
  return serialize(async () => {
    resetKeepingOverrides();
    registerOcrHostPaths();
    utils.ensureDirs();
    try {
      return await task();
    } finally {
      resetKeepingOverrides();
    }
  });
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error("文件内容必须是字节数组。");
}

function hostError(code, zhCN, enUS) {
  return Object.assign(new Error(zhCN), { code, messages: { zhCN, enUS } });
}

function assertUploadBudget(files) {
  if (files.length > LIMITS.maxUploadFiles) throw new ResourceLimitError("UPLOAD_FILE_COUNT_EXCEEDED");
  let total = 0;
  for (const file of files) {
    const size = toBytes(file.bytes).byteLength;
    if (!Number.isSafeInteger(size) || size <= 0) throw new ResourceLimitError("BATCH_FILE_SIZE_INVALID");
    if (size > config.MAX_UPLOAD_BYTES) throw new ResourceLimitError("UPLOAD_FILE_SIZE_EXCEEDED");
    total += size;
  }
  if (total > LIMITS.maxBatchBytes) throw new ResourceLimitError("BATCH_BYTES_EXCEEDED");
}

// 与飞鼠 multer 暂存一致：暂存路径带原始扩展名（部分转换函数按输入路径后缀判断格式），
// originalName 单独携带、决定输出命名。
async function stageUpload(file, index) {
  const ext = utils.extFromName(file.name) || "bin";
  const inputPath = path.join(config.UPLOAD_DIR, `${Date.now()}-${randomUUID()}-${index}.${ext}`);
  await fsp.writeFile(inputPath, toBytes(file.bytes));
  return { inputPath, originalName: String(file.name || "file") };
}

function progressScope(onProgress) {
  return {
    report(event) {
      if (typeof onProgress !== "function") return true;
      try { onProgress({ ...event }); } catch { /* 进度回调异常不影响转换 */ }
      return true;
    }
  };
}

async function collectOutput(outputPath, downloadName) {
  const bytes = readFileBytes(outputPath);
  return { name: downloadName, bytes: new Uint8Array(bytes) };
}

function warningsOf(result) {
  return Array.isArray(result?.warnings) ? result.warnings.map((warning) => ({ ...warning })) : [];
}

/**
 * 单个 PDF → 目标格式（docx / xlsx / txt / html / md / png / jpg / webp）或 PDF 动作（拆分 / 加密 / 解密）。
 * 对应飞鼠 server.js /api/convert 的 category === "pdf" 分支。
 * @returns {{ files: { name: string, bytes: Uint8Array }[], warnings: object[] }}
 */
export async function convertPdfFile(request) {
  const { name, bytes, target, pdfAction = "", password = "", splitMode = "page", groupSize = "1", onProgress, signal } = request;
  return withWorkspace(() => {
    throwIfCanceled(signal);
    const originalName = String(name || "file.pdf");
    const inputExt = utils.extFromName(originalName);
    if (utils.categoryForExt(inputExt) !== "pdf") {
      throw hostError("PDF_SOURCE_REQUIRED", "请选择 PDF 文件。", "Choose a PDF file.");
    }
    const requestedTarget = String(target || "");
    if (!utils.targetsForExt(inputExt, hostTools()).includes(requestedTarget)) {
      // 与飞鼠同一句拒绝文案（server.js: TARGET_UNAVAILABLE_FOR_SOURCE）
      throw hostError("TARGET_UNAVAILABLE_FOR_SOURCE", "这个源文件暂时不能转换成所选格式。", "This source file cannot be converted to the selected format.");
    }
    assertUploadBudget([{ name: originalName, bytes }]);

    // PDF→PDF 的加密/解密输出单个 .pdf，拆分输出 .pdf.zip（打包多页）
    const outputExt = utils.outputExtFor("pdf", requestedTarget);
    const effectiveOutputExt = requestedTarget === "pdf" && (pdfAction === "encrypt" || pdfAction === "decrypt") ? "pdf" : outputExt;
    const outputPath = utils.outputPathFor(originalName, requestedTarget, effectiveOutputExt);
    let downloadName = utils.outputNameFor(originalName, requestedTarget, effectiveOutputExt);
    let conversionResult = { warnings: [] };

    return withConversionProgress(progressScope(onProgress), async () => {
      const { inputPath } = await stageUpload({ name: originalName, bytes }, 0);
      const report = conversionProgress.reportConversionProgress;
      report({ stage: "converting" });
      await assertPdfInputHeader(inputPath, originalName);

      if (config.pdfImageTargets.includes(requestedTarget)) {
        // 单页直接出图；多页才打包，且包内页图带源文件名前缀，避免解压重名。
        const base = utils.safeBaseName(originalName);
        const emitted = await pdf.emitPdfPageImages(inputPath, base, requestedTarget, { signal });
        try {
          throwIfCanceled(signal);
          if (emitted.single) {
            await fsp.copyFile(emitted.files[0].filePath, outputPath);
            downloadName = `${base}.${requestedTarget}`;
          } else {
            report({ stage: "converting" });
            await zipFiles(emitted.files.map((item) => ({ inputPath: item.filePath, archiveName: item.name })), outputPath);
            downloadName = `${base}.${requestedTarget}.zip`;
          }
        } finally {
          await emitted.cleanup().catch(() => {});
        }
      } else {
        conversionResult = await pdf.convertPdf(inputPath, outputPath, requestedTarget, {
          signal,
          pdfAction,
          password: String(password || ""),
          splitMode: String(splitMode || "page"),
          groupSize: String(groupSize || "1"),
          // v8.7.181：原生文字层 + OCR 页面的合并策略（见 host/native-text-merge.js）。
          ...createNativeMerge()
        }) || { warnings: [] };
      }

      report({ stage: "validating" });
      return { files: [await collectOutput(outputPath, downloadName)], warnings: warningsOf(conversionResult) };
    });
  });
}

/** 多个 PDF 合并为一个（飞鼠 /api/merge-pdfs）。 */
export async function mergePdfFiles(request) {
  const { files, onProgress, signal } = request;
  return withWorkspace(async () => {
    throwIfCanceled(signal);
    const list = Array.isArray(files) ? files : [];
    if (list.some((file) => utils.normalizeExt(utils.extFromName(file.name)) !== "pdf")) {
      throw hostError("MERGE_PDF_ONLY", "批量合并 PDF 只支持 PDF 文件。请先移除非 PDF 文件。", "Batch PDF merge accepts PDF files only. Remove non-PDF files first.");
    }
    assertUploadBudget(list);
    const pdfFiles = [];
    for (let index = 0; index < list.length; index += 1) pdfFiles.push(await stageUpload(list[index], index));
    const firstBaseName = utils.safeBaseName(pdfFiles[0].originalName);
    const combinedName = pdfFiles.length > 1 ? `${firstBaseName}等${pdfFiles.length}个文件.pdf` : `${firstBaseName}.pdf`;
    const outputPath = utils.outputPathFor(combinedName, "pdf");
    const downloadName = utils.outputNameFor(combinedName, "pdf");
    return withConversionProgress(progressScope(onProgress), async () => {
      conversionProgress.reportConversionProgress({ stage: "merging" });
      for (const file of pdfFiles) await assertPdfInputHeader(file.inputPath, file.originalName);
      await pdf.mergePdfFiles(pdfFiles, outputPath, { signal });
      conversionProgress.reportConversionProgress({ stage: "validating" });
      return { files: [await collectOutput(outputPath, downloadName)], warnings: [] };
    });
  });
}

/**
 * 图片 → PDF。separate=false 对应飞鼠 /api/images-to-pdf（多图合成一个 PDF，命名「X等N个文件.pdf」）；
 * separate=true 是逐张各出一个 PDF（飞鼠没有这个接口，但每一张仍走飞鼠同一个 convertImagesToPdf）。
 */
export async function imagesToPdf(request) {
  const { files, separate = false, onProgress, signal } = request;
  return withWorkspace(async () => {
    throwIfCanceled(signal);
    const list = Array.isArray(files) ? files : [];
    if (!list.length) throw hostError("NO_IMAGES", "请先选择要转换为 PDF 的图片。", "Choose images to convert to PDF.");
    if (list.some((file) => utils.categoryForExt(utils.extFromName(file.name)) !== "image")) {
      throw hostError("IMAGES_ONLY", "批量合并 PDF 只支持图片文件。请先移除非图片文件。", "Batch PDF merge accepts image files only. Remove non-image files first.");
    }
    assertUploadBudget(list);
    const imageFiles = [];
    for (let index = 0; index < list.length; index += 1) imageFiles.push(await stageUpload(list[index], index));
    return withConversionProgress(progressScope(onProgress), async () => {
      if (!separate) {
        const firstBaseName = utils.safeBaseName(imageFiles[0].originalName);
        const combinedName = imageFiles.length > 1 ? `${firstBaseName}等${imageFiles.length}个文件.pdf` : `${firstBaseName}.pdf`;
        const outputPath = utils.outputPathFor(combinedName, "pdf");
        const downloadName = utils.outputNameFor(combinedName, "pdf");
        conversionProgress.reportConversionProgress({ stage: "merging" });
        await convertImagesToPdf(imageFiles, outputPath, { signal });
        conversionProgress.reportConversionProgress({ stage: "validating" });
        return { files: [await collectOutput(outputPath, downloadName)], warnings: [] };
      }
      conversionProgress.reportConversionProgress({ stage: "merging", completed: 0, total: imageFiles.length, unit: "files" });
      const outputs = [];
      for (let index = 0; index < imageFiles.length; index += 1) {
        throwIfCanceled(signal);
        const outputPath = utils.outputPathFor(imageFiles[index].originalName, "pdf");
        const downloadName = utils.outputNameFor(imageFiles[index].originalName, "pdf");
        await convertImagesToPdf([imageFiles[index]], outputPath, { signal });
        outputs.push(await collectOutput(outputPath, downloadName));
        conversionProgress.reportConversionProgress({ stage: "merging", completed: index + 1, total: imageFiles.length, unit: "files" });
      }
      conversionProgress.reportConversionProgress({ stage: "validating" });
      return { files: outputs, warnings: [] };
    });
  });
}

export default { configure, setOcrLogger, pdfTargets, imageTargets, limits, categoryForName, convertPdfFile, mergePdfFiles, imagesToPdf };
