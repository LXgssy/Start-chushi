// host/globals-inject.js — esbuild inject 文件：飞鼠源码里裸用的 Node 全局在这里替换成浏览器实现。
// vendor/ 文件逐字不改，所以 process / setImmediate / Buffer 这类「Node 自带、浏览器没有」的名字
// 由打包器在编译期注入到每个使用它们的模块作用域里（esbuild --inject）。
// Node 测试包（--node）不注入 process（用真实 process，pdf.js 才会走 Node 分支）。
export { Buffer } from "buffer";
export { default as process } from "./process.js";
export { setImmediate, clearImmediate } from "./timers.js";
export { feishuRequireResolve as __feishuRequireResolve } from "./require-resolve.js";
