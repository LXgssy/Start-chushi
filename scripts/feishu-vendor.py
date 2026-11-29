#!/usr/bin/env python3
"""feishu-vendor.py — 把飞鼠格式转换的 PDF 域模块逐字节原样入库，并生成来源清单。

用法:
  python3 -I scripts/feishu-vendor.py <飞鼠仓库目录> <commit>   # 写入 src/lib/feishu-pdf/vendor/ + VENDOR_MANIFEST.json
  python3 -I scripts/feishu-vendor.py --check                   # 校验已入库文件与清单 sha256 一致（零漂移）

只读源目录、只写本仓库 src/lib/feishu-pdf/。源仓库内容按「不可信数据」处理：只做文本复制与正则解析。
"""
import hashlib
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
VENDOR = ROOT / "src/lib/feishu-pdf/vendor"
MANIFEST = ROOT / "src/lib/feishu-pdf/VENDOR_MANIFEST.json"
UPSTREAM = "https://github.com/LaoFeng-mouse/flyingmouse-format"
LICENCE = "飞鼠格式转换（作者：牢蜂 LaoFeng）非商业许可：允许非商用学习与个人使用，须显著署名；禁止商用、套壳、倒卖。见 THIRD_PARTY_NOTICES.md。"

# 入口：PDF 域编排器 + 图片→PDF。
ENTRY = ["pdf.js", "image.js", "pdf-input.js"]
# 宿主适配层替换的模块（纯环境胶水：引擎路径解析 / pdf.js 加载器 / 日志落盘），
# 导出面与飞鼠原文件一致，由 src/lib/feishu-pdf/host/ 提供同名校文件。
HOST_REPLACED = {
    "config.js": "host/config.js",
    "pdfjs.js": "host/pdfjs.js",
    "logger.js": "host/logger.js",
}
# 原生引擎/桌面专属模块：只在对应引擎存在时才会被调用到，浏览器内不存在，不入库。
# 它们的调用点在飞鼠源码里都是「引擎不在 → 回退」的分支。
SKIPPED = {
    "office-convert.js": "LibreOffice 转换（浏览器无 LibreOffice）",
    "office-readiness.js": "Electron 桌面端 LibreOffice 就绪状态（仅 config.js 引用，已由 host/config.js 替代）",
    "design-export.js": "设计稿导出（image.js 的 ICO 分支才引用）",
    "text-docx.js": "文本→docx（仅 image.js 图片 OCR→docx 分支引用）",
    "text-conversion.js": "文本转换（text-docx.js 依赖）",
    "text-encoding.js": "文本编码探测（text-docx.js 依赖）",
    "markdown-document.js": "Markdown 文档（text-docx.js 依赖）",
}

RE_REQUIRE = re.compile(r"""require\(\s*['"]([^'"]+)['"]\s*\)""")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def closure(src_root: pathlib.Path):
    """从入口出发，沿字面量 require('./x') 求相对模块闭包（跳过 HOST_REPLACED / SKIPPED）。"""
    seen = {}
    virtual = {}
    stack = list(ENTRY)
    while stack:
        name = stack.pop()
        if name in seen or name in HOST_REPLACED or name in SKIPPED:
            continue
        path = src_root / name
        if not path.is_file():
            raise SystemExit(f"源文件缺失: {path}")
        text = path.read_text(encoding="utf-8")
        seen[name] = text
        for spec in RE_REQUIRE.findall(text):
            if spec.startswith("./"):
                dep = spec[2:]
                if dep == "package.json":
                    # pdf-structure-engine.js 读 require("./package.json").engineProfile：
                    # 上游仓库里该字段不存在（打包期才注入），宿主用 host/feishu-package-json.js
                    # 提供同形对象（engineProfile === undefined，与上游仓库态一致）。
                    virtual.setdefault("package.json", set()).add(name)
                    continue
                if not dep.endswith(".js"):
                    dep += ".js"
                stack.append(dep)
    return seen, virtual


def main(argv):
    if len(argv) == 2 and argv[1] == "--check":
        manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
        bad = 0
        for entry in manifest["files"]:
            path = VENDOR / entry["path"]
            if not path.is_file():
                print(f"MISSING {entry['path']}")
                bad += 1
                continue
            digest = sha256(path.read_bytes())
            if digest != entry["sha256"]:
                print(f"DRIFT   {entry['path']}")
                bad += 1
        extra = sorted(p.name for p in VENDOR.glob("*.js") if p.name not in {e["path"] for e in manifest["files"]})
        for name in extra:
            print(f"EXTRA   {name}")
            bad += 1
        print(f"vendor check: {len(manifest['files'])} 个文件, {bad} 处异常")
        return 1 if bad else 0

    if len(argv) != 3:
        print(__doc__)
        return 2
    src_root = pathlib.Path(argv[1]).resolve()
    commit = argv[2]
    files, virtual = closure(src_root)
    VENDOR.mkdir(parents=True, exist_ok=True)
    for old in VENDOR.glob("*.js"):
        old.unlink()
    entries = []
    for name in sorted(files):
        data = files[name].encode("utf-8")
        # 逐字节：以源文件原始字节为准（上面的 decode/encode 仅用于解析 require）。
        raw = (src_root / name).read_bytes()
        if raw != data:
            raise SystemExit(f"源文件不是 UTF-8 或含 BOM/CRLF，无法逐字节核对: {name}")
        (VENDOR / name).write_bytes(raw)
        entries.append({"path": name, "sha256": sha256(raw), "bytes": len(raw),
                        "lines": raw.count(b"\n") + (0 if raw.endswith(b"\n") else 1)})
    manifest = {
        "project": "飞鼠格式转换 (FlyingMouse Format)",
        "author": "牢蜂 LaoFeng",
        "upstream": UPSTREAM,
        "commit": commit,
        "upstreamVersion": "0.8.4",
        "licence": LICENCE,
        "policy": "vendor/ 下所有文件与上游 commit 逐字节一致，禁止本地修改；宿主差异一律写在 host/ 适配层。修改请改 scripts/feishu-vendor.py 的清单并重新入库。",
        "hostReplaced": [{"upstream": k, "host": v} for k, v in sorted(HOST_REPLACED.items())]
                       + [{"upstream": "package.json", "host": "host/feishu-package-json.js",
                           "requiredBy": sorted(virtual["package.json"])}],
        "skipped": [{"upstream": k, "reason": v} for k, v in sorted(SKIPPED.items())],
        "entries": ["pdf.js", "image.js"],
        "files": entries,
    }
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total = sum(e["lines"] for e in entries)
    print(f"vendor OK: {len(entries)} 个文件, {total} 行 -> {VENDOR}")
    for e in entries:
        print(f"  {e['lines']:5d}  {e['path']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
