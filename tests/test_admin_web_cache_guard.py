# -*- coding: utf-8 -*-
"""后台发布产物缓存守卫（P2-23 ②，2026-10-02）。

背景：`index.html` 禁缓存（`expires -1`）与 Vite 产物 content-hash 两半**早就在库**，
待办行所述「全仓无缓存控制／无 hash 文件名」经现查不成立。真残余是两条：
  A. hash 产物没有显式长缓存块——`/assets/*` 掉进 `location /`，那里一条 Cache-Control
     都没有 ⇒ 浏览器按启发式缓存决定留多久，旧件可能在改名前一直被复用；
  B. 这两块**没有任何守卫**——改 nginx 时静默丢，丢了还看不出来（发布后「改动没生效」
     一类排障的典型源头）。

判据（凡服务 admin-web 静态根的 443 server 块逐一校验，新增静态域自动纳入）：
  1. 有 `location = /index.html` 且 `expires -1`（入口常新）；
  2. 有 `location ^~ /assets/` 且 `expires 30d` ＋ `Cache-Control` 带 `immutable`（产物长驻）；
  3. 第 2 条块自带 add_header ⇒ 必须重新 include 安全头片段（nginx add_header 下层覆盖
     上层，漏了则该路径五项安全头全丢，同族纪律见 test_batch_c_guard.py）；
  4. 两处 assets 块体逐字一致（硬化项漏配一处 = 那个域仍吃启发式缓存）；
  5. admin-web 构建侧不得覆盖产物文件名（覆盖即可能去掉 hash，第 2 条的 immutable 就变隐患）。
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT, read_text  # noqa: E402

_NGINX = os.path.join(ROOT, "scripts", "ssl-app.conf")
_VITE = os.path.join(ROOT, "admin-web", "vite.config.ts")
_ADMIN_ROOT = "/www/wwwroot/app/shared/admin-web"
_SNIPPET = "security-headers.conf"


def _strip_comments(text):
    return "\n".join(re.sub(r"#.*$", "", ln) for ln in text.splitlines())


def _nginx_blocks(text, i=0):
    """按大括号配对切块 → [(header, start, end)]（同 test_batch_c_guard.py 写法）。
    `i` 为扫描起点：解析某块体内**直接子块**时传 len(该块的 `{`)，否则首 `{` 在 0 号位
    会把整段当成一个块吃掉，嵌套块恒查不到。"""
    out, n = [], len(text)
    while i < n:
        j = text.find("{", i)
        if j < 0:
            break
        header = text[text.rfind("\n", 0, j) + 1:j].strip()
        depth, k = 0, j
        while k < n:
            if text[k] == "{":
                depth += 1
            elif text[k] == "}":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        out.append((header, j, k))
        i = k + 1
    return out


def _directives(text, start, end):
    """块体内**直接**指令（不含嵌套子块）→ {指令名: [参数...]}。"""
    d, depth = {}, 0
    for line in text[start + 1:end].splitlines():
        s = line.strip()
        if not s:
            continue
        if s.endswith("{"):
            depth += 1
            continue
        if s.startswith("}"):
            depth -= 1
            continue
        if depth != 0:
            continue
        parts = s.rstrip(";").split(None, 1)
        d.setdefault(parts[0], []).append(parts[1] if len(parts) > 1 else "")
    return d


def static_server_blocks(text=None):
    """返回 [(header, start, end)]：443 且静态根指向 admin-web dist 的 server 块。"""
    text = _strip_comments(text if text is not None else read_text(_NGINX))
    return [
        (h, s, e)
        for (h, s, e) in _nginx_blocks(text)
        if h.startswith("server") and "listen 443" in text[s:e] and _ADMIN_ROOT in text[s:e]
    ]


def check_cache_blocks(text):
    """纯函数便于自证：对给定 conf 文本返回违规描述列表，空 = 合规。口径与本文件头 1:1。

    注意：`static_server_blocks` 返回的偏移是**注释剥离后**文本的偏移，故这里先剥注释再切片，
    否则 body 会错位（真实取证：错位时两块缓存块恒查不到 = 守卫假红）。
    """
    errs = []
    text = _strip_comments(text)
    servers = static_server_blocks(text)
    if not servers:
        return ["没找到任何服务 admin-web 静态根的 443 server 块（模板结构变了？判据失效即红）"]
    assets_bodies = []
    for h, s, e in servers:
        body = text[s:e]
        locs = {hd: (ls, le) for (hd, ls, le) in _nginx_blocks(body, 1)}
        # 1) 入口禁缓存
        idx = locs.get("location = /index.html")
        if not idx:
            errs.append("%s 缺 `location = /index.html` 禁缓存块" % h)
        else:
            exp = _directives(body, *idx).get("expires", [])
            if "-1" not in exp:
                errs.append("%s 的 index.html 块缺 `expires -1`（实测 %r）" % (h, exp))
        # 2)+3) 产物长缓存
        idx = locs.get("location ^~ /assets/")
        if not idx:
            errs.append("%s 缺 `location ^~ /assets/` 长缓存块 ⇒ /assets 掉进 location / 走启发式缓存" % h)
        if idx:
            d = _directives(body, *idx)
            if "30d" not in d.get("expires", []):
                errs.append("%s 的 /assets/ 块缺 `expires 30d`（实测 %r）" % (h, d.get("expires")))
            cc = " ".join(d.get("add_header", []))
            if "Cache-Control" not in cc or "immutable" not in cc:
                errs.append("%s 的 /assets/ 块 add_header 缺 Cache-Control…immutable: %r" % (h, cc))
            if _SNIPPET not in " ".join(d.get("include", [])):
                errs.append("%s 的 /assets/ 块自带 add_header 却未 include 安全头片段 ⇒ 该路径安全头被继承截断" % h)
            assets_bodies.append(re.sub(r"\s+", " ", body[idx[0]:idx[1] + 1]).strip())
    # 4) 两处块体逐字一致
    if len(set(assets_bodies)) > 1:
        errs.append("两处 /assets/ 块体不一致（硬化项漏配一处 = 那个域仍吃启发式缓存）: %r" % assets_bodies)
    return errs


def test_静态缓存两块齐备():
    assert not check_cache_blocks(read_text(_NGINX))


def test_守卫未失效_缺长缓存块的样本会被拦():
    """反例自证：本守卫不是恒真。"""
    sample = (
        "server {\n"
        "    listen 443 ssl http2;\n"
        "    location = /index.html { expires -1; }\n"
        "    root %s;\n"
        "    location / { try_files $uri $uri/ /index.html; }\n"
        "}\n" % _ADMIN_ROOT
    )
    errs = check_cache_blocks(sample)
    assert any("/assets/" in e for e in errs), errs


def test_守卫未失效_漏include安全头片段会被拦():
    sample = (
        "server {\n"
        "    listen 443 ssl http2;\n"
        "    location = /index.html {\n        expires -1;\n    }\n"
        "    location ^~ /assets/ {\n"
        "        expires 30d;\n"
        '        add_header Cache-Control "public, max-age=2592000, immutable";\n'
        "    }\n"
        "    root %s;\n"
        "}\n" % _ADMIN_ROOT
    )
    errs = check_cache_blocks(sample)
    assert any("继承截断" in e for e in errs), errs


def test_构建侧未覆盖产物文件名_hash_前提不破():
    """immutable 长缓存的前提 = 文件名带 content-hash；显式覆盖产物名即可能去掉 hash。"""
    src = read_text(_VITE)
    for kw in ("entryFileNames", "chunkFileNames", "assetFileNames"):
        assert kw not in src, "vite 覆盖了 %s ⇒ 产物名可能不再带 hash，本守卫的 immutable 长缓存即变隐患" % kw
