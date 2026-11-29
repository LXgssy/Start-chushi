// host/fs.js — Node `fs` 模块在浏览器 VFS 上的实现（同步 / 回调 / 流 / promises 四套 API）。
// 飞鼠源码逐字节原样调用这些方法；这里只负责把调用落到 host/vfs.js 的内存文件上。
import { Buffer } from "buffer";
import { Readable, Writable, finished } from "./stream.js";
import {
  COPYFILE_EXCL, appendBytes, basename, closeFd, copyFile as vfsCopyFile, error, exists as vfsExists, fdEntry, fileData,
  fstatFd, isAbsolute, lstat as vfsLstat, mkdir as vfsMkdir, mkdtemp as vfsMkdtemp, normalize, open as vfsOpen,
  readdir as vfsReaddir, readFileBytes, readFd, rename as vfsRename, rm as vfsRm, rmdir as vfsRmdir,
  truncate as vfsTruncate, unlink as vfsUnlink, writeFileBytes, writeFd, Stats,
} from "./vfs.js";
import { decodeText, encodeText, toArrayBufferView, toBuffer } from "./bytes.js";

const nextTick = typeof process !== "undefined" && process.nextTick ? process.nextTick.bind(process)
  : (fn, ...args) => Promise.resolve().then(() => fn(...args));

function callbackWrap(fn) {
  return function (...args) {
    const callback = typeof args[args.length - 1] === "function" ? args.pop() : null;
    let result;
    try {
      result = fn(...args);
    } catch (err) {
      if (callback) { nextTick(() => callback(err)); return undefined; }
      throw err;
    }
    if (callback) { nextTick(() => callback(null, result)); return undefined; }
    return result;
  };
}

function resolveData(data, encoding) {
  if (typeof data === "string") return encodeText(data, encoding);
  return toArrayBufferView(data);
}

function readOptions(options) {
  if (options === undefined || options === null) return { encoding: null, flag: undefined };
  if (typeof options === "string") return { encoding: options, flag: undefined };
  return { encoding: options.encoding || null, flag: options.flag };
}

// ---------- 同步 API ----------
export function existsSync(path) { return vfsExists(path); }
export function readFileSync(path, options) {
  const data = readFileBytes(path);
  const { encoding } = readOptions(options);
  return encoding ? decodeText(data, encoding) : Buffer.from(data.slice());
}
export function writeFileSync(path, data, options) {
  const { encoding, flag } = readOptions(options);
  writeFileBytes(path, resolveData(data, encoding || "utf8"), { flag: flag || "w" });
}
export function appendFileSync(path, data, options) {
  const { encoding } = readOptions(options);
  appendBytes(path, resolveData(data, encoding || "utf8"));
}
export function mkdirSync(path, options) { return vfsMkdir(path, options); }
export function mkdtempSync(prefix) { return vfsMkdtemp(prefix); }
export function readdirSync(path) { return vfsReaddir(path); }
export function statSync(path) { return vfsLstat(path); }
export function lstatSync(path) { return vfsLstat(path); }
export function fstatSync(fd) { return fstatFd(fd); }
export function unlinkSync(path) { return vfsUnlink(path); }
export function rmdirSync(path) { return vfsRmdir(path); }
export function rmSync(path, options) { return vfsRm(path, options); }
export function renameSync(from, to) { return vfsRename(from, to); }
export function copyFileSync(from, to, mode) { return vfsCopyFile(from, to, typeof mode === "number" ? mode : 0); }
export function truncateSync(path, length) { return vfsTruncate(path, length); }
export function openSync(path, flags) { return vfsOpen(path, flags); }
export function readSync(fd, buffer, offset, length, position) {
  return readFd(fd, buffer, offset, length, position).bytesRead;
}
export function writeSync(fd, buffer, offset, length, position) {
  const data = toArrayBufferView(buffer);
  return writeFd(fd, data, offset, length, position).bytesWritten;
}
export function closeSync(fd) { return closeFd(fd); }
export function ftruncateSync(fd, length) { return vfsTruncate(fdEntry(fd).path, length); }
export function accessSync(path) {
  if (!vfsExists(path)) throw error("ENOENT", "access", normalize(path));
}
export function realpathSync(path) { return normalize(path); }
export function statfsSync() { return { type: 0, bsize: 4096, blocks: 0, bfree: 0, bavail: 0, files: 0, ffree: 0 }; }

