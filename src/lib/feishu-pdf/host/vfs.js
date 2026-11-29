// host/vfs.js — 「初始」宿主适配层：内存虚拟文件系统。
//
// 飞鼠的 PDF 域模块是 Node/CommonJS 代码，所有中间产物都经 fs 落盘
// （上传暂存、pdftoppm 渲染页、OCR 预处理图、docx/xlsx/zip 成品）。浏览器里没有
// 磁盘，这里用一个进程内的 Map 顶替「盘」：路径是 POSIX 字符串，内容是 Uint8Array。
// 本文件只做存储与文件元数据；Node fs 的方法签名在 host/fs.js 里实现。
//
// 设计口径（与 Node fs 对齐的部分）：
//   · 路径一律归一为绝对 POSIX 路径；相对路径按 cwd（"/"）解析。
//   · 每个文件/目录有稳定递增的 ino，dev 恒为 1——飞鼠 pdf-render-workspace 用
//     lstat 的 dev/ino 判断「清理时目录还是不是当初那个」，这里保证语义成立。
//   · 错误对象带 code（ENOENT / EEXIST / EISDIR / ENOTDIR / ENOTEMPTY）。
//   · existsOverrides：给「其实不在盘上、但飞鼠代码用 existsSync 探测」的路径
//     （tesseract 语言包 URL、worker 路径）登记一个「视为存在」。

const SEP = "/";
const cwd = "/";

/** @type {Map<string, {data: Uint8Array, ino: number, mode: number, mtimeMs: number}>} */
const files = new Map();
/** @type {Map<string, {ino: number, mode: number, mtimeMs: number}>} */
const dirs = new Map([[SEP, { ino: 1, mode: 0o40700, mtimeMs: Date.now() }]]);
/** @type {Map<string, {fd: number, path: string, pos: number, flags: string, readable: boolean, writable: boolean, append: boolean}>} */
const openFiles = new Map();
const existsOverrides = new Set();
let nextIno = 2;
let nextFd = 3;

export class FileSystemError extends Error {
  constructor(code, message, path, syscall) {
    super(message);
    this.name = "Error";
    this.code = code;
    this.errno = ERRNO[code] || -1;
    if (path !== undefined) this.path = path;
    if (syscall) this.syscall = syscall;
  }
}

const ERRNO = {
  ENOENT: -2, EIO: -5, EBADF: -9, EEXIST: -17, ENOTDIR: -20, EISDIR: -21, EINVAL: -22, ENOTEMPTY: -39, EACCES: -13, EPERM: -1, ENOSPC: -28, EMFILE: -24,
};

export function error(code, syscall, path) {
  const hint = code === "ENOENT" ? "no such file or directory"
    : code === "EEXIST" ? "file already exists"
    : code === "EISDIR" ? "illegal operation on a directory"
    : code === "ENOTDIR" ? "not a directory"
    : code === "ENOTEMPTY" ? "directory not empty"
    : code === "EBADF" ? "bad file descriptor"
    : code === "EBUSY" ? "resource busy or locked"
    : code;
  // 与 Node 同形：ENOENT: no such file or directory, open '/x'
  return new FileSystemError(code, `${code}: ${hint}, ${syscall || "fs"}${path !== undefined ? ` '${path}'` : ""}`, path, syscall);
}

/** 归一化：解析 `..`/`.`，返回绝对 POSIX 路径。 */
export function normalize(input) {
  let p = String(input ?? "");
  if (p === "") p = cwd;
  p = p.replaceAll("\\", "/");
  if (!p.startsWith("/")) p = cwd + p;
  const parts = [];
  for (const seg of p.split(SEP)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") { if (parts.length) parts.pop(); continue; }
    parts.push(seg);
  }
  return SEP + parts.join(SEP);
}

export function join(...parts) {
  const joined = parts.filter((p) => p !== "" && p !== undefined && p !== null).join(SEP);
  return normalize(joined || SEP);
}

export function dirname(p) {
  const n = normalize(p);
  if (n === SEP) return SEP;
  const i = n.lastIndexOf(SEP);
  return i === 0 ? SEP : n.slice(0, i);
}

export function basename(p, ext) {
  const n = normalize(p);
  const base = n === SEP ? "" : n.slice(n.lastIndexOf(SEP) + 1);
  return ext && base.endsWith(ext) ? base.slice(0, base.length - ext.length) : base;
}

export function extname(p) {
  const base = basename(p);
  const i = base.lastIndexOf(".");
  return i <= 0 ? "" : base.slice(i);
}

export function isAbsolute(p) {
  return String(p ?? "").startsWith("/") || String(p ?? "").startsWith("\\");
}

