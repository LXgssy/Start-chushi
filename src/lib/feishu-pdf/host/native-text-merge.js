// host/native-text-merge.js — 「原生文字层 + OCR」页面的合并策略（宿主层，替代飞鼠对这类页面的中止判定）。
// 背景：飞鼠遇到既有文字层、又有图片 / 扫描底图的页面时，无法把 OCR 结果和原生文字逐行对应，
// 只能抛 PDF_OCR_NATIVE_MERGE_UNVERIFIED 中止导出。这里按版面来合并：
//   · 先取该页的原生文字行（pdf.js 抽取，带版面坐标）；
//   · OCR 结果里与某条原生文字行「同文」的整行丢弃（NFKC + 小写 + 只留字母数字后，编辑距离 ≤ 25% 或互为包含）；
//   · OCR 词框的竖直中点落在某条原生文字行的上下沿之间、且水平方向与该行的某个字块相交 → 这个词已在原生文字里，丢弃；
//   · 页面原生文字足够多（字母数字 ≥ 24）时，剩下的「额外」行再过一道置信度闸（加权置信度 < 60 或低置信词占比 > 1/3 丢弃），
//     避免把原生文字的残影再补一遍；
//   · OCR 整体不可用（置信度 / 低置信占比 / 不可靠行数）时：页面有文字层就只导出原生文字（图片占页面 ≥ 5% 且 OCR 有内容时给出
//     「图片内文字可能缺失」提示），没有文字层才按飞鼠原规则中止。
//   · 任何意外都回退到飞鼠原实现，绝不因为合并而让转换失败。
import ocr from "../vendor/ocr.js";
import * as pdf from "../vendor/pdf-table.js";
import cancellation from "../vendor/conversion-cancellation.js";
import { promises as fsp } from "./fs.js";
import { readFileBytes } from "./vfs.js";

const MIN_NATIVE_CHARS = 24;
const SIMILAR_RATIO = 0.75;
const SIMILAR_MIN_LENGTH = 6;
const CONTAINS_MIN_LENGTH = 4;
const EXTRA_LINE_MIN_CONFIDENCE = 60;
const LOW_CONFIDENCE = 60;
const IMAGE_TEXT_MIN_COVERAGE = 0.05;
const alnum = (text) => String(text || "").match(/[\p{L}\p{N}]/gu) || [];
const alnumLength = (text) => alnum(text).length;
const normalizeText = (text) => String(text || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const isValidBox = (box) => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > box[0] && box[3] > box[1];

// 带上限的编辑距离：超过 limit 提前返回 limit + 1。
function boundedDistance(a, b, limit) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = new Array(b.length + 1).fill(0);
    row[0] = i;
    let best = Infinity;
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (row[j] < best) best = row[j];
    }
    if (best > limit) return limit + 1;
    previous = row;
  }
  return previous[b.length];
}

function isSameText(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const length = Math.max(a.length, b.length);
  if (length < SIMILAR_MIN_LENGTH) return false;
  const limit = Math.floor(length * (1 - SIMILAR_RATIO));
  return boundedDistance(a, b, limit) <= limit || (a.length >= CONTAINS_MIN_LENGTH && b.includes(a)
    ? true : b.length >= CONTAINS_MIN_LENGTH && a.includes(b) && a.length - b.length <= Math.max(3, b.length * 0.25));
}

// pdf.js 给的行框偶尔是零宽 / 零高：补成 1pt 宽的最小框，后面做相交判定才不会漏。
function normalizeRows(page) {
  for (const line of page.lines || []) {
    if (!String(line?.text || "").trim()) continue;
    const normalizeBox = (box) => {
      if (!Array.isArray(box) || !box.every(Number.isFinite)) return null;
      if (isValidBox(box)) return box;
      const top = Math.min(box[1], box[3]);
      return [box[0], top - 1, box[0] + 1, Math.max(box[1], box[3])];
    };
    const box = normalizeBox(line.bbox);
    if (!box) {
      line.text = "";
      continue;
    }
    line.bbox = box;
    line.items = (line.items || []).map((item) => ({ ...item, bbox: normalizeBox(item.bbox) || box }));
  }
}

