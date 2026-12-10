# -*- coding: utf-8 -*-
"""批次 C（前端门控与时区收口）守卫，2026-09-17。

覆盖四条：
- **U-P2-14 核验页四层门控**（老板裁 (a) 收口）：菜单/路由权限键 == action 层权限键，
  且页面按钮必须按该键 disabled。原状：菜单+路由 approval.view、按钮零门控、
  action 层 task.manage → 店员看得见点得动、提交必 403。
- **U-P1-16 weekdayOf 时区**：源码不得用本地时区解释东八日期；并**实跑 node**
  在 TZ=UTC / TZ=Asia/Shanghai 下取同一结果（真实取证，非静态推断）。
- **U-W-29 admin-web 相对时间**：裸串（后端 normalizeDateTime 产出的东八
  'YYYY-MM-DD HH:mm:ss'）必须按东八解析，展示不得用浏览器本地时区取字段。
- **U-P2-16 安全响应头**：nginx 5 项头齐备，且**每个含 add_header 的 location
  也 include 了片段**（nginx 的 add_header 下层覆盖上层，否则静态目录全丢）；
  部署侧 pm2 启动显式 TZ=Asia/Shanghai。
"""
import os
import re

from _node_util import require_node
import subprocess

import pytest

from _arch_util import ROOT

_TIME = os.path.join(ROOT, "admin-web", "src", "utils", "time.ts")
_REGISTRY = os.path.join(ROOT, "server", "app", "api", "registry.ts")
_NAV = os.path.join(ROOT, "admin-web", "src", "layouts", "nav-config.ts")
_VERIFY_VUE = os.path.join(ROOT, "admin-web", "src", "pages", "VerifyView.vue")
_NGINX = os.path.join(ROOT, "scripts", "ssl-app.conf")
_NGINX_SECURITY = os.path.join(ROOT, "scripts", "nginx-security-headers.conf")
_DEPLOY = os.path.join(ROOT, "scripts", "deploy-ecs.sh")

SECURITY_HEADERS = [
    "Strict-Transport-Security",
    "X-Content-Type-Options",
    "X-Frame-Options",
    "Referrer-Policy",
    "Content-Security-Policy-Report-Only",
]
# ECS 落点名（现网 conf.d/ 上的既有名）。模板 include 的就是它——对齐现网才能
# 「直接 cp 即 nginx -t 通过」（条 24 丙）。仓库源件名
# scripts/nginx-security-headers.conf 以它结尾，故本串同时兼容两种写法。
SNIPPET_BASENAME = "security-headers.conf"

def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def _run_node(js, tz):
    """在指定 TZ 下跑一段 JS，返回 stdout。node 缺失＝红（R5 甲：探针不跑不许算通过）。"""
    node = require_node("TZ 实跑取证")
    env = dict(os.environ)
    env["TZ"] = tz
    p = subprocess.run([node, "-e", js], capture_output=True, text=True, env=env, timeout=60)
    assert p.returncode == 0, f"node 探针失败: {p.stderr}"
    return p.stdout.strip()


# ── U-P1-16：weekdayOf 时区无关 ──────────────────────────────────────────────

# 唯一合法定义点 = 三端共享层 @app/common 的两份入口（index.js 供小程序 require、
# index.mjs 供 server tsx 与 admin-web vite 解析）。 老板逐字「解决这三个」裁定
# weekdayOf 收归单源（含 admin-web 那份），server 侧 `lib/schedule-utils.ts` 改为同名再导出，
# server/admin-web/小程序三端消费点一律不再自算星期——此前四份实现（schedule-shared／holidays／
# admin-web 矩阵／MP holidays）修一漏一的形态即本闸要防的失效。
# 包内 js/mjs 两份实现体必须逐字一致（该包三入口各自手写、无生成关系，见 tests/test_common_export_surface.py）。
_WEEKDAY_DEF_HOMES = [
    os.path.join("packages", "common", "index.js"),
    os.path.join("packages", "common", "index.mjs"),
]
# 星期口径的 TS 桥（只再导出，禁出现实现体）
_WEEKDAY_TS_BRIDGE = os.path.join("server", "app", "services", "lib", "schedule-utils.ts")
_WEEKDAY_SRC = os.path.join(ROOT, _WEEKDAY_DEF_HOMES[1])


