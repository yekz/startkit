# -*- coding: utf-8 -*-
"""生产端点（域名 / 主机名 / 证书目录）单源守卫 —— 待办 AUD2-P1-8 的域名半边。

## 为什么是这个形态

端口半边（2026-09-17）走的是「canon 真值 + 消费方字面比对守卫」。域名半边按老板裁的
路线 A10①「canon 生成物派生三端 config + nginx + 新鲜度守卫」落地，并按消费方能不能
`import` 分两条路：

  · 代码侧（可 import）= **派生**：`tools/gen_endpoints.py` 从 `canon.d/env.yaml` 产两份
    生成物，`server/config/cors.ts`、`server/tests/cors.spec.ts`、`miniprogram/config.ts`
    一律 import 生成物，源码里不再出现域名字面量。
  · 模板侧（无法 import：nginx conf、`admin-web/index.html` 的 CSP meta、`scripts/*.sh`）
    = **比对守卫**：把整份 nginx 模板改成生成物会动到线上发布物形态，风险与收益不对等，
    故模板留在原地，由本守卫逐处钉「出现的主机名必须已登记 + 出现的 URL 必须等于 canon 派生值」。

真值/派生分工（与 `canon.d/env.yaml` 头部注释同口径，两处不得漂移）：
  源 = `backend.productionBaseUrl`、`admin.productionBaseUrl`、`hosts.{apex,www,app}`、`certDirPrefix`
  派生 = api/admin 裸主机名（剥协议）、scheme（取协议段）、`app`/`apex` 的 origin、
         证书目录（`certDirPrefix + "/" + apex`）、生产 CORS 白名单

## 守卫清单（失败即红）

  E1 主机名登记闸：扫描面内每个「canon 登记主机或其子域」字面量必须 ∈ canon 主机集（含 apex 本身）。
  E2 origin 形态闸：`<scheme>://<我方 host>` 的 scheme 必须是 canon 协议（或 `ws`/`wss` 派生形态），
     且 nginx `return 301` 的目标 origin 必须是 canon 派生 origin 之一。
  E3 生成物新鲜度：两份 canon-endpoints 生成物必须与 `gen_endpoints.render_*()` 逐字节相同
     （幂等 + 禁手改；同 G-2① 口径，但用只读比对，不篡改真实文件 → 不进串行清单）。
  E4 消费方派生闸 + 具名例外台账：见 `CONSUMER_LEDGER`。代码侧消费方必须 import 生成物且
     **零域名字面量**；模板侧消费方必须在台账里具名（带理由）并含齐 canon 派生的必要串。
     台账同时反向拦僵尸：已登记的模板若不再含任何域名 ⇒ 红（例外不得只增不减）。
  E5 nginx server_name 全集闸：模板里 `server_name` 的 token 集（去 `_` 通配）必须**等于**
     canon 主机集——少一个 = 该域没接线，多一个 = 未登记主机对外开服。

## 守卫的守卫

每条扫描型判据都配 `*_catches_violation`：把伪造样本喂给**同一个纯函数**断言它报错
（同族范式见本文件端口单源节）。

扫描面口径（不扫文档叙述）：`server/` `miniprogram/` `admin-web/` `scripts/` `tools/` `canon.d/`
`packages/` 下的代码/模板/脚本；文档里的裸域名副本归 `tools/check_doc_drift.py` 管（活文档
须行内指向 ENV_REFERENCE），两套守卫职责不重叠。
"""
import os
import re
import sys

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
import gen_endpoints  # noqa: E402  （派生口径唯一实现，守卫与生成器共用）

# ── 扫描面口径 ────────────────────────────────────────────────────────────────
SCAN_ROOTS = ("server", "miniprogram", "admin-web", "scripts", "tools", "canon.d", "packages")
SCAN_EXTS = (".ts", ".js", ".cjs", ".mjs", ".vue", ".html", ".conf", ".sh", ".yaml", ".yml", ".json")
PRUNE_DIRS = {
    "node_modules", "miniprogram_npm", "dist", "build", ".build", ".adonisjs", "tmp",
    "outputs", "archive", "logs", "backups", "__pycache__", ".git", "reports",
}
# 真值源自身与生成物不进「消费方」判定：
#   canon.d/env.yaml = 域名真值；*.generated.* = 由 E3 新鲜度闸单独钉
EXEMPT_PATHS = {"canon.d/env.yaml"}
EXEMPT_NAME_MARKS = (".generated.",)

