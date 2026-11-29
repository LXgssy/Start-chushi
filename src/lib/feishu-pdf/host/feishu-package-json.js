// host/feishu-package-json.js — 飞鼠 pdf-structure-engine.js 读取 require("./package.json").engineProfile。
// 飞鼠 0.8.4（f7d9eab）package.json 中没有 engineProfile 字段 → undefined；这里保持同一取值。
// 同时带上来源信息，便于在打包产物里追溯这份移植代码的出处与许可证。
const packageJson = {
  name: "flyingmouse-format",
  version: "0.8.4",
  author: { name: "牢蜂（LaoFeng）" },
  license: "SEE LICENSE IN LICENSE",
  homepage: "https://github.com/LaoFeng-mouse/flyingmouse-format",
  vendoredCommit: "f7d9eab18e91848f9740261d348717bae3f40c21",
};

module.exports = packageJson;