def _strip_js_comments(src):
    """剥块注释与行注释：这几份源码的注释里会引用「原实现 getDay()」字样，不剥必假阳性。"""
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    return "\n".join(re.sub(r"//.*$", "", ln) for ln in src.splitlines())


def _weekday_fn_source(home=None):
    """从真实源码里摘出 weekdayOf 函数体（纯 JS，无需去 TS 标注）。"""
    src = _read(os.path.join(ROOT, home or _WEEKDAY_DEF_HOMES[1]))
    m = re.search(r"(?:export )?function weekdayOf\(date\) \{\n(.*?)\n\}", src, re.S)
    assert m, f"未在 {home or _WEEKDAY_DEF_HOMES[1]} 找到 `function weekdayOf(date) {{`"
    return "function weekdayOf(date) {\n" + m.group(1) + "\n}"


def test_weekdayOf_两种TZ下结果一致():
    fn = _weekday_fn_source()
    js = fn + "\nconsole.log(weekdayOf('2026-09-17'));"
    sh = _run_node(js, "Asia/Shanghai")
    utc = _run_node(js, "UTC")
    assert sh == utc == "4", (
        f"weekdayOf 结果随进程 TZ 变化（东八={sh} / UTC={utc}，均应为 4=周四）——"
        "排班规则 weekday 匹配与周视图列会整体错位一天"
    )


def test_weekdayOf_源码不依赖本地时区():
    for home in _WEEKDAY_DEF_HOMES:
        src = _strip_js_comments(_read(os.path.join(ROOT, home)))
        assert "getDay()" not in src, (
            f"{home} 仍有 getDay()（按进程/设备本地时区解释东八时刻）→ TZ 非东八即错一天；"
            "应改用 `new Date(date + 'T00:00:00Z').getUTCDay()`"
        )
        assert "getUTCDay()" in src and "T00:00:00Z" in src, \
            f"{home} 的 weekdayOf 应走伪 UTC + getUTCDay 口径"


def test_weekdayOf_两入口实现体逐字一致():
    """包内 index.js（CJS）与 index.mjs（ESM）手写两遍，逐字一致是唯一防分叉的手段
    ——小程序走 .js、server/admin-web 走 .mjs，两份一旦漂移即「同一函数两端不同答案」。"""
    a, b = (_weekday_fn_source(h) for h in _WEEKDAY_DEF_HOMES)
    assert a == b, "weekdayOf 在 index.js 与 index.mjs 的实现体已分叉（三端答案可能不同）：\n" \
        f"--- index.js ---\n{a}\n--- index.mjs ---\n{b}"


def test_消费端三端均取单源不自算():
    """消费面必须走共享层，不得残留 `getDay()` 自算星期。

    2026-11-04 随排班组删除：server 侧 `lib/schedule-utils.ts` 再导出桥与 admin-web
    `utils/schedule-matrix.ts` 一并退役，本守卫只判仍存活的小程序节假日判定。
    """
    src = _strip_js_comments(_read(os.path.join(ROOT, "miniprogram/utils/holidays.ts")))
    assert "getDay(" not in src, \
        "miniprogram/utils/holidays.ts 仍有 getDay( 自算星期：应 import/require @app/common 的 isWeekend"