# 主机名字面量由 canon 登记的主机名现算：登记主机本身 + 其任意子域（含拼错的／已下线的
# 子域）。禁在此写死域名后缀：去项目化把 api/admin/app 换到另一族后，写死旧族会让
# 本守卫静默变空壳（僵尸例外 + 守卫的守卫同时失明）。
# 只认「登记主机及其子域」而非整族：example.com 族里 cdn. / temp. 等是泛型测试夹具，
# 并非生产端点；整族匹配会把它们误判成未登记主机。
def _host_suffix_from_canon():
    hosts = sorted(gen_endpoints.facts()["hosts"].values(), key=lambda h: (-len(h), h))
    assert len(hosts) == 5 and all("." in h for h in hosts), \
        "canon 主机名集合异常，端点守卫拒绝对空/残缺集扫描：%s" % hosts
    # 三标签及以上（api. / admin. / app. / www. 这类子域型主机）：其任意子域也算我方，
    # 拼错的／已下线的子域才能被 E1 抓出来。两标签 apex 只精确匹配：apex 一旦落在
    # example.com 这类 RFC 保留域上，「整段前缀展开」会把 cdn.／temp. 等泛型测试夹具
    # 误判成未登记主机（样板域与夹具域同名，靠此处区分）。
    deep = [h for h in hosts if h.count(".") >= 2]
    alts = "|".join(re.escape(h) for h in deep)
    exact = "|".join(re.escape(h) for h in hosts)
    if not alts:
        return r"(?:%s)" % exact
    return r"(?:[A-Za-z0-9-]+\.)+(?:%s)|(?:%s)" % (alts, exact)


HOST_SUFFIX = _host_suffix_from_canon()
HOST_RE = re.compile(r"(?<![A-Za-z0-9.-])(" + HOST_SUFFIX + r")(?![A-Za-z0-9.-])")
# `<scheme>://<我方 host>`：scheme 判据拦「生产脚本里写 http://」这类协议降级
ORIGIN_RE = re.compile(r"\b([a-zA-Z][a-zA-Z0-9+.-]*)://(" + HOST_SUFFIX + r")(?![A-Za-z0-9.-])")
REDIRECT_RE = re.compile(r"return\s+301\s+([a-zA-Z][a-zA-Z0-9+.-]*)://([A-Za-z0-9._-]+)")
SERVER_NAME_RE = re.compile(r"server_name\s+([^;]*);")


def canon_facts():
    """canon.d/env.yaml → 派生事实字典（与生成器同源，守卫不另算一遍）。"""
    return gen_endpoints.facts()


def registered_hosts(f=None):
    """canon 登记 + 派生的全部合法主机名。"""
    f = f or canon_facts()
    return set(f["hosts"].values())


def legal_schemes(f=None):
    """合法协议段：canon URL 的协议 + ws/wss（CSP connect-src 里同域 websocket 的派生写法）。
    """
    f = f or canon_facts()
    return {f["scheme"], "ws", "wss"}


def known_origins(f=None):
    """canon 派生出的完整 origin 集合（nginx 301 目标只能落在这里）。"""
    f = f or canon_facts()
    return set(f["origins"].values())


# ── 判据纯函数（文本入、违规列表出；伪造样本共用同一函数）────────────────────
def find_host_literals(text):
    """一段文本里出现的全部我方主机名字面量。"""
    return set(HOST_RE.findall(text))


def check_hosts(text, hosts):
    """E1：返回「未登记主机名」清单（含拼错的子域、已删的老域）。"""
    return sorted(find_host_literals(text) - set(hosts))


def check_origin_schemes(text, hosts, schemes):
    """E2a：`scheme://我方host` 里 host 未登记、或 scheme 非 canon 协议（含 ws/wss）→ 违规。"""
    bad = []
    for scheme, host in ORIGIN_RE.findall(text):
        if host not in hosts:
            bad.append("未登记主机 %s://%s" % (scheme, host))
        elif scheme not in schemes:
            bad.append("协议降级/未知协议 %s://%s（canon 协议见 env.yaml）" % (scheme, host))
    return sorted(set(bad))


