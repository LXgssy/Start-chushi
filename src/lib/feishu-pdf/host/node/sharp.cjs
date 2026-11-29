// host/node/sharp.cjs — 飞鼠 `const sharp = require("sharp")` 拿到的必须是「可调用函数 + 静态方法」。
// esbuild 里 require(ESM) 只给命名空间，所以用这个 CommonJS 门面把 host/sharp.js 的 default 交出去。
const sharpModule = require("../sharp.js");
const sharp = sharpModule.default;
module.exports = sharp;
module.exports.default = sharp;
