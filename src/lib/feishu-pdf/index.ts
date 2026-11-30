/* ============================================================
 * 飞鼠 PDF 域 · 「初始」侧类型化入口（v8.7.178）
 *
 * 实现 = 飞鼠格式转换（flyingmouse-format @ f7d9eab，作者 牢蜂 LaoFeng）
 * 的 PDF 域源码（vendor/，逐字节未改）+ 宿主适配层（host/，浏览器里
 * 顶替 Node 能力：VFS / 虚拟 qpdf·pdftoppm / sharp→Canvas / pdf.js /
 * tesseract.js）。这份文件只做三件事：懒加载 3.5 MB 的 bundle（首屏
 * 零负担）、注入资源前缀、把飞鼠的错误/进度/警告翻译成类型。
 *
 * 转换语义与飞鼠桌面端一致：
 *   · PDF→docx/xlsx/txt/html/md 走飞鼠原版链路（无文字层自动 OCR；
 *     版式引擎在浏览器里不可用，docx 走飞鼠自带的「重建可编辑文字」
 *     回退，warnings 会如实说明）；
 *   · PDF→png/jpg/webp 300 DPI（单页直接出图，多页 zip、包内带源名）；
 *   · PDF 拆分（逐页 / 每 N 页，qpdf 口径命名）、加密（AES-256）、解密；
 *   · 图片→PDF、多 PDF 合并。
 * ============================================================ */

export interface FeishuProgressEvent {
  stage: "uploading" | "preparing" | "queued" | "recognizing" | "converting" | "merging" | "validating";
  completed?: number | null;
  total?: number | null;
  unit?: "bytes" | "pages" | "files" | "seconds" | "chapters" | null;
}

export interface FeishuWarning {
  code?: string;
  messages?: { zhCN: string; enUS: string };
}

export interface FeishuInputFile {
  name: string;
  bytes: Uint8Array | ArrayBuffer;
}

export interface FeishuOutputFile {
  name: string;
  bytes: Uint8Array;
}

export interface FeishuConvertResult {
  files: FeishuOutputFile[];
  warnings: FeishuWarning[];
}

export interface FeishuConvertRequest {
  name: string;
  bytes: Uint8Array | ArrayBuffer;
  target: string;
  pdfAction?: "" | "encrypt" | "decrypt" | "split";
  password?: string;
  splitMode?: "page" | "group";
  groupSize?: string | number;
  onProgress?: (event: FeishuProgressEvent) => void;
  signal?: AbortSignal;
}

export interface FeishuMergeRequest {
  files: FeishuInputFile[];
  onProgress?: (event: FeishuProgressEvent) => void;
  signal?: AbortSignal;
}

export interface FeishuImagesRequest {
  files: FeishuInputFile[];
  separate?: boolean;
  onProgress?: (event: FeishuProgressEvent) => void;
  signal?: AbortSignal;
}

export interface FeishuOcrLogEvent {
  status?: string;
  progress?: number;
}

export interface FeishuPdfApi {
  configure(options?: { basePath?: string; tessdataUrl?: string }): void;
  pdfTargets(): string[];
  imageTargets(): string[];
  limits(): { maxUploadBytes: number; maxBatchBytes: number; maxUploadFiles: number };
  convertPdfFile(request: FeishuConvertRequest): Promise<FeishuConvertResult>;
  mergePdfFiles(request: FeishuMergeRequest): Promise<FeishuConvertResult>;
  imagesToPdf(request: FeishuImagesRequest): Promise<FeishuConvertResult>;
  setOcrLogger(logger: ((event: FeishuOcrLogEvent) => void) | null): void;
}

/** 飞鼠错误：code + messages.zhCN（UI 直接展示中文文案）。 */
export interface FeishuError extends Error {
  code?: string;
  messages?: { zhCN: string; enUS: string };
}

let loader: Promise<FeishuPdfApi> | null = null;

/**
 * 懒加载飞鼠 PDF bundle。首次调用注入 <script>（约 3 MB 静态资产，浏览器磁盘缓存，
 * 首屏零负担不变），完成后 API 挂在 globalThis.FeishuPdf 上，之后复用。
 *
 * v8.7.179 修复「卡在加载引擎」：此前走 `import("./feishu-pdf.bundle.js")`，让
 * Turbopack 把 3 MB minify 产物包进模块工厂——Turbopack 在同一作用域注入的 helper
 * 与 esbuild 产物的顶层短名撞车，页面抛「Identifier 'r' has already been declared」，
 * 模块求值失败、import() 永久 pending，UI 停在「加载引擎…」且无报错提示。改为
 * IIFE 静态资产 + <script> 加载后，产物不进打包管线，冲突无从谈起；加载失败会
 * 真正 reject（清掉 loader，用户重试不再是死路）。
 */
export function loadFeishuPdf(): Promise<FeishuPdfApi> {
  if (typeof globalThis !== "undefined" && (globalThis as unknown as { FeishuPdf?: FeishuPdfApi }).FeishuPdf) {
    const ready = Promise.resolve((globalThis as unknown as { FeishuPdf: FeishuPdfApi }).FeishuPdf);
    loader = loader || ready;
    return ready;
  }
  if (!loader) {
    const basePath = (process.env.NEXT_PUBLIC_BASE_PATH as string) || "";
    loader = new Promise<FeishuPdfApi>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `${basePath}/feishu-pdf/feishu-pdf.iife.js`;
      script.async = true;
      const cleanup = () => { script.onerror = null; script.onload = null; script.remove(); };
      script.onerror = () => {
        cleanup();
        loader = null; // 失败不缓存：换网络/重试还有救
        reject(new Error("转换引擎下载失败，请检查网络后重试。"));
      };
      script.onload = () => {
        const api = (globalThis as unknown as { FeishuPdf?: FeishuPdfApi }).FeishuPdf;
        cleanup();
        if (!api) {
          loader = null;
          reject(new Error("转换引擎初始化失败，请重试。"));
          return;
        }
        api.configure({ basePath });
        resolve(api);
      };
      document.head.appendChild(script);
    });
  }
  return loader;
}

/** 取飞鼠的中文报错文案；非飞鼠错误原样返回 message。 */
export function feishuErrorText(error: unknown): string {
  const e = error as FeishuError;
  return String(e?.messages?.zhCN || e?.message || error || "转换失败。");
}

/** 警告去重 + 取中文文案。 */
export function feishuWarningTexts(warnings: FeishuWarning[] | undefined): string[] {
  const seen = new Set<string>();
  for (const w of warnings || []) {
    const text = String(w?.messages?.zhCN || w?.code || "").trim();
    if (text) seen.add(text);
  }
  return [...seen];
}