function nativeLines(page) {
  return (page.lines || []).filter((line) => String(line?.text || "").trim() && isValidBox(line.bbox)).map((line) => {
    const height = line.bbox[3] - line.bbox[1];
    const boxes = (line.items || []).map((item) => item.bbox).filter(isValidBox);
    return {
      text: normalizeText(line.text),
      bbox: line.bbox,
      height,
      top: line.bbox[1] - Math.max(1.5, height * 0.5),
      bottom: line.bbox[3] + Math.max(1.5, height * 0.5),
      items: boxes.length ? boxes : [line.bbox],
    };
  });
}

const overlapsNative = (box, lines) => {
  const middle = (box[1] + box[3]) / 2;
  const half = (box[3] - box[1]) * 0.5;
  return lines.some((line) => middle >= line.top && middle <= line.bottom && line.items.some((item) => box[0] - half <= item[2] && item[0] <= box[2] + half));
};

// 整页 OCR 的可信度画像：低置信字符占比、不可靠行数、可疑数字 / 可疑文字。
function ocrQuality(lines, confidence) {
  let total = 0;
  let weak = 0;
  let uncertainNumbers = false;
  let uncertainText = false;
  for (const line of lines) {
    for (const word of line.words) {
      const count = word.text.replace(/\s/g, "").length;
      total += count;
      if (word.confidence < LOW_CONFIDENCE) weak += count;
      if (word.confidence < 70 && /\d/.test(word.text)) uncertainNumbers = true;
      if (word.confidence < 50 && count >= 2 && /[\p{L}\p{N}]/u.test(word.text)) uncertainText = true;
    }
  }
  const unreliableLines = lines.filter((line) => {
    let weight = 0;
    let weakWeight = 0;
    let weighted = 0;
    for (const word of line.words) {
      const size = alnumLength(word.text);
      weight += size;
      weighted += size * word.confidence;
      if (word.confidence < LOW_CONFIDENCE) weakWeight += size;
    }
    return weight >= 6 && weighted / weight < 45 && weakWeight / weight > 0.65;
  }).length;
  return { confidence, weakFraction: total ? weak / total : 0, unreliableLines, uncertainNumbers, uncertainText };
}

const isReliable = (quality) => !!quality.text && quality.confidence >= 80 && quality.weakFraction <= 0.2 && !quality.unreliableLines;
const isUnusable = (quality) => !!quality.text && (quality.confidence < 60 || quality.weakFraction > 0.5 || quality.unreliableLines > 0);
const unusableScore = (quality) => quality.text ? quality.confidence - 20 * quality.weakFraction - Math.min(45, 15 * quality.unreliableLines) : -1;

function pngSize(bytes) {
  const view = readFileBytes(bytes);
  if (view.length < 24 || view[0] !== 137 || view[1] !== 80) return null;
  const header = new DataView(view.buffer, view.byteOffset, view.byteLength);
  return { width: header.getUint32(16), height: header.getUint32(20) };
}

// 与飞鼠 OCR_LOW_CONFIDENCE 同文案、同附加字段。
function lowConfidenceError(quality, pageNumber) {
  const unreliable = quality.confidence >= 60 && quality.weakFraction <= 0.5;
  const prefix = `第 ${pageNumber} 页的`;
  const zhCN = unreliable
    ? `${prefix}部分文字行识别不可靠，已停止导出以避免错字或漏字。请对照原页核对；当前识别结果无法安全导出。`
    : `${prefix}扫描文字整体识别置信度不足，已停止导出以避免生成乱码。请检查文字是否可辨认及页面方向，或使用保留文字层的 PDF。`;
  const enUS = unreliable
    ? `Some text lines on page ${pageNumber} could not be recognized reliably. Export was stopped to avoid incorrect or missing text. Check the original page; the current recognition cannot be exported safely.`
    : `The overall OCR confidence on page ${pageNumber} is too low to export reliably. Check text legibility and page orientation, or use a PDF with a text layer.`;
  return Object.assign(new Error(zhCN), {
    code: "OCR_LOW_CONFIDENCE",
    errorCode: "OCR_LOW_CONFIDENCE",
    messages: { zhCN, enUS },
    details: { reason: unreliable ? "UNRELIABLE_LINES" : "PAGE_CONFIDENCE_LOW", confidence: quality.confidence, unreliableLines: quality.unreliableLines, pageNumber },
  });
}