def test_weekdayOf_单一实现_无双份分叉():
    """历史教训：同文件曾并存 _weekdayOf 与 weekdayOf 两份实现，修一漏一；holidays.ts
    也曾自留一份私有副本（同签名不同判据），单文件计数扫不到跨文件的第二份。
    2026-09-30 起扫描面从「仅 server/app」扩到**三端源码面＋共享包**（admin-web 那份第 4 实现
    正是在单根扫描下躲过的）：`function *weekdayOf` 定义（含私有命名前缀变体、忽略大小写）
    必须恰为共享包的两份入口（CJS/ESM，实现体由上一条测试逐字对账）；
    re-export/import 名单不含 `function` 关键字，天然不计。"""
    found = {}
    for root_rel in ("server/app", "admin-web/src", "miniprogram", "packages/common"):
        base = os.path.join(ROOT, root_rel)
        for dirpath, dirs, files in os.walk(base):
            dirs[:] = [d for d in dirs
                       if d not in ("node_modules", "miniprogram_npm", ".build", "dist")]
            for fn in files:
                if not fn.endswith((".ts", ".js", ".mjs")) or "canon-" in fn:
                    continue
                if fn.endswith(".d.ts"):  # 类型声明面另有对账闸 test_common_export_surface.py
                    continue
                p = os.path.join(dirpath, fn)
                hits = re.findall(r"function\s+\w*weekdayOf\b", _read(p), re.I)
                if hits:
                    found[os.path.relpath(p, ROOT)] = len(hits)
    legal = {h: 1 for h in _WEEKDAY_DEF_HOMES}
    assert found == legal, (
        f"weekdayOf 定义分布应恰为 {legal}，实测 {found}——"
        "第二份实现 = 时区口径分叉复发（单源为 @app/common 的伪 UTC 口径）；"
        "新增文件请 import/require weekdayOf·isWeekend，禁再写私有副本"
    )



# 故本节的判据改成「server/app 下零 timeSlotsOf 定义」（常量随宿主一并删除，留着即死路径）。


def test_timeSlotsOf_单一实现_无双份分叉():
    """历史教训同 weekdayOf：punch-gen.ts 曾并存第二份 timeSlotsOf，回退值分叉
    （空串/空数组「无打卡段」vs 09:00-18:00「展示兜底」）——修一漏一即口径漂移。
    server/app 下 `function timeSlotsOf` 定义（含私有命名前缀变体）必须全仓唯一
    2026-11-04 随排班组删除后 lib/schedule-utils.ts 与 punch-gen.ts 一并退役，
    判据改为「server/app 下零 timeSlotsOf 定义」（有实现即说明排班面回流）。"""
    defs = []
    app_dir = os.path.join(ROOT, "server", "app")
    for dirpath, dirs, files in os.walk(app_dir):
        dirs[:] = [d for d in dirs if d != "node_modules"]
        for fn in files:
            if not fn.endswith(".ts") or "canon-" in fn:
                continue
            p = os.path.join(dirpath, fn)
            if re.search(r"function\s+\w*timeSlotsOf\b", _read(p)):
                defs.append(os.path.relpath(p, ROOT))
    assert defs == [], (
        f"server/app 下不得再有 timeSlotsOf 实现（排班面已退役），实测：{defs}——"
        "有实现即说明排班回退口径回流"
    )


def test_守卫未失效_旧实现在UTC下确实错一天():
    """反例自证：若把实现改回旧口径，本守卫必须能抓到（否则是假绿）。"""
    old = "function weekdayOf(date){const d=new Date(date+'T00:00:00+08:00');const w=d.getDay();return w===0?7:w;}"
    js = old + "\nconsole.log(weekdayOf('2026-09-17'));"
    assert _run_node(js, "UTC") == "3", "旧实现在 TZ=UTC 下应为 3（周三，错一天）"
    assert _run_node(js, "Asia/Shanghai") == "4", "旧实现在东八下侥幸为 4——这正是本机测不出、生产才炸的原因"


# ── U-W-29：admin-web 时间解析东八口径 ───────────────────────────────────────

def test_time_utils_裸串按东八解析():
    src = _read(_TIME)
    assert re.search(r"BARE_DT\s*=", src), "time.ts 应有东八裸串识别（BARE_DT）"
    assert "new Date(iso);" not in src.replace(" ", ""), (
        "time.ts 仍在裸解析 `new Date(iso)` —— 东八裸串会被按浏览器本地时区解释"
    )
    assert "east8(" in src, "展示应统一走 east8() 东八墙钟取值"


def test_time_utils_日界按东八而非浏览器时区():
    src = _read(_TIME)
    assert "Date.UTC(" in src, "fmtRelative 的跨日判定应基于东八日界（Date.UTC + east8 字段）"
    # 本地取时字段（getHours/getDate/getFullYear）不得出现在展示路径
    assert not re.search(r"\bd\.get(Hours|Date|FullYear)\(", src), (
        "fmtFull/fmtRelative 仍在用本地时区取字段（d.getHours() 等）"
    )