export const constants = Object.freeze({
  COPYFILE_EXCL, COPYFILE_FICLONE: 2, COPYFILE_FICLONE_FORCE: 4,
  F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1,
  S_IFMT: 0o170000, S_IFREG: 0o100000, S_IFDIR: 0o040000, S_IFLNK: 0o120000,
  O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512, O_APPEND: 1024,
});

// ---------- 回调 API（yauzl / yazl / fd-slicer 走这套）----------
export const stat = callbackWrap((path) => vfsLstat(path));
export const lstat = callbackWrap((path) => vfsLstat(path));
export const fstat = callbackWrap((fd) => fstatFd(fd));
export const open = callbackWrap((path, flags, mode) => vfsOpen(path, typeof flags === "string" ? flags : "r"));
export const close = callbackWrap((fd) => closeFd(fd));
export const readFile = callbackWrap((path, options) => {
  const data = readFileBytes(path);
  const { encoding } = readOptions(options);
  return encoding ? decodeText(data, encoding) : Buffer.from(data.slice());
});
export const writeFile = callbackWrap((path, data, options) => {
  const { encoding, flag } = readOptions(options);
  writeFileBytes(path, resolveData(data, encoding || "utf8"), { flag: flag || "w" });
});
export const appendFile = callbackWrap((path, data, options) => {
  const { encoding } = readOptions(options);
  appendBytes(path, resolveData(data, encoding || "utf8"));
});
export const exists = callbackWrap((path) => vfsExists(path));
export const access = callbackWrap((path) => accessSync(path));
export const mkdir = callbackWrap((path, options) => vfsMkdir(path, typeof options === "number" ? { mode: options } : options));
export const readdir = callbackWrap((path) => vfsReaddir(path));
export const unlink = callbackWrap((path) => vfsUnlink(path));
export const rmdir = callbackWrap((path) => vfsRmdir(path));
export const rm = callbackWrap((path, options) => vfsRm(path, options));
export const rename = callbackWrap((from, to) => vfsRename(from, to));
export const copyFile = callbackWrap((from, to, mode) => vfsCopyFile(from, to, typeof mode === "number" ? mode : 0));
export const truncate = callbackWrap((path, length) => vfsTruncate(path, length));
export function read(fd, buffer, offset, length, position, callback) {
  nextTick(() => {
    try {
      const r = readFd(fd, buffer, offset, length, position);
      callback(null, r.bytesRead, buffer);
    } catch (err) { callback(err); }
  });
}
export function write(fd, buffer, offset, length, position, callback) {
  nextTick(() => {
    try {
      const r = writeFd(fd, toArrayBufferView(buffer), offset, length, position);
      callback(null, r.bytesWritten, buffer);
    } catch (err) { callback(err); }
  });
}

// ---------- 流 ----------
class ReadStream extends Readable {
  constructor(path, options = {}) {
    super({ highWaterMark: options.highWaterMark || 64 * 1024, encoding: options.encoding, objectMode: false, emitClose: true, autoDestroy: true });
    this.path = path;
    this.fd = vfsOpen(path, "r");
    const data = fileData(path);
    this.start = options.start ?? 0;
    this.end = options.end === undefined || options.end === null ? data.length - 1 : Math.min(options.end, data.length - 1);
    this.pos = this.start;
    this.bytesRead = 0;
    this.on("close", () => { try { closeFd(this.fd); } catch { /* 已关闭 */ } });
    nextTick(() => { if (!this.destroyed) this.emit("open", this.fd); });
    nextTick(() => { if (!this.destroyed) this.emit("ready"); });
  }
  _read(size) {
    const data = fileData(this.path);
    if (!data || this.pos > this.end) { this.push(null); return; }
    const end = Math.min(this.pos + size, this.end + 1);
    const chunk = data.subarray(this.pos, end);
    this.pos = end;
    this.bytesRead += chunk.length;
    this.push(Buffer.from(chunk.slice()));
  }
  close(cb) {
    if (cb) this.once("close", cb);
    if (this.closed) { if (cb) nextTick(cb); return; }
    this.destroy();
  }
}

