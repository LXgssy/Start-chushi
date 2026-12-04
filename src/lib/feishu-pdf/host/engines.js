// host/engines.js — 飞鼠在 Node 里通过子进程调用的两个原生引擎，在浏览器里以「虚拟进程」形式实现：
//   qpdf      → @cantoo/pdf-lib（AES-256 加密 / 密码解密 / 分页拆分，文件命名与 qpdf 12 逐字节对齐）
//   pdftoppm  → pdf.js + Canvas（PNG / JPEG 栅格化，文件命名与 stderr 进度行与 poppler pdftoppm 对齐）
// 飞鼠 utils.run(command, args) 发出的每一条命令行都在这里被解析；未知的命令一律按 ENOENT 失败，
// 这样飞鼠源码里 commandExists() / 回退分支的行为与在 Node 里缺引擎时完全一致。
import { Buffer } from "buffer";
import { PDFDocument } from "@cantoo/pdf-lib";
import { readFileBytes, writeFileBytes } from "./vfs.js";
import { createCanvas, getContext, encodeCanvas } from "./canvas.js";
import { loadPdfjs, getPdfjsDocumentOptions } from "./pdfjs.js";

const QPDF_VERSION = "qpdf version 12.4.0\nRun qpdf --copyright to see copyright and license information.\n";
const PDFTOPPM_VERSION = "pdftoppm version 25.03.0\nCopyright 2005-2025 The Poppler Developers - http://poppler.freedesktop.org\nCopyright 1996-2011, 2022 Glyph & Cog, LLC\n";

export class EngineFailure extends Error {
  constructor(message, { code = 1, stderr = "", stdout = "" } = {}) {
    super(message || stderr);
    this.exitCode = code;
    this.stderrText = stderr;
    this.stdoutText = stdout;
  }
}

function unknownCommand(command) {
  const error = new Error(`spawn ${command} ENOENT`);
  error.code = "ENOENT";
  error.errno = -2;
  error.syscall = `spawn ${command}`;
  error.path = String(command);
  return error;
}

function padded(value, width) {
  return String(value).padStart(width, "0");
}