def check_redirect_targets(text, origins, schemes):
    """E2b：nginx `return 301 <origin>` 的目标必须落在 canon 派生 origin 集合内。"""
    bad = []
    for scheme, host in REDIRECT_RE.findall(text):
        origin = "%s://%s" % (scheme, host)
        if origin not in set(origins):
            bad.append("301 目标不是 canon 派生 origin：%s" % origin)
    return sorted(set(bad))


def check_nginx_server_names(text, hosts):
    """E5：`server_name` 的 token 集（去 nginx 通配 `_`）必须等于 canon 主机集（双向）。"""
    found = set()
    for chunk in SERVER_NAME_RE.findall(text):
        for token in chunk.split():
            if token in ("_", "-"):
                continue
            found.add(token)
    missing = sorted(set(hosts) - found)
    extra = sorted(found - set(hosts))
    bad = []
    if missing:
        bad.append("canon 主机未出现在 server_name（该域没接线）：%s" % missing)
    if extra:
        bad.append("server_name 出现未登记主机（对外开了没登记的域）：%s" % extra)
    return bad


def check_generated_fresh(disk_text, rendered_text, rel):
    """E3：盘上生成物与 render 输出逐字节比对（返回违规串，空 = 一致）。"""
    if disk_text == rendered_text:
        return []
    return ["%s 与 gen_endpoints.render_*() 输出不一致（跑 canon_orchestrator --all 重编，勿手改）" % rel]


# ── E4 具名例外台账（域名消费方唯一登记面；禁「基线 N 条」式计数）───────────────
# kind:
#   template  模板/脚本类：无法 import，允许携带字面量；必须含齐 require_facts 的 canon 派生串
#   narrative 代码注释里的示例 URL：允许携带，同样按 require_facts 钉值
# require_facts 的取值键由 canon_facts() 现算（见 _fact_values），台账不抄字面量。
CONSUMER_LEDGER = {
    "server/config/cors.ts": (
        "derived", "生产 CORS origin 白名单由 canon-endpoints 生成物派生", ()),
    "server/tests/cors.spec.ts": (
        "derived", "预检用例的 Origin 样本取生成物（域名轮换后恒为白名单成员）", ()),
    "miniprogram/config.ts": (
        "derived", "trial/release 的 apiBase 生产分支取生成物 PROD_API_BASE", ()),
    "admin-web/index.html": (
        "template", "CSP meta 是构建期静态 HTML，无 import 通道；connect-src 只能是字面量",
        ("api_origin",)),
    "scripts/ssl-app.conf": (
        "template", "nginx 站点模板属线上发布物形态（改生成物 = 动发布链），走比对守卫",
        ("api_origin", "admin_origin", "cert_dir")),
    "scripts/nginx-security-headers.conf": (
        "template", "nginx 安全头片段（CSP Report-Only）同上", ("api_origin",)),
    "scripts/ecs-finalize.sh": (
        "template", "ECS 首次装配脚本：证书目录与健康检查 URL 均为 shell 字面量",
        ("cert_dir", "api_health")),
    "scripts/ecs-hardening.sh": (
        "template", "ECS 硬化脚本 CERT_DIR 默认值为 shell 字面量", ("cert_dir",)),
    "scripts/deploy-ecs.sh": (
        "template", "发布脚本注释点名的 vhost（nginx root 指向说明），属叙述性锚点",
        ("admin_host", "apex_host")),
    "server/config/static.ts": (
        "narrative", "注释里的静态资源示例 URL（非消费路径，host 仍须等于 canon 派生值）",
        ("api_origin",)),
}


def _fact_values(f):
    """台账 require_facts 的取值表（全部由 canon 现算，本件不写任何域名串）。"""
    hosts, origins = f["hosts"], f["origins"]
    return {
        "api_origin": origins["api"],
        "admin_origin": origins["admin"],
        "app_origin": origins["app"],
        "apex_origin": origins["apex"],
        "api_host": hosts["api"],
        "admin_host": hosts["admin"],
        "apex_host": hosts["apex"],
        "www_host": hosts["www"],
        "app_host": hosts["app"],
        "cert_dir": f["cert_dir"],
        "api_health": origins["api"] + "/health",
    }


def generated_artifacts():
    """(仓库相对路径, 生成器渲染函数名) —— E3 新鲜度闸的对象。"""
    return (
        (os.path.join("server", "app", "services", "lib", "canon-endpoints.generated.ts"),
         "render_server_ts"),
        (os.path.join("miniprogram", "utils", "canon-endpoints.generated.ts"),
         "render_miniprogram_ts"),
    )