class WriteStream extends Writable {
  constructor(path, options = {}) {
    super({ highWaterMark: options.highWaterMark || 16 * 1024, defaultEncoding: options.encoding || "utf8", emitClose: true, autoDestroy: true });
    this.path = path;
    this.flags = options.flags || "w";
    this.fd = vfsOpen(path, this.flags);
    this.pos = this.flags.includes("a") ? readFileBytes(path).length : 0;
    this.bytesWritten = 0;
    this.on("close", () => { try { closeFd(this.fd); } catch { /* 已关闭 */ } });
    nextTick(() => { if (!this.destroyed) this.emit("open", this.fd); });
    nextTick(() => { if (!this.destroyed) this.emit("ready"); });
  }
  _write(chunk, encoding, callback) {
    try {
      const data = typeof chunk === "string" ? encodeText(chunk, encoding) : toArrayBufferView(chunk);
      const r = writeFd(this.fd, data, 0, data.length, this.pos);
      this.bytesWritten += r.bytesWritten;
      this.pos += r.bytesWritten;
      callback();
    } catch (err) { callback(err); }
  }
  _final(callback) { callback(); }
  close(cb) {
    if (cb) this.once("close", cb);
    if (this.closed) { if (cb) nextTick(cb); return; }
    this.end();
  }
}

export function createReadStream(path, options) { return new ReadStream(path, options); }
export function createWriteStream(path, options) { return new WriteStream(path, options); }
export { ReadStream, WriteStream };

export function fsync(fd, callback) { if (callback) nextTick(callback); }
export function fdatasync(fd, callback) { if (callback) nextTick(callback); }

// ---------- fs/promises ----------
export class FileHandle {
  constructor(fd) { this.fd = fd; }
  async read(buffer, offset = 0, length = buffer.length - offset, position = null) {
    const r = readFd(this.fd, buffer, offset, length, position);
    return { bytesRead: r.bytesRead, buffer };
  }
  async readv(buffers, position = null) {
    let bytesRead = 0;
    for (const b of buffers) {
      const r = await this.read(b, 0, b.length, position === null ? null : position + bytesRead);
      bytesRead += r.bytesRead;
    }
    return { bytesRead, buffers };
  }
  async write(buffer, offset = 0, length = buffer.length - offset, position = null) {
    const r = writeFd(this.fd, toArrayBufferView(buffer), offset, length, position);
    return { bytesWritten: r.bytesWritten, buffer };
  }
  async stat() { return fstatFd(this.fd); }
  async sync() {}
  async datasync() {}
  async truncate(length) { vfsTruncate(fdEntry(this.fd).path, length); }
  async close() { closeFd(this.fd); }
  async readFile(options) {
    const data = fileData(fdEntry(this.fd).path);
    const { encoding } = readOptions(options);
    return encoding ? decodeText(data, encoding) : Buffer.from(data.slice());
  }
  async appendFile() { throw error("EPERM", "appendFile"); }
  get path() { return fdEntry(this.fd).path; }
}

export const promises = {
  readFile(path, options) {
    const data = readFileBytes(path);
    const { encoding } = readOptions(options);
    return Promise.resolve(encoding ? decodeText(data, encoding) : Buffer.from(data.slice()));
  },
  async writeFile(path, data, options) {
    const { encoding, flag } = readOptions(options);
    writeFileBytes(path, resolveData(data, encoding || "utf8"), { flag: flag || "w" });
  },
  async appendFile(path, data, options) {
    const { encoding } = readOptions(options);
    appendBytes(path, resolveData(data, encoding || "utf8"));
  },
  async stat(path) { return vfsLstat(path); },
  async lstat(path) { return vfsLstat(path); },
  async mkdir(path, options) { return vfsMkdir(path, options); },
  async readdir(path) { return vfsReaddir(path); },
  async unlink(path) { return vfsUnlink(path); },
  async rm(path, options) { return vfsRm(path, options); },
  async rmdir(path, options) { return vfsRmdir(path); },
  async rename(from, to) { return vfsRename(from, to); },
  async copyFile(from, to, mode) { return vfsCopyFile(from, to, typeof mode === "number" ? mode : 0); },
  async access(path) { return accessSync(path); },
  async truncate(path, length) { return vfsTruncate(path, length); },
  async mkdtemp(prefix) { return vfsMkdtemp(prefix); },
  async open(path, flags) { return new FileHandle(vfsOpen(path, typeof flags === "string" ? flags : "r")); },
  get constants() { return constants; },
};

export { Stats, finished, Buffer, toBuffer, basename, isAbsolute };
export default {
  existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, mkdtempSync, readdirSync, statSync, lstatSync, fstatSync,
  unlinkSync, rmdirSync, rmSync, renameSync, copyFileSync, truncateSync, openSync, readSync, writeSync, closeSync, ftruncateSync,
  accessSync, realpathSync, statfsSync, constants, Stats, stat, lstat, fstat, open, close, readFile, writeFile, appendFile, exists,
  access, mkdir, readdir, unlink, rmdir, rm, rename, copyFile, truncate, read, write, createReadStream, createWriteStream,
  ReadStream, WriteStream, promises, FileHandle, fsync, fdatasync,
};
