#!/usr/bin/env node
// scripts/build-feishu-pdf-bundle.mjs — 把飞鼠 PDF 域（vendor/ 原样源码）+ 宿主适配层（host/）打成一份自包含 ESM。
//
// 两种产物：
//   浏览器包（默认）     src/lib/feishu-pdf/feishu-pdf.bundle.js  → 「初始」运行时 import() 的那一份
//   Node 测试包 (--node) .feishu-test/feishu-pdf.node.cjs         → 差分测试：同一套 host/ 代码，在 Node 里用真实
//                                                                  tesseract.js / @napi-rs/canvas / pdf.js legacy 构建
// 规则：
//   · vendor/ 一个字节不改。所有「Node → 浏览器」差异都在这里的解析映射与 host/ 里。
//   · require.resolve( → __feishuRequireResolve( 只在加载 vendor 文件时于内存中改写，磁盘文件不动。
//   · 浏览器包注入 process / Buffer / setImmediate / clearImmediate（esbuild inject）；Node 包只注入 __feishuRequireResolve。
//
// 用法（仓库根）：node scripts/build-feishu-pdf-bundle.mjs [--node] [--watch]
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LIB = join(ROOT, "src/lib/feishu-pdf");
const HOST = join(LIB, "host");
const VENDOR = join(LIB, "vendor");
const NODE_MODE = process.argv.includes("--node");
const WATCH = process.argv.includes("--watch");

const ENTRY = join(HOST, "entry.js");
const BROWSER_OUT = join(LIB, "feishu-pdf.bundle.js");
const NODE_OUT_DIR = join(ROOT, ".feishu-test");
const NODE_OUT = join(NODE_OUT_DIR, "feishu-pdf.node.cjs");

// 飞鼠 / 第三方包（yazl、yauzl、fd-slicer）`require("<Node 内建>")` → 宿主实现。
// 整体当对象用的模块走 host/node/* 门面（require(ESM) 只给命名空间）。
// events / util 不在此表：第三方包自己会解析到 node_modules 里的浏览器版 polyfill（host/core.js 也用同一份）。
const NODE_BUILTINS = {
  fs: "fs.js",
  "fs/promises": "node/fs-promises.js",
  path: "node/path.js",
  os: "node/os.js",
  crypto: "node/crypto.js",
  zlib: "node/zlib.js",
  stream: "stream.js",
  "stream/promises": "stream.js",
  async_hooks: "core.js",
  perf_hooks: "core.js",
  url: "core.js",
  child_process: "child_process.js"
};

// 飞鼠 `require("<npm 包>")` → 宿主实现（可调用的 sharp 走 CommonJS 门面）。
const PACKAGES = {
  sharp: "node/sharp.cjs",
  "tesseract.js": "tesseract.js"
};

// 飞鼠 `require("./xxx")`：被宿主替代的上游文件。
const VENDOR_RELATIVE = {
  "./config": "config.js",
  "./logger": "logger.js",
  "./pdfjs": "pdfjs.js",
  "./package.json": "feishu-package-json.js"
};

// 飞鼠源码引用、但未入库（PDF 链路走不到）的模块：给「调用即报错」的占位，避免 esbuild 解析失败。
const UNVENDORED = {
  "./office-convert": "LibreOffice 转换（Word/PPT/Excel → PDF）依赖桌面端 LibreOffice，浏览器扩展无法运行",
  "./text-docx": "图片 OCR → Word（text-docx.js）不在本次移植范围",
  "./design-export": "设计稿（.ai/.psd）栅格化（design-export.js）不在本次移植范围"
};

// Node 测试包里保持运行时 require 的包：原生模块 / 必须走 Node 分支的官方实现；其余与浏览器包同样打进来并映射到宿主，保证测的是同一套代码。
const NODE_EXTERNALS = ["tesseract.js", "@napi-rs/canvas", "pdfjs-dist"];

function rel(abs) { return relative(ROOT, abs).split("\\").join("/"); }
function stripNodePrefix(id) { return id.startsWith("node:") ? id.slice(5) : id; }
function isVendor(file) { return file.startsWith(`${VENDOR}/`) || file.startsWith(`${VENDOR}\\`); }
function isHost(file) { return file.startsWith(`${HOST}/`) || file.startsWith(`${HOST}\\`); }
const SEP = process.platform === "win32" ? "\\" : "/";