def _is_exempt(rel):
    if rel in EXEMPT_PATHS:
        return True
    base = rel.rsplit("/", 1)[-1]
    return any(mark in base for mark in EXEMPT_NAME_MARKS)


def _ctx(f=None):
    """判据上下文（全部由 canon 现算，本件不落地任何域名串）。"""
    f = f or canon_facts()
    return {
        "facts": f,
        "hosts": registered_hosts(f),
        "schemes": legal_schemes(f),
        "origins": known_origins(f),
        "values": _fact_values(f),
    }


NGINX_SITE_TEMPLATE = "scripts/ssl-app.conf"


def evaluate_file(rel, text, ctx):
    """单文件判据纯函数（E1 + E2 + E4 + E5 合一）：返回违规描述列表。

    `check_consumers`（走真实盘）与「守卫的守卫」（喂伪造样本）共用这一份实现，
    判据永不分叉。
    """
    hosts, schemes = ctx["hosts"], ctx["schemes"]
    values = ctx["values"]
    bad = []
    literals = find_host_literals(text)
    for h in check_hosts(text, hosts):
        bad.append("%s：未登记主机名 %s（要放行先登记进 canon.d/env.yaml → hosts）" % (rel, h))
    for m in check_origin_schemes(text, hosts, schemes):
        bad.append("%s：%s" % (rel, m))
    if rel == NGINX_SITE_TEMPLATE:
        for m in check_redirect_targets(text, ctx["origins"], schemes):
            bad.append("%s：%s" % (rel, m))
        for m in check_nginx_server_names(text, hosts):
            bad.append("%s：%s" % (rel, m))
    entry = CONSUMER_LEDGER.get(rel)
    if entry is None:
        if literals:
            bad.append("%s：出现域名字面量 %s 却未登记进 CONSUMER_LEDGER（要么改派生，"
                       "要么具名带理由入台账）" % (rel, sorted(literals)))
        return bad
    kind, reason, require = entry
    if kind == "derived":
        if literals:
            bad.append("%s：代码侧消费方仍带域名字面量 %s（台账理由：%s）→ 改为 import "
                       "canon-endpoints 生成物" % (rel, sorted(literals), reason))
        return bad
    for key in require:
        if values[key] not in text:
            bad.append("%s：缺少 canon 派生值 %s（=%s）——模板/注释与 canon 漂移"
                       % (rel, key, values[key]))
    if not literals:
        bad.append("%s：已不含任何域名字面量 → 台账例外失效，须从 CONSUMER_LEDGER 摘除（僵尸例外）" % rel)
    return bad


def scan_files():
    """扫描面内的文本文件（仓库相对路径，posix 风格）。"""
    out = []
    for top in SCAN_ROOTS:
        base = os.path.join(ROOT, top)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, files in os.walk(base, topdown=True):
            dirnames[:] = [d for d in dirnames if d not in PRUNE_DIRS]
            for fn in files:
                if not fn.endswith(SCAN_EXTS):
                    continue
                abs_path = os.path.join(dirpath, fn)
                rel = os.path.relpath(abs_path, ROOT).replace(os.sep, "/")
                if not _is_exempt(rel):
                    out.append((rel, abs_path))
    return sorted(out)


def check_consumers(ctx=None):
    """E1+E2+E4+E5 全量判定：对扫描面逐文件跑 `evaluate_file`（空列表 = 通过）。"""
    ctx = ctx or _ctx()
    bad = []
    for rel, abs_path in scan_files():
        bad.extend(evaluate_file(rel, read_text(abs_path), ctx))
    # 台账条目的文件必须真实在盘（发布物改名后例外不得滞留）
    for rel, (kind, _reason, _require) in CONSUMER_LEDGER.items():
        abs_path = os.path.join(ROOT, *rel.split("/"))
        if not os.path.isfile(abs_path):
            bad.append("台账条目 %s 指向的文件不在盘（僵尸例外）" % rel)
    return bad


# ======================================================================
# 正例
# ======================================================================

