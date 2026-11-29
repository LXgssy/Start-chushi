// host/node/path.js — 飞鼠 `const path = require("path")` 拿到的模块：Node path 的完整 API 对象。
// （esbuild 里 require(ESM) 得到的是命名空间，所以凡是「整体当对象用」的 Node 内建模块都经这种门面转发。）
import { path } from "../core.js";

export default path;
export const join = path.join;
export const resolve = path.resolve;
export const relative = path.relative;
export const dirname = path.dirname;
export const basename = path.basename;
export const extname = path.extname;
export const isAbsolute = path.isAbsolute;
export const normalize = path.normalize;
export const parse = path.parse;
export const format = path.format;
export const sep = path.sep;
export const delimiter = path.delimiter;
export const posix = path.posix;
export const win32 = path.win32;
