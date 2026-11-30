#!/usr/bin/env node
// scripts/feishu-assets.mjs — 同步飞鼠 PDF 域在浏览器里跑所需的随包资产。
//
// 资产全部来自 node_modules（版本由 package.json 锁定，可复现）：
//   public/pdfjs/pdf.worker.min.mjs   ← pdfjs-dist/build（与 esbuild 打进 bundle 的 pdf.mjs 同版本）
//   public/pdfjs/cmaps/               ← pdfjs-dist/cmaps（未内嵌 CJK 字体的文字提取/渲染都靠它）
//   public/pdfjs/standard_fonts/      ← pdfjs-dist/standard_fonts（14 个标准字体替代）
//   public/pdfjs/wasm/                ← pdfjs-dist/wasm（JPX/JBIG2/QCMS/QuickJS 解码器）
//   public/ocr/*                      ← tesseract.js dist worker + tesseract.js-core SIMD-LSTM core
//
// 用法: node scripts/feishu-assets.mjs   （在仓库根执行；写 public/，不改 node_modules）
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NM = join(ROOT, "node_modules");
const PUBLIC = join(ROOT, "public");

function readPkg(name) {
  const raw = JSON.parse(readFileSync(join(NM, name, "package.json"), "utf8"));
  return raw;
}

const pdfjsPkg = readPkg("pdfjs-dist");
const tessPkg = readPkg("tesseract.js");
const corePkg = readPkg("tesseract.js-core");
console.log(`pdfjs-dist ${pdfjsPkg.version} · tesseract.js ${tessPkg.version} · tesseract.js-core ${corePkg.version}`);

const manifest = { generatedBy: "scripts/feishu-assets.mjs", files: [] };