function hostPlugin(mode) {
  return {
    name: "feishu-host",
    setup(build) {
      // ① Node 内建 → 宿主实现：对飞鼠源码与第三方包（yazl / yauzl / fd-slicer）都生效；host/ 自己不按名字引内建。
      
      build.onResolve({ filter: /.*/ }, (args) => {
        if (isHost(args.importer)) return null;
        // readable-stream 的内部 require('stream') 决不能映射回 host/stream.js —— 那会形成循环依赖
        //（host/stream.js 依赖 readable-stream；循环初始化时 Stream 是 undefined，util.inherits 直接崩）。
        // 浏览器态它的 browser 字段已指向 stream-browser（走 events），Node 测试态直接用真 stream。
        if (args.importer.includes(`${SEP}node_modules${SEP}readable-stream${SEP}`)) return null;
        const builtin = NODE_BUILTINS[stripNodePrefix(args.path)];
        if (builtin) return { path: join(HOST, builtin) };
        // exceljs 的流式 WorkbookWriter / WorkbookReader 依赖 archiver/graceful-fs/tmp/unzipper
        //（graceful-fs 会给 fs 模块属性赋值补丁，宿主 fs 的导出只读必崩；飞鼠不用流式 API，见 pdf-table.js writePdfTableWorkbook）
        if (/\/exceljs\/lib\/exceljs\.nodejs\.js$/.test(args.importer) && /^\.\/stream\/xlsx\/workbook-(writer|reader)$/.test(args.path)) {
          return { path: args.path, namespace: "feishu-unvendored", pluginData: { reason: "exceljs 流式读写（ExcelJS.stream.xlsx）不在移植范围" } };
        }
        return null;
      });
      // ② 飞鼠源码 → 宿主模块
      build.onResolve({ filter: /.*/ }, (args) => {
        if (!isVendor(args.importer)) return null;
        const id = args.path;
        if (PACKAGES[id]) return { path: join(HOST, PACKAGES[id]) };
        if (id === "exceljs") return { path: join(ROOT, "node_modules/exceljs/lib/exceljs.nodejs.js") };
        if (id === "@napi-rs/canvas") return { path: join(HOST, "napi-canvas-compat.js") };
        // v8.7.181：飞鼠 pdf-native-math.js 走带「表格横线剔除」的入口，其余飞鼠模块仍走 host/pdfjs.js。
        if (id === "./pdfjs" && /[/\\]pdf-native-math\.js$/.test(args.importer)) return { path: join(HOST, "pdfjs-math.js") };
        if (VENDOR_RELATIVE[id]) return { path: join(HOST, VENDOR_RELATIVE[id]) };
        if (UNVENDORED[id]) return { path: id, namespace: "feishu-unvendored", pluginData: { reason: UNVENDORED[id] } };
        return null;
      });
      // ③ host/canvas.js 自己的 @napi-rs/canvas：浏览器 → 空桩（不导出 createCanvas → 自动走 DOM 分支）；Node → 真包（external）
      build.onResolve({ filter: /^@napi-rs\/canvas$/ }, (args) => (
        mode === "node" ? { path: args.path, external: true } : { path: join(HOST, "stubs/napi-canvas.stub.js") }
      ));
      // ③b pdf.js 的跨域 worker 兜底里有 `await import("${new URL(...)}")`（同源扩展里走不到该分支），
      //     Turbopack 会对这种动态 import 报 module-not-found；内存里改成显式 throw（磁盘文件不动）。
      build.onLoad({ filter: /pdfjs-dist\/build\/pdf\.mjs$/ }, (args) => {
        if (mode !== "browser") return null;
        const source = readFileSync(args.path, "utf8");
        let patched = source.replace(
          'const wrapper = `await import("${new URL(src, window.location).href}");`',
          'const wrapper = "throw new Error(\'cross-origin pdf.js worker is not supported in this bundle\');"'
        );
        // 主线程假 worker 兜底同样有 await import(this.workerSrc)——扩展里真 Worker 恒可用，该分支走不到，
        // 但 Turbopack 静态分析会报 Module not found: <dynamic>，一并改成显式拒绝。
        patched = patched.replace(
          /const worker = await import\(\s*\/\*webpackIgnore: true\*\/\s*\/\*@vite-ignore\*\/\s*this\.workerSrc\);/,
          "const worker = Promise.reject(new Error('fake pdf.js worker is not supported in this bundle'));"
        );
        if (patched === source) throw new Error("pdf.js worker patch did not apply — check pdfjs-dist version");
        return { contents: patched, loader: "js" };
      });
      // ④ 飞鼠源码加载期：require.resolve( → __feishuRequireResolve(（只在内存里改写）
      build.onLoad({ filter: /\.js$/ }, (args) => {
        if (!isVendor(args.path)) return null;
        const source = readFileSync(args.path, "utf8");
        if (!source.includes("require.resolve(")) return null;
        return { contents: source.replaceAll("require.resolve(", "__feishuRequireResolve("), loader: "js" };
      });
      // ⑤ 未入库模块的占位
      build.onLoad({ filter: /.*/, namespace: "feishu-unvendored" }, (args) => ({
        loader: "js",
        contents: `module.exports = new Proxy({}, { get(_, prop) { if (prop === "__esModule") return true; return () => { throw Object.assign(new Error(${JSON.stringify(`飞鼠模块未随扩展打包：${args.pluginData.reason}`)}), { code: "FEISHU_MODULE_NOT_BUNDLED" }); }; } });`
      }));
    }
  };
}