export function relative(from, to) {
  const a = normalize(from).slice(1).split(SEP).filter(Boolean);
  const b = normalize(to).slice(1).split(SEP).filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const ups = a.length - i;
  const downs = b.slice(i);
  return [...Array(ups).fill(".."), ...downs].join(SEP) || ".";
}

export function resolve(...parts) {
  let result = cwd;
  for (const part of parts) {
    if (isAbsolute(part)) result = normalize(part);
    else result = normalize(result + SEP + String(part ?? ""));
  }
  return result;
}

// ---------- 元数据 ----------
export class Stats {
  constructor(kind, size, ino, mode, mtimeMs) {
    this.kind = kind;
    this.size = size;
    this.ino = ino;
    this.dev = 1;
    this.mode = mode;
    this.nlink = 1;
    this.uid = 0;
    this.gid = 0;
    this.rdev = 0;
    this.blksize = 4096;
    this.blocks = Math.ceil(size / 512);
    this.atimeMs = mtimeMs;
    this.mtimeMs = mtimeMs;
    this.ctimeMs = mtimeMs;
    this.birthtimeMs = mtimeMs;
    this.atime = new Date(mtimeMs);
    this.mtime = new Date(mtimeMs);
    this.ctime = new Date(mtimeMs);
    this.birthtime = new Date(mtimeMs);
  }
  isFile() { return this.kind === "file"; }
  isDirectory() { return this.kind === "dir"; }
  isSymbolicLink() { return false; }
  isBlockDevice() { return false; }
  isCharacterDevice() { return false; }
  isFIFO() { return false; }
  isSocket() { return false; }
}

export function registerExistsOverride(path) {
  existsOverrides.add(normalize(path));
}

export function fileData(path) {
  const entry = files.get(normalize(path));
  return entry ? entry.data : null;
}

export function lstat(path) {
  const p = normalize(path);
  const f = files.get(p);
  if (f) return new Stats("file", f.data.length, f.ino, f.mode, f.mtimeMs);
  const d = dirs.get(p);
  if (d) return new Stats("dir", 0, d.ino, d.mode, d.mtimeMs);
  throw error("ENOENT", "lstat", p);
}

export function stat(path) {
  return lstat(path);
}

export function exists(path) {
  const p = normalize(path);
  return files.has(p) || dirs.has(p) || existsOverrides.has(p);
}

export function isDirectory(path) {
  return dirs.has(normalize(path));
}

export function isFile(path) {
  return files.has(normalize(path));
}

function ensureParent(p) {
  const parent = dirname(p);
  if (!dirs.has(parent)) throw error("ENOENT", "mkdir", p);
  return parent;
}

function touchParents(p) {
  // 父目录 mtime 更新（Node 语义），对飞鼠逻辑无影响，仅保持一致。
  let cur = dirname(p);
  while (cur !== SEP) {
    const d = dirs.get(cur);
    if (d) d.mtimeMs = Date.now();
    cur = dirname(cur);
  }
}

export function mkdir(path, options = {}) {
  const p = normalize(path);
  const recursive = typeof options === "object" && options !== null ? options.recursive === true : false;
  if (files.has(p)) throw error("EEXIST", "mkdir", p);
  if (dirs.has(p)) {
    if (recursive) return undefined;
    throw error("EEXIST", "mkdir", p);
  }
  if (!recursive) ensureParent(p);
  // recursive：逐级创建
  const segments = p.slice(1).split(SEP).filter(Boolean);
  let cur = SEP;
  for (const seg of segments) {
    cur = cur === SEP ? cur + seg : cur + SEP + seg;
    if (files.has(cur)) throw error("ENOTDIR", "mkdir", p);
    if (!dirs.has(cur)) dirs.set(cur, { ino: nextIno++, mode: 0o40700, mtimeMs: Date.now() });
  }
  touchParents(p);
  return recursive ? undefined : undefined;
}

export function mkdtemp(prefix) {
  const base = String(prefix ?? "");
  if (base) mkdir(base.endsWith(SEP) ? base.slice(0, -1) : base, { recursive: true });
  for (;;) {
    const candidate = base + randomSuffix(6);
    if (!files.has(normalize(candidate)) && !dirs.has(normalize(candidate))) {
      mkdir(candidate, { recursive: true });
      return candidate;
    }
  }
}

const ALPHA = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
function randomSuffix(length) {
  let out = "";
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  for (const b of bytes) out += ALPHA[b % ALPHA.length];
  return out;
}

