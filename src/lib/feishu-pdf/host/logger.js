// host/logger.js — 飞鼠 logger.js 的浏览器版：同一导出面（setLogFile / getLogFile / debug / info / warn / error）。
// 飞鼠写 debug.log 文件；浏览器里没有文件，WARN 及以上镜像到 console.warn，其余丢弃，绝不影响转换流程。
const PREFIX = "[飞鼠PDF]";

function write(level, message, error) {
  try {
    const detail = error ? (typeof error === "string" ? ` ${error}` : ` ${error.message || String(error)}`) : "";
    const line = `${PREFIX} [${level}] ${message}${detail}`;
    if (level === "WARN" || level === "ERROR") console.warn(line);
    else if (typeof console !== "undefined" && console.debug) console.debug(line);
  } catch { /* 日志绝不抛错 */ }
}

export function setLogFile() {}
export function getLogFile() { return ""; }
export function debug(message, error) { write("DEBUG", message, error); }
export function info(message, error) { write("INFO", message, error); }
export function warn(message, error) { write("WARN", message, error); }
export function error(message, err) { write("ERROR", message, err); }

export default { setLogFile, getLogFile, debug, info, warn, error };