function copy(srcRel, dstRel) {
  const src = join(NM, srcRel);
  const dst = join(PUBLIC, dstRel);
  if (!existsSync(src)) throw new Error(`missing source asset: ${srcRel}`);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  const bytes = readFileSync(dst);
  manifest.files.push({
    path: dstRel,
    source: srcRel,
    bytes: statSync(dst).size,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  return dst;
}

function copyDir(srcRel, dstRel, filter = () => true) {
  const src = join(NM, srcRel);
  const dst = join(PUBLIC, dstRel);
  if (existsSync(dst)) rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) {
    if (!filter(name)) continue;
    const s = join(src, name);
    if (statSync(s).isDirectory()) continue;
    mkdirSync(dirname(join(dst, name)), { recursive: true });
    copyFileSync(s, join(dst, name));
    const bytes = readFileSync(join(dst, name));
    manifest.files.push({
      path: `${dstRel}/${name}`,
      source: `${srcRel}/${name}`,
      bytes: statSync(join(dst, name)).size,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return dst;
}

// 1) pdfjs-dist
copy("pdfjs-dist/build/pdf.worker.min.mjs", "pdfjs/pdf.worker.min.mjs");
// v8.7.180：pdf.worker.min.mjs 是独立 worker 脚本，进不了宿主 bundle 的 polyfill 作用域；
// 而 pdfjs-dist 6 的渲染管线（executeOperatorList 等）用到 Map upsert 与 Promise.try
//（Chrome 139+ 才有；upsert 提案对 Map 与 WeakMap 同时生效——CanvasGraphics.#pathCaches 是 WeakMap）。给 worker 文件头部预置同一组补丁（幂等：有标记则跳过）。
// 主线程侧由 host/entry.js 顶层 polyfill 覆盖。
{
  const workerDst = join(PUBLIC, "pdfjs/pdf.worker.min.mjs");
  const workerSrc = readFileSync(workerDst, "utf8");
  const POLY_MARK = "/* feishu-host polyfill (v8.7.180)";
  if (!workerSrc.includes(POLY_MARK)) {
    const poly = `${POLY_MARK}: pdfjs-dist 6 依赖 Map upsert 与 Promise.try（Chrome 139+），Chromium<139 由这里补齐 */\n`
      + 'if (typeof Map === "function" && !Map.prototype.getOrInsert) { Object.defineProperty(Map.prototype, "getOrInsert", { value: function (key, value) { if (!this.has(key)) this.set(key, value); return this.get(key); }, writable: true, configurable: true, enumerable: false }); }\n'
      + 'if (typeof Map === "function" && !Map.prototype.getOrInsertComputed) { Object.defineProperty(Map.prototype, "getOrInsertComputed", { value: function (key, callback) { if (!this.has(key)) this.set(key, callback(key)); return this.get(key); }, writable: true, configurable: true, enumerable: false }); }\n'
      + 'if (typeof Promise === "function" && typeof Promise.try !== "function") { Object.defineProperty(Promise, "try", { value: function (fn) { var rest = Array.prototype.slice.call(arguments, 1); return new Promise(function (resolve) { resolve(fn.apply(null, rest)); }); }, writable: true, configurable: true, enumerable: false }); }\n'
      + 'if (typeof WeakMap === "function" && !WeakMap.prototype.getOrInsert) { Object.defineProperty(WeakMap.prototype, "getOrInsert", { value: function (key, value) { if (!this.has(key)) this.set(key, value); return this.get(key); }, writable: true, configurable: true, enumerable: false }); }\n'
      + 'if (typeof WeakMap === "function" && !WeakMap.prototype.getOrInsertComputed) { Object.defineProperty(WeakMap.prototype, "getOrInsertComputed", { value: function (key, callback) { if (!this.has(key)) this.set(key, callback(key)); return this.get(key); }, writable: true, configurable: true, enumerable: false }); }\n';
    writeFileSync(workerDst, poly + workerSrc);
    const bytes = readFileSync(workerDst);
    const entry = manifest.files.find((f) => f.path === "pdfjs/pdf.worker.min.mjs");
    if (entry) { entry.bytes = statSync(workerDst).size; entry.sha256 = createHash("sha256").update(bytes).digest("hex"); entry.source = `${entry.source} + feishu polyfill 头`; }
  }
}
copyDir("pdfjs-dist/cmaps", "pdfjs/cmaps");
copyDir("pdfjs-dist/standard_fonts", "pdfjs/standard_fonts");
copyDir("pdfjs-dist/wasm", "pdfjs/wasm");
copy("pdfjs-dist/LICENSE", "pdfjs/LICENSE");

// 2) tesseract.js 7 worker + SIMD-LSTM core（OEM=1 LSTM-only，只请求 -lstm 变体）
//    只带 .wasm.js：它是 emscripten 单文件版（wasm 以 base64 内嵌在 JS 里，importScripts 直接可用），
//    不需要再随包一份裸 .wasm（省 2.86 MB，也免去 MV3 下 wasm 资源的跨路径加载）。
const ocrDir = join(PUBLIC, "ocr");
if (existsSync(ocrDir)) rmSync(ocrDir, { recursive: true, force: true });
mkdirSync(ocrDir, { recursive: true });
copy("tesseract.js/dist/worker.min.js", "ocr/worker.min.js");
copy("tesseract.js/dist/worker.min.js.LICENSE.txt", "ocr/LICENSE-tesseractjs-worker.txt");
copy("tesseract.js/LICENSE.md", "ocr/LICENSE-tesseractjs.txt");
copy("tesseract.js-core/tesseract-core-simd-lstm.wasm.js", "ocr/tesseract-core-simd-lstm.wasm.js");
// v8.7.180：worker 按 wasm-feature-detect 自选核心变体（corePath 是目录时）——Chrome 114+ 探得
// relaxedSimd 会 importScripts tesseract-core-relaxedsimd-lstm.wasm.js，缺这份 OCR 直接挂。
// 只随包 -lstm 系（OEM=1 恒为 lstmOnly）；非 SIMD 的 tesseract-core-lstm 在 Chrome 111+
// （manifest minimum_chrome_version）不可达，不随包。
copy("tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js", "ocr/tesseract-core-relaxedsimd-lstm.wasm.js");
copy("tesseract.js-core/LICENSE", "ocr/LICENSE-tesseractjs-core.txt");

// 3) 旧版随包件（pdfjs-dist 4 的 worker、tesseract.js 5 的 worker）退役
for (const legacy of ["pdf.worker.min.mjs"]) {
  const p = join(PUBLIC, legacy);
  if (existsSync(p)) rmSync(p, { force: true });
}

// 4) v8.7.180：OCR 语言包随包内置（public/tessdata/{eng,chi_sim}.traineddata.gz，
//    @tesseract.js-data 4.0.0_best_int LSTM 整数化模型，中英合计约 4.7 MB）。
//    来源 CDN（jsdelivr）在部分网络环境下不可达，曾导致扫描件转换卡在「下载语言包」；
//    随包后运行时零下载。文件本体已入库（public/tessdata/），这里登记清单并做防漂移校验：
//    sha256 与入库文件一致才算过，避免文件被误删/损坏后 manifest 仍显示正常。
const TESSDATA_SHA256 = {
  "tessdata/chi_sim.traineddata.gz": "b8a23f10c7de500891eb458a8adc9cc58ab7f242f08b7d149f5e9aea4ad5db7c",
  "tessdata/eng.traineddata.gz": "45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91",
};
for (const [rel, expected] of Object.entries(TESSDATA_SHA256)) {
  const p = join(PUBLIC, rel);
  if (!existsSync(p)) throw new Error(`missing bundled tessdata: ${rel}（随包语言包被删除——OCR 将在运行时回退到 CDN 下载，见 host/tesseract.js）`);
  const bytes = readFileSync(p);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) throw new Error(`tessdata sha256 mismatch: ${rel} ${actual.slice(0, 12)}!=${expected.slice(0, 12)}`);
  manifest.files.push({
    path: rel,
    source: "@tesseract.js-data 4.0.0_best_int（随包入库，jsdelivr 2026-11-30 快照）",
    bytes: statSync(p).size,
    sha256: actual,
  });
}

const total = manifest.files.reduce((sum, f) => sum + f.bytes, 0);
manifest.versions = { "pdfjs-dist": pdfjsPkg.version, "tesseract.js": tessPkg.version, "tesseract.js-core": corePkg.version };
manifest.totalBytes = total;
writeFileSync(join(ROOT, "src/lib/feishu-pdf/ASSETS_MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`OK: ${manifest.files.length} 个文件, ${(total / 1024 / 1024).toFixed(2)} MB -> public/pdfjs, public/ocr, public/tessdata`);