// ---------- qpdf ----------
async function runQpdf(args, io) {
  const join = (a, b) => `${a.replace(/\/$/, "")}/${b}`;
  if (args.length === 1 && args[0] === "--version") return { code: 0, stdout: QPDF_VERSION };
  if (args.length === 1 && args[0] === "--copyright") return { code: 0, stdout: "" };
  // qpdf 命令行语法：[选项] [--] 操作数（--password=X / --split-pages=N 自带值；--encrypt 后跟 3 个值；
  // 输入输出既可写在 -- 之后，也可像飞鼠的拆分调用那样直接跟在选项后面）
  const operands = [];
  let password = null;
  let mode = null;
  let encrypt = null;
  let splitPages = null;
  let operandsOnly = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (operandsOnly || !arg.startsWith("-") || arg === "-") { operands.push(arg); continue; }
    if (arg === "--") { operandsOnly = true; continue; }
    if (arg === "--decrypt") mode = "decrypt";
    else if (arg === "--encrypt") {
      mode = "encrypt";
      encrypt = { user: args[i + 1], owner: args[i + 2], keyLength: args[i + 3] };
      i += 3;
    } else if (arg.startsWith("--split-pages")) {
      mode = "split";
      const value = arg.includes("=") ? arg.split("=")[1] : String(args[++i] ?? 1);
      splitPages = Math.max(1, Math.floor(Number(value) || 1));
    } else if (arg.startsWith("--password=")) password = arg.slice("--password=".length);
    else if (arg === "--warning-exit-0" || arg === "--quiet" || arg === "--progress" || arg === "--collate") continue;
    else return { code: 2, stderr: `qpdf: unknown option ${arg}\n` };
  }
  if (mode === "encrypt") {
    const [input, output] = operands;
    const doc = await PDFDocument.load(readFileBytes(input), { password: password || undefined });
    doc.encrypt({ userPassword: String(encrypt.user), ownerPassword: String(encrypt.owner), algorithm: "AES-256" });
    writeFileBytes(output, Buffer.from(await doc.save()));
    return { code: 0 };
  }
  if (mode === "decrypt") {
    const [input, output] = operands;
    let doc;
    try {
      doc = await PDFDocument.load(readFileBytes(input), { password: password || undefined, ignoreEncryption: false });
    } catch (error) {
      return { code: 2, stderr: `qpdf: ${/password|encrypt/i.test(String(error?.message || "")) ? "invalid password" : "unable to decrypt file"}\n` };
    }
    writeFileBytes(output, Buffer.from(await doc.save()));
    return { code: 0 };
  }
  if (mode === "split") {
    const [input, prefixTemplate] = operands;
    const doc = await PDFDocument.load(readFileBytes(input), { password: password || undefined });
    const total = doc.getPageCount();
    const width = String(total).length;
    for (let start = 0; start < total; start += splitPages) {
      if (io.signal.aborted) throw io.abortError();
      const end = Math.min(start + splitPages, total);
      const part = await PDFDocument.create();
      const pages = await part.copyPages(doc, Array.from({ length: end - start }, (_, offset) => start + offset));
      pages.forEach((page) => part.addPage(page));
      // 与 qpdf 12 实测一致：逐页拆分 = page-N.pdf；每 N 页一组 = page-N-M.pdf（末组只剩一页时仍是 page-N-N.pdf）。
      const firstNumber = padded(start + 1, width);
      const lastNumber = padded(end, width);
      const name = splitPages === 1 ? firstNumber : `${firstNumber}-${lastNumber}`;
      writeFileBytes(prefixTemplate.replace("%d", name), Buffer.from(await part.save()));
      if (io.progress) io.progress({ completed: end, total });
    }
    return { code: 0 };
  }
  return { code: 2, stderr: "qpdf: no operation requested\n" };
}

// ---------- pdftoppm ----------
function parsePdftoppm(args) {
  const options = { format: null, dpi: 150, first: 1, last: null, singlefile: false, progress: false, cropbox: false, gray: false, mono: false, password: null };
  const operands = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-png" || arg === "-png-alpha") options.format = "png";
    else if (arg === "-jpeg" || arg === "-jpegopt") options.format = "jpeg";
    else if (arg === "-tiff" || arg === "-tiffcompression") return { error: "pdftoppm: tiff output is not supported in the browser host" };
    else if (arg === "-gray") options.gray = true;
    else if (arg === "-mono") options.mono = true;
    else if (arg === "-cropbox") options.cropbox = true;
    else if (arg === "-r") options.dpi = Number(args[++i]);
    else if (arg.startsWith("-r") && /^\d/.test(arg.slice(2))) options.dpi = Number(arg.slice(2));
    else if (arg === "-f") options.first = Number(args[++i]);
    else if (arg === "-l") options.last = Number(args[++i]);
    else if (arg === "-singlefile") options.singlefile = true;
    else if (arg === "-progress") options.progress = true;
    else if (arg === "-upw") options.password = args[++i];
    else if (arg === "-v" || arg === "-version") options.versionQuery = arg;
    else if (arg.startsWith("-")) return { error: `pdftoppm: unsupported option ${arg}` };
    else operands.push(arg);
  }
  return { options, input: operands[0], prefix: operands[1] };
}

async function openPdfDocument(bytes, password) {
  const pdfjs = await loadPdfjs();
  const options = getPdfjsDocumentOptions({
    data: bytes,
    password: password || undefined,
    isEvalSupported: false,
    disableFontFace: false,
    useSystemFonts: true,
    verbosity: 0,
  });
  const task = pdfjs.getDocument(options);
  return { pdfjs, task, doc: await task.promise };
}