def test_守卫未失效_裸串本地解析与东八确实不同():
    """反例自证：证明 U-W-29 修的是真差异，不是无病呻吟。"""
    js = (
        "const local=new Date('2026-09-17 12:00:00').getTime();"
        "const e8=new Date('2026-09-17T12:00:00+08:00').getTime();"
        "console.log((local-e8)/3600000);"
    )
    assert _run_node(js, "UTC") == "8", "TZ=UTC 下裸串按本地解释应偏 8 小时"


# ── U-P2-14：核验页四层门控一致 ──────────────────────────────────────────────

def _nav_perm(path):
    """nav-config.ts 中某 path 的 perm（菜单层 + 路由层同源：permissionForPath 由 navs 推导）。"""
    src = _read(_NAV)
    m = re.search(r"\{\s*path:\s*'" + re.escape(path) + r"'[^\n]*\}", src)
    assert m, f"nav-config.ts 未找到 {path} 条目"
    p = re.search(r"perm:\s*'([^']+)'", m.group(0))
    assert p, f"{path} 菜单项未声明 perm"
    return p.group(1)


def _action_perm(action):
    """取 action 的 perms 键。

    注意：registry.ts 里有**两张同名表**——ACTION_META 权限表（带 auth/perms）与
    路由绑定表（`'x': { module: Ctrl, method: 'y' }`，无 perms）。只认带 perms 的那条，
    否则会取到路由绑定表而误判「未声明权限」。
    """
    src = _read(_REGISTRY)
    hits = re.findall(r"'" + re.escape(action) + r"':\s*\{[^\n]*\}", src)
    assert hits, f"registry.ts 未找到 {action}"
    for h in hits:
        p = re.search(r"perms:\s*'([^']+)'", h)
        if p:
            return p.group(1)
    raise AssertionError(f"{action} 在 {len(hits)} 处声明中均无 perms（权限表缺失）")


VERIFY_ACTIONS = ["task.manualVerify", "task.escalate.handle"]


def test_核验页_菜单路由层与action层权限键一致():
    """四层门控的核心不变式：菜单(== 路由，同源) ⊇ 按钮 ⊇ action。"""
    nav_perm = _nav_perm("/verify")
    for act in VERIFY_ACTIONS:
        assert _action_perm(act) == nav_perm, (
            f"{act} 的 action 层权限({_action_perm(act)}) 与菜单/路由层({nav_perm}) 不一致 → "
            "看得见点得动但提交 403（U-P2-14 原状）"
        )


def test_核验页_按钮按同一权限键disabled():
    """按钮层：核验/升级两组按钮必须绑定 canVerify（= can('task.manage')）禁用。"""
    src = _read(_VERIFY_VUE)
    assert re.search(r"canVerify\s*=\s*computed\(\(\)\s*=>\s*can\('task\.manage'\)\)", src), (
        "VerifyView 应有 `canVerify = computed(() => can('task.manage'))`"
    )
    # 逐个 Button 块检查：触发写 action 的按钮必须 disabled
    blocks = re.findall(r"<Button\b[^>]*>", src, re.S)
    armed = [b for b in blocks if re.search(r'@click="(manualVerify|handleEscalate)\(', b)]
    assert len(armed) >= 4, f"应扫到核验/升级 4 个写操作按钮，实测 {len(armed)}"
    for b in armed:
        assert ':disabled="!canVerify"' in b, (
            f"写操作按钮未按权限禁用（点了必 403）: {b.strip()[:80]}"
        )


def test_守卫未失效_四层一致性反例可拦截():
    """反例：把菜单键改回 approval.view，菜单/action 不一致必须被抓到。"""
    nav_perm = _nav_perm("/verify")
    assert nav_perm == "task.manage", f"/verify 菜单权限键应为 task.manage，实测 {nav_perm}"
    # 构造不一致：菜单键 vs action 键
    assert _action_perm("task.manualVerify") != "approval.view", (
        "反例构造失败：action 键不应是 approval.view（否则本守卫区分不出不一致）"
    )


# ── U-P2-16：安全响应头 ──────────────────────────────────────────────────────

def _strip_comments(text):
    return "\n".join(re.sub(r"#.*$", "", ln) for ln in text.splitlines())


def _nginx_blocks(text):
    """按大括号配对切块 → [(header, start, end)]。"""
    out, i, n = [], 0, len(text)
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


