"use client";

/* ============================================================
 * 「初始」PDF 工具箱（v8.7.178 重写：整体换用飞鼠格式转换引擎）
 *
 * 引擎 = 飞鼠格式转换（flyingmouse-format @ f7d9eab，作者 牢蜂 LaoFeng，
 * 非商业许可）PDF 域源码原样移植 + 宿主适配层（见 src/lib/feishu-pdf/），
 * 12 个功能全程本地处理（File API + WASM，文件永不离开设备）：
 *   转换组：PDF 转 Word / Excel / 提取文本 / 网页 / Markdown / PNG / JPG / WebP
 *   处理组：图片转 PDF / PDF 合并 / PDF 拆分（逐页 / 每 N 页）/ 加密 / 解密
 *
 * 与 v8.7.177 及之前的差别（诚实口径，UI 同步注明）：
 *   · Word/Excel/PPT → PDF 需要桌面端 LibreOffice，浏览器扩展无法运行，
 *     按用户口径「旧代码全部删掉」后不再提供；
 *   · PDF → Word/Excel/TXT/MD 扫描件自动 OCR（tesseract.js，语言包首次
 *     约 4.7 MB，从 CDN 下载后 IndexedDB 缓存、之后离线可用）；
 *   · 拆分/加密/解密/合并/页图命名与飞鼠桌面端逐字节同口径。
 * ============================================================ */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, useReducedMotion } from "framer-motion";
import { PresenceClass } from "./PresenceClass";
import { SPRING_CARD } from "./CommandPalette";
import {
  Check,
  Combine,
  Download,
  FileImage,
  FileSpreadsheet,
  FileType,
  Files,
  FolderOutput,
  Globe,
  Hash,
  Image,
  ImagePlus,
  Lock,
  LockOpen,
  Loader2,
  ScanText,
  Scissors,
  X,
} from "lucide-react";
import {
  feishuErrorText,
  feishuWarningTexts,
  loadFeishuPdf,
  type FeishuOutputFile,
  type FeishuProgressEvent,
} from "@/lib/feishu-pdf";

/* ---------------- 工具清单（两组宫格） ---------------- */

type ToolId =
  | "docx"
  | "xlsx"
  | "txt"
  | "html"
  | "md"
  | "png"
  | "jpg"
  | "webp"
  | "img2pdf"
  | "merge"
  | "split"
  | "encrypt"
  | "decrypt";

interface ToolMeta {
  id: ToolId;
  name: string;
  desc: string;
  icon: React.ReactNode;
  group: "convert" | "process";
  accept: string;
  /** 源文件类型：pdf / image；merge 需 ≥2 个 */
  src: "pdf" | "image";
  multiple?: boolean;
  password?: boolean;
  passwordConfirm?: boolean;
}

const PDF_ACCEPT = ".pdf,application/pdf";
const IMAGE_ACCEPT = "image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.avif";

