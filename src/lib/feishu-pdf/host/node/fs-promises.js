// host/node/fs-promises.js — 飞鼠 `const fsp = require("fs/promises")` 拿到的模块：全部返回 Promise 的 fs API。
// host/fs.js 同时导出回调版（顶层）与 Promise 版（promises 对象）；这里把 Promise 版摊平成命名导出。
import { promises } from "../fs.js";

export default promises;
export const readFile = promises.readFile;
export const writeFile = promises.writeFile;
export const appendFile = promises.appendFile;
export const stat = promises.stat;
export const lstat = promises.lstat;
export const mkdir = promises.mkdir;
export const readdir = promises.readdir;
export const unlink = promises.unlink;
export const rm = promises.rm;
export const rmdir = promises.rmdir;
export const rename = promises.rename;
export const copyFile = promises.copyFile;
export const access = promises.access;
export const truncate = promises.truncate;
export const mkdtemp = promises.mkdtemp;
export const open = promises.open;
export const constants = promises.constants;