export function readdir(path) {
  const p = normalize(path);
  if (!dirs.has(p)) {
    if (files.has(p)) throw error("ENOTDIR", "scandir", p);
    throw error("ENOENT", "scandir", p);
  }
  const prefix = p === SEP ? SEP : p + SEP;
  const names = new Set();
  for (const key of dirs.keys()) if (key !== SEP && key.startsWith(prefix)) names.add(key.slice(prefix.length).split(SEP)[0]);
  for (const key of files.keys()) if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split(SEP)[0]);
  return [...names];
}

export function readFileBytes(path) {
  const p = normalize(path);
  const f = files.get(p);
  if (!f) {
    if (dirs.has(p)) throw error("EISDIR", "read", p);
    throw error("ENOENT", "open", p);
  }
  return f.data;
}

export function writeFileBytes(path, data, { flag = "w" } = {}) {
  const p = normalize(path);
  const existing = files.get(p);
  if (dirs.has(p)) throw error("EISDIR", "open", p);
  const exclusive = flag.includes("x");
  if (exclusive && existing) throw error("EEXIST", "open", p);
  if (flag.includes("a") && existing) {
    const merged = new Uint8Array(existing.data.length + data.length);
    merged.set(existing.data, 0);
    merged.set(data, existing.data.length);
    existing.data = merged;
    existing.mtimeMs = Date.now();
    return;
  }
  ensureParent(p);
  if (existing) {
    existing.data = data;
    existing.mtimeMs = Date.now();
  } else {
    files.set(p, { data, ino: nextIno++, mode: 0o100600, mtimeMs: Date.now() });
    touchParents(p);
  }
}

export function appendBytes(path, data) {
  writeFileBytes(path, data, { flag: "a" });
}

export function unlink(path) {
  const p = normalize(path);
  if (files.has(p)) { files.delete(p); touchParents(p); return; }
  if (dirs.has(p)) throw error("EISDIR", "unlink", p);
  throw error("ENOENT", "unlink", p);
}

export function rmdir(path) {
  const p = normalize(path);
  if (!dirs.has(p)) {
    if (files.has(p)) throw error("ENOTDIR", "rmdir", p);
    throw error("ENOENT", "rmdir", p);
  }
  if (p === SEP) throw error("EBUSY", "rmdir", p);
  const children = readdir(p);
  if (children.length) throw error("ENOTEMPTY", "rmdir", p);
  dirs.delete(p);
}

export function rm(path, options = {}) {
  const p = normalize(path);
  const force = options.force === true;
  const recursive = options.recursive === true;
  if (files.has(p)) { files.delete(p); touchParents(p); return; }
  if (dirs.has(p)) {
    if (recursive) {
      const prefix = p + SEP;
      for (const key of [...files.keys()]) if (key.startsWith(prefix)) files.delete(key);
      for (const key of [...dirs.keys()]) if (key.startsWith(prefix)) dirs.delete(key);
      dirs.delete(p);
      touchParents(p);
      return;
    }
    try { rmdir(p); } catch (err) {
      if (force && err.code === "ENOTEMPTY") { rm(p, { recursive: true, force: true }); return; }
      throw err;
    }
    return;
  }
  if (!force) throw error("ENOENT", "stat", p);
}

export function rename(from, to) {
  const a = normalize(from);
  const b = normalize(to);
  if (!files.has(a) && !dirs.has(a)) throw error("ENOENT", "rename", a);
  if (a === b) return;
  if (files.has(a)) {
    const entry = files.get(a);
    if (dirs.has(b)) throw error("EISDIR", "rename", b);
    files.delete(a);
    files.set(b, entry);
    return;
  }
  // 目录重命名：整棵子树换前缀
  const prefix = a + SEP;
  for (const key of [...files.keys()]) if (key.startsWith(prefix)) { const e = files.get(key); files.delete(key); files.set(b + key.slice(a.length), e); }
  for (const key of [...dirs.keys()]) if (key.startsWith(prefix)) { const d = dirs.get(key); dirs.delete(key); dirs.set(b + key.slice(a.length), d); }
  dirs.set(b, dirs.get(a));
  dirs.delete(a);
}

export function copyFile(from, to, mode = 0) {
  const a = normalize(from);
  const b = normalize(to);
  const data = files.get(a)?.data;
  if (!data) throw error("ENOENT", "open", a);
  if (mode & COPYFILE_EXCL) {
    if (files.has(b)) throw error("EEXIST", "copyfile", b);
  } else if (dirs.has(b)) throw error("EISDIR", "open", b);
  writeFileBytes(b, data.slice(), { flag: mode & COPYFILE_EXCL ? "wx" : "w" });
}

