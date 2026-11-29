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
copy("tesseract.js-core/LICENSE", "ocr/LICENSE-tesseractjs-core.txt");

// 3) 旧版随包件（pdfjs-dist 4 的 worker、tesseract.js 5 的 worker）退役
for (const legacy of ["pdf.worker.min.mjs"]) {
  const p = join(PUBLIC, legacy);
  if (existsSync(p)) rmSync(p, { force: true });
}

const total = manifest.files.reduce((sum, f) => sum + f.bytes, 0);
manifest.versions = { "pdfjs-dist": pdfjsPkg.version, "tesseract.js": tessPkg.version, "tesseract.js-core": corePkg.version };
manifest.totalBytes = total;
writeFileSync(join(ROOT, "src/lib/feishu-pdf/ASSETS_MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`OK: ${manifest.files.length} 个文件, ${(total / 1024 / 1024).toFixed(2)} MB -> public/pdfjs, public/ocr`);