function options(mode) {
  const node = mode === "node";
  const base = {
    entryPoints: [ENTRY],
    bundle: true,
    // Node 测试包输出 CommonJS：飞鼠源码 require() 的第三方包（yazl / exceljs …）在测试包里保持运行时 require，ESM 产物没有 require。
    format: node ? "cjs" : "esm",
    platform: node ? "node" : "browser",
    target: node ? "node20" : "chrome110",
    minify: !node,
    legalComments: "inline",
    sourcemap: node ? "inline" : false,
    logLevel: "info",
    // __FEISHU_IS_NODE__：按产物模式写死，让 esbuild 把另一侧分支整体 DCE 掉
    // （浏览器包不得残留 legacy pdf.js 的动态 import —— Turbopack 会报 Module not found <dynamic>）。
    define: { "process.env.NODE_ENV": '"production"', "__FEISHU_IS_NODE__": node ? "true" : "false" },
    inject: [join(HOST, node ? "globals-inject.node.js" : "globals-inject.js")],
    alias: { "pdf-lib": "@cantoo/pdf-lib" },
    plugins: [hostPlugin(mode)],
    banner: {
      js: node
        ? "/* 飞鼠 PDF 域 · Node 测试包（差分测试用，不随扩展发布） */"
        : "/* 飞鼠格式转换 PDF 域 · 作者 牢蜂（LaoFeng）· https://github.com/LaoFeng-mouse/flyingmouse-format @ f7d9eab · 非商业许可，见 THIRD_PARTY_NOTICES.md。本文件由 scripts/build-feishu-pdf-bundle.mjs 生成，勿手改。 */"
    }
  };
  if (node) return { ...base, external: NODE_EXTERNALS, outfile: NODE_OUT, write: false };
  // v8.7.179：浏览器包改出 IIFE 挂全局（window.FeishuPdf = API）。
  // 原因：Turbopack 把 3 MB minify 产物包进模块工厂时会在同一作用域注入自己的
  // helper（let t / var r=Object.create…），与 esbuild 产物的顶层短名撞车，页面抛
  // 「Identifier 'r' has already been declared」，模块求值失败 → import() 永久
  // pending → UI 永远停在「加载引擎…」。IIFE 的函数作用域把两层声明隔开，且该
  // 文件改放 public/ 作为静态资产用 <script> 按需加载（fetch 缓存友好、首屏零
  // 负担不变），不再进 Turbopack 的打包管线。
  return {
    ...base,
    format: "iife",
    globalName: "__feishuPdfModule",
    footer: { js: "globalThis.FeishuPdf = __feishuPdfModule.default;" },
    outfile: BROWSER_OUT,
    write: false
  };
}

async function build(mode) {
  const result = await esbuild.build(options(mode));
  const file = result.outputFiles[0];
  const sha256 = createHash("sha256").update(file.contents).digest("hex");
  if (mode === "node") {
    mkdirSync(NODE_OUT_DIR, { recursive: true });
    writeFileSync(NODE_OUT, file.contents);
    console.log(`OK node test bundle -> ${rel(NODE_OUT)} (${(file.contents.length / 1024).toFixed(0)} KB, sha256 ${sha256.slice(0, 12)})`);
  } else {
    writeFileSync(BROWSER_OUT, file.contents);
    // v8.7.179：IIFE 产物同步落 public/feishu-pdf/（「初始」用 <script> 按需加载的静态资产；
    // 扩展与云端快照都从站点根取）。src/lib 里的这份留作 Node 差分测试与产物溯源。
    const publicDir = join(ROOT, "public/feishu-pdf");
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(publicDir, "feishu-pdf.iife.js"), file.contents);
    writeFileSync(join(LIB, "BUNDLE_MANIFEST.json"), `${JSON.stringify({
      generatedBy: "scripts/build-feishu-pdf-bundle.mjs",
      entry: rel(ENTRY),
      output: rel(BROWSER_OUT),
      runtimeAsset: "public/feishu-pdf/feishu-pdf.iife.js",
      bytes: file.contents.length,
      sha256,
      esbuild: esbuild.version
    }, null, 2)}\n`);
    console.log(`OK browser bundle -> ${rel(BROWSER_OUT)} + public/feishu-pdf/ (${(file.contents.length / 1024).toFixed(0)} KB, sha256 ${sha256.slice(0, 12)})`);
  }
  return result;
}

if (WATCH) {
  const mode = NODE_MODE ? "node" : "browser";
  const ctx = await esbuild.context({ ...options(mode), write: true, sourcemap: false });
  await ctx.watch();
  console.log(`watching src/lib/feishu-pdf/** (${mode}) …`);
} else {
  await build(NODE_MODE ? "node" : "browser");
}