def test_安全头片段含全部5项():
    src = _read(_NGINX_SECURITY)
    for h in SECURITY_HEADERS:
        assert re.search(r"add_header\s+" + h + r"\s", src), f"安全头片段缺 {h}"
        assert re.search(r"add_header\s+" + h + r"\s[^\n]*always;", src), f"{h} 应带 always（4xx/5xx 也生效）"


def test_每个server块都include安全头片段():
    text = _strip_comments(_read(_NGINX))
    servers = [
        (h, s, e)
        for (h, s, e) in _nginx_blocks(text)
        if h.startswith("server") and "listen 443" in text[s:e]
    ]
    # 只校验 443 业务块：80 端口那几个是纯 `return 301` 跳转，无响应体，无需安全头
    assert len(servers) >= 3, f"应有至少 3 个 443 server 块，实测 {len(servers)}"
    for h, s, e in servers:
        inc = " ".join(_directives(text, s, e).get("include", []))
        assert SNIPPET_BASENAME in inc, f"server 块未 include 安全头片段: {h}"


def test_含add_header的location也必须include片段():
    """nginx add_header 下层覆盖上层：location 里出现任意 add_header，server 级安全头全丢。"""
    text = _strip_comments(_read(_NGINX))
    worst = []
    for h, s, e in _nginx_blocks(text):
        if not h.startswith("location"):
            continue
        d = _directives(text, s, e)
        if "add_header" not in d:
            continue
        inc = " ".join(d.get("include", []))
        if SNIPPET_BASENAME not in inc:
            worst.append(h)
    assert not worst, (
        "以下 location 自带 add_header 却未 include 安全头片段 → 该路径安全头被继承截断: "
        + "; ".join(worst)
    )


def test_部署侧显式注入东八时区():
    src = _read(_DEPLOY)
    lines = [ln for ln in src.splitlines() if "pm2 start" in ln]
    assert len(lines) >= 3, f"应至少 3 处 pm2 start，实测 {len(lines)}"
    for ln in lines:
        assert "TZ=Asia/Shanghai" in ln, f"pm2 启动未显式注入 TZ=Asia/Shanghai: {ln.strip()[:120]}"


def test_部署侧显式设老空间上限():
    """K1（老板 2026-10-09 裁）：app 必须自带 V8 老空间上限，禁回落「物理内存一半」。

    取证 §I/§K＝该机 1,871 MB，默认自适应上限 936 MB（读回 heap_size_limit 1,032 MB）比同刻
    MemAvailable（875—886 MB）还大，而 app 的 oom_score 716 是全场最高（mysqld 有 -900 护着）
    ⇒ 内存紧张时内核必然先挑它。超上限的表现＝V8 抛 OOM 带栈进日志，而不是被 SIGKILL 静默带走。
    """
    src = _read(_DEPLOY)
    assert 'SERVER_MAX_OLD_SPACE_MB="${SERVER_MAX_OLD_SPACE_MB:-512}"' in src, "缺单源常量（缺省 512）"
    lines = [ln for ln in src.splitlines() if "pm2 start" in ln]
    assert len(lines) >= 3, f"应至少 3 处 pm2 start，实测 {len(lines)}"
    for ln in lines:
        assert "--max-old-space-size=${SERVER_MAX_OLD_SPACE_MB}" in ln, (
            f"pm2 启动未拼上老空间上限：{ln.strip()[:160]}"
        )
        # 拼接序＝后出现者胜（生产实算，取证 §K）
        assert ln.index("--max-old-space-size") > ln.index(
            "${NODE_OPTIONS:"
        ), "老空间上限拼在了继承值之前，会被 shared/.env 的旧值顶掉"


def test_守卫未失效_虚构缺头的location会被拦截():
    """反例：给一个自带 add_header 但没 include 的 location，必须被判违规。"""
    sample = "location /x/ {\n add_header X 'y';\n}\n"
    text = _strip_comments(sample)
    hit = []
    for h, s, e in _nginx_blocks(text):
        d = _directives(text, s, e)
        if "add_header" in d and SNIPPET_BASENAME not in " ".join(d.get("include", [])):
            hit.append(h)
    assert hit, "虚构的缺头 location 应被拦截，守卫不应失效"
