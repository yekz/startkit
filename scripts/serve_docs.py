#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""docs 本地在线访问服务（Docsify v5 站点 · 示例应用 SAMPLE APP）

用法：
    python scripts/serve_docs.py [--port 8766] [--lan] [--open]

- 默认只监听 127.0.0.1（本地在线访问，参考通达信自选深度报告 start_server.cmd）；
- --lan 监听 0.0.0.0（局域网访问；需放行防火墙 TCP 端口：
  netsh advfirewall firewall add rule name="syt-docs" dir=in action=allow protocol=TCP localport=8766）；
- 以 docs_dist/ 为站点根（统一编译产物，git 不跟踪；docs/ 仅存模板源）；
- / 与 /docs/ 均直达站点根首页（index.html）；/docs/<path> 旧前缀自动剥除映射站点根（旧书签兼容）；
- /project-state.md 映射 docs/system/待办.md（PROJECT_STATE.md 已废弃 2026-08-25，docs/index.html alias 目标）；
- 兼容 docsify 裸路径直达：无扩展名且文件不存在时自动补 .md（如 /architecture/README）。

依赖：Python 3.8+ 标准库 http.server，零第三方依赖。
"""
import argparse
import os
import sys
import threading
import time
import traceback
import urllib.parse
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # 仓库根（相对本文件解析）
DEFAULT_PORT = 8766

# 允许端口 TIME_WAIT 复用（软措施：本进程退出后短期重启不再 10048）
ThreadingHTTPServer.allow_reuse_address = True

# 客户端中途断开属正常现象（刷新、关标签页、预取取消、DevTools 复用连接后立刻关闭），
# Windows 上表现为 ConnectionResetError(WinError 10054) / ConnectionAbortedError(10053) /
# ConnectionAbortedError(10058)。socketserver 默认会打整段 traceback，
# 在 DevDeck 之类的日志面板里就成了刷屏噪声。这里只吞这一类，其它异常照旧上抛。
_CLIENT_GONE_ERRORS = (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, ConnectionError)
_CLIENT_GONE_WINERRORS = (10053, 10054, 10058)
_orig_handle_error = ThreadingHTTPServer.handle_error


def _quiet_handle_error(self, request, client_address):
    exc = sys.exc_info()[1]
    if isinstance(exc, _CLIENT_GONE_ERRORS):
        return
    if isinstance(exc, OSError) and getattr(exc, "winerror", None) in _CLIENT_GONE_WINERRORS:
        return
    return _orig_handle_error(self, request, client_address)


ThreadingHTTPServer.handle_error = _quiet_handle_error


def _find_pid_on_port(port):
    """返回占用指定端口的本地进程 PID（跨平台 Windows/macOS/Linux；无则返回 None）。

    2026-09-01 修复：原实现只支持 Windows netstat，macOS/Linux 上恒返回 None，
    → 启动清场形同虚设 → 残留实例抢占端口时报 [Errno 48] Address already in use
    （用户实测：8766 被并发会话残留实例占用，5 次重试仍无法绑定）。
    macOS/Linux 改用 lsof -t（仅输出 PID，干净可靠）。
    """
    import platform
    import subprocess
    try:
        if platform.system() == "Windows":
            out = subprocess.run(
                ["netstat", "-ano", "-p", "TCP"],
                capture_output=True, timeout=15,
            ).stdout
            if out is None:
                return None
            out = out.decode("gbk", errors="replace")
            for line in out.splitlines():
                cols = line.split()
                # 形如：TCP    127.0.0.1:8766    0.0.0.0:0    LISTENING    32212
                if len(cols) >= 5 and cols[0] == "TCP" and "LISTENING" in cols:
                    local = cols[1]
                    if local.endswith(f":{port}"):
                        try:
                            return int(cols[-1])
                        except ValueError:
                            return None
            return None
        # macOS / Linux：lsof -nP -iTCP:<port> -sTCP:LISTEN -t（-t 只打印 PID）。
        # ⚠️  实证：-iTCP:<port> 必须连成单个参数（拆成 ['-iTCP', ':port']
        # 会把 ':port' 当文件名 stat → stderr "status error on :8899" → 输出空 → 返回
        # None → 清场静默失效 → 残留实例抢占端口（用户实测 [Errno 48]）。-s 同理。
        out = subprocess.run(
            ["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
            capture_output=True, timeout=15, text=True,
        ).stdout
        for line in out.splitlines():
            line = line.strip()
            if line.isdigit():
                return int(line)
        return None
    except Exception:
        return None


def _is_python_docs_server(pid):
    """确认 PID 是 python 进程（serve_docs 等同族），避免误杀无关服务。

    2026-09-01：补 macOS/Linux 分支（ps -p <pid> -o command=），
    与 _find_pid_on_port 的跨平台修复配套。
    """
    import platform
    import subprocess
    try:
        if platform.system() == "Windows":
            out = subprocess.run(
                ["tasklist", "/fi", f"PID eq {pid}", "/fo", "csv", "/nh"],
                capture_output=True, timeout=15,
            ).stdout
            if out is None:
                return False
            out = out.decode("gbk", errors="replace")
            return "python" in out.lower()
        # macOS / Linux：ps -p <pid> -o command= 输出命令行，python 解释器必含 "python"
        out = subprocess.run(
            ["ps", "-p", str(pid), "-o", "command="],
            capture_output=True, timeout=15, text=True,
        ).stdout
        return "python" in out.lower()
    except Exception:
        return False


def _kill_stale_on_port(port, max_rounds=10):
    """启动清场：循环杀掉所有占用目标端口的 python 文档服务，直到端口空闲。

    设计目标（用户硬要求）：每次执行 serve_docs 都强制杀老的、起新的。
    - 只杀 python 进程（serve_docs 同族），绝不误杀非 python 进程；
    - 循环多轮：应对「新实例之间互杀」「老实例侥幸存活」的竞态；
    - 端口空闲（无 LISTENING 的 python 占用）即返回，不滥杀。
    返回被回收的 PID 列表。
    """
    import platform
    import signal
    import subprocess
    killed = []
    for _ in range(max_rounds):
        pid = _find_pid_on_port(port)
        if pid is None:
            break  # 端口已无 python 服务占用
        if not _is_python_docs_server(pid):
            sys.stderr.write(
                f"[serve_docs] 端口 {port} 被非 python 进程(PID {pid})占用，"
                f"不自动回收，请手动处理或换 --port。\n"
            )
            break
        sys.stderr.write(
            f"[serve_docs] 端口 {port} 被残留文档服务(PID {pid})占用，正在回收…\n"
        )
        try:
            if platform.system() == "Windows":
                subprocess.run(["taskkill", "/PID", str(pid), "/F", "/T"],
                               capture_output=True, timeout=15)
            else:
                # macOS / Linux（补，用户硬要求「强制 kill 旧的」）：
                # 先 SIGTERM 优雅退出，0.5s 仍存活再 SIGKILL 兜底；
                # serve_docs 无状态（仅静态文件 + 编译产物），强制回收零副作用。
                os.kill(pid, signal.SIGTERM)
                time.sleep(0.5)
                try:
                    os.kill(pid, 0)  # 探测是否还存活（无异常=存活）
                except ProcessLookupError:
                    pass  # 已退出
                except PermissionError:
                    pass  # 已退出（或转交其他用户，交给后续绑定兜底）
                else:
                    os.kill(pid, signal.SIGKILL)
        except Exception as _k:
            sys.stderr.write(f"[serve_docs] kill PID {pid} 失败：{_k}\n")
            break
        killed.append(pid)
        time.sleep(0.5)  # 等 OS 释放 socket，避免下一轮误判/下一轮竞态
    return killed


def acquire_port(host, port, retries=5, wait=1.0):
    """绑定端口；若被 python 文档服务占用则先清场回收，再重试绑定。

    返回已绑定的 ThreadingHTTPServer。绝不误杀非 python 进程。
    绑定失败（TIME_WAIT / 竞态）会按 retries 次数重试，而非一次放弃。
    """
    # 启动清场：无条件杀掉所有占端口的老/竞争者 python 实例
    _kill_stale_on_port(port)
    last_err = None
    for attempt in range(retries):
        try:
            return ThreadingHTTPServer((host, port), DocsifyHandler)
        except OSError as e:
            # Windows: WinError 10048 地址已被占用；其他平台：EADDRINUSE
            if getattr(e, "winerror", None) != 10048 and e.errno not in (98, 48):
                raise
            last_err = e
            # 可能是上一轮 taskkill 后 socket 仍在 TIME_WAIT，或又有新竞争者；
            # 再清场一次 + 等待后重试。
            _kill_stale_on_port(port)
            time.sleep(wait)
    # 重试耗尽仍失败
    sys.stderr.write(
        f"[serve_docs] 端口 {port} 经 {retries} 次重试仍无法绑定（{last_err}）。\n"
    )
    raise last_err


class DocsifyHandler(SimpleHTTPRequestHandler):
    """以仓库根为目录的静态服务 + docsify 专属路由。"""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIST_DIR, **kwargs)

    # ---- helpers ----
    def _resolve(self, path):
        """URL 路径 → docs_dist 内绝对路径（防目录穿越）。"""
        decoded = urllib.parse.unquote(path)
        joined = os.path.normpath(os.path.join(DIST_DIR, decoded.lstrip("/")))
        if not joined.startswith(DIST_DIR):
            return None
        return joined

    def guess_type(self, path):
        """所有 .md 响应显式带 charset=utf-8（无 charset 时 Windows 拖拽/工具易误判编码）。"""
        ctype = super().guess_type(path)
        if ctype == "text/markdown":
            ctype = "text/markdown; charset=utf-8"
        return ctype

    def end_headers(self):
        # 禁止浏览器/代理缓存文档，确保每次访问都是磁盘最新版（修复「文档看起来是旧的」假象）。
        # SimpleHTTPRequestHandler 默认只发 Last-Modified，浏览器据此做条件缓存易回放旧内容。
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def _send302(self, location):
        self.send_response(302)
        self.send_header("Location", location)
        self.end_headers()

    def _serve_file(self, abspath):
        try:
            with open(abspath, "rb") as fh:
                data = fh.read()
        except OSError:
            self.send_error(404, "Not Found")
            return
        ctype = self.guess_type(abspath)
        if ctype == "text/markdown":
            ctype = "text/markdown; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    # ---- routes ----
    def do_GET(self):
        raw = self.path.split("?", 1)[0].split("#", 1)[0]
        query_suffix = self.path[len(raw):]  # 保留 ?query（#fragment 不会到服务端）
        path = urllib.parse.unquote(raw)

        # 路径翻倍兜底：Docsify basePath=/ 时，若链接（或用户手输 hash #/docs/audit/）
        # 误带 /docs 前缀会被拼成 /docs/docs/...；这里剥掉第一个 /docs 回到正确路径。
        # 必须同步回写 self.path——普通文件分支最终交给 super().do_GET()，它只认 self.path。
        stripped = False
        while path.startswith("/docs/docs/"):
            path = path[5:]
            stripped = True
        if stripped:
            self.path = urllib.parse.quote(path) + query_suffix

        # 旧前缀兼容：/docs/xxx（前站点以 /docs/ 为入口）→ 剥掉 /docs 映射到站点根
        # （docs_dist/）。/docs/src/、/docs/ws/ 为 outputs 挂载白名单，不在此剥。
        if path.startswith("/docs/") and not path.startswith(("/docs/src/", "/docs/ws/")):
            stripped = True
            path = path[len("/docs/"):] or "/"
            self.path = urllib.parse.quote(path) + query_suffix

        # 根 → 站点根首页（docs_dist/index.html；/docs/ 剥前缀后也落到这里）
        if path in ("/", ""):
            self._serve_file(os.path.join(DIST_DIR, "index.html"))
            return

        # 编译生命周期健康端点（/docs/_status 与 /_status 均可访问）
        if path in ("/_status", "/docs/_status"):
            import json
            payload = _status_payload()
            data = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/project-state.md":
            self._serve_file(os.path.join(ROOT, "docs/system/待办.md"))
            return

        # 输出文档源文件挂载（零副本直读 outputs/）：
        #   /docs/src/<rel> → <仓库根>/outputs/<rel>
        #   /docs/ws/<rel>  → <工作区根>/outputs/<rel>
        SRC_MAP = {
            "/docs/src/": os.path.join(ROOT, "outputs"),
            "/docs/ws/": os.path.join(os.path.dirname(ROOT), "outputs"),
        }
        for _prefix, _base in SRC_MAP.items():
            if path.startswith(_prefix):
                rel = path[len(_prefix):]
                if not rel.lower().endswith(".md"):
                    rel += ".md"
                target = os.path.normpath(os.path.join(_base, rel))
                # 防目录穿越：目标必须落在对应 outputs 根内
                if target.startswith(_base) and os.path.isfile(target):
                    self._serve_file(target)
                    return
                self.send_error(404, "Not Found")
                return

        # 输出文档索引页兜底（无 /docs 前缀的写法也指向 docs_dist/out/README.md）
        if path.rstrip("/") == "/out":
            self._serve_file(os.path.join(DIST_DIR, "out", "README.md"))
            return

        abspath = self._resolve(path)
        if abspath is None:
            self.send_error(404, "Not Found")
            return

        # 裸路径直达：文件不存在 → 补 .md（docsify 侧边栏链接风格；
        # 不能按扩展名判断——中文/带点文件名如「视觉规范-V2.1」会被 splitext 误判为有扩展名）
        if not os.path.exists(abspath):
            guessed = abspath + ".md"
            if os.path.isfile(guessed):
                self.path = path + ".md"
                super().do_GET()
                return

        # 目录解析：优先 index.html（Docsify 应用）；否则 README.md / index.md（Docsify 目录首页约定）；
        # 都无则 404 避免目录列表。
        if os.path.isdir(abspath):
            for idx in ("index.html", "README.md", "index.md"):
                cand = os.path.join(abspath, idx)
                if os.path.isfile(cand):
                    self._serve_file(cand)
                    return
            self.send_error(404, "Not Found")
            return

        super().do_GET()

    def log_message(self, fmt, *args):
        sys.stderr.write("[serve_docs] %s - %s\n" % (self.address_string(), fmt % args))


def _setup_stdio():
    """Windows 控制台默认 GBK，输出 emoji 会 UnicodeEncodeError；显式切 UTF-8（失败则忽略）。"""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


# ---------------------------------------------------------------------------
# 生成式文档编译生命周期（方案 V1 §5.3：启动编译 + 变动重编 + 产物不跟踪）
# ---------------------------------------------------------------------------
REPO_ROOT = ROOT
# 文档站站点根 = 统一编译产物目录 docs_dist/（git 不跟踪，由 build_docs 编译 / serve 启动落盘）。
# docs/ 是带注入标签的模板源（git 跟踪），服务不直接读 docs/，只读 docs_dist/（方案 V1 §5.3）。
DIST_DIR = os.path.join(REPO_ROOT, "docs_dist")
if not os.path.isdir(DIST_DIR):
    # 首次启动（docs_dist 尚不存在）先编译，保证站点根可读。
    try:
        sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
        sys.path.insert(0, os.path.join(REPO_ROOT, "scripts"))
        from build_docs import compile_all
        from canon_schema import load_canon
        compile_all(load_canon().model_dump(), apply=True)
    except Exception as _e:  # noqa: BLE001
        sys.stderr.write(f"[serve_docs] 启动前编译 docs_dist 失败（可降级）：{_e}\n")

# 变动触发源 → 重编动作（方案 V1 §5.1 两层分流）：
#   action = "compile" : 文档层统一编译（整篇机器文档 docs_dist/<板块>/ + 原地块注入，走 tools/build_docs.py）
#   action = "output"   : outputs/ 输出文档挂载索引重生成（scripts/gen_output_docs.py）
# 注意：API 路由总表 / RBAC 矩阵是「代码资产层」（git 跟踪 + pre-commit fresh 锁守护，
# 同 canon-*.generated.js），不归本服务编译生命周期——由 pre-commit / 手动 gen 维护。
# 触发源按「前缀目录」匹配：canon.d/ 、canon.yaml 、miniprogram/utils/theme.ts
# （主题中文名事实源）、带 GEN:BLOCK 锚点的跟踪散文文档、outputs/。
_WATCH_RULES = [
    (("canon.d", "canon.yaml", "miniprogram/utils/theme.ts"), "compile"),
    # 全部 docs/ 模板（含板块目录整篇块模板 + 所有散文模板）；docs_dist 产物在
    # _snapshot 中被跳过，避免「编译写 docs_dist → 又被 watch 到 → 再编译」回环。
    (("docs",), "compile"),
    (("outputs",), "output"),
    # 组件演示页重编：miniprogram/styles/themes（事实源 token）与 canon.d/design.yaml
    # （主题展示名/分组事实源）任一变动 → 重生成 docs/design/小程序端/component-demo-v3.1.html。
    # 该产物由 scripts/gen_component_demo.py 生成（顶层执行，故用 subprocess 调用，避免 import 副作用）。
    (("miniprogram/styles/themes", "canon.d/design.yaml"), "component_demo"),
    # canon.d/design.yaml（主题展示名/分组事实源）与 miniprogram/utils/theme.ts（主题中文名
    # 注入基）变动 → 纳入重编（本清单只作「哪些源值得送去 orchestrate」的 gate）。
    # ⚠️ 该源解析出的 theme_code 动作（写 miniprogram/utils/theme.generated.ts /
    # tests/test_themes.py / styles/themes/index.wxss）属 canon_orchestrator.CODE_ASSET_ACTIONS
    # ——**dev server 一律排除，不代写代码资产**。 P0 事故：dev server 在进程内
    # import 生成器，模块代码与 canon 双双被进程级缓存冻结，canon 改写后仍按启动快照重编，
    # 改主题事实源请显式跑 `python tools/canon_orchestrator.py --all`；此处只保留文档层
    # （compile / component_demo）实时刷新。
    (("canon.d/design.yaml", "miniprogram/utils/theme.ts"), "theme_code"),
]

# 重编自身产出的文件：落在被 watch 的 docs/ 目录下，若被回采会无限自激。
# docs_dist/docs/generated/docs/out 已在 _snapshot 内跳过；这里补 ssot_report 动作的自产报告。
_SELF_OUTPUT_RELS = {
    "docs/testing/SSOT-完备性报告.md",
}



def _watch_rule_for(rel):
    """返回变动文件命中的所有 action（list，可多个）；未命中返回 []。

    一个源文件可能驱动多类产物重编（如 canon.d/design.yaml 同时驱动
    component_demo 组件演示页 与 theme_code 主题代码），故收集全部命中而非
    返回第一个。匹配优先级：精确文件路径 > 目录前缀。
    """
    actions = []
    # 第一遍：精确文件命中
    for prefixes, action in _WATCH_RULES:
        if rel in prefixes and action not in actions:
            actions.append(action)
    # 第二遍：目录前缀命中（跳过已被精确规则覆盖的 canon.d/design.yaml，避免 compile 冗余触发）
    for prefixes, action in _WATCH_RULES:
        for p in prefixes:
            if rel == "canon.d/design.yaml":
                continue
            if (rel.startswith(p.rstrip("/") + "/") or rel.startswith(p)) and action not in actions:
                actions.append(action)
    return actions


# 编译状态（/_status 端点 + 启动横幅用）：机器可见的编译生命周期健康度。
# 字段：last_run(ISO) / ok(bool) / changed(本次刷新数) / error(最近一次失败信息|None) /
#       rows([{rel, action, drift}] 最近一次编译明细)
_COMPILE_STATUS = {
    "last_run": None,
    "ok": None,
    "changed": 0,
    "error": None,
    "rows": [],
}


def _set_status(**kw):
    _COMPILE_STATUS.update(kw)
    _COMPILE_STATUS["rows"] = list(kw.get("rows", []))


def _status_payload():
    payload = dict(_COMPILE_STATUS)
    payload["rows"] = list(payload.get("rows", []))
    payload["watcher"] = not _WATCHER_STOP.is_set() if _WATCHER_STOP is not None else False
    return payload


def compile_generated():
    """启动编译：整篇机器文档 5 份落 docs_dist/<板块>/ + 原地块注入刷新（方案 V1 §5.3）。

    纯 clone 环境（无 canon.secrets.yaml）也能编译：机器文档生成器只消费 canon.yaml
    公开字段，不读机密——load_canon 的 secrets 段 Optional 缺省即自然降级。
    编译失败仅告警不中断服务（可降级，文档站照常可读历史产物）。

    分层边界：只编译「文档层」产物（docs_dist/ 不跟踪 + 原地注入块）。
    API 路由总表 / RBAC 矩阵属「代码资产层」（git 跟踪 + pre-commit fresh 锁），
    不在此编译，避免服务启动时对跟踪产物产生行尾噪音 diff。

    在线文档可见性（2026-08-23 彻底方案补强）：覆盖矩阵报告 / SSOT-完备性报告
    已移出 git 跟踪（纯产物，见 .gitignore），但 sidebar 仍引用它们。为避免
    clone 后 docs/testing/ 无源文件导致 docs_dist/testing/ 缺失、在线文档死链，
    这里在 build_docs 编译后，将这两个纯产物生成到 docs_dist/testing/
    （git 不跟踪的产物目录，文档站只读它，天然可见）。
    """
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    sys.path.insert(0, os.path.join(REPO_ROOT, "scripts"))
    import datetime as _dt
    import subprocess
    try:
        from build_docs import compile_all
        from canon_schema import load_canon
        d = load_canon().model_dump()
        gen_rows, inline_rows, n_gen, n_inline = compile_all(d, apply=True)
        rows = []
        for rel, _o, _n, drift in gen_rows:
            rows.append({"rel": rel, "action": "compile", "drift": drift})
            print(f"  [serve_docs] {'🔁 重编译' if drift else '✅ 最新'} {rel}")
        for rel, _o, _n, drift in inline_rows:
            rows.append({"rel": rel, "action": "inline", "drift": drift})
            print(f"  [serve_docs] {'🔁 刷新' if drift else '✅ 最新'} {rel}")
        changed = n_gen + n_inline
        # 在线文档可见性补强：把移出 git 跟踪的纯产物测试报告生成到 docs_dist/testing/。
        #  统一机器生成视觉标记：产物加 🔄 蓝色横幅（inject_banner，tool 署名生成器），
        # 与 build_docs 编译镜像的代码资产层文档（GENERATED_DOCS）同款样式。
        # 修复 ：覆盖矩阵改 importlib 调 render()（旧 subprocess 只得 stdout 告警行，非全文）。
        _dist_testing = os.path.join(REPO_ROOT, "docs_dist", "testing")
        os.makedirs(_dist_testing, exist_ok=True)
        import importlib.util as _ilu
        from build_docs import inject_banner as _banner

        def _render_via_import(script_name):
            """importlib 加载 tools/<script_name> 调 render()（无副作用，仿 test_coverage_matrix_fresh）。"""
            _tool = os.path.join(REPO_ROOT, "tools", script_name)
            _spec = _ilu.spec_from_file_location(script_name.replace(".py", ""), _tool)
            _mod = _ilu.module_from_spec(_spec)
            _spec.loader.exec_module(_mod)
            return _mod.render()

        for _name, _gen_script, _render_fn in (
            ("覆盖矩阵报告.md", "tools/gen_coverage_matrix.py", lambda: _render_via_import("gen_coverage_matrix.py")),
            ("SSOT-完备性报告.md", "tools/check_ssot_completeness.py", None),
        ):
            try:
                if _render_fn is not None:
                    _content = _render_fn()
                else:
                    res = subprocess.run(
                        [sys.executable, os.path.join(REPO_ROOT, _gen_script)],
                        cwd=REPO_ROOT,
                        capture_output=True,
                        text=True,
                        encoding="utf-8",
                        timeout=120,
                        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
                    )
                    assert res.returncode == 0, res.stderr or res.stdout
                    _content = res.stdout
                _target = os.path.join(_dist_testing, _name)
                with open(_target, "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(_banner(_content, _gen_script, rel="testing/" + _name))
                print(f"  [serve_docs] 🔁 在线文档补生成 {_name} → docs_dist/testing/")
            except Exception as _e:
                sys.stderr.write(f"[serve_docs] ⚠️ {_name} 生成失败（可降级，跳过）：{_e}\n")
        print(f"  [serve_docs] 生成式文档编译完成（整篇 {len(gen_rows)} / 原地 {len(inline_rows)}，刷新 {changed}）")
        _set_status(
            last_run=_dt.datetime.now(_dt.timezone(_dt.timedelta(hours=8))).strftime("%Y-%m-%dT%H:%M:%S+08:00"),
            ok=True,
            changed=changed,
            error=None,
            rows=rows,
        )
    except Exception as _e:
        sys.stderr.write(f"[serve_docs] 生成式文档编译跳过（可降级）：{_e}\n")
        _set_status(
            last_run=_dt.datetime.now(_dt.timezone(_dt.timedelta(hours=8))).strftime("%Y-%m-%dT%H:%M:%S+08:00"),
            ok=False,
            changed=0,
            error=str(_e),
            rows=[],
        )


def gen_component_demo_compile():
    """重生成组件演示页 docs/design/小程序端/component-demo-v3.1.html。

    触发源：miniprogram/styles/themes（事实源 token）/ canon.d/design.yaml（主题展示段）。
    生成脚本 scripts/gen_component_demo.py 的生成逻辑在模块顶层执行（无 main()），
    为避免 import 副作用，统一用 subprocess 调起一次，与 serve 运行环境隔离。
    失败仅告警不中断服务（可降级）。
    """
    import subprocess
    sys.path.insert(0, os.path.join(REPO_ROOT, "scripts"))
    script = os.path.join(REPO_ROOT, "scripts", "gen_component_demo.py")
    try:
        res = subprocess.run(
            [sys.executable, script],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",  # 子进程独立 python，Windows 默认 GBK → 读管道崩溃（Thread-N _readerthread fh.read UnicodeDecodeError）。强制 utf-8 匹配子进程输出（2026-08-22 修复）
            timeout=120,
        )
        if res.returncode == 0:
            print("  [serve_docs] 🔁 组件演示页重生成完成（component-demo-v3.1.html）")
        else:
            sys.stderr.write(
                f"[serve_docs] 组件演示页重生成失败（rc={res.returncode}）："
                f"{res.stderr.strip()[-500:]}\n"
            )
    except Exception as _e:  # noqa: BLE001
        sys.stderr.write(f"[serve_docs] 组件演示页重生成异常（可降级）：{_e}\n")


_WATCHER_STOP = None  # 模块级引用 watcher 停止事件（/ _status 端点报告 watcher 状态）


def _start_watcher(run_once_first=True):
    """后台 watcher 线程：1s 轮询触发源 mtime，变动即重编对应产物（方案 V1 §5.3 变动重编）。"""
    global _WATCHER_STOP
    _STOP = threading.Event()
    _WATCHER_STOP = _STOP

    def _snapshot():
        snap = {}
        for prefixes, _action in _WATCH_RULES:
            for p in prefixes:
                # 命中目录前缀 → 递归walk其下所有相关文件；命中单文件 → watch 该文件
                if os.path.isdir(os.path.join(REPO_ROOT, p)):
                    for dp, _dn, fns in os.walk(os.path.join(REPO_ROOT, p)):
                        rel_dp = os.path.relpath(dp, REPO_ROOT).replace(os.sep, "/")
                        # 跳过产物目录（docs_dist）与遗留产物目录（docs/generated、docs/out），
                        # 否则编译写 docs_dist → 又被 watch 到 → 再编译，形成回环。
                        if "docs_dist" in rel_dp.split("/") or rel_dp in ("docs/generated", "docs/out"):
                            continue
                        # docs/testing/ 是 ssot_report 等重编动作的**生成物目录**（非源），
                        # 必须整体排除，否则报告每次重写 → mtime 变化 → 又被 watch 回采 → 死循环。
                        if rel_dp == "docs/testing" or rel_dp.startswith("docs/testing/"):
                            continue
                        for fn in fns:
                            full = os.path.join(dp, fn)
                            rel = os.path.relpath(full, REPO_ROOT).replace(os.sep, "/")
                            # 排除重编自身产出的精确文件（兜底，双保险）。
                            if rel in _SELF_OUTPUT_RELS:
                                continue
                            try:
                                snap[full] = os.path.getmtime(full)
                            except OSError:
                                pass
                else:
                    full = os.path.join(REPO_ROOT, p)
                    if os.path.isfile(full):
                        try:
                            snap[full] = os.path.getmtime(full)
                        except OSError:
                            pass
        return snap

    def _loop():
        prev = _snapshot()
        while not _STOP.is_set():
            time.sleep(1.0)
            try:
                cur = _snapshot()
            except Exception:
                continue
            changed = [k for k in cur if k not in prev or prev[k] != cur[k]] + \
                      [k for k in prev if k not in cur]
            if not changed:
                prev = cur
                continue
            prev = cur
            # 收集变动源 rel → 统一编排器（canon_orchestrator.orchestrate）负责去重/排序/降级
            changed_rels = []
            for full in changed:
                rel = os.path.relpath(full, REPO_ROOT).replace(os.sep, "/")
                if _watch_rule_for(rel):
                    changed_rels.append(rel)
            if changed_rels:
                try:
                    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
                    from canon_orchestrator import CODE_ASSET_ACTIONS, orchestrate
                    # exclude_actions：dev server 只写文档层，禁写代码资产（P0，
                    # 理由见 canon_orchestrator.CODE_ASSET_ACTIONS）。被排除的动作由 out["excluded"]
                    # 回报，下面打印提示引导显式跑 orchestrator。
                    out = orchestrate(changed_rels, apply=True, exclude_actions=CODE_ASSET_ACTIONS)
                    # 同步 /_status（取 compile 明细 rows；失败时记 error）
                    import datetime as _dt
                    rows = []
                    for r in out["results"]:
                        if r["action"] == "compile":
                            rows.append({"rel": "(docs_dist)", "action": "compile", "drift": r.get("changed") or 0})
                    # 防御：changed 必须是 int；若某动作误返回非 int（历史出现过 list 导致 int+list），
                    # 这里只累加数值型，避免整条 watcher 降级失败（真实根因已在 canon_orchestrator 对齐）。
                    _changed_total = sum(
                        (r.get("changed") or 0)
                        for r in out["results"]
                        if r["action"] == "compile" and isinstance(r.get("changed"), int)
                    )
                    _set_status(
                        last_run=_dt.datetime.now(_dt.timezone(_dt.timedelta(hours=8))).strftime("%Y-%m-%dT%H:%M:%S+08:00"),
                        ok=out["ok"],
                        changed=_changed_total,
                        error=None if out["ok"] else "; ".join(r.get("error","") for r in out["results"] if not r.get("ok")),
                        rows=rows,
                    )
                    print(f"[serve_docs] 🔁 检测到变动 → 重编（{'/'.join(out['actions'])}）")
                    if out.get("excluded"):
                        print(
                            "[serve_docs] ⏭️ 已跳过代码资产动作（%s）——dev server 不代写 miniprogram/server/packages；"
                            "请显式跑 `python tools/canon_orchestrator.py --all`"
                            % "/".join(out["excluded"])
                        )
                except Exception as _e:
                    sys.stderr.write(f"[serve_docs] 变动重编失败（可降级）：{_e}\n")
                    traceback.print_exc()
        # 结束
    t = threading.Thread(target=_loop, daemon=True)
    t.start()
    return _STOP


def main():
    _setup_stdio()
    # 子进程（orchestrate → check_ssot_completeness / gen_component_demo 等）是独立
    # python 进程，不继承主进程 sys.stdout.reconfigure 的 utf-8 设置，只认环境变量。
    # Windows 默认 GBK，子进程输出 emoji（如 ⚠）会 UnicodeEncodeError → rc=1 →
    # 重编链 fail、下游 theme_code/component_demo 不执行（即"改 design.yaml 没反应"）。
    # 故在此统一注入 PYTHONIOENCODING，子进程继承后不再崩。（修复）
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")
    # 启动前自动挂载 outputs/ 下全部 Markdown 报告（零副本直读，serve_docs 自带路由）
    try:
        import gen_output_docs
        gen_output_docs.main()
    except Exception as _e:
        sys.stderr.write(f"[serve_docs] 输出文档自动挂载跳过：{_e}\n")
    ap = argparse.ArgumentParser(description="docs 本地在线访问服务（Docsify）")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"监听端口（默认 {DEFAULT_PORT}）")
    ap.add_argument("--lan", action="store_true", help="监听 0.0.0.0（局域网访问）")
    ap.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    ap.add_argument("--no-watch", action="store_true", help="关闭变动自动重编（只启动编译一次）")
    args = ap.parse_args()

    host = "0.0.0.0" if args.lan else "127.0.0.1"
    # 端口清场必须最先做：无条件杀掉所有占端口的老/竞争者实例，再绑定本实例。
    # 避免「新实例互杀、老实例侥幸存活」的竞态导致启动被拦截。
    httpd = acquire_port(host, args.port)

    # 生成式文档编译生命周期：启动编译整篇机器文档（消除 clone 后死链，方案 V1 §5.3）
    compile_generated()
    if not args.no_watch:
        _start_watcher()
    url = f"http://127.0.0.1:{args.port}/docs/"
    print("📚 示例应用 SAMPLE APP · 文档中心（Docsify v5）")
    print(f"  本地访问：{url}")
    if args.lan:
        print(f"  局域网访问：http://<本机IP>:{args.port}/docs/  （需放行防火墙 TCP {args.port}）")
    st = _COMPILE_STATUS
    if st.get("ok"):
        print(f"  🟢 生成式文档编译 OK（{st['last_run']}，刷新 {st['changed']}）")
    elif st.get("ok") is False:
        print(f"  🔴 生成式文档编译失败（{st.get('error')}）——文档站可读历史产物，/docs/_status 查看明细")
    print("  编译状态端点：/docs/_status（JSON）")
    print("  Ctrl+C 停止")
    if args.open:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止。")
        httpd.server_close()


if __name__ == "__main__":
    main()