const TOOLS: ToolMeta[] = [
  { id: "docx", name: "转 Word", desc: "还原标题、段落与表格为可编辑 .docx；扫描件自动 OCR。", icon: <FileType className="h-4 w-4" strokeWidth={1.5} />, group: "convert", accept: PDF_ACCEPT, src: "pdf" },
  { id: "xlsx", name: "转 Excel", desc: "按网格还原表格（含跨页续接）；未检测到表格会明确拒绝。", icon: <FileSpreadsheet className="h-4 w-4" strokeWidth={1.5} />, group: "convert", accept: PDF_ACCEPT, src: "pdf" },
  { id: "txt", name: "提取文本", desc: "按页提取纯文本；无文字层自动 OCR。", icon: <ScanText className="h-4 w-4" strokeWidth={1.5} />, group: "convert", accept: PDF_ACCEPT, src: "pdf" },
  { id: "html", name: "转网页", desc: "带标题层级与简单表格的 .html。", icon: <Globe className="h-4 w-4" strokeWidth={1.5} />, group: "convert", accept: PDF_ACCEPT, src: "pdf" },
  { id: "md", name: "转 Markdown", desc: "标题/段落/简单表格 → .md；版式会重排，需对照复核。", icon: <Hash className="h-4 w-4" strokeWidth={1.5} />, group: "convert", accept: PDF_ACCEPT, src: "pdf" },
  { id: "png", name: "转 PNG", desc: "300 DPI 逐页渲染；单页直接出图，多页打包 zip。", icon: <Image className="h-4 w-4" strokeWidth={1.5} />, group: "convert", accept: PDF_ACCEPT, src: "pdf" },
  { id: "jpg", name: "转 JPG", desc: "300 DPI 逐页渲染为 .jpg。", icon: <FileImage className="h-4 w-4" strokeWidth={1.5} />, group: "convert", accept: PDF_ACCEPT, src: "pdf" },
  { id: "webp", name: "转 WebP", desc: "300 DPI 渲染后压缩为 .webp。", icon: <FolderOutput className="h-4 w-4" strokeWidth={1.5} />, group: "convert", accept: PDF_ACCEPT, src: "pdf" },
  { id: "img2pdf", name: "图片转 PDF", desc: "PNG/JPG/WebP 等合成一个 PDF，支持排序。", icon: <ImagePlus className="h-4 w-4" strokeWidth={1.5} />, group: "process", accept: IMAGE_ACCEPT, src: "image", multiple: true },
  { id: "merge", name: "PDF 合并", desc: "多个 PDF 按顺序合成一个。", icon: <Combine className="h-4 w-4" strokeWidth={1.5} />, group: "process", accept: PDF_ACCEPT, src: "pdf", multiple: true },
  { id: "split", name: "PDF 拆分", desc: "逐页拆分，或每 N 页一组；命名与飞鼠一致。", icon: <Scissors className="h-4 w-4" strokeWidth={1.5} />, group: "process", accept: PDF_ACCEPT, src: "pdf" },
  { id: "encrypt", name: "PDF 加密", desc: "AES-256 加密，打开与权限密码相同。", icon: <Lock className="h-4 w-4" strokeWidth={1.5} />, group: "process", accept: PDF_ACCEPT, src: "pdf", password: true, passwordConfirm: true },
  { id: "decrypt", name: "PDF 解密", desc: "已知密码的加密 PDF 移除密码。", icon: <LockOpen className="h-4 w-4" strokeWidth={1.5} />, group: "process", accept: PDF_ACCEPT, src: "pdf", password: true },
];

const GROUPS = ["convert", "process"] as const;
const GROUP_TITLE: Record<(typeof GROUPS)[number], string> = {
  convert: "PDF 转换",
  process: "PDF 处理",
};

const STAGE_ZH: Record<FeishuProgressEvent["stage"], string> = {
  uploading: "读取文件",
  preparing: "准备",
  queued: "排队",
  recognizing: "OCR 识别",
  converting: "转换中",
  merging: "合并中",
  validating: "校验",
};

function baseName(name: string) {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(0, i) : name;
}

