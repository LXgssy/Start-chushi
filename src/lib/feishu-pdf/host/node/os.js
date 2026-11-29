// host/node/os.js — 飞鼠 `const os = require("os")` 拿到的模块（tmpdir / 平台 / 内存 / 并行度）。
import { os } from "../core.js";

export default os;
export const tmpdir = os.tmpdir;
export const homedir = os.homedir;
export const platform = os.platform;
export const type = os.type;
export const arch = os.arch;
export const cpus = os.cpus;
export const freemem = os.freemem;
export const totalmem = os.totalmem;
export const availableParallelism = os.availableParallelism;
export const networkInterfaces = os.networkInterfaces;
export const hostname = os.hostname;
export const userInfo = os.userInfo;
export const EOL = os.EOL;
