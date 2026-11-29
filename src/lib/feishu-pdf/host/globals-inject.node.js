// host/globals-inject.node.js — Node 测试包的注入表：只补 __feishuRequireResolve。
// 不注入 process / Buffer / setImmediate —— 用 Node 真实的全局，pdf.js 才会走它的 Node 分支（legacy 构建 + @napi-rs/canvas）。
export { feishuRequireResolve as __feishuRequireResolve } from "./require-resolve.js";