function extOk(meta: ToolMeta, f: File) {
  const lower = f.name.toLowerCase();
  if (meta.src === "pdf") return lower.endsWith(".pdf") || f.type === "application/pdf";
  return (
    f.type.startsWith("image/") ||
    [".png", ".jpg", ".jpeg", ".jfif", ".jpe", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif", ".heic", ".heif", ".ico"].some((ext) => lower.endsWith(ext))
  );
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export default function PdfTools({ open, onClose }: { open: boolean; onClose: () => void }) {
  const reduceMotion = useReducedMotion();
  const inputRef = useRef<HTMLInputElement>(null);
  const [host] = useState(() => (typeof document === "undefined" ? null : document.createElement("div")));
  const [tool, setTool] = useState<ToolId>("docx");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [doneMsg, setDoneMsg] = useState("");
  const [err, setErr] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [results, setResults] = useState<FeishuOutputFile[]>([]);
  const [progress, setProgress] = useState<FeishuProgressEvent | null>(null);
  const [splitMode, setSplitMode] = useState<"page" | "group">("page");
  const [splitEvery, setSplitEvery] = useState(1);
  const [pwd1, setPwd1] = useState("");
  const [pwd2, setPwd2] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const meta = TOOLS.find((t) => t.id === tool)!;
  const accent = "var(--ui-accent, #8b5cf6)";

  useEffect(() => {
    if (!host) return;
    document.body.appendChild(host);
    return () => {
      host.remove();
    };
  }, [host]);

  useEffect(() => {
    if (open) {
      setTool("docx");
      setFiles([]);
      setBusy(false);
      setStatus("");
      setDoneMsg("");
      setErr("");
      setWarnings([]);
      setResults([]);
      setProgress(null);
      setPwd1("");
      setPwd2("");
      setSplitMode("page");
      setSplitEvery(1);
    }
  }, [open]);

  /* OCR 语言包下载进度（tesseract.js logger：loading language traineddata） */
  useEffect(() => {
    if (!open) return;
    let api: Awaited<ReturnType<typeof loadFeishuPdf>> | null = null;
    loadFeishuPdf().then((mod) => {
      api = mod;
      api.setOcrLogger((event) => {
        if (event.status && /language|traineddata|tesseract/i.test(event.status)) {
          const percent = Number.isFinite(event.progress) ? ` ${Math.round((event.progress || 0) * 100)}%` : "";
          setStatus(`${event.status}${percent}`);
        }
      });
    });
    return () => {
      api?.setOcrLogger(null);
    };
  }, [open]);

  /* Esc 捕获拦截：开着时 Esc 只关本面板，不穿透全局链 */
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  function pickFiles() {
    const input = inputRef.current;
    if (!input) return;
    input.value = "";
    input.accept = meta.accept;
    input.multiple = Boolean(meta.multiple);
    input.click();
  }

  function onPicked(e: React.ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files || []);
    if (!list.length) return;
    const ok = list.filter((f) => extOk(meta, f));
    const bad = list.length - ok.length;
    if (bad > 0) setErr(bad === list.length ? `所选文件类型不匹配（需要${meta.src === "pdf" ? "PDF" : "图片"}文件）。` : `${bad} 个文件类型不匹配已忽略。`);
    else setErr("");
    if (ok.length) {
      setFiles((prev) => {
        if (meta.multiple) {
          const seen = new Set(prev.map((f) => f.name + ":" + f.size));
          return [...prev, ...ok.filter((f) => !seen.has(f.name + ":" + f.size))];
        }
        return ok.slice(0, 1);
      });
    }
  }

  function moveFile(i: number, delta: number) {
    setFiles((prev) => {
      const next = [...prev];
      const j = i + delta;
      if (j < 0 || j >= next.length) return prev;
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  async function run() {
    if (busy || !files.length) return;
    setErr("");
    setDoneMsg("");
    setWarnings([]);
    setResults([]);
    setBusy(true);
    setProgress(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      setStatus("加载引擎…");
      const api = await loadFeishuPdf();
      const onProgress = (event: FeishuProgressEvent) => {
        setProgress(event);
        const stage = STAGE_ZH[event.stage] || event.stage;
        const count = event.completed != null && event.total != null ? ` ${event.completed}/${event.total}` : "";
        setStatus(`${stage}${count}…`);
      };
      let out;
      if (tool === "img2pdf") {
        out = await api.imagesToPdf({
          files: await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))),
          onProgress,
          signal: controller.signal,
        });
      } else if (tool === "merge") {
        out = await api.mergePdfFiles({
          files: await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))),
          onProgress,
          signal: controller.signal,
        });
      } else {
        const f = files[0];
        const bytes = new Uint8Array(await f.arrayBuffer());
        out = await api.convertPdfFile({
          name: baseName(f.name) ? f.name : "file.pdf",
          bytes,
          target: tool === "split" || tool === "encrypt" || tool === "decrypt" ? "pdf" : tool,
          pdfAction: tool === "split" ? "split" : tool === "encrypt" ? "encrypt" : tool === "decrypt" ? "decrypt" : "",
          password: pwd1,
          splitMode,
          groupSize: splitEvery,
          onProgress,
          signal: controller.signal,
        });
      }
      setResults(out.files);
      setWarnings(feishuWarningTexts(out.warnings));
      setDoneMsg(`已生成 ${out.files.length} 个文件，点击下方下载。`);
      setStatus("");
    } catch (error) {
      const text = feishuErrorText(error);
      if (/取消|CANCELED/i.test(text)) setDoneMsg("已取消。");
      else setErr(text);
      setStatus("");
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  function downloadAll() {
    for (const file of results) downloadBlob(new Blob([file.bytes.slice().buffer as ArrayBuffer]), file.name);
  }

  if (!host) return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <PresenceClass
          key="pdf-tools-overlay"
          exitClass="veil-out"
          duration={0.3}
          className="veil-in cl-screen-veil fixed inset-0 z-[60] flex items-center justify-center bg-white/10 px-4 backdrop-blur-md backdrop-saturate-150 dark:bg-black/10"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          role="dialog"
          aria-modal="true"
          aria-label="PDF 工具箱"
        >
          {/* v8.7.53 弹窗动画统一律：开 = SPRING_CARD 弹簧 + .card-in 显影；
              关 = .palette-out。正文区挂 .content-focus 级联散场 */}
          <PresenceClass
            initial={reduceMotion ? false : { y: -20, scale: 0.88 }}
            animate={{ y: 0, scale: 1 }}
            transition={SPRING_CARD}
            exitClass="palette-out"
            duration={0.26}
            style={{ transformOrigin: "top center", willChange: "transform" }}
            className="card-in glass-card slim-scroll flex max-h-[86dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl shadow-2xl"
          >
            {/* 顶栏 */}
            <div className="content-focus flex items-center gap-2 border-b border-zinc-900/5 px-5 py-3 dark:border-white/5">
              <FileType className="h-4 w-4 text-zinc-500 dark:text-zinc-400" strokeWidth={1.5} />
              <p className="text-sm font-light tracking-wide text-zinc-800 dark:text-zinc-100">PDF 工具箱</p>
              <p className="hidden text-[10px] font-extralight tracking-wider text-zinc-400 dark:text-zinc-500 sm:inline">全程本地处理 · 文件不上传</p>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭 PDF 工具箱"
                className="ml-auto rounded-full p-1.5 text-zinc-400 opacity-70 transition-all duration-200 hover:bg-zinc-900/5 hover:opacity-100 dark:text-zinc-500 dark:hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            </div>

            {/* 宫格选择区 */}
            <div className="content-focus slim-scroll overflow-y-auto px-5 pb-1 pt-4">
              {GROUPS.map((g) => (
                <div key={g} className="mb-3">
                  <p className="mb-2 text-[10px] font-extralight tracking-widest text-zinc-400 dark:text-zinc-500">{GROUP_TITLE[g]}</p>
                  <div className="grid grid-cols-4 gap-2 max-sm:grid-cols-3">
                    {TOOLS.filter((t) => t.group === g).map((t) => {
                      const on = t.id === tool;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setTool(t.id)}
                          aria-pressed={on}
                          className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 transition-all duration-200 ${
                            on ? "shadow-sm" : "border-zinc-900/[0.08] hover:border-zinc-900/20 hover:bg-zinc-900/[0.03] dark:border-white/[0.08] dark:hover:border-white/20 dark:hover:bg-white/[0.04]"
                          }`}
                          style={on ? { borderColor: accent, background: `color-mix(in srgb, ${accent} 9%, transparent)` } : undefined}
                        >
                          <span
                            className="flex h-8 w-8 items-center justify-center rounded-lg"
                            style={on ? { background: `color-mix(in srgb, ${accent} 14%, transparent)`, color: accent } : { background: "color-mix(in srgb, currentColor 6%, transparent)" }}
                          >
                            {t.icon}
                          </span>
                          <span className={`text-[11px] font-light leading-none ${on ? "text-zinc-900 dark:text-zinc-50" : "text-zinc-600 dark:text-zinc-300"}`}>{t.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {/* 操作区 */}
            <div className="content-focus slim-scroll overflow-y-auto border-t border-zinc-900/5 px-5 py-4 dark:border-white/5">
              <p className="mb-3 text-[11px] font-extralight leading-relaxed text-zinc-500 dark:text-zinc-400">{meta.desc}</p>

              {tool === "split" && (
                <div className="mb-3 flex flex-wrap items-center gap-3 text-[11px] font-light text-zinc-600 dark:text-zinc-300">
                  <span>拆分方式</span>
                  {(["page", "group"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSplitMode(m)}
                      aria-pressed={splitMode === m}
                      className="rounded-lg border px-2.5 py-1 transition-all duration-200"
                      style={splitMode === m ? { borderColor: accent, background: `color-mix(in srgb, ${accent} 9%, transparent)` } : { borderColor: "rgb(0 0 0 / 0.08)" }}
                    >
                      {m === "page" ? "逐页拆分" : "每 N 页一组"}
                    </button>
                  ))}
                  {splitMode === "group" && (
                    <label className="flex items-center gap-1.5">
                      N =
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={splitEvery}
                        onChange={(e) => setSplitEvery(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                        className="w-14 rounded-lg border border-zinc-900/10 bg-transparent px-2 py-1 text-[11px] font-light outline-none focus:border-zinc-400 dark:border-white/15"
                      />
                      页
                    </label>
                  )}
                </div>
              )}

              {meta.password && (
                <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px] font-light text-zinc-600 dark:text-zinc-300">
                  <input
                    type="password"
                    value={pwd1}
                    onChange={(e) => setPwd1(e.target.value)}
                    placeholder={tool === "decrypt" ? "密码（无密码可不填）" : "设置密码"}
                    autoComplete="off"
                    className="w-44 rounded-lg border border-zinc-900/10 bg-transparent px-2.5 py-1.5 text-[11px] font-light outline-none focus:border-zinc-400 dark:border-white/15"
                  />
                  {meta.passwordConfirm && (
                    <input
                      type="password"
                      value={pwd2}
                      onChange={(e) => setPwd2(e.target.value)}
                      placeholder="确认密码"
                      autoComplete="off"
                      className="w-44 rounded-lg border border-zinc-900/10 bg-transparent px-2.5 py-1.5 text-[11px] font-light outline-none focus:border-zinc-400 dark:border-white/15"
                    />
                  )}
                </div>
              )}

              {/* 文件区（拖入交给 input 的 change；这里提供点击选择） */}
              <input ref={inputRef} type="file" className="hidden" onChange={onPicked} multiple={Boolean(meta.multiple)} />
              <div
                role="button"
                tabIndex={0}
                onClick={pickFiles}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") pickFiles();
                }}
                className="mb-3 cursor-pointer rounded-xl border border-dashed border-zinc-900/15 px-4 py-5 text-center text-[11px] font-light text-zinc-500 transition-colors duration-200 hover:border-zinc-900/30 hover:text-zinc-700 dark:border-white/15 dark:hover:border-white/30 dark:hover:text-zinc-300"
              >
                {meta.multiple ? "点击选择文件（可多选）" : "点击选择文件"}
                <span className="mt-1 block text-[10px] font-extralight text-zinc-400 dark:text-zinc-500">
                  {meta.src === "pdf" ? "支持 .pdf" : "支持 PNG / JPG / WebP / GIF / BMP / TIFF 等"}
                </span>
              </div>
              {files.length > 0 && (
                <ul className="mb-3 space-y-1">
                  {files.map((f, i) => (
                    <li key={f.name + ":" + f.size} className="flex items-center gap-2 rounded-lg border border-zinc-900/[0.06] px-2.5 py-1.5 text-[11px] font-light text-zinc-600 dark:border-white/[0.07] dark:text-zinc-300">
                      <span className="truncate">{f.name}</span>
                      <span className="shrink-0 text-[10px] font-extralight text-zinc-400">{(f.size / 1024).toFixed(0)} KB</span>
                      {meta.multiple && (
                        <span className="ml-auto flex shrink-0 gap-1">
                          <button type="button" aria-label="上移" disabled={i === 0} onClick={() => moveFile(i, -1)} className="rounded px-1 text-[11px] text-zinc-400 transition-colors hover:text-zinc-700 disabled:opacity-30 dark:hover:text-zinc-200">
                            ↑
                          </button>
                          <button type="button" aria-label="下移" disabled={i === files.length - 1} onClick={() => moveFile(i, 1)} className="rounded px-1 text-[11px] text-zinc-400 transition-colors hover:text-zinc-700 disabled:opacity-30 dark:hover:text-zinc-200">
                            ↓
                          </button>
                        </span>
                      )}
                      <button type="button" aria-label="移除" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))} className="shrink-0 rounded-full p-0.5 text-zinc-400 transition-colors hover:bg-zinc-900/5 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-zinc-200">
                        <X className="h-3 w-3" strokeWidth={1.5} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <button
                type="button"
                disabled={busy || files.length === 0}
                onClick={run}
                className="mb-2 flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-light tracking-wide text-white transition-opacity duration-200 disabled:opacity-40"
                style={{ background: accent }}
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} /> : <Check className="h-3.5 w-3.5" strokeWidth={1.5} />}
                {busy
                  ? status || "处理中…"
                  : tool === "encrypt"
                    ? "加密并下载"
                    : tool === "decrypt"
                      ? "解密并下载"
                      : tool === "split"
                        ? "开始拆分"
                        : tool === "merge"
                          ? "开始合并"
                          : tool === "img2pdf"
                            ? "合成 PDF"
                            : "开始转换"}
              </button>

              {busy && (
                <div className="mb-2 flex items-center justify-between text-[10px] font-extralight text-zinc-400 dark:text-zinc-500">
                  <span>{progress ? `${STAGE_ZH[progress.stage] || progress.stage}${progress.completed != null && progress.total != null ? ` ${progress.completed}/${progress.total}` : ""}` : "处理中"}</span>
                  <button type="button" onClick={() => abortRef.current?.abort()} className="underline underline-offset-2 transition-colors hover:text-zinc-600 dark:hover:text-zinc-300">
                    取消
                  </button>
                </div>
              )}

              {doneMsg && (
                <p className="mb-2 flex items-center gap-1.5 text-[11px] font-light" style={{ color: accent }}>
                  <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {doneMsg}
                </p>
              )}
              {err && <p className="mb-2 text-[11px] font-light text-red-500 dark:text-red-400">{err}</p>}

              {warnings.length > 0 && (
                <ul className="mb-2 space-y-0.5">
                  {warnings.map((w) => (
                    <li key={w} className="text-[10px] font-extralight leading-relaxed text-amber-600 dark:text-amber-400">
                      ⚠ {w}
                    </li>
                  ))}
                </ul>
              )}

              {results.length > 0 && (
                <div className="mb-2 space-y-1">
                  {results.map((file) => (
                    <button
                      key={file.name}
                      type="button"
                      onClick={() => downloadBlob(new Blob([file.bytes.slice().buffer as ArrayBuffer]), file.name)}
                      className="flex w-full items-center gap-2 rounded-lg border border-zinc-900/[0.06] px-2.5 py-1.5 text-left text-[11px] font-light text-zinc-600 transition-colors duration-200 hover:bg-zinc-900/[0.03] dark:border-white/[0.07] dark:text-zinc-300 dark:hover:bg-white/[0.05]"
                    >
                      <Download className="h-3 w-3 shrink-0" strokeWidth={1.5} />
                      <span className="truncate">{file.name}</span>
                      <span className="ml-auto shrink-0 text-[10px] font-extralight text-zinc-400">{(file.bytes.byteLength / 1024).toFixed(0)} KB</span>
                    </button>
                  ))}
                  {results.length > 1 && (
                    <button type="button" onClick={downloadAll} className="text-[10px] font-extralight underline underline-offset-2" style={{ color: accent }}>
                      全部下载
                    </button>
                  )}
                </div>
              )}

              <p className="text-[10px] font-extralight leading-relaxed text-zinc-400 dark:text-zinc-500">
                转换引擎：飞鼠格式转换（作者 牢蜂 LaoFeng，非商业许可署名）。扫描件自动 OCR：语言包首次约 4.7 MB，下载后离线缓存。
                {(tool === "docx" || tool === "txt" || tool === "md") && " 浏览器端无桌面版式引擎，Word 输出为飞鼠「重建可编辑文字」口径，复杂版式需对照复核。"}
              </p>
            </div>
          </PresenceClass>
        </PresenceClass>
      )}
    </AnimatePresence>,
    host
  );
}