export const COPYFILE_EXCL = 1;
export const COPYFILE_FICLONE = 2;
export const COPYFILE_FICLONE_FORCE = 4;
export const constants = Object.freeze({ COPYFILE_EXCL, COPYFILE_FICLONE, COPYFILE_FICLONE_FORCE, F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, S_IFMT: 0o170000, S_IFREG: 0o100000, S_IFDIR: 0o040000 });

export function truncate(path, length = 0) {
  const p = normalize(path);
  const f = files.get(p);
  if (!f) throw error("ENOENT", "open", p);
  const next = new Uint8Array(Math.max(0, length | 0));
  next.set(f.data.subarray(0, next.length));
  f.data = next;
  f.mtimeMs = Date.now();
}

// ---------- 文件描述符 ----------
function parseFlags(flags) {
  const str = String(flags ?? "r");
  return {
    readable: str.includes("r") || str.includes("+"),
    writable: str.includes("w") || str.includes("a") || str.includes("+"),
    append: str.includes("a"),
    exclusive: str.includes("x"),
    create: str.includes("w") || str.includes("a"),
    truncate: str.includes("w") && !str.includes("+"),
    raw: str,
  };
}

export function open(path, flags = "r") {
  const p = normalize(path);
  const f = parseFlags(flags);
  if (!files.has(p)) {
    if (f.create) writeFileBytes(p, new Uint8Array(0), { flag: f.exclusive ? "wx" : "w" });
    else throw error("ENOENT", "open", p);
  }
  if (dirs.has(p)) throw error("EISDIR", "open", p);
  if (f.truncate) files.get(p).data = new Uint8Array(0);
  const fd = nextFd++;
  openFiles.set(fd, { fd, path: p, pos: f.append ? files.get(p).data.length : 0, flags: f.raw, readable: f.readable, writable: f.writable, append: f.append });
  return fd;
}

export function fdEntry(fd) {
  const entry = openFiles.get(fd);
  if (!entry) throw error("EBADF", "read");
  return entry;
}

export function readFd(fd, target, offset = 0, length = target.length - offset, position = null) {
  const entry = fdEntry(fd);
  if (!entry.readable) throw error("EBADF", "read");
  const data = files.get(entry.path)?.data;
  if (!data) throw error("ENOENT", "read", entry.path);
  const pos = position === null || position === undefined ? entry.pos : position;
  const start = Math.min(pos, data.length);
  const end = Math.min(start + Math.max(0, length), data.length);
  const bytesRead = Math.max(0, end - start);
  if (bytesRead) target.set(data.subarray(start, end), offset);
  if (position === null || position === undefined) entry.pos = start + bytesRead;
  return { bytesRead, buffer: target };
}

export function writeFd(fd, data, offset = 0, length = data.length - offset, position = null) {
  const entry = fdEntry(fd);
  if (!entry.writable) throw error("EBADF", "write");
  const f = files.get(entry.path);
  if (!f) throw error("ENOENT", "write", entry.path);
  const chunk = data.subarray(offset, offset + length);
  const pos = entry.append ? f.data.length : position === null || position === undefined ? entry.pos : position;
  let out = f.data;
  if (pos + chunk.length > out.length) {
    out = new Uint8Array(pos + chunk.length);
    out.set(f.data.subarray(0, Math.min(pos, f.data.length)));
    if (pos > f.data.length) out.fill(0, f.data.length, pos);
    f.data = out;
  }
  out.set(chunk, pos);
  f.mtimeMs = Date.now();
  const explicit = position !== null && position !== undefined;
  if (!explicit && !entry.append) entry.pos = pos + chunk.length;
  return { bytesWritten: chunk.length, buffer: data };
}

export function closeFd(fd) {
  if (!openFiles.has(fd)) throw error("EBADF", "close");
  openFiles.delete(fd);
}

export function fstatFd(fd) {
  const entry = fdEntry(fd);
  return lstat(entry.path);
}

export function truncateFd(fd, length) {
  const entry = fdEntry(fd);
  truncate(entry.path, length);
}

// ---------- 测试/清理 ----------
export function dump() {
  const out = [];
  for (const [p, f] of files) out.push({ path: p, bytes: f.data.length });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function reset() {
  files.clear();
  dirs.clear();
  dirs.set(SEP, { ino: 1, mode: 0o40700, mtimeMs: Date.now() });
  openFiles.clear();
  nextIno = 2;
  nextFd = 3;
}

export function resetKeepingOverrides() {
  const keep = new Set(existsOverrides);
  reset();
  existsOverrides.clear();
  for (const k of keep) existsOverrides.add(k);
}