const debug = (...args) => {
  if (typeof console !== "undefined" && globalThis.__FEISHU_MERGE_DEBUG__) console.log("[native-merge]", ...args);
};

export function createNativeMerge() {
  const skippedPages = new Set();
  let warning = null;
  // 多页合并成一条提示：列出所有「图片内文字可能缺失」的页码。
  const imageTextSkipped = (pageNumber) => {
    skippedPages.add(pageNumber);
    warning ||= { code: "PDF_OCR_IMAGE_TEXT_SKIPPED", messages: { zhCN: "", enUS: "" } };
    const pages = [...skippedPages].sort((a, b) => a - b).join("、");
    warning.messages = {
      zhCN: `第 ${pages} 页图片内的文字识别不可靠，已按原生文字导出该页并保留图片；图片内的文字可能缺失，请对照原页核对。`,
      enUS: `Text inside images on page ${pages} could not be recognized reliably. ${skippedPages.size > 1 ? "These pages were" : "The page was"} exported with the native text and the images kept; text inside the images may be missing. Check against the original pages.`,
    };
    return warning;
  };

  async function recognizeImageResultWithWorker(worker, imagePath, options = {}) {
    const pageNumber = options.pageNumber;
    if (!Number.isInteger(pageNumber) || pageNumber <= 0) return ocr.recognizeImageResultWithWorker(worker, imagePath, options);
    const page = (pages || []).find((item) => item?.pageNumber === pageNumber);
    const lines = (page?.lines || []).filter((line) => String(line?.text || "").trim());
    if (!page || !(page.width > 0 && page.height > 0) || !lines.length) return ocr.recognizeImageResultWithWorker(worker, imagePath, options);
    const hasTextLayer = alnumLength(lines.map((line) => line.text).join("")) >= MIN_NATIVE_CHARS;
    try {
      return options.includeGeometry
        ? await mergePage(worker, imagePath, options, page, hasTextLayer)
        : hasTextLayer ? await recognizeRegion(worker, imagePath, options) : await ocr.recognizeImageResultWithWorker(worker, imagePath, options);
    } catch (error) {
      if (error?.name === "AbortError" || options.signal?.aborted || error?.code === "OCR_LOW_CONFIDENCE") throw error;
      debug(`page ${pageNumber}: host merge failed (${error?.message || error}), falling back to vendor`);
      return ocr.recognizeImageResultWithWorker(worker, imagePath, options);
    }
  }

  // 先按整页版面（psm 6）识别；结果不够可靠再按自动版面（psm 3）来一次，取更可信的那份。
  async function recognizeBest(worker, imagePath) {
    let result = await recognizeLines(worker, imagePath, "6");
    if (!isReliable(result)) {
      const layout = await recognizeLines(worker, imagePath, "3");
      if (unusableScore(layout) > unusableScore(result)) result = layout;
    }
    return result;
  }

  function warningsFor(result) {
    const warnings = [];
    Math.abs(result.deskewAngle) >= 0.3 && warnings.push({ code: "OCR_DESKEWED", messages: { zhCN: "已自动校正扫描件倾斜，请核对文字和金额。", enUS: "The scan was automatically deskewed. Review text and amounts." } });
    result.pageMode !== "6" && warnings.push({ code: "OCR_LAYOUT_RECOVERED", messages: { zhCN: "已重新分析扫描件文字方向和布局，请核对阅读顺序、文字和金额。", enUS: "OCR recovered the text using automatic layout analysis. Review reading order, text and amounts." } });
    return warnings;
  }

  async function mergePage(worker, imagePath, options, page, hasTextLayer) {
    cancellation.throwIfCanceled(options.signal);
    const prepared = await ocr.prepareImageForOcr(imagePath, options);
    try {
      const size = pngSize(prepared.outputPath);
      if (!size || !(size.width > 0 && size.height > 0)) throw new Error("prepared OCR image has no size");
      const result = await recognizeBest(worker, prepared.outputPath);
      cancellation.throwIfCanceled(options.signal);
      const warnings = warningsFor(result);
      const debugEnabled = typeof console !== "undefined" && globalThis.__FEISHU_MERGE_DEBUG__;
      const withLines = (lines) => {
        const geometry = { width: size.width, height: size.height, lines };
        return {
          text: lines.map((line) => line.words.map((word) => word.text).join(" ")).join("\n"),
          confidence: result.confidence,
          orientation: 0,
          deskewAngle: 0,
          pageMode: result.pageMode,
          geometry,
          warnings,
        };
      };
      if (isUnusable(result)) {
        if (!hasTextLayer) throw lowConfidenceError(result, page.pageNumber);
        const coverage = page.ocrImageCoverage ?? page.imageCoverage ?? 0;
        if (coverage >= IMAGE_TEXT_MIN_COVERAGE && alnumLength(result.text) >= 6) warnings.push(imageTextSkipped(page.pageNumber));
        debug(`page ${page.pageNumber}: OCR unusable but nothing to lose (coverage=${coverage}), exported native text only`);
        return withLines([]);
      }
      if (!isReliable(result) || result.uncertainNumbers || result.uncertainText || result.weakFraction > 0.1) {
        warnings.push({ code: "OCR_REVIEW_RECOMMENDED", messages: { zhCN: "部分文字或数字的识别置信度较低，请对照原件核对，尤其是金额、编号和标点。", enUS: "Some OCR text or numbers have low confidence. Check the original, especially amounts, identifiers and punctuation." } });
      }
      const scaleX = page.width / size.width;
      const scaleY = page.height / size.height;
      const native = nativeLines(page);
      const nativeTexts = native.map((line) => line.text).filter(Boolean);
      const merged = [];
      const stats = { native: native.length, ocr: result.lines.length, same: 0, place: 0, kept: 0, weak: 0 };
      for (const line of result.lines) {
        const text = normalizeText(line.words.map((word) => word.text).join(""));
        if (!text) continue;
        if (nativeTexts.some((nativeText) => isSameText(text, nativeText))) {
          stats.same += 1;
          debugEnabled && debug(`page ${page.pageNumber}: drop line (same text) ${JSON.stringify(line.words.map((word) => word.text).join(" "))}`);
          continue;
        }
        const words = [];
        for (const word of line.words) {
          const box = [word.bbox[0] * scaleX, word.bbox[1] * scaleY, word.bbox[2] * scaleX, word.bbox[3] * scaleY];
          if (overlapsNative(box, native)) {
            stats.place += 1;
            continue;
          }
          words.push(word);
        }
        if (!words.length) continue;
        const weighted = words.reduce((sum, word) => sum + alnumLength(word.text) * word.confidence, 0);
        const weight = words.reduce((sum, word) => sum + alnumLength(word.text), 0);
        const confidence = weight ? weighted / weight : 100;
        const total = words.reduce((sum, word) => sum + alnumLength(word.text), 0);
        const weak = words.reduce((sum, word) => sum + (word.confidence < LOW_CONFIDENCE ? alnumLength(word.text) : 0), 0);
        if (hasTextLayer && (confidence < EXTRA_LINE_MIN_CONFIDENCE || total && weak / total > 1 / 3)) {
          stats.weak += 1;
          debugEnabled && debug(`page ${page.pageNumber}: drop extra (conf ${Math.round(confidence)}) ${JSON.stringify(words.map((word) => word.text).join(" "))}`);
          continue;
        }
        stats.kept += 1;
        debugEnabled && debug(`page ${page.pageNumber}: keep extra (conf ${Math.round(confidence)}) ${JSON.stringify(words.map((word) => word.text).join(" "))}`);
        const boxes = words.map((word) => [
          Math.max(0, Math.min(word.bbox[0], size.width - 2)),
          Math.max(0, Math.min(word.bbox[1], size.height - 2)),
          Math.max(1, Math.min(word.bbox[2], size.width - 0.5)),
          Math.max(1, Math.min(word.bbox[3], size.height - 0.5)),
        ]);
        merged.push({
          bbox: [Math.min(...boxes.map((box) => box[0])), Math.min(...boxes.map((box) => box[1])), Math.max(...boxes.map((box) => box[2])), Math.max(...boxes.map((box) => box[3]))],
          words: words.map((word, index) => ({ text: word.text, bbox: boxes[index] })),
        });
      }
      debug(`page ${page.pageNumber}: native lines=${stats.native} ocr lines=${stats.ocr} same-text=${stats.same} words-on-native=${stats.place} extra kept=${stats.kept} extra dropped(weak)=${stats.weak}`);
      return withLines(merged);
    } finally {
      await fsp.rm(prepared.tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 只要文字、不要版面的区域识别（飞鼠取图片内文字那条路）。
  async function recognizeRegion(worker, imagePath, options) {
    cancellation.throwIfCanceled(options.signal);
    const prepared = await ocr.prepareImageForOcr(imagePath, options);
    try {
      const result = await recognizeBest(worker, prepared.outputPath);
      cancellation.throwIfCanceled(options.signal);
      const warnings = warningsFor(result);
      if (isUnusable(result)) {
        if (alnumLength(result.text) >= 6) warnings.push(imageTextSkipped(options.pageNumber));
        debug(`region on page ${options.pageNumber}: OCR unusable (conf=${Math.round(result.confidence)}), skipped`);
        return { text: "", confidence: result.confidence, warnings };
      }
      if (!isReliable(result) || result.uncertainNumbers || result.uncertainText || result.weakFraction > 0.1) {
        warnings.push({ code: "OCR_REVIEW_RECOMMENDED", messages: { zhCN: "部分文字或数字的识别置信度较低，请对照原件核对，尤其是金额、编号和标点。", enUS: "Some OCR text or numbers have low confidence. Check the original, especially amounts, identifiers and punctuation." } });
      }
      return { text: result.text, confidence: result.confidence, warnings };
    } finally {
      await fsp.rm(prepared.tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  let pages = null;
  return {
    // 飞鼠每转一份文档调用一次：记下这一份的原生文字行，后面逐页合并时用。
    extractPdfRowsByPage: async (inputPath) => {
      const rows = await pdf.extractPdfRowsByPage(inputPath);
      for (const row of rows || []) normalizeRows(row);
      return pages = rows, rows;
    },
    recognizeImageResultWithWorker,
  };
}

async function recognizeLines(worker, imagePath, pageMode) {
  const { data } = await worker.recognize(imagePath, { rotateAuto: true, tessedit_pageseg_mode: pageMode }, { text: true, blocks: true });
  const rawLines = (data?.blocks || []).flatMap((block) => (block.paragraphs || []).flatMap((paragraph) => paragraph.lines || []));
  const lines = [];
  for (const line of rawLines) {
    const words = (line.words || []).flatMap((word) => {
      const bbox = [word?.bbox?.x0, word?.bbox?.y0, word?.bbox?.x1, word?.bbox?.y1];
      return !String(word?.text || "").trim() || !isValidBox(bbox) ? [] : [{ text: String(word.text).trim(), confidence: Number.isFinite(word.confidence) ? word.confidence : 0, bbox }];
    });
    if (words.length) lines.push({ words });
  }
  debug(`recognize psm=${pageMode}: raw lines=${rawLines.length} words=${rawLines.reduce((sum, line) => sum + (line.words?.length || 0), 0)} kept lines=${lines.length} textChars=${String(data?.text || "").length} rotate=${data?.rotateRadians}`);
  const text = String(data?.text || "").replace(/\r\n/g, "\n").trim();
  const confidence = Number.isFinite(data?.confidence) ? Math.max(0, Math.min(100, data.confidence)) : 0;
  return { ...ocrQuality(lines, confidence), text, lines, pageMode, deskewAngle: Number.isFinite(data?.rotateRadians) ? data.rotateRadians * 180 / Math.PI : 0 };
}
