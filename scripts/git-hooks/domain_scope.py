#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""domain_scope.py —— 业务域定向回归的**唯一解析实现**（2026-10-01 建）。

职责：给定 staged 变更面，判定「Node 侧（Japa + 小程序逻辑 E2E）该跑什么」。

两个信号并集（缺一必漏，见方案 §4.2）：
  S1 声明式域表 —— canon.d/test-domains.yaml（人工权威）
  S2 自动依赖反查 —— action 权威图（机器权威）：
       改动源文件 → registry.ts 解析出它提供的 action → 扫测试文件得到「哪些测试调了这些 action」
       registry.ts 是 action 注册表单源；测试侧 action token 扫描与 ARCH-16/19 守卫同口径
       （`call('x.y')` / `route('x.y')` / `runOps('x.y')`）。

职责边界（重要）：
  · 本脚本**只管 Node 侧**（Japa spec 集 + 小程序测试集）。pytest 侧的裁剪仍由
    scripts/git-hooks/pytest_scope.py 负责，两者不重叠、不互相吞并。
  · 规则守卫层（L1 生成物新鲜度 / L2 规则守卫）不随域裁剪——那是 pytest_scope 的事。

Fail-closed：源文件既未被域表 triggers 覆盖、又反查不到任何测试 → Japa 落全量并点名该文件。
宁重勿漏：多域命中取并集；命中 full_triggers → 两侧全量。

用法：
  python scripts/git-hooks/domain_scope.py --staged                 # 人类可读摘要
  python scripts/git-hooks/domain_scope.py --staged --emit-dir DIR  # 落盘供 pre-commit 消费
  python scripts/git-hooks/domain_scope.py --list                   # 列域与成员文件
  python scripts/git-hooks/domain_scope.py --staged --json          # 输出 JSON 到 stdout

可注入环境变量（测试用）：
  STAGED_STATUS="M\tpath1,M\tpath2"   —— 覆盖 git diff --name-status（逗号分隔 token）