async function renderPageToCanvas(doc, pageNumber, dpi, signal) {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: dpi / 72 });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));
  const canvas = createCanvas(width, height);
  const ctx = getContext(canvas);
  // pdftoppm 默认把纸面涂成白色（未加 -transp）。
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  const rendering = page.render({ canvasContext: ctx, canvas, viewport, background: "white" });
  const cancel = () => rendering.cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    await rendering.promise;
  } finally {
    signal?.removeEventListener("abort", cancel);
    try { page.cleanup(); } catch { /* 已清理 */ }
  }
  return { canvas, width, height, viewport };
}

async function runPdftoppm(args, io) {
  const parsed = parsePdftoppm(args);
  if (parsed.error) return { code: 1, stderr: `${parsed.error}\n` };
  const { options, input, prefix } = parsed;
  if (options.versionQuery === "-v") return { code: 0, stderr: PDFTOPPM_VERSION };
  if (options.versionQuery === "-version") return { code: 1, stderr: "I/O Error: Couldn't open file '-version': No such file or directory.\n" };
  if (!options.format) return { code: 99, stderr: "pdftoppm: Error: one of the options -png, -jpeg, -tiff, -mono, -gray, or -freetype must be specified\n" };
  if (!input || !prefix) return { code: 99, stderr: "pdftoppm: Error: input file and output prefix are required\n" };
  let bytes;
  // v8.7.181：复制一份；原缓冲区之后可能被转移（transfer）而分离，再用会报错。
  try { bytes = readFileBytes(input).slice(); } catch { return { code: 1, stderr: `I/O Error: Couldn't open file '${input}': No such file or directory.\n` }; }
  let opened;
  try {
    opened = await openPdfDocument(bytes, options.password);
  } catch (error) {
    const name = error?.name || "";
    const message = name === "PasswordException" ? "Command Line Error: Incorrect password\n" : `Command Line Error: ${String(error?.message || error)}\n`;
    return { code: 1, stderr: message, pdfError: error };
  }
  const { doc } = opened;
  try {
    const total = doc.numPages;
    const first = Math.max(1, options.first);
    const last = Math.min(total, options.last || total);
    const ext = options.format === "jpeg" ? "jpg" : "png";
    const width = String(total).length;
    const outputs = [];
    for (let pageNumber = first; pageNumber <= last; pageNumber += 1) {
      if (io.signal.aborted) throw io.abortError();
      if (options.progress && io.stderr) {
        const name = options.singlefile ? `${prefix}.${ext}` : `${prefix}-${padded(pageNumber, width)}.${ext}`;
        io.stderr(Buffer.from(`${pageNumber} ${total} ${name}\n`));
      }
      let rendered;
      try {
        rendered = await renderPageToCanvas(doc, pageNumber, options.dpi, io.signal);
      } catch (error) {
        if (io.signal.aborted) throw io.abortError();
        throw error;
      }
      const encoded = await encodeCanvas(rendered.canvas, options.format, 75);
      const target = options.singlefile ? `${prefix}.${ext}` : `${prefix}-${padded(pageNumber, width)}.${ext}`;
      writeFileBytes(target, encoded);
      rendered.canvas.width = 1; rendered.canvas.height = 1;
      outputs.push(target);
      if (io.onPage) io.onPage(pageNumber, total);
    }
    return { code: 0, outputs };
  } finally {
    try { await opened.task.destroy(); } catch { /* 已销毁 */ }
  }
}

// ---------- 调度 ----------
export async function runVirtualProcess(command, args, io = {}) {
  const name = String(command).split("/").pop();
  if (name === "qpdf") return runQpdf(args, io);
  if (name === "pdftoppm") return runPdftoppm(args, io);
  throw unknownCommand(command);
}

export const VIRTUAL_ENGINES = Object.freeze({
  qpdf: { version: "12.4.0", implementedBy: "@cantoo/pdf-lib" },
  pdftoppm: { version: "25.03.0", implementedBy: "pdfjs-dist + Canvas" },
});