def test_canon_hosts_registered_and_urls_derivable():
    """canon 侧前提：主机集齐 5 枚、两条 URL 的 host 由剥协议派生、证书目录可拼出。"""
    f = canon_facts()
    assert set(f["hosts"]) == {"api", "admin", "apex", "www", "app"}, (
        "canon 主机集缺项（现值 %s）" % sorted(f["hosts"]))
    assert f["origins"]["api"] == f["scheme"] + "://" + f["hosts"]["api"]
    assert f["origins"]["admin"] == f["scheme"] + "://" + f["hosts"]["admin"]
    assert f["cert_dir"].endswith("/" + f["hosts"]["apex"]), f["cert_dir"]
    assert f["cors_origins"] == [f["origins"]["api"], f["origins"]["app"], f["origins"]["admin"]]


def test_endpoints_generated_are_fresh():
    """E3：两份生成物必须与生成器当前输出逐字节一致（禁手改 / 禁改了 canon 忘重编）。"""
    bad = []
    for rel, func in generated_artifacts():
        abs_path = os.path.join(ROOT, *rel.split("/"))
        assert os.path.isfile(abs_path), "缺生成物 %s（跑 python tools/gen_endpoints.py）" % rel
        with open(abs_path, encoding="utf-8", newline="") as fh:
            disk = fh.read()
        bad.extend(check_generated_fresh(disk, getattr(gen_endpoints, func)(), rel))
    assert not bad, "端点生成物陈旧：\n%s" % "\n".join("  - " + b for b in bad)


def test_code_consumers_import_generated_artifact():
    """E4 正向：三处代码消费方必须真的引用生成物（而不是各自留着字面量）。"""
    for rel in ("server/config/cors.ts", "server/tests/cors.spec.ts", "miniprogram/config.ts"):
        text = read_text(os.path.join(ROOT, *rel.split("/")))
        assert "canon-endpoints.generated" in text, "%s 未引用 canon-endpoints 生成物" % rel
        assert not find_host_literals(text), "%s 仍含域名字面量（应全部走派生）" % rel


def test_endpoint_literals_single_sourced():
    """E1+E2+E4：扫描面内每个域名/origin/301 目标/server_name 都必须等于 canon 派生或已具名登记。"""
    bad = check_consumers()
    assert not bad, (
        "生产端点存在未登记/漂移的硬编码（AUD2-P1-8 域名半边）：\n%s\n"
        "修法：改 canon.d/env.yaml（唯一真值）→ 跑 python tools/canon_orchestrator.py --all；"
        "模板类新消费点须带理由登记进本文件 CONSUMER_LEDGER。"
        % "\n".join("  - " + b for b in bad))


def test_scan_surface_is_live():
    """防空壳：扫描面非空且覆盖台账里的每个具名文件（扫描口径烂掉时判据会恒绿）。"""
    rels = {rel for rel, _ in scan_files()}
    assert rels, "扫描面为空 —— 口径失效（SCAN_ROOTS/SCAN_EXTS/PRUNE_DIRS 被改坏）"
    for rel in CONSUMER_LEDGER:
        assert rel in rels, "台账条目 %s 不在扫描面内（该文件将永远不被检查）" % rel


# ======================================================================
# 守卫的守卫（铁律：每条扫描型断言配 *_catches_violation）
# ======================================================================

def test_hosts_guard_catches_violation():
    """E1 守卫的守卫：未登记子域必须报红，已登记的不得误报。"""
    hosts = registered_hosts()
    assert check_hosts("server_name ghost.app.example.com;", hosts) == [
        "ghost.app.example.com"], "未登记主机未被识别 —— E1 是空壳"
    assert check_hosts("ssl_certificate /etc/nginx/ssl/example.com/fullchain.pem;", hosts) == [], \
        "canon 登记的 apex / 证书目录被误报"
    assert check_hosts("location /api { proxy_pass http://127.0.0.1:1; }", hosts) == [], \
        "无关文本被误判为主机名"


def test_origin_and_redirect_guards_catch_violation():
    """E2 守卫的守卫：协议降级与野 301 目标必须报红。"""
    f = canon_facts()
    hosts, schemes, origins = registered_hosts(f), legal_schemes(f), known_origins(f)
    api_host = f["hosts"]["api"]
    assert check_origin_schemes("curl http://%s/health" % api_host, hosts, schemes) == [
        "协议降级/未知协议 http://%s（canon 协议见 env.yaml）" % api_host
    ], "明文协议未被识别 —— E2a 是空壳"
    assert check_origin_schemes("connect-src 'self' wss://%s" % api_host, hosts, schemes) == [], \
        "wss 派生形态被误拦"
    assert check_origin_schemes("https://api.example.net", hosts, schemes) == [], \
        "非我方域（既非登记主机也非其子域）被误拦（HOST_RE 越界）"
    assert check_redirect_targets("return 301 https://evil.example.com$request_uri;", origins, schemes) == [
        "301 目标不是 canon 派生 origin：https://evil.example.com"
    ], "野 301 目标未被识别"
    assert check_redirect_targets("return 301 %s$request_uri;" % f["origins"]["admin"], origins, schemes) == [], \
        "canon 派生 origin 被误报"