"""
import fnmatch
import json
import os
import re
import subprocess
import sys
from functools import lru_cache

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DOMAINS_FILE = os.path.join(ROOT, "canon.d", "test-domains.yaml")
REGISTRY_FILE = os.path.join(ROOT, "server", "app", "api", "registry.ts")
CACHE_FILE = os.path.join(ROOT, "scripts", "tmp", "domain-scope-action-cache.json")

# 与 ARCH-16/19 守卫同口径的 action 调用 token（注释剥离由 _strip_comments 负责）
ACTION_CALL_RE = re.compile(r"\b(?:call|route|runOps)\(\s*['\"]([a-zA-Z][a-zA-Z0-9_.]*)['\"]")

# registry.ts：`import * as XxxCtrl from '../controllers/Yyy.js'`
CTRL_IMPORT_RE = re.compile(r"import\s+\*\s+as\s+([A-Za-z0-9_]+)\s+from\s+['\"]([^'\"]+)['\"]")
# registry.ts ACTION_META 条目：`  'action.name': { module: XxxCtrl, method: 'm' },`
META_ENTRY_RE = re.compile(
    r"^\s*'([^']+)'\s*:\s*\{\s*module:\s*([A-Za-z0-9_]+)\s*,\s*method:\s*'([^']+)'"
)
# 本地相对 import：`from '../services/ItemService.js'` / `from './util.js'`
LOCAL_IMPORT_RE = re.compile(r"from\s+['\"](\.[^'\"]+?)\.js['\"]")


# ────────────────────────── 域表加载 ──────────────────────────

def _yaml_load(path):
    try:
        import yaml  # type: ignore
    except ImportError:  # pragma: no cover - 解释器缺 pyyaml 时明确报错，不静默
        raise RuntimeError("domain_scope 需要 pyyaml：请用装有 pyyaml 的解释器运行")
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def load_domains(path=None):
    """读域表（单一事实源）。返回规范化 dict。"""
    data = _yaml_load(path or DOMAINS_FILE) or {}
    domains = data.get("domains") or {}
    norm = {}
    for key, spec in domains.items():
        spec = spec or {}
        norm[key] = {
            "label": spec.get("label") or key,
            "triggers": list(spec.get("triggers") or []),
            "japa": list(spec.get("japa") or []),
            "mp": list(spec.get("mp") or []),
            "pytest_extra": list(spec.get("pytest_extra") or []),
        }
    return {
        "domains": norm,
        "always_japa": list(data.get("always_japa") or []),
        "contract_triggers": list(data.get("contract_triggers") or []),
        "full_triggers": list(data.get("full_triggers") or []),
        "mp_base_triggers": list(data.get("mp_base_triggers") or []),
        "fallback_mp": list(data.get("fallback_mp") or []),
        "fallback_pages": list(data.get("fallback_pages") or []),
    }


# ────────────────────────── glob 与文件系统 ──────────────────────────

def glob_to_re(pattern):
    """把仓库根相对的 glob 编译成正则。

    支持 `**`（跨目录段，含零段）、`*`（段内任意，不跨 `/`）、`?`（单字符）。
    用正则而非 fnmatch：fnmatch 的 `*` 会跨 `/`，`miniprogram/pages/*` 会误配深层文件。
    """
    pat = pattern.replace("\\", "/").strip("/")
    out = []
    i = 0
    while i < len(pat):
        c = pat[i]
        if c == "*":
            if i + 1 < len(pat) and pat[i + 1] == "*":
                # `**/` → 任意层（含零层）；裸 `**` → 任意
                if i + 2 < len(pat) and pat[i + 2] == "/":
                    out.append("(?:.*/)?")
                    i += 3
                    continue
                out.append(".*")
                i += 2
                continue
            out.append("[^/]*")
            i += 1
            continue
        if c == "?":
            out.append("[^/]")
            i += 1
            continue
        out.append(re.escape(c))
        i += 1
    return re.compile("^" + "".join(out) + "$")


def _literal_prefix(pattern):
    """glob 中第一个通配符之前的字面前缀（用于展开时快速剪枝）。"""
    pat = pattern.replace("\\", "/")
    idx = len(pat)
    for ch in ("*", "?", "["):
        i = pat.find(ch)
        if i != -1:
            idx = min(idx, i)
    return pat[:idx]


@lru_cache(maxsize=8192)
def _compiled(pattern):
    """(正则, 字面前缀) —— 缓存编译结果。

    域表展开是「N 个 glob × 全仓受控文件」的笛卡尔积，每次重编正则会退化成秒级；
    前缀剪枝再砍掉绝大多数不相关文件。
    """
    return glob_to_re(pattern), _literal_prefix(pattern)


def match_any(path, patterns):
    """path（仓库根相对）是否命中任一 glob。"""
    p = path.replace("\\", "/")
    for pat in patterns:
        rx, pref = _compiled(pat)
        if pref and not p.startswith(pref):
            continue
        if rx.match(p):
            return True
    return False


def _git_ls_files():
    r = subprocess.run(
        ["git", "-c", "core.quotePath=false", "ls-files"],
        capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        return []
    return [l for l in r.stdout.splitlines() if l.strip()]


def expand_globs(patterns, tracked=None):
    """把 glob 展开成真实存在的受版本控制文件列表（按路径排序）。

    只用 git ls-files 作候选源：既保证「命中的是真文件」，又天然排除 node_modules /
    构建产物（未跟踪），不会因本地脏产物把域表判成有内容。
    """
    files = tracked if tracked is not None else _git_ls_files()
    pairs = [_compiled(p) for p in patterns]
    out = set()
    for f in files:
        for rx, pref in pairs:
            if pref and not f.startswith(pref):
                continue
            if rx.match(f):
                out.add(f)
                break
    return sorted(out)


# ────────────────────────── S2：action 权威图 ──────────────────────────

def _strip_comments(src, is_ts=True):
    """去掉行注释与块注释——防「注释里写了 call('x.y')」被误当真实调用。"""
    if is_ts:
        src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    else:
        src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    src = re.sub(r"^\s*//.*$", "", src, flags=re.M)
    return src


def parse_registry(registry_path=None):
    """解析 registry.ts → (前缀→controller 变量, action→controller 变量, controller 变量→文件)。

    三个注册表各司其职（勿混）：
      · `ACTION_TO_MODULE`  —— **action 前缀** → 预加载 controller（默认 dispatch 走前缀约定）
      · `ACTION_TO_HANDLER` —— 显式覆盖项（snake_case 名、改名 handler、默认前缀推不出的）
      · `ACTION_META`       —— action 全集与鉴权链（不是模块映射，见 route_actions.scan_newside_actions）

    action → controller 的判据＝「先查覆盖表，再按首个 `.` 前缀查默认表」。解析失败返回空，
    由调用方按「反查不到」走 fail-closed，不在此处抛错。
    """
    path = registry_path or REGISTRY_FILE
    if not os.path.isfile(path):
        return {}, {}, {}
    src = _strip_comments(open(path, encoding="utf-8").read(), is_ts=True)

    var_to_file = {}
    for var, rel in CTRL_IMPORT_RE.findall(src):
        var_to_file[var] = rel.replace(".js", ".ts").replace("../", "server/app/")

    prefix_to_ctrl, action_to_ctrl = {}, {}
    block = None
    for line in src.split("\n"):
        if "export const ACTION_TO_MODULE" in line:
            block = "prefix"
            continue
        if "export const ACTION_TO_HANDLER" in line:
            block = "handler"
            continue
        if block and line.strip().startswith("}"):
            block = None
            continue
        if block == "prefix":
            m = re.match(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z0-9_]+)\s*,", line)
            if m:
                prefix_to_ctrl[m.group(1)] = m.group(2)
        elif block == "handler":
            m = META_ENTRY_RE.match(line)
            if m:
                action_to_ctrl[m.group(1)] = m.group(2)
    return prefix_to_ctrl, action_to_ctrl, var_to_file


def action_to_controller(action, prefix_to_ctrl, action_to_ctrl):
    """action → controller 变量名（覆盖表优先，其次首个 `.` 前缀的默认表）。"""
    if action in action_to_ctrl:
        return action_to_ctrl[action]
    return prefix_to_ctrl.get(action.split(".")[0])


def all_registered_actions():
    """action 全集 —— 复用 ARCH-16/19 守卫的同一扫描实现（scripts/lib/route_actions.py），
    避免本模块再长一个口径。导入失败时回退到本地解析 ACTION_META。"""
    lib = os.path.join(ROOT, "scripts", "lib")
    if lib not in sys.path:
        sys.path.insert(0, lib)
    try:
        from route_actions import scan_newside_actions  # type: ignore
        got = scan_newside_actions(REGISTRY_FILE)
        if got:
            return set(got)
    except Exception:
        pass
    path = REGISTRY_FILE
    if not os.path.isfile(path):
        return set()
    src = _strip_comments(open(path, encoding="utf-8").read(), is_ts=True)
    out, in_block = set(), False
    for line in src.split("\n"):
        if "const ACTION_META" in line:
            in_block = True
            continue
        if in_block:
            if line.strip().startswith("}"):
                break
            m = re.match(r"^\s*'([^']+)'\s*:\s*\{", line)
            if m:
                out.add(m.group(1))
    return out


def parse_local_imports(src_file, tracked=None):
    """某 TS 文件**静态 import 的仓库内本地模块**（仓库根相对）。

    只认 `./` `../` 相对导入：本仓 controller 对 service / transformer / validator / util
    一律用相对路径 + `.js` 后缀（TS 的 NodeNext 写法），故一条正则即可覆盖全部本地依赖，
    无需为每个子目录各写一条（那是漂移源）。
    """
    abspath = os.path.join(ROOT, src_file)
    if not os.path.isfile(abspath):
        return set()
    src = _strip_comments(open(abspath, encoding="utf-8").read(), is_ts=True)
    base = os.path.dirname(src_file)
    out = set()
    for rel in LOCAL_IMPORT_RE.findall(src):
        cand = os.path.normpath(os.path.join(base, rel + ".ts")).replace("\\", "/")
        if not cand.startswith("server/"):
            continue
        if tracked is None or cand in tracked:
            out.add(cand)
    return out


def build_source_action_map(tracked=None, depth=2):
    """源文件（仓库根相对）→ 它负责的 action 集合。

    从 controller 出发沿**本地 import 图**向外扩 depth 层：
      第 1 层 = controller 直接 import 的 service / transformer / validator / util
      第 2 层 = 第 1 层再 import 的（典型：service → model）
    depth 设 2 是因为本仓最深链路就是 controller → service → model；再深会引入大量
    与本次改动无关的公共依赖，把裁剪面撑回全量（得不偿失）。
    """
    prefix_to_ctrl, action_to_ctrl, var_to_file = parse_registry()
    actions = all_registered_actions()
    if not actions or not var_to_file:
        return {}
    ctrl_actions = {}
    for action in actions:
        ctrl = action_to_controller(action, prefix_to_ctrl, action_to_ctrl)
        f = var_to_file.get(ctrl) if ctrl else None
        if f:
            ctrl_actions.setdefault(f, set()).add(action)
    src_map = {}
    for ctrl_file, acts in ctrl_actions.items():
        frontier = {ctrl_file}
        seen = {ctrl_file}
        src_map.setdefault(ctrl_file, set()).update(acts)
        for _ in range(max(0, depth)):
            nxt = set()
            for f in frontier:
                for dep in parse_local_imports(f, tracked):
                    if dep in seen:
                        continue
                    seen.add(dep)
                    nxt.add(dep)
                    src_map.setdefault(dep, set()).update(acts)
            frontier = nxt
            if not frontier:
                break
    return src_map


def _corpus_hash(paths):
    """语料内容哈希（sha256 of path+bytes）——mtime 不参与（内容变才失效）。"""
    import hashlib
    h = hashlib.sha256()
    for p in sorted(paths):
        abspath = os.path.join(ROOT, p)
        try:
            with open(abspath, "rb") as f:
                h.update(p.encode())
                h.update(f.read())
        except OSError:
            continue
    return h.hexdigest()


def scan_test_action_calls(tracked=None, use_cache=True):
    """测试文件 → 被调 action 集合（S2 的测试侧）。

    缓存按**语料内容哈希**失效（不是 mtime）——mtime 会让「checkout 后内容未变」
    误判为脏，也会让「同秒改动」漏判。语料＝全部 spec/test 文件。
    """
    files = tracked if tracked is not None else _git_ls_files()
    corpus = sorted(
        f for f in files
        if (f.startswith("server/tests/") and f.endswith(".spec.ts"))
        or (f.startswith("tests/miniprogram/") and f.endswith(".test.js"))
    )
    key = _corpus_hash(corpus)
    if use_cache and os.path.isfile(CACHE_FILE):
        try:
            cached = json.load(open(CACHE_FILE, encoding="utf-8"))
            if cached.get("key") == key:
                return {k: set(v) for k, v in cached.get("calls", {}).items()}
        except Exception:
            pass
    calls = {}
    for f in corpus:
        try:
            src = _strip_comments(open(os.path.join(ROOT, f), encoding="utf-8").read())
        except OSError:
            continue
        hits = set(ACTION_CALL_RE.findall(src))
        if hits:
            calls[f] = hits
    if use_cache:
        try:
            os.makedirs(os.path.dirname(CACHE_FILE), exist_ok=True)
            json.dump({"key": key, "calls": {k: sorted(v) for k, v in calls.items()}},
                      open(CACHE_FILE, "w", encoding="utf-8"))
        except OSError:
            pass
    return calls


def reverse_lookup_tests(changed_sources, tracked=None, cache=True):
    """S2 反查：改动的源文件 → 直接消费它的测试文件集合。

    返回 (tests, unresolved)：unresolved 是「反查不到任何 action」的源文件。
    """
    src_map = build_source_action_map(tracked)
    calls = scan_test_action_calls(tracked, use_cache=cache)
    actions = set()
    unresolved = []
    for f in changed_sources:
        got = src_map.get(f)
        if got:
            actions |= got
        else:
            unresolved.append(f)
    tests = set()
    if actions:
        for tf, acts in calls.items():
            if acts & actions:
                tests.add(tf)
    return tests, unresolved


# ────────────────────────── 主判定 ──────────────────────────

def staged_files(injected=None):
    """返回 [(status, path)]。injected 形如 "M\\tpath,M\\tpath"。"""
    raw = injected if injected is not None else os.environ.get("STAGED_STATUS", "")
    if raw and raw.strip():
        out = []
        for tok in raw.split(","):
            tok = tok.strip()
            if not tok:
                continue
            if "\t" in tok:
                st, _, p = tok.partition("\t")
                out.append((st.strip()[:1] or "M", p.strip()))
            else:
                out.append(("M", tok))
        return out
    r = subprocess.run(
        ["git", "-c", "core.quotePath=false", "diff", "--cached", "--name-status"],
        capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        return []
    out = []
    for line in r.stdout.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        st = parts[0][0] if parts else "M"
        p = parts[1] if len(parts) > 1 else parts[0]
        if len(parts) > 2:
            p, st = parts[2], "M"
        out.append((st, p))
    return out


def _page_dir(path):
    """miniprogram/pages/<dir>/... → 'miniprogram/pages/<dir>'；非页面返回 None。"""
    p = path.replace("\\", "/")
    m = re.match(r"^miniprogram/pages/([^/]+)/", p)
    return "miniprogram/pages/%s" % m.group(1) if m else None


def resolve(files, table=None, tracked=None, use_cache=True):
    """核心判定。files=[(status,path)] → 决策 dict。"""
    table = table or load_domains()
    tracked = tracked if tracked is not None else set(_git_ls_files())

    domains = table["domains"]
    # 预展开：每条 glob → 真实文件（一次展开，后续判定只做集合运算）
    dom_japa = {k: set(expand_globs(v["japa"], sorted(tracked))) for k, v in domains.items()}
    dom_mp = {k: set(expand_globs(v["mp"], sorted(tracked))) for k, v in domains.items()}

    paths = [p for _, p in files]
    # 只关注影响 Node 侧的面：文档 / 临时产物 / 前端产物不影响
    relevant = [p for p in paths if not (p.endswith(".md") or p.startswith("outputs/")
                                        or p.startswith("scripts/tmp/"))]

    full_hit = [p for p in relevant if match_any(p, table["full_triggers"])]
    contract_hit = [p for p in relevant if match_any(p, table["contract_triggers"])]
    server_files = [p for p in relevant if p.startswith("server/") and p.endswith(".ts")]
    mp_test_staged = [p for p in relevant
                      if p.startswith("tests/miniprogram/") and p.endswith(".test.js")]
    page_dirs = sorted({d for d in (_page_dir(p) for p in relevant) if d})

    # —— 域命中（S1）——
    hit_domains = set()
    for key, spec in domains.items():
        if any(match_any(p, spec["triggers"]) for p in relevant):
            hit_domains.add(key)
    # 纯 pytest 域（japa/mp 皆空、pytest_extra 非空，现仅 process）额外按**全 staged 面**判
    # 命中：其触发面含 .md（如 docs/system/待办.md），而 relevant 过滤掉了 .md——待办类文档
    # 改动正是 K4 降档要捞回该族的那条路。该域 japa/mp 集为空，加入 hit_domains 对 Node 侧
    # 选择零影响（并集里不引入任何 spec/mp 文件），只影响 meta.json["domains"] → pytest 附加。
    for key, spec in domains.items():
        if key in hit_domains or spec["japa"] or spec["mp"] or not spec["pytest_extra"]:
            continue
        if any(match_any(p, spec["triggers"]) for p in paths):
            hit_domains.add(key)

    # —— Japa 判定 ——
    # 顺序要紧：全量触发面**先判且无条件**——裁剪逻辑自身变了，就不该再问「有没有 server 改动」。
    japa = {"mode": "skip", "files": [], "reason": "无 server/ 改动"}
    has_server_face = bool(server_files) or any(p.startswith("server/") for p in relevant)
    if full_hit:
        japa = {"mode": "full", "files": [],
                "reason": "命中全量触发面：%s" % ", ".join(full_hit[:3])}
    elif has_server_face:
        if contract_hit:
            japa = {"mode": "full", "files": [],
                    "reason": "命中契约面（Japa 不裁剪）：%s" % ", ".join(contract_hit[:3])}
        else:
            sel = set()
            for key in hit_domains:
                sel |= dom_japa.get(key, set())
            sel |= set(expand_globs(table["always_japa"], sorted(tracked)))
            s2_tests, s2_unresolved = reverse_lookup_tests(server_files, sorted(tracked), use_cache)
            sel |= {t for t in s2_tests if t.endswith(".spec.ts")}
            # 「未归类」必须是**两个信号都没接住**的文件：被任一域 triggers 覆盖的文件已由 S1
            # 解析（如 models/ 不在 action 图上，但已在域表 triggers 里显式声明）——把它算作
            # 未归类会让任何 model 改动无谓升成全量，正是本方案要消灭的那种浪费。
            unresolved = [f for f in s2_unresolved
                          if not any(match_any(f, spec["triggers"]) for spec in domains.values())]
            if unresolved:
                japa = {"mode": "full", "files": [],
                        "reason": "以下 server 源文件既未收录域表 triggers、action 反查也无命中 → 全量：%s"
                                  % ", ".join(sorted(unresolved)[:5])}
            elif not sel:
                japa = {"mode": "full", "files": [],
                        "reason": "域内 spec 集为空 → 全量兜底"}
            else:
                japa = {"mode": "files", "files": sorted(sel),
                        "reason": "域=%s" % ",".join(sorted(hit_domains))}

    # —— 小程序判定 ——
    mp_base_hit = [p for p in relevant if match_any(p, table["mp_base_triggers"])]
    mp = {"mode": "skip", "files": [], "reason": "无小程序触发面"}
    if full_hit or mp_base_hit:
        mp = {"mode": "full", "files": [],
              "reason": "命中全量触发面：%s"
                        % ", ".join((full_hit or mp_base_hit)[:3])}
    else:
        sel = set(mp_test_staged)
        page_fallback = False
        for d in page_dirs:
            owners = [k for k, spec in domains.items() if match_any(d + "/", spec["triggers"])]
            if owners:
                for k in owners:
                    sel |= dom_mp.get(k, set())
            else:
                # 未归域页面（含显式 fallback_pages）→ 通用渲染冒烟兜底，不升档
                page_fallback = True
                sel |= set(expand_globs(table["fallback_mp"], sorted(tracked)))
        if sel:
            mp = {"mode": "files", "files": sorted(sel),
                  "reason": ("页面未归域→通用冒烟兜底" if page_fallback else
                             "域=%s" % ",".join(sorted(hit_domains)) if hit_domains else "staged 测试文件")}

    # —— 档位（可观测用；判定本身已由上面两条独立决定）——
    if full_hit:
        tier = 3
    elif mp_base_hit or japa["mode"] == "full" or mp["mode"] == "full":
        tier = 2
    elif japa["mode"] == "files" or mp["mode"] == "files":
        tier = 1
    else:
        tier = 0

    return {
        "tier": tier,
        "tier_label": {0: "T0 快速", 1: "T1 迭代", 2: "T2 集成", 3: "T3 全量"}[tier],
        "domains": sorted(hit_domains),
        "japa": japa,
        "mp": mp,
        "full_triggers_hit": sorted(full_hit),
        "contract_triggers_hit": sorted(contract_hit),
        "mp_base_triggers_hit": sorted(mp_base_hit),
        "unclassified_pages": sorted(d for d in page_dirs if d not in table["fallback_pages"]
                                     and not any(match_any(d + "/", s["triggers"])
                                                 for s in domains.values())),
        "staged_count": len(paths),
    }


def emit(res, emit_dir):
    """落盘供 pre-commit 消费（同时作为门禁决策留痕）。"""
    os.makedirs(emit_dir, exist_ok=True)
    with open(os.path.join(emit_dir, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=2)
    # JAPA_FILES 需要相对 server/ 的路径（run_japa.ts 从 server/ 解析）
    # newline="\n" 是 Windows 侧的必要项：缺它落盘成 CRLF，下游两种消费法各炸一种——
    #   `run-domain-tests.sh` 的 `tr '\n' ' '` 把 `\r` 留在路径里 ⇒ `node --test` 报 Could not find；
    #   pre-commit 的 `grep -E '\.test\.js$'` 因行尾多一枚 `\r` 恒不匹配 ⇒ 域内 MP 文件被**静默丢光**（假绿）。
    with open(os.path.join(emit_dir, "japa.txt"), "w", encoding="utf-8", newline="\n") as f:
        for p in res["japa"]["files"]:
            f.write(p[len("server/"):] if p.startswith("server/") else p)
            f.write("\n")
    with open(os.path.join(emit_dir, "mp.txt"), "w", encoding="utf-8", newline="\n") as f:
        for p in res["mp"]["files"]:
            f.write(p + "\n")
    with open(os.path.join(emit_dir, "japa_mode.txt"), "w", encoding="utf-8") as f:
        f.write(res["japa"]["mode"])
    with open(os.path.join(emit_dir, "mp_mode.txt"), "w", encoding="utf-8") as f:
        f.write(res["mp"]["mode"])
    with open(os.path.join(emit_dir, "tier.txt"), "w", encoding="utf-8") as f:
        f.write(str(res["tier"]))


def _print_human(res):
    print("档位：%s" % res["tier_label"])
    print("命中域：%s" % (", ".join(res["domains"]) or "（无）"))
    print("Japa：%s（%s）%s" % (
        res["japa"]["mode"], res["japa"]["reason"],
        "共 %d 件" % len(res["japa"]["files"]) if res["japa"]["files"] else ""))
    print("小程序：%s（%s）%s" % (
        res["mp"]["mode"], res["mp"]["reason"],
        "共 %d 件" % len(res["mp"]["files"]) if res["mp"]["files"] else ""))
    if res["unclassified_pages"]:
        print("未归域页面（走通用冒烟兜底）：%s" % ", ".join(res["unclassified_pages"]))


def _cmd_list(table):
    tracked = sorted(_git_ls_files())
    for key, spec in table["domains"].items():
        j = expand_globs(spec["japa"], tracked)
        m = expand_globs(spec["mp"], tracked)
        print("%-12s %-14s japa=%d mp=%d pytest_extra=%d"
              % (key, spec["label"], len(j), len(m), len(spec["pytest_extra"])))
    print("%-12s %-14s %d 件" % ("(always)", "跨域常驻 spec", len(expand_globs(table["always_japa"], tracked))))
    print("%-12s %-14s %d 件" % ("(fallback)", "页面通用冒烟", len(expand_globs(table["fallback_mp"], tracked))))


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    table = load_domains()
    if "--list" in argv:
        _cmd_list(table)
        return 0
    if "--staged" not in argv and "--all-staged" not in argv:
        print(__doc__.strip().splitlines()[0])
        print("用法：--staged [--emit-dir DIR] [--json] | --list")
        return 2
    res = resolve(staged_files())
    if "--json" in argv:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        _print_human(res)
    if "--emit-dir" in argv:
        emit(res, argv[argv.index("--emit-dir") + 1])
    return 0


if __name__ == "__main__":
    sys.exit(main())