def test_server_name_guard_catches_violation():
    """E5 守卫的守卫：server_name 少一个域 / 多一个域都要红（双向差集）。"""
    hosts = sorted(registered_hosts())
    good = "server_name %s _;" % " ".join(hosts)
    assert check_nginx_server_names(good, hosts) == [], "全集 server_name 被误报"
    missing = "server_name %s;" % " ".join(hosts[:-1])
    assert any("没接线" in b for b in check_nginx_server_names(missing, hosts)), \
        "server_name 漏登记域未被识别 —— E5 是空壳"
    extra = "server_name %s ghost.example.com;" % " ".join(hosts)
    assert any("未登记主机" in b for b in check_nginx_server_names(extra, hosts)), \
        "server_name 多出未登记域未被识别 —— E5 是空壳"


def test_generated_fresh_guard_catches_violation():
    """E3 守卫的守卫：手改生成物一个字符必须报红。"""
    rel, func = generated_artifacts()[0]
    rendered = getattr(gen_endpoints, func)()
    assert check_generated_fresh(rendered, rendered, rel) == [], "一致样本被误报"
    assert check_generated_fresh(rendered + "// 手改\n", rendered, rel), "手改生成物未被识别"
    # 真盘前提：解析确实取到了内容（防空串恒等）
    assert "PROD_CORS_ORIGINS" in rendered, "render 输出异常（生成器与判据脱节）"


def test_consumer_guard_catches_hardcode_and_zombie_exception():
    """E4 守卫的守卫：① 未登记的硬编码点 ② derived 类里复活的字面量
    ③ 模板漂离 canon 派生串 ④ 僵尸例外，四类伪造样本必须全部报红
    （喂给 `evaluate_file` —— 与真实盘判定同一个纯函数，不碰任何仓库文件）。"""
    ctx = _ctx()
    v = ctx["values"]

    unlisted = evaluate_file("admin-web/src/fake.ts", "const u = '%s';" % v["api_origin"], ctx)
    assert any("未登记进 CONSUMER_LEDGER" in b for b in unlisted), \
        "新增硬编码点未被识别 —— E4 是空壳：%s" % (unlisted,)

    derived = evaluate_file("server/config/cors.ts", "const o = ['%s'];" % v["api_origin"], ctx)
    assert any("仍带域名字面量" in b for b in derived), \
        "derived 消费方复活字面量未被识别：%s" % (derived,)

    drifted = evaluate_file("admin-web/index.html",
                            "connect-src 'self' https://%s" % v["app_host"], ctx)
    assert any("缺少 canon 派生值" in b for b in drifted), \
        "模板漂离 canon 值未被识别：%s" % (drifted,)

    zombie = evaluate_file("scripts/ecs-hardening.sh", "mkdir -p /var/log/nginx\n", ctx)
    assert any("僵尸例外" in b for b in zombie), "僵尸例外未被识别：%s" % (zombie,)

    # 同族正例：台账登记到位的写法不得误报（防判据收紧后把正确内容一并拦死）
    ok = evaluate_file("scripts/ecs-hardening.sh",
                       'CERT_DIR="${CERT_DIR:-%s}"\n' % v["cert_dir"], ctx)
    assert ok == [], "canon 一致样本被误报：%s" % (ok,)


def test_derivation_functions_not_empty():
    """守卫的守卫·扫描面有效性：派生函数在真 canon 上必须取出非空结果（否则上述全部判据空转恒绿）。"""
    f = canon_facts()
    assert len(registered_hosts(f)) == 5, sorted(registered_hosts(f))
    assert len(known_origins(f)) == 4, sorted(known_origins(f))
    assert find_host_literals(read_text(os.path.join(ROOT, "canon.d", "env.yaml"))), \
        "canon 源里取不到域名 —— HOST_RE 失效"
