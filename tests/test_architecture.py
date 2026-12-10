# -*- coding: utf-8 -*-
"""架构约束的机器强制层（ratchet 机制，移植自通达信自选深度报告项目 Phase C 设计 1）。

## 为什么有这个文件

工程体系铁律（docs/system/工程纪律手册.md §三）：**规则必须可执行**——写进文档的约束
若无机器守卫，等于不存在。本文件的职责：把 docs/ 里的工程规则翻译成 pytest 断言。
规则若在这里没有对应条目，就视为「未生效」。

## ratchet（棘轮）语义

基线 = 立此文件时的**实测存量**，允许存量继续存在，但**禁止新增**。
每批修复后**必须手动下调基线**（`test_baselines_are_tight` 会强制这件事），
形成不可逆的单向收敛。

为什么不「一律禁止」：一次性改完存量风险极高（通达信 CR4-016 教训：批量机械替换
250 处，语义一字未变，等于修了 0 处）。ratchet 允许存量存在但冻结增量。

## 新增违规时怎么办

不要直接调高基线。基线上调 = 承认架构退化，需在 commit message 说明理由。
正确做法是让新代码走单一来源（原型零外链、SVG 图标、日期口径、归属隔离 ...）。

## 守卫的守卫（设计 4 前置）

每个扫描型守卫必须配一条 `_catches_violation` 必失败用例——喂一个已知违规样本，
断言它确实报错。抓不到说明守卫是空壳（守卫在说谎，比没有守卫更危险）。
"""
import os
import re
import sys

import pytest

from _arch_util import (ROOT, COMPONENTS_RELPATH, EXCLUDE_DIRS, count_matches, prod_py,
                        relpath, read_text)

# ======================================================================
# 规则表：(规则名, 正则, 基线, 单一来源说明, 豁免文件集)
# 基线实测值如下
# ======================================================================
RULES = [
    (
        "原型 HTML 出现外部链接 http(s)://（零外链铁律）",
        r"https?://[^\s\"'<>]*",
        0,
        "原型必须零外链可离线打开（全内联铁律）；外部资源一律本地化",
        set(),
    ),
    (
        "原型 HTML 出现 emoji 图标（图标必须内联 SVG）",
        r"[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F]",
        0,
        "图标一律内联 SVG path，禁止 emoji 当图标；仅约束自包含原型 HTML（admin-web/prototype），"
        "不约束 tools/ 后端、文档与小程序前端（小程序 emoji 为合法 UI 内容，如 📷✅🏪📦）",
        set(),
        True,  # frontend_only：仅原型 HTML 扫描面（test_html_ratchets）生效，排除全仓 .py 与小程序的误伤
    ),
    (
        "原型出现 CDN 域名（unpkg/jsdelivr/cdn.）",
        r"(unpkg\.com|jsdelivr\.net|cdn\.)",
        0,
        "零外部依赖铁律：不引任何 CDN 框架/字体/图表库",
        set(),
    ),
]

# ======================================================================
# 巨型文件行数冻结（移植自通达信设计 5.1：不拆分，只冻结增量）
# 原型页面一旦交付，行数只能减不能增；新内容必须落在新文件。
# [M0 ] 立基线：五页 + 共享 css/js 交付实测行数
# [四期债务首位动作 ] server 条目入表：基线 = 立表当日实测行数，
#   只减不增（拆分/下沉是 DP-01/DP-05 的正解，冻结线只是止盈止损闸）。
#   名单口径 = 第四期审计报告点名件（DP-01 God class 服务 + DP-05 巨型 controller），
#   不做全仓长表；后续批次按 §9 逐批补，补前先拆。
# ======================================================================
FILE_SIZE_BASELINES = {
    "admin-web/prototype/index.html": 225,
    "admin-web/prototype/review.html": 120,
    "admin-web/prototype/reports.html": 155,
    "admin-web/prototype/audit.html": 105,
    "admin-web/prototype/settings.html": 131,
    "admin-web/prototype/css.css": 273,
    "admin-web/prototype/common.js": 195,
    # —— server 侧（2026-09 实测；行数为 ratchet 起点，改动后只能更低）——
    #  合并追平重钉（承 origin/main 51cb9cda 会签逐份回显 TaskService +34／6a3bbfce 凭据随机源
    # TeamMembersController +3；两笔入库时本表尚无 server 条目，故非新增欠账、是把起点钉到合并态真值）
    "server/app/services/TaskService.ts": 2317,            # DP-01（三期 1845 → 持续膨胀的 God class）
    # 【 平台化删积分域】原 "server/app/services/PointsService.ts": 1159（§1 God class
    #   第二梯队）随 PointsService 整档删除——`test_file_size_ratchets` 对缺失文件是静默 skip，
    #   留着即空转条目（同族纪律：名册不留死项），故摘除。
    "server/app/controllers/ApprovalCenterController.ts": 1282,  # DP-05（controller 兼任聚合层）
    "server/app/controllers/TeamMembersController.ts": 886,     # DP-05
    "server/app/controllers/AiController.ts": 399,               # DP-05 点名件（现值已低于报告口径，按现值冻结）
}


def test_architecture_ratchets():
    """每条规则的实际计数不得超过基线。超过=新增违规。

    注：frontend_only 规则（emoji 图标）只在原型 HTML 扫描面（test_html_ratchets）生效，
    不应用于全仓 .py 生产代码——emoji 在文档生成器/后端脚本中无意义，且小程序前端 emoji
    属合法 UI 内容（📷✅🏪📦 等），二者均不约束。
    """
    viol = []
    for rule in RULES:
        name, pat, baseline, why, exempt = rule[:5]
        if len(rule) > 5 and rule[5]:
            continue  # 仅前端，跳过全仓 .py 扫描
        n, offenders = count_matches(pat, exempt)
        if n > baseline:
            viol.append("【%s】%d > 基线 %d（%s）offenders=%s" % (name, n, baseline, why, offenders))
    assert not viol, "架构约束被突破：\n" + "\n".join(viol)


def test_html_ratchets():
    """原型（HTML/CSS/JS）专项守卫：零外链 / 零 emoji 图标 / 零 CDN / 零绝对路径。

    与 RULES 同一 ratchet 机制，只是扫描范围限定 admin-web/prototype 下的
    .html/.css/.js 文件（_arch_util.prod_py 的 exts 扩展，默认 .py 行为不变）。
    """
    proto_root = os.path.join(ROOT, "admin-web", "prototype")
    if not os.path.isdir(proto_root):
        return  # 原型目录尚未创建时跳过
    viol = []
    for name, pat, baseline, why, exempt in (r[:5] for r in RULES):
        n, offenders = count_matches(pat, exempt, root=proto_root, exts=(".html", ".css", ".js"))
        if n > baseline:
            viol.append("【%s】%d > 基线 %d（%s）offenders=%s" % (name, n, baseline, why, offenders))
    assert not viol, "原型架构约束被突破：\n" + "\n".join(viol)


def test_baselines_are_tight():
    """反向断言：基线不得虚高。实际数明显低于基线时要求收紧基线，
    否则基线会变成「允许 N 处」的空头支票（防 ratchet 自身腐化）。"""
    loose = []
    for rule in RULES:
        name, pat, baseline, why, exempt = rule[:5]
        if len(rule) > 5 and rule[5]:
            continue  # 仅前端，跳过全仓 .py 扫描面
        n, _ = count_matches(pat, exempt)
        if baseline - n >= 5:
            loose.append("【%s】实际 %d，基线 %d 过松，请下调" % (name, n, baseline))
    assert not loose, "\n".join(loose)


def test_html_baselines_are_tight():
    """原型专项的基线双向收紧（同 test_baselines_are_tight）。"""
    proto_root = os.path.join(ROOT, "admin-web", "prototype")
    if not os.path.isdir(proto_root):
        return
    loose = []
    for name, pat, baseline, why, exempt in (r[:5] for r in RULES):
        n, _ = count_matches(pat, exempt, root=proto_root, exts=(".html", ".css", ".js"))
        if baseline - n >= 5:
            loose.append("【%s】实际 %d，基线 %d 过松，请下调" % (name, n, baseline))
    assert not loose, "\n".join(loose)


def test_file_size_ratchets():
    """巨型文件冻结：行数不得超过基线（只能减不能增）。"""
    viol = []
    for rp, baseline in FILE_SIZE_BASELINES.items():
        p = os.path.join(ROOT, *rp.split("/"))
        if not os.path.isfile(p):
            continue
        with open(p, encoding="utf-8") as f:
            n = sum(1 for _ in f)
        if n > baseline:
            viol.append("%s %d 行 > 基线 %d（新内容必须落在新文件）" % (rp, n, baseline))
    assert not viol, "\n".join(viol)


# ======================================================================
# 守卫的守卫：必失败用例（M4 对冲——守卫必须真的能拦）
# ======================================================================
def _tmp_proto_file(tmp_path, content):
    """在 tmp 下造一个原型文件（模拟违规样本），返回其绝对路径。"""
    d = tmp_path / "admin-web" / "prototype"
    d.mkdir(parents=True)
    f = d / "probe.html"
    f.write_text(content, encoding="utf-8")
    return str(d)


# 原型 HTML 守卫的守卫（重构 B4：外链/emoji → 参数化）
PROTO_GUARD_CASES = [
    ("外部链接正例", r"https?://[^\s\"'<>]*",
     '<script src="https://cdn.jsdelivr.net/npm/x"></script>'),
    ("emoji 图标正例", r"[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F]",
     '<div class="icon">📁</div>'),
]


@pytest.mark.parametrize("desc,pat,content", PROTO_GUARD_CASES,
                         ids=[c[0] for c in PROTO_GUARD_CASES])
def test_prototype_guard_catches_violation(tmp_path, desc, pat, content):
    """守卫的守卫：喂一个含违规样本的原型文件，必须被拦下（防空壳）。"""
    d = _tmp_proto_file(tmp_path, content)
    n, _ = count_matches(pat, frozenset(), root=d, exts=(".html",))
    assert n > 0, f"[{desc}] 守卫未能识别违规样本 —— 守卫是空壳"


# ======================================================================
# 小程序前端 emoji 守卫：已移除
# 小程序前端 emoji 为合法 UI 内容（📷✅🏪📦 等），不约束；emoji 图标约束
# 现仅保留在自包含原型 HTML（admin-web/prototype，test_html_ratchets）。
# ======================================================================

# ======================================================================
# 硬编码绝对路径守卫（新增，文档：docs/system/工程纪律手册.md §三）
# 覆盖：ROOT 全部生产源码扩展名 + scripts/ 工具脚本（注入根扫描）；基线 0。
# 豁免：package-lock.json（生成物）、shebang 首行（#!/usr/bin/env xx）、
#       EXCLUDE_DIRS 内的构建产物/vendored 目录（dist/miniprogram_npm/outputs）。
# 口径：路径一律相对仓库根解析；正则带 lookbehind，区分盘符与 https:// 的 s:/ 误报。
# ======================================================================
ABSPATH_PATTERNS = [
    ("Windows 盘符绝对路径", r"(?<![A-Za-z])[A-Za-z]:[\\/]"),
    ("UNIX 绝对路径", r"(?<![A-Za-z0-9_./])(?:/Users/|/home/|/root/|/mnt/|/opt/|/srv/|/var/|/etc/|/tmp/|/usr/)"),
]
ABSPATH_EXTS = (".py", ".js", ".ts", ".json", ".wxml", ".wxss", ".html", ".css")
ABSPATH_SKIP_FILES = {"package-lock.json"}


def _count_abspath_lines(src):
    """统计一段源码中的硬编码绝对路径行数（shebang 首行豁免）。"""
    n = 0
    for line in src.splitlines():
        if line.lstrip().startswith("#!"):
            continue
        for _, pat in ABSPATH_PATTERNS:
            if re.search(pat, line):
                n += 1
                break
    return n


def _iter_abspath_scope():
    """扫描范围：ROOT 全源码扩展名 + scripts/ 注入根扫 .py（跳过豁免文件名）。

    miniprogram/components 整树豁免（移交 test_components.py 专职守卫，避免双扫；
    见 _arch_util.COMPONENTS_RELPATH 注释）。
    """
    seen = set()
    for p in prod_py(ROOT, ABSPATH_EXTS, exclude_subpaths=(COMPONENTS_RELPATH,)):
        if os.path.basename(p) in ABSPATH_SKIP_FILES:
            continue
        seen.add(p)
        yield p
    for p in prod_py(os.path.join(ROOT, "scripts"), (".py", ".js")):
        if os.path.basename(p) in ABSPATH_SKIP_FILES:
            continue
        if p not in seen:
            yield p


def test_no_hardcoded_abs_paths_ratchet():
    """硬编码绝对路径基线 0：全部生产源码 + scripts 工具脚本（工程纪律手册 §三）。

    命中即违规，必须改相对仓库根解析。
    """
    offenders = {}
    for p in _iter_abspath_scope():
        n = _count_abspath_lines(read_text(p))
        if n:
            offenders[relpath(p)] = n
    assert not offenders, "发现硬编码绝对路径（一律改相对路径）：%s" % (offenders,)


# 硬编码绝对路径守卫的守卫（重构 B4：win/unix 正例 + herrings 负例 → 参数化）
ABSPATH_GUARD_CASES = [
    # (场景, 样本源码, 期望命中)
    ("Windows 盘符正例", 'const img = "C:\\Users\\a\\1.png";', True),
    ("UNIX 绝对路径正例", "const p = '/home/user/data/x.json';", True),
    ("URL/相对路径/shebang 负例",
     "#!/usr/bin/env node\n"
     "fetch('https://example.com/a.js');\n"
     "const p = path.join(ROOT, 'scripts/tmp/pytest-tmp');\n", False),
]


@pytest.mark.parametrize("desc,sample,expect_hit", ABSPATH_GUARD_CASES,
                         ids=[c[0] for c in ABSPATH_GUARD_CASES])
def test_abspath_guard_detects(tmp_path, desc, sample, expect_hit):
    """守卫的守卫：喂样本源码，断言命中/不命中（防空壳 + 防误报过宽）。"""
    f = tmp_path / "probe.js"
    f.write_text(sample, encoding="utf-8")
    n = _count_abspath_lines(read_text(str(f)))
    assert (n > 0) == expect_hit, (
        f"[{desc}] 期望命中={expect_hit} 实际 {n} 处 —— 守卫{'空壳' if expect_hit else '过宽'}"
    )


def test_abspath_scope_excludes_components_tree(tmp_path):
    """守卫的守卫：组件目录须从全仓 ABSPATH 扫描面豁免（移交 components 守卫）。

    若豁免失效，组件目录会被两个守卫重复扫描（反模式），且预提交裁剪
    「仅改组件 → 只跑 test_components.py」的前提不成立。喂一个放在
    miniprogram/components/s-fake/probe.js 的盘符绝对路径样本，断言全仓
    扫描面扫不到它（豁免生效），而显式注入 root 时能扫到（组件守卫负责抓它）。
    """
    comp_tree = tmp_path / "miniprogram" / "components" / "s-fake"
    comp_tree.mkdir(parents=True)
    (comp_tree / "probe.js").write_text(
        'const img = "C:\\Users\\a\\1.png";', encoding="utf-8"
    )
    # 全仓扫描（默认 exclude_subpaths=COMPONENTS_RELPATH）不得命中该违规样本
    hits = [p for p in _iter_abspath_scope() if str(p).replace("\\", "/").endswith("s-fake/probe.js")]
    assert not hits, "组件目录未从全仓 ABSPATH 扫描面豁免 —— 双扫仍存在"
    # 显式注入 root=tmp_path 不豁免时能扫到（证明样本有效，豁免确实由 exclude 参数生效）
    direct = prod_py(str(tmp_path), ABSPATH_EXTS)
    assert any(str(p).replace("\\", "/").endswith("s-fake/probe.js") for p in direct), "样本未被扫描器识别 —— 守卫的守卫自证失败"


def test_components_abspath_patterns_match_single_source():
    """§3.1 判据单源自证（2026-09-20 F3）：组件守卫的正则须仍是本文件的常数本体。

    组件四件套扫描（test_components.py）按分区各自负责组件树，正则口径经
    `from test_architecture import ABSPATH_PATTERNS` 单源复用 + except 兜底副本。
    兜底副本一旦与主集漂移（改了主集没改兜底），import 失败的机器上口径会静默变松/变严
    ——本断言把「两份字面量等价」钉成机器判据，替代审计档 D3-1 原判「三套扫描器」的误判
    （实测：全仓扫描已 exclude 组件树、G-4 复用本文件判据函数，不存在第二实现）。
    """
    import test_components as tc

    # import 复用生效时两名字绑定同一对象；import 失败走 except 兜底时，
    # 兜底副本必须与主集字面量完全一致（否则组件树与全仓口径静默分叉）。
    assert tc._COMP_ABS_PATTERNS is ABSPATH_PATTERNS or \
        [tuple(x) for x in tc._COMP_ABS_PATTERNS] == [tuple(x) for x in ABSPATH_PATTERNS], (
        "test_components 的绝对路径正则与 test_architecture.ABSPATH_PATTERNS 不同源且字面量已漂移"
        "——组件树与全仓两套口径分叉（§3.1 单源失守），修法：改兜底副本与主集一致，或恢复 import 复用")


# ======================================================================
# 禁裸全量暂存守卫（新增，文档：docs/system/工程纪律手册.md §一）
# 覆盖：AGENTS.md + 全仓 .md（prod_py 排除 outputs/scripts/tests 等）；基线 0。
# 背景：多端并发共享工作树，省略路径的 git add（点号/父目录形式）与全量标志会把
#       其他会话的未提交改动完整卷进本次 commit（混提实证见 §一）。
# 口径：叙述规则时用「裸全量暂存 / 全量标志」描述，勿写命令字面（否则守卫命中，
#       须改描述或加豁免——本轮正是要消灭字面残留）。
# ======================================================================
BULK_ADD_PATTERNS = [
    r"git add \.+(?:\s|$)",   # 点号/父目录形式（.gitignore 等点开头文件名不命中）
    r"git add -A(?:\s|$)",    # 全量标志
]
BULK_ADD_EXTS = (".md",)


def _count_bulk_add_lines(src):
    """统计文档中的裸全量暂存命令字面行数。"""
    n = 0
    for line in src.splitlines():
        for pat in BULK_ADD_PATTERNS:
            if re.search(pat, line):
                n += 1
                break
    return n


def test_no_bulk_add_ratchet():
    """Git 全量暂存基线 0（§一 防卷带）：AGENTS/docs 根文档不得出现命令字面。"""
    offenders = {}
    for p in prod_py(ROOT, BULK_ADD_EXTS):
        n = _count_bulk_add_lines(read_text(p))
        if n:
            offenders[relpath(p)] = n
    assert not offenders, "发现裸全量暂存命令字面（改白名单 add 写法）：%s" % (offenders,)


# 裸全量暂存守卫的守卫（重构 B4：正例/标志/白名单负例 → 参数化）
BULK_ADD_GUARD_CASES = [
    ("git add 点号正例", "```bash\ngit add . && git commit -m \"x\"\n```\n", True),
    ("全量标志正例", "git add -A\n", True),
    ("白名单写法负例",
     "git add docs/system/工程纪律手册.md\n"
     "git add .gitignore\n"
     "git add-ons 与 git add 无关\n", False),
]


@pytest.mark.parametrize("desc,sample,expect_hit", BULK_ADD_GUARD_CASES,
                         ids=[c[0] for c in BULK_ADD_GUARD_CASES])
def test_bulk_add_guard_detects(tmp_path, desc, sample, expect_hit):
    """守卫的守卫：喂样本，断言命中/不命中（防空壳 + 防误报白名单写法）。"""
    f = tmp_path / "probe.md"
    f.write_text(sample, encoding="utf-8")
    n = _count_bulk_add_lines(read_text(str(f)))
    assert (n > 0) == expect_hit, (
        f"[{desc}] 期望命中={expect_hit} 实际 {n} 处 —— 守卫{'空壳' if expect_hit else '过宽'}"
    )


# ======================================================================
# 第二轮审计新增守卫（，A1~A6 防再犯）
# 基线 = 本轮修复后的现存存量（冻结增量，禁止新增）。
# 注：A1（routes 业务状态直写）/A2（cron 裸 .get）/A3（裸 role 硬编码）/
# A7 lib 乐观锁裸写/A8 路由 handler 解析/A4 触发器/A5 集合文档 诸闸原扫描
# test_guard_liveness L3 僵尸清理移除；server 新后端同名纪律由冻结层
# （concurrent-write-guard / team-access）与 RBAC/校验守卫承担。
# ======================================================================

# A6：前端禁止 window.alert/confirm/prompt（原生对话框与 TDesign 割裂）
A6_NATIVE_DIALOG = r"window\.(alert|confirm|prompt)\("
A6_BASELINE = 0  # 全量收敛：admin-web 4 处 window.confirm（FormSchemaView / ApprovalFlowView / TaskView /
# FormMountView 的删除·取消挂载确认）已换 RegionView 范式的声明式 AlertDialog（谓词只开弹窗＋回调提交），
# 基线回落 0、新增即违规。范式见 admin-web/src/pages/RegionView.vue 的 grantSubmit→doGrantSubmit。


def test_a6_native_dialog_ratchet():
    """A6：前端原生对话框冻结增量（统一 TDesign）。"""
    root = os.path.join(ROOT, "admin-web", "src")
    if not os.path.isdir(root):
        return
    n, offenders = count_matches(A6_NATIVE_DIALOG, frozenset(), root=root, exts=(".vue", ".ts"))
    assert n <= A6_BASELINE, "新增原生对话框：\n%s" % (offenders,)


# A9：后台操作按钮禁止 variant="text"（纯文字样式视觉上不像按钮，全量按钮化；基线 0）
A9_TEXT_VARIANT_BTN = r"variant=[\"']text[\"']"
A9_BASELINE = 0  # 2026-08-25：pages 全量收敛 variant="text"→"outline"，新增即违规


def test_a9_admin_text_button_ratchet():
    """A9：admin-web pages 禁止 variant="text" 操作按钮（必须 variant="outline"，防「操作不像按钮」再犯）。"""
    n, offenders = count_matches(
        A9_TEXT_VARIANT_BTN,
        frozenset(),
        root=os.path.join(ROOT, "admin-web", "src", "pages"),
        exts=(".vue",),
    )
    assert n <= A9_BASELINE, "后台新增文字样式操作按钮（须用 variant=\"outline\"）：\n%s" % (offenders,)


def test_a9_catches_violation(tmp_path):
    """A9 守卫的守卫：pages 下造一个 variant="text" 按钮，必须被拦下。"""
    d = tmp_path / "admin-web" / "src" / "pages"
    d.mkdir(parents=True)
    (d / "probe.vue").write_text(
        '<t-button variant="text" @click="x">操作</t-button>\n',
        encoding="utf-8",
    )
    n, _ = count_matches(A9_TEXT_VARIANT_BTN, frozenset(), root=str(d), exts=(".vue",))
    assert n > 0, "A9 守卫未能识别 variant=\"text\" 按钮 —— 守卫是空壳"



# ======================================================================
# D7 守卫的守卫：扫描型守卫必配一条必失败用例。
# 铁律：每个扫描型守卫必须配 _catches_violation，抓不到说明守卫是空壳。
# ======================================================================

def test_a6_native_dialog_catches_violation(tmp_path):
    """A6 守卫的守卫：喂一个 window.alert() 样本，必须被拦下。"""
    d = tmp_path / "src"
    d.mkdir(parents=True)
    (d / "probe.vue").write_text(
        "window.alert('hello');",
        encoding="utf-8",
    )
    n, _ = count_matches(
        A6_NATIVE_DIALOG, frozenset(),
        root=str(d), exts=(".vue", ".ts"),
    )
    assert n > 0, "A6 守卫未能识别原生对话框 —— 守卫是空壳"


# ======================================================================
# A9：组件库 wxss 禁止「纵向 padding + height/min-height 无 box-sizing」组合
#  s-tabs 事故根因：demo（component-demo.html）全局 *{box-sizing:border-box}，
# 小程序组件无声明时按平台默认（content-box）渲染 → 总高 = min-height + padding 虚高
# （s-tabs 实际 64px vs 设计 44px；同日同类修复 s-filter 36px→28px、s-collapse 76px→44px）。
# 豁免：纵向 padding 为 0（padding:0 / 0 8rpx 等）不产生虚高。
# ======================================================================
def parse_css_rules(src):
    """简易 CSS 规则块解析（容忍嵌套花括号）。"""
    rules = []
    i, n = 0, len(src)
    while i < n:
        b = src.find("{", i)
        if b < 0:
            break
        sel = src[i:b].strip()
        depth, j = 1, b + 1
        while j < n and depth > 0:
            if src[j] == "{":
                depth += 1
            elif src[j] == "}":
                depth -= 1
            j += 1
        body = src[b + 1:j - 1]
        if sel and body.strip():
            rules.append((sel, body))
        i = j
    return rules


def vertical_padding_val(val):
    """padding 声明 → 纵向值（rpx/px 数值；0 表示无纵向 padding）。"""
    parts = [p.strip() for p in val.split()]

    def num(s):
        m = re.match(r"([0-9.]+)", s)
        return float(m.group(1)) if m else 0

    if len(parts) == 1:
        return num(parts[0])
    if len(parts) >= 2:
        return num(parts[0])  # 两值/三值/四值：纵向=首值（top）
    return 0


def check_pad_height_boxsize(comp_root):
    """返回「纵向 padding + height/min-height 且无 box-sizing」的规则清单（空=全通过）。"""
    offenders = []
    for comp in sorted(os.listdir(comp_root)):
        p = os.path.join(comp_root, comp, "index.wxss")
        if not os.path.isfile(p):
            continue
        src = read_text(p)
        for sel, body in parse_css_rules(src):
            pad_m = re.search(r"padding(-top|-bottom)?\s*:\s*([^;]+)", body)
            h_m = re.search(r"(?<![a-z-])(?:height|min-height|max-height)\s*:\s*[^;]+", body)
            if not pad_m or not h_m:
                continue
            if re.search(r"box-sizing\s*:", body):
                continue
            if vertical_padding_val(pad_m.group(2).strip()) == 0:
                continue
            offenders.append("%s: %s (pad %s + %s)" % (comp, sel[:50], pad_m.group(2).strip(), h_m.group(0).strip()))
    return offenders


def test_a9_component_pad_height_no_boxsize():
    """A9：组件 wxss 纵向 padding + 高度声明必须显式 box-sizing（防 content-box 虚高再生）。"""
    offenders = check_pad_height_boxsize(os.path.join(ROOT, "miniprogram", "components"))
    assert not offenders, "组件新增「padding+高度无 box-sizing」（content-box 虚高）：\n%s" % "\n".join(offenders)


def test_a9_catches_violation(tmp_path):
    """A9 守卫的守卫：构造 padding+min-height 无 box-sizing 的 wxss 必须被拦下。"""
    d = tmp_path / "components" / "s-probe"
    d.mkdir(parents=True)
    (d / "index.wxss").write_text(
        ".s-probe { padding: 20rpx 0; min-height: 88rpx; }\n"
        ".s-ok { box-sizing: border-box; padding: 20rpx 0; min-height: 88rpx; }\n"
        ".s-ok2 { padding: 0 8rpx; height: 36rpx; }\n",
        encoding="utf-8",
    )
    bad = check_pad_height_boxsize(str(tmp_path / "components"))
    assert any("s-probe" in b for b in bad), "A9 未能识别 padding+高度无 box-sizing —— 守卫是空壳"
    assert not any("s-ok" in b for b in bad), "A9 误报带 box-sizing 的规则"
    assert not any("s-ok2" in b for b in bad), "A9 误报纵向 padding 为 0 的规则"


# ======================================================================
# A10：主题语义旧 token 禁止泄漏进设计系统引用（语义化重构后； 精确化）
# 架构：设计系统层=抽象 token（--brand* 家族/--ink 等），主题映射层=具体色值。
# --vermilion* 为重构前的「主题语义」旧命名——任何位置（含 themes/）禁止定义与引用。
# --accent/--black 曾属旧命名； 审计整改在 _base.wxss 有意补为「别名桥接」
#   （--accent: var(--signal) / --black: #1A1919，供《视觉规范 V3.0》引用兼容），
#   故业务层（themes/ 之外）仍禁定义+引用，仅 _base.wxss 的别名桥接定义放行。
# ======================================================================
A10_LEGACY_REF = re.compile(r"var\(--(vermilion[a-z-]*|accent|black)(?=[,)])")
A10_LEGACY_DEF = re.compile(r"^\s*--(vermilion[a-z-]*|accent|black):", re.M)
# 基层化（7a09e5e）：_base.wxss 为唯一主题无关令牌基层，其内「定义」旧语义
# token 是**规范别名桥接**（--accent: var(--signal) 重定向到现有 token，见 _base.wxss 头注释），
# 属合法迁移路径而非泄漏——豁免「定义」检测；REF 引用检测仍生效（防组件/页面用旧 token）。
A10_DEF_EXEMPT = {"miniprogram/styles/themes/_base.wxss"}


def check_legacy_theme_tokens(root):
    """返回引用/定义旧语义 token 的清单（空=全通过）。
    规则：--vermilion* 全仓禁；--accent/--black 业务层禁定义+引用，
    themes/_base.wxss 的别名桥接定义（2026-08-20 整改有意补）放行。
    """
    bad = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d != "miniprogram_npm"]
        for fn in filenames:
            if not fn.endswith(".wxss"):
                continue
            p = os.path.join(dirpath, fn)
            src = read_text(p)
            try:
                disp = relpath(p)
            except ValueError:  # 跨盘（tmp_path 反例在 C:，ROOT 在 D:）时退回绝对路径
                disp = p
            is_base_alias = "themes" in dirpath.split(os.sep) and fn == "_base.wxss"
            for m in A10_LEGACY_DEF.finditer(src):
                if disp in A10_DEF_EXEMPT:
                    continue
                bad.append("%s: 定义 %s" % (disp, m.group(0).strip()))
            # --accent/--black：业务层禁定义+引用；_base 别名桥接仅禁引用（定义放行）
            if is_base_alias:
                for m in A10_LEGACY_REF.finditer(src):
                    bad.append("%s: %s" % (disp, m.group(0)))
            else:
                for m in A10_LEGACY_REF.finditer(src):
                    bad.append("%s: %s" % (disp, m.group(0)))
                for m in A10_LEGACY_DEF.finditer(src):
                    bad.append("%s: 定义 %s" % (disp, m.group(0).strip()))
    return bad


def test_a10_no_legacy_theme_tokens():
    """A10：--vermilion* 全仓禁；--accent/--black 业务层禁（_base 别名桥接定义白名单）。"""
    bad = check_legacy_theme_tokens(os.path.join(ROOT, "miniprogram"))
    assert not bad, "主题语义旧 token 泄漏（--vermilion*/--accent/--black）：\n%s" % "\n".join(bad)


def test_a10_catches_violation(tmp_path):
    """A10 守卫的守卫：引用旧 token 必须被拦下。"""
    d = tmp_path / "components" / "s-probe"
    d.mkdir(parents=True)
    (d / "index.wxss").write_text(
        ".s-p { background: var(--vermilion); }\n"
        ".s-ok { background: var(--brand); }\n",
        encoding="utf-8",
    )
    bad = check_legacy_theme_tokens(str(tmp_path))
    assert any("vermilion" in b for b in bad), "A10 未识别旧 token 引用 —— 守卫是空壳"
    assert not any("brand" in b and "vermilion" not in b for b in bad), "A10 误报合法抽象 token"


# A11：小程序全局配置单一来源——禁止读写 globalData 上的 config 字段。
#     apiBase/resolveUploadUrl 等配置一律 require('<rel>/config') 模块单例（miniprogram/config.ts）；
#     app.ts globalData 从未挂载 config，误读恒为 undefined。曾因此导致 schema-form 的
#     wx.uploadFile 拿到相对路径 /api/upload（wx.uploadFile 要求完整 URL）→ fail 报「上传网络失败」
#     （任务详情表单图片上传故障根因）。
A11_GLOBALDATA_CONFIG = r"\.globalData\.config\b"
A11_BASELINE = 0  # 2026-09-08：schema-form 收敛到 require config 后存量为 0，新增即违规


def test_a11_no_globaldata_config():
    """A11：小程序禁读写 globalData 上的 config 字段（配置一律 require config 模块单例）。"""
    root = os.path.join(ROOT, "miniprogram")
    n, offenders = count_matches(
        A11_GLOBALDATA_CONFIG, frozenset(), root=root, exts=(".ts", ".js")
    )
    assert n <= A11_BASELINE, (
        "小程序新增 globalData.config 读写（配置须 require config 模块，勿挂 globalData）：\n%s" % (offenders,)
    )


def test_a11_catches_violation(tmp_path):
    """A11 守卫的守卫：造一个读 globalData config 的页面，必须被拦下。"""
    d = tmp_path / "miniprogram" / "pages" / "fake"
    d.mkdir(parents=True)
    (d / "index.ts").write_text(
        "const base = getApp().globalData.config.apiBase;\n",
        encoding="utf-8",
    )
    n, _ = count_matches(
        A11_GLOBALDATA_CONFIG, frozenset(),
        root=str(tmp_path / "miniprogram"), exts=(".ts", ".js"),
    )
    assert n > 0, "A11 守卫未能识别 globalData config 读取 —— 守卫是空壳"


# ======================================================================
# A7 动词归类卫生闸（建；A18③ 收口形态）
#     判据：活树每个 action 的末段动词必须且只能归类一次——
#           写动词 ∈ tests/fixtures/write-verbs.js，非写动词 ∈ A7_NONWRITE_VERBS。
#     数据源 = scripts/lib/route_actions.py::scan_registered_actions_union()
#           扫不到任何 action → fail-loud（闸失数据源＝不存在，禁静默 return 换假绿）。
#     反向哨：两桶互斥，且表内动词必须在活树至少命中一个 action（登记即事实，不留死项）。
#     本闸只保证「新动词被显式归类并留证据」，不参与运行时拦截。
# ======================================================================

# A7：非写动词清单（末段动词；只读/聚合/校验，不改业务态、无外部副作用）。
#     新增只读类 action 须在此登记，否则本闸判违规。
A7_NONWRITE_VERBS = frozenset({
    "backupList", "byUser", "center", "checkLoginQr",
    "confirmLoginQr", "conversationDetail", "conversationList", "detail",
    "export", "exportAll", "get",
    "list", "me", "preview",
    "stats", "tasks", "today",
    # 认证动作（L-02）：登录/登出/扫码等会话动作不改业务态
    "login", "logout", "loginQr",
    #   calendar／matrix／my／listAll／pendingCount／schedule_flow／attendance_daily／
    #  数量查询：只读计数
    "commentList",
    #  全量 active 店列表（team.listAll）：跨店搬运选目标店用，只读查询
    #  错误日志列表（admin.errorLogList）：后台「设置-错误日志」tab 只读查询
    "errorLogList",
    #  用户审计列表（admin.userList）：后台全量用户 + profile_complete 标记，只读查询
    "userList",
    #  表单引擎版本列表（form_schema.versions）：发布历史快照查询，只读
    "versions",
    #             不改业务态（checkLoginQr/confirmLoginQr 同类核验动作），只读/幂等
    #             （AttendanceReportService 纯查询零写入，auth:['user'] 可见店围栏在 service 内收窄）
    "monthly",
    # ---- 以下  A18③ 数据源接活树并集后逐条归类（证据 = handler/service 实现，非命名猜测）----
    # 配置中心列表（admin.configList → ConfigService.configGet/All）：只读查询，写入走 configUpdate
    "configList",
    # 会话列表（notification.conversations → getNotificationConversations）：按人聚合的会话索引，只读
    "conversations",
    # 未读计数（notification.unread_count）：count 查询，只读
    "unread_count",
    # 审批流：详情 / 版本历史 / 店铺自定义流程失效回退前置查询之外的两条只读面
    #        （approval_flow.show → ApprovalFlowSvc.showFlow；approval_flow.history → historyFlow）
    "show", "history",
    # 审批中心注册表（approval.registry → ApprovalCenterController.registry 直接 return REGISTRY_PUBLIC）
    "registry",
    # 表单引擎：挂载点解析（form_mount.resolve → FormMountService.resolveForStaff 查询）
    #          / 引用反查（form_schema.listForRef、form_schema.resolveForRef）
    "resolve", "listForRef", "resolveForRef",
    # 【 随积分域撤除】原 logsAll／summaryAll 两枚只读动词的唯一宿主是
    #   （PointsRules.listAutoPenaltyItems），该 service 随积分域整档删除 ⇒ 动词撤除。
    # 微信 OAuth 跳转地址换取（auth.wechat_auth）：返回授权 URL，不落库
    "wechat_auth",
    #  审核规则回显口（team.auditRules → RequestService.getAuditRules 三层回退取值）：
    #             纯查询零写入（写腿仍是 team.update），后台弹窗用它把显示面对交回判定引擎
    #      灌库台账／业绩卡／费用读腿／信号三块）连同其 action 一并从活树消失，故整段撤除；
    #      反向哨（表内动词必须在活树命中至少一枚 action）当场判红，正是本段该走的通道。
    #      写腿（绑定／灌库／重算／共享／费用增删）同步从 tests/fixtures/write-verbs.js 摘除。
})


A7_WRITE_VERBS_FIXTURE = os.path.join(ROOT, "tests", "fixtures", "write-verbs.js")


def _a7_live_actions():
    """活树已注册 action 全集（旧端 routes ∪ 新端 ACTION_META，与新端运行时派发同口径）。"""
    scripts_lib = os.path.join(ROOT, "scripts", "lib")
    if scripts_lib not in sys.path:
        sys.path.insert(0, scripts_lib)
    from route_actions import scan_registered_actions_union
    return set(scan_registered_actions_union())


def _a7_write_verbs():
    """写动词权威清单（tests/fixtures/write-verbs.js）。"""
    src = read_text(A7_WRITE_VERBS_FIXTURE)
    m = re.search(r"module\.exports\s*=\s*\[(.*?)\]", src, re.S)
    assert m, "write-verbs.js 未解析出 module.exports 数组 —— A7 失写集数据源"
    return set(re.findall(r"'([^']+)'", m.group(1)))


def _a7_unclassified(actions, write_verbs, nonwrite_verbs):
    """按「末段动词 ∈ 写 ∪ 非写」判未归类动作，返回 `action(verb=x)` 列表。"""
    hits = []
    for a in sorted(actions):
        verb = a.rsplit(".", 1)[-1]
        if verb not in write_verbs and verb not in nonwrite_verbs:
            hits.append("%s(verb=%s)" % (a, verb))
    return hits


def test_a7_route_verbs_classified():
    """A7：活树每个 action 末段动词必须显式归类；数据源为空即红（禁静默换假绿）。"""
    actions = _a7_live_actions()
    assert actions, (
        "A7 失数据源：scan_registered_actions_union() 扫到 0 条 action —— "
        "新端 registry.ts ACTION_META 解析失效或路径漂移时本闸会整条空转，fail-loud。"
    )
    write_verbs = _a7_write_verbs()
    assert write_verbs, "A7 失写集：tests/fixtures/write-verbs.js 解析为空"
    bad = _a7_unclassified(actions, write_verbs, A7_NONWRITE_VERBS)
    assert not bad, (
        "活树存在未归类动词（新动作须显式判「写 / 非写」并登记证据）：\n%s" % "\n".join(bad)
    )


def test_a7_verb_buckets_disjoint_and_live():
    """A7 反向哨：两桶互斥，且表内动词必须在活树至少命中一个 action（不留死项）。"""
    live = {a.rsplit(".", 1)[-1] for a in _a7_live_actions()}
    assert live, "A7 反向哨失数据源：活树动词集为空"
    write_verbs = _a7_write_verbs()
    overlap = sorted(write_verbs & A7_NONWRITE_VERBS)
    assert not overlap, "同一动词既判写又判非写：%s" % overlap
    dead = sorted((write_verbs | A7_NONWRITE_VERBS) - live)
    assert not dead, (
        "动词表存在活树无对应 action 的死项（action 已退役/改名后须同步删除）：%s" % dead
    )


def test_a7_unclassified_verb_catches_violation():
    """守卫的守卫：新写动词漏标必须被判未归类；已归类动词不得误判（防空壳/防失真）。"""
    bad = _a7_unclassified(["shopping.done"], ["create"], A7_NONWRITE_VERBS)
    assert bad, "守卫未识别漏标写动词 —— A7 是空壳"
    assert not _a7_unclassified(["shopping.create"], ["create"], A7_NONWRITE_VERBS), \
        "已归类动作被误判 —— A7 判据失真"


# ======================================================================
# §3.2 注释历史词守卫（· 工程纪律手册 §三）
# 覆盖：全仓生产源码中「原为/此前/修复前/旧版」等历史对比词（覆盖不追加铁律）。
# 基线 0：注释 = 当前状态，历史归 git log。
# ======================================================================
COMMENT_HISTORY_PATTERNS = [
    # —— 原四词黑名单（保留为安全网，基线 0）——
    ("注释含历史词「原为」", r"原为"),
    ("注释含历史词「此前」", r"此前"),
    ("注释含历史词「修复前」", r"修复前"),
    ("注释含历史词「旧版」", r"旧版"),
    # —— 语义升级（G-5 · 主理人新发现 / 主线①）——
    # 黑名单只能抓「原/此前/旧版/修复前」四词；改写为「之前是 X、现改为 Y」即绕过。
    # 升级为「历史词 + 变化词」语义组合，捕捉 paraphrases（如 原先…已移除 / 旧版…升级为）。
    ("历史对比·原为/原是+变化词", r"原[为是].{0,12}(改为|改成|现|已|不再|替换|移除|删除|变成|调整为)"),
    ("历史对比·此前/原先/原本+变化词", r"(此前|原先|原本).{0,12}(改为|改成|现|已|不再|替换|移除|删除|变成|调整为)"),
    ("历史对比·旧版/旧称/老版+变化词", r"(旧版|旧称|老版).{0,12}(改为|改成|现|已|不再|替换|移除|删除|升级为|调整为)"),
    ("历史对比·修复前+变化词", r"修复前.{0,12}(改为|改成|现|已|不再|替换|移除|删除|调整为)"),
]
COMMENT_HISTORY_EXTS = (".py", ".js", ".ts", ".vue", ".wxml", ".wxss", ".html", ".css")


def _iter_comment_history_scope():
    """扫描全仓生产源码（跳过 vendored/构建产物/测试自身）。

    server/ 于 2026-09-12 纳入（此前守卫只圈前端三端，server 注释历史词在「基线 0」名义下
    长期无守）。prod_py 的 EXCLUDE_DIRS 已按目录名统一豁免 migrations/scripts/tests/tmp
    （一次性历史叙述档案），server 面实际覆盖 app/config/start/database 其余生产码。
    """
    import itertools
    roots = [
        os.path.join(ROOT, "miniprogram"),
        os.path.join(ROOT, "admin-web", "src"),
        os.path.join(ROOT, "server"),
    ]
    for root in roots:
        if not os.path.isdir(root):
            continue
        for p in prod_py(root, COMMENT_HISTORY_EXTS):
            yield p


def test_no_comment_history_words():
    """§3.2 注释历史词基线 0：全仓生产源码不得出现「原为/此前/修复前/旧版」。"""
    offenders = {}
    for p in _iter_comment_history_scope():
        src = read_text(p)
        for name, pat in COMMENT_HISTORY_PATTERNS:
            if re.search(pat, src):
                offenders.setdefault(relpath(p), []).append(name)
    msg = []
    for f, names in sorted(offenders.items()):
        msg.append("%s: %s" % (f, ", ".join(names)))
    assert not msg, "注释出现历史对比词（覆盖不追加铁律 §3.2）：\n%s" % "\n".join(msg)


def test_comment_history_catches_violation(tmp_path):
    """§3.2 守卫的守卫：喂含「原为」的样本必须被拦下。"""
    f = tmp_path / "probe.js"
    f.write_text("// 原为 const x = 1;", encoding="utf-8")
    found = any(re.search(pat, read_text(str(f))) for _, pat in COMMENT_HISTORY_PATTERNS)
    assert found, "§3.2 注释历史词守卫是空壳"


def test_comment_history_semantic_catches_violation(tmp_path):
    """§3.2 守卫的守卫（G-5 语义升级）：喂「历史词+变化词」改写样本必须被拦下。

    黑名单只能抓四词；改写为「修复前走 A，现已改为 B」即绕过——本用例确保
    语义组合模式仍能拦下此类 paraphrase。
    """
    f = tmp_path / "probe.js"
    f.write_text("// 修复前走同步写，现已改为异步队列", encoding="utf-8")
    found = any(re.search(pat, read_text(str(f))) for _, pat in COMMENT_HISTORY_PATTERNS)
    assert found, "§3.2 语义升级后未能识别「历史词+变化词」改写 —— 守卫是空壳"


# ======================================================================
# §3.2 canon 注释面守卫（canon.d 决策日志 / 沿革）
# canon.d/*.yaml 的注释与 desc 是写给后续 agent 的「当前状态」文档。
# 「老板 2026-10-18 裁『乙』」这类决策日志一律禁写：变更过程 git log 可查，
# 写在注释里会同时污染读取者与 doc 生成物。结构化字段（decided_at / expires /
# lastUpdated / lastUploadDate / date / asOf）是机器读的事实，不受本守卫约束。
# guards.roster.yaml 是生成物，另由生成器一致性守卫负责。
# ======================================================================
CANON_COMMENT_PATTERNS = [
    ("决策日志·老板原话/裁定/批准/令", r"老板\s*(原话|裁定|裁|拍板|批准|令)"),
    ("决策日志·日期+裁定动词", r"20\d\d-\d\d-\d\d[^\n]{0,30}(裁定|拍板|批准|老板)"),
    ("沿革·原状/原为/此前/旧实现/已删除", r"原状|原为|原先|原本|此前|修复前|旧版|旧称|老版|旧实现|旧口径|已删除|已下线|曾用于"),
    ("沿革·批次编号", r"批\s?[A-Z](?:[0-9]|·)?|批次[A-Z0-9]"),
    ("沿革·审计报告章节指代", r"报告\s?§"),
    ("沿革·绝对日期叙述", r"20\d\d-\d\d-\d\d"),
]
CANON_COMMENT_SKIP = re.compile(
    r"(decided_at|expires|lastUpdated|lastUploadDate|asOf|^\s*-\s*date:|^\s*date:"
    r"|^\s*values:\s*\[)")


def _iter_canon_comment_scope():
    """逐个 canon.d/*.yaml 的文本行（跳过生成物 guards.roster.yaml 与结构化字段行）。"""
    import glob as _glob
    for p in sorted(_glob.glob(os.path.join(ROOT, "canon.d", "*.yaml"))):
        if os.path.basename(p) == "guards.roster.yaml":
            continue
        for i, line in enumerate(read_text(p).splitlines(), 1):
            if CANON_COMMENT_SKIP.search(line):
                continue
            yield p, i, line


def test_canon_comments_have_no_decision_log():
    """§3.2 canon 面：注释/desc 只写当前状态，禁决策日志与沿革叙述。"""
    offenders = []
    for p, i, line in _iter_canon_comment_scope():
        for name, pat in CANON_COMMENT_PATTERNS:
            if re.search(pat, line):
                offenders.append("%s:%d [%s] %s" % (relpath(p), i, name, line.strip()[:80]))
    assert not offenders, (
        "canon.d 注释出现决策日志/沿革（历史归 git log，注释只写当前状态）：\n%s"
        % "\n".join(offenders))


def test_canon_decision_log_catches_violation(tmp_path):
    """§3.2 守卫的守卫：喂「老板 + 日期 + 裁定」样本必须被拦下。"""
    f = tmp_path / "probe.yaml"
    f.write_text(
        "# 老板 2026-10-08 裁定：这里走甲\n"
        "# 错误日志来源（2026-10-06 批 C 余下 OD-04-A）。原状＝词表四处手抄\n",
        encoding="utf-8")
    lines = [l for l in read_text(str(f)).splitlines() if not CANON_COMMENT_SKIP.search(l)]
    found = any(re.search(pat, l) for l in lines for _, pat in CANON_COMMENT_PATTERNS)
    assert found, "§3.2 canon 决策日志守卫是空壳"


# ======================================================================
# G-9：ratchet 全基线强制（TEST-05 / 主线①）
# 既有 test_baselines_are_tight 只覆盖 RULES（0 基线规则）。本项把 A 系列业务
# ratchet 基线（A6/A9）也纳入「基线不得虚高」的双向收紧，
# 调高即红 —— 防止 ratchet 自身腐化为「允许 N 处」的空头支票。
# 置于文件末尾：A 系列常量在其上方定义，避免前向引用。
# ======================================================================
_A_BASELINES = [
    ("A6 原生对话框", A6_NATIVE_DIALOG, A6_BASELINE,
     os.path.join(ROOT, "admin-web", "src"), (".vue", ".ts"), frozenset()),
    ("A9 后台文字样式操作按钮", A9_TEXT_VARIANT_BTN, A9_BASELINE,
     os.path.join(ROOT, "admin-web", "src", "pages"), (".vue",), frozenset()),
]


def test_a_baselines_are_tight():
    """G-9：A 系列 ratchet 基线同样双向收紧（调高即红）。"""
    loose = []
    for name, pat, baseline, root, exts, exempt in _A_BASELINES:
        if not os.path.isdir(root):
            continue
        n, _ = count_matches(pat, exempt, root=root, exts=exts)
        if baseline - n >= 5:
            loose.append("【%s】实际 %d，基线 %d 过松，请下调" % (name, n, baseline))
    assert not loose, "A 系列 ratchet 基线过松：\n" + "\n".join(loose)


# ======================================================================
# 四期后端结构债棘轮（报告 §9 批 B 第 ②③④⑤⑥⑧⑨ 项，
# 「甲＝零语义三批」纳批；条目正文见其 §5 DP／§6 CP／§7 OD 各条）
#
# 基线为什么一律现场重测、不抄报告数字：报告原值 44/192/129 与  复核值
# 45/219/142 都还是「另一棵树 + grep 按行计」的产物；本守卫按 `count_matches` 的
# **出现次数**计（同一行两处算两处），口径不同、且计数随每笔改动漂移。
# 照抄＝上闸即白送额度，或当场判红把不相干的会话卡住。
#
# 扫描面含注释文本：DP-04 那条「静默 limit(2000) 反模式」的注释被改成就地少 1 处，
# 即此证据——所以「清理注释里的魔法数」也算下压，随批改注释要连带复核本表。
# ======================================================================
SRV_APP = os.path.join(ROOT, "server", "app")
SRV_CONTROLLERS = os.path.join(ROOT, "server", "app", "controllers")
AUTH_DIR = os.path.join(SRV_APP, "auth")

# (条目-修法, 判据正则, 基线= 纳批当日本口径实测, 扫描根, 扩展名, 豁免文件)
#   DP-05-A 78→60／CP-06-A 48→35（身份腿把 controller 内的查询与直连模型收进 services）。
SERVER_DEBT_RATCHETS = [
    # DP-02-A：出网序列化第 2 轨（controller 内 row.toJSON() 后手拼字段）
    ("DP-02-A controllers 内手写 .toJSON() 出网拼装", r"\.toJSON\(\)", 0,
     SRV_CONTROLLERS, (".ts",), frozenset()),
    # DP-05-A：聚合与查询落在 controller（兼任领域层），新增聚合必须落 services/
    #  第二十六批·裁甲＋裁丙 下调 202→196：五枚 controller 的 `teams` 读腿换到
    #   进程内店袋（`services/lib/team-snapshot.js`），逐枚摘掉一条 `Teams.query()`
    #  平台化删知识库域 下发 196→191：KbController 整档删除（其 5 处 query/Model.from 随之清零）
    ("DP-05-A controllers 内 .query() / Model.from(", r"\.query\(|Model\.from\(", 0,
     SRV_CONTROLLERS, (".ts",), frozenset()),
    # CP-06-A：controller 直连 model，静态与动态 import 都算（动态形式 grep 行锚看不见）
    #   （其 6 处 ../models/ 直连随之清零）
    #   （其 5 处 ../models/ 直连随之清零）
    ("CP-06-A controllers 直连 ../models/", r"\.\./models/", 0,
     SRV_CONTROLLERS, (".ts",), frozenset()),
    # DP-03-A：无统一分页抽象，裸 .offset( 各写一遍（新代码走 services/lib/pagination.ts）
    ("DP-03-A 裸 .offset( 分页", r"\.offset\(", 0, SRV_APP, (".ts",), frozenset()),
    # DP-04-B：硬上限魔法数（三位及以上），新增必须走带 truncated 的 helper
    ("DP-04-B 裸 limit(三位以上数字) 静默截断", r"limit\([0-9]{3,5}\)", 0,
     SRV_APP, (".ts",), frozenset()),
    # CP-02-C：手写拒绝点 vs 声明式鉴权的比值＝权限审计盲区规模（报告 §6 CP-02 判据）
    #   2026-11-07 SaaS 阶段 2 第 2 片：55→**59**（被动 +4，非放宽判据）。本批新增
    #   行级安全闸全部落在服务层（方案 §八「不依赖前端隐藏按钮」）：impersonation 只读
    #   强制 `assertActionAllowedUnderImpersonation`（1）、平台会话＋权限点闸
    #   `requirePlatformPerm`（1，registry 的 platform 鉴权步唯一落点）、选择租户准入
    #   与切租户拒绝（2）。这些拒绝点不可能改写成 action 级声明式 auth 步（判据是行级
    #   归属与角色 scope，不是 action 名），删掉即等于撤掉安全面 ⇒ 按实值重钉而不是
    #   「删校验换绿」。同批已把可合并的重复拒绝点收敛 4 处（impersonate ①/② 合一、
    #   requirePlatformPerm 两档合一、后台准入闸 `assertAdminConsoleAccess` 单点）。
    #   下压路径：等 registry 鉴权层支持「action 级 role-scope 步」后，把 impersonation
    #   的角色 scope 校验并回声明式；届时按真实读数继续往下压。
    ("CP-02-C 手写拒绝点 err.forbidden(", r"err\.forbidden\(", 63,
     SRV_APP, (".ts",), frozenset()),
]

# 每条规则的「违规样本」（守卫的守卫：抓不到就是空壳）
SERVER_DEBT_PROBES = [
    ("DP-02-A", r"\.toJSON\(\)", "const row = await Item.query().first()\nreturn { ...row.toJSON(), extra: 1 }\n"),
    ("DP-05-A", r"\.query\(|Model\.from\(", "const rows = await Items.query().where('team_id', 1)\n"),
    ("DP-05-A 第二形态", r"\.query\(|Model\.from\(", "const m = Model.from(await Teams.query())\n"),
    ("CP-06-A", r"\.\./models/", "const { default: Items } = await import('../models/Items.js')\n"),
    ("DP-03-A", r"\.offset\(", "await q.offset((page - 1) * pageSize)\n"),
    ("DP-04-B", r"limit\([0-9]{3,5}\)", "await q.limit(2000)\n"),
    ("CP-02-C", r"err\.forbidden\(", "if (!ok) throw err.forbidden('无权')\n"),
]


def test_server_debt_ratchets():
    """四期 B 批棘轮：后端结构债计数不得超过基线（只减不增）。"""
    viol = []
    for name, pat, baseline, root, exts, exempt in SERVER_DEBT_RATCHETS:
        if not os.path.isdir(root):
            continue
        n, offenders = count_matches(pat, exempt, root=root, exts=exts)
        if n > baseline:
            top = list(offenders.items())[:5]
            viol.append("【%s】%d > 基线 %d，热点=%s" % (name, n, baseline, top))
    assert not viol, "后端结构债新增（修法见报告 §5/§6 对应条目）：\n" + "\n".join(viol)


def test_server_debt_baselines_are_tight():
    """B 批棘轮双向收紧：存量被清掉后必须下调基线，否则闸门形同虚设。"""
    loose = []
    for name, pat, baseline, root, exts, exempt in SERVER_DEBT_RATCHETS:
        if not os.path.isdir(root):
            continue
        n, _ = count_matches(pat, exempt, root=root, exts=exts)
        if baseline - n >= 5:
            loose.append("【%s】实际 %d，基线 %d 过松，请下调" % (name, n, baseline))
    assert not loose, "B 批棘轮基线虚高：\n" + "\n".join(loose)


@pytest.mark.parametrize("desc,pat,sample", SERVER_DEBT_PROBES,
                         ids=[p[0] for p in SERVER_DEBT_PROBES])
def test_server_debt_ratchet_catches_violation(tmp_path, desc, pat, sample):
    """守卫的守卫：把已知违规样本喂进同一扫描器，必须命中（防空壳）。"""
    f = tmp_path / "Probe.ts"
    f.write_text(sample, encoding="utf-8")
    n, offenders = count_matches(pat, frozenset(), root=str(tmp_path), exts=(".ts",))
    assert n >= 1, "%s 的样本未被识别——守卫是空壳" % desc
    assert relpath(str(f), str(tmp_path)) in offenders, "%s 的 offenders 定位不到文件" % desc


# ======================================================================
# CP-04-B：auth/ 顶层静态 import 图无环（报告 §6 CP-04；现状靠注释维持「谁必须惰性加载」）
#
# 口径：只算 ESM 静态 import/export-from（静态 import 按规范必在顶层，所以「顶层」
# 与「静态」是同一件事）；`await import()` 惰性边不计入——它正是当前规避环的那条腿，
# 把它算进来等于把待修的现状直接判成结论。类型-only import 编译期擦除、不构成运行时边，
# 同样排除（实测：含不含 type-only 两个口径当前都无环，取严口径的意义
# 在于将来有人加一条静态反向边时当场拦下，而不是等运行时炸）。
# ======================================================================
_IMPORT_STMT_RE = re.compile(r"^(?:import|export)\b")
_SPECIFIER_RE = re.compile(r"['\"](\.[^'\"]+)['\"]")
# `export function/class/const…` 是声明而非 re-export。把它当作 import 起始行会让状态机
# 一路「续行」到函数体里，把 `await import()` 吞成静态边——惰性边正是当前规避环的那条腿。
_EXPORT_DECL_RE = re.compile(
    r"^export\s+(?:async\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?"
    r"(?:function|class|const|let|var|enum|interface|namespace)\b"
)
_DYNAMIC_IMPORT_RE = re.compile(r"(?:await\s+)?import\s*\(")


def _top_level_static_edges(base_dir):
    """解析 base_dir 下 .ts 的顶层静态相对 import，返回 {相对路径: {目标相对路径}}。

    目标已把 ESM 写的 `.js` 归一到磁盘上的 `.ts`；解析不到的外部/生成件直接丢弃。
    """
    edges = {}
    for dp, dirs, fns in os.walk(base_dir):
        dirs[:] = [d for d in dirs if d not in EXCLUDE_DIRS]
        for fn in fns:
            if not fn.endswith(".ts") or fn.endswith(".d.ts"):
                continue
            path = os.path.join(dp, fn)
            src = read_text(path)
            outs = set()
            in_stmt = False
            for line in src.split("\n"):
                s = line.strip()
                if s.startswith("//") or s.startswith("*"):
                    continue  # 注释里的 import 行不算边
                if not in_stmt:
                    if not _IMPORT_STMT_RE.match(s):
                        continue
                    if s.startswith("import type") or s.startswith("export type"):
                        continue
                    if _EXPORT_DECL_RE.match(s):
                        continue
                    in_stmt = True
                elif _DYNAMIC_IMPORT_RE.search(s):
                    in_stmt = False  # 状态机跟丢了：这行不是 import 续行，不计边
                    continue
                m = _SPECIFIER_RE.search(s)
                if not m:
                    continue
                spec = m.group(1)
                target = os.path.normpath(os.path.join(dp, spec))
                # ESM 源码写 `./b.js`，磁盘上是 `b.ts`——两种后缀都要试，否则整棵边图为空
                cands = [target + ".ts", os.path.join(target, "index.ts")]
                if target.endswith(".js"):
                    base = target[:-3]
                    cands = [base + ".ts", os.path.join(base, "index.ts")] + cands
                for cand in cands:
                    if os.path.isfile(cand):
                        outs.add(os.path.relpath(cand, base_dir).replace(os.sep, "/"))
                        break
                in_stmt = False
            edges[os.path.relpath(path, base_dir).replace(os.sep, "/")] = outs
    return edges


def _first_cycle(edges):
    """DFS 找一条环路径（返回节点序列，首尾同节点）；无环返回 None。"""
    color = {}
    stack = []

    def dfs(node):
        color[node] = 1
        stack.append(node)
        for nxt in sorted(edges.get(node, ())):
            if nxt not in edges:
                continue  # 解析不到的外部/生成件不是本图节点
            if color.get(nxt) == 1:
                return stack[stack.index(nxt):] + [nxt]
            if color.get(nxt) == 2:
                continue
            hit = dfs(nxt)
            if hit:
                return hit
        color[node] = 2
        stack.pop()
        return None

    for node in sorted(edges):
        if color.get(node, 0) == 0:
            hit = dfs(node)
            if hit:
                return hit
    return None


def test_auth_import_graph_is_acyclic():
    """CP-04-B：auth/ 顶层静态 import 无环——把「靠注释维持的依赖方向」交给机器。"""
    if not os.path.isdir(AUTH_DIR):
        pytest.skip("server/app/auth 不存在（目录改名须同步本守卫）")
    edges = _top_level_static_edges(AUTH_DIR)
    cycle = _first_cycle(edges)
    assert not cycle, (
        "server/app/auth 出现顶层静态 import 环（%s）：CP-04 的三节点环当前是用「惰性 await import」"
        "维持不成环的，静态边一旦补上会在 ESM 初始化期当场炸；正解见修法 A/C（谓词提纯 + 显式分层）"
        % " -> ".join(cycle)
    )


def test_auth_cycle_detector_catches_violation(tmp_path):
    """守卫的守卫：造一对互相静态 import 的文件，检测器必须报环；惰性 import 不误判。"""
    (tmp_path / "a.ts").write_text("import { b } from './b.js'\nexport const a = 1\n", encoding="utf-8")
    (tmp_path / "b.ts").write_text("import { a } from './a.js'\nexport const b = 1\n", encoding="utf-8")
    (tmp_path / "c.ts").write_text(
        "import { a } from './a.js'\nexport async function c() {\n  const m = await import('./b.js')\n  return m\n}\n",
        encoding="utf-8")
    edges = _top_level_static_edges(str(tmp_path))
    assert edges["a.ts"] == {"b.ts"} and edges["b.ts"] == {"a.ts"}, edges
    assert edges["c.ts"] == {"a.ts"}, "惰性 await import 被算成静态边——口径失真"
    cycle = _first_cycle(edges)
    assert cycle and cycle[0] == cycle[-1], "静态环未被识别：CP-04-B 是空壳（%s）" % cycle


# ======================================================================
# DEBT-A1（三期）收口闸：「新增无事务写」
#   报告 §1 记 事务块/写调用 = 81/415 ≈ 19.5%，并点名「新增无事务写无守卫禁止」。
#   判据取三期原口径的形状——**写调用 ≥5 且事务块 = 0 的文件数**（God-class 式整文件零事务），
#   而不是全局比例：比例闸会让任何一笔单行合法写入都判红，逼出「为过闸而套事务」的假事务。
#   基线 8 =  纳批当日实测（TaskService 已由 AUD2-P0-3 事务化退出该名单）。
# ======================================================================
WRITE_CALL_RE = re.compile(r"\.create\(|\.insert\(|\.update\(|\.delete\(|\.del\(|\.bulkInsert\(")
TRANSACTION_RE = re.compile(r"\.transaction\(")
UNTRANSACTIONAL_WRITE_MIN = 5
UNTRANSACTIONAL_FILE_BASELINE = 0


def _untransactional_write_files(base_dir, min_writes=UNTRANSACTIONAL_WRITE_MIN):
    """返回 base_dir 下「写调用 ≥min_writes 且零事务块」的文件相对路径列表。"""
    hits = []
    for p in prod_py(base_dir, (".ts",)):
        src = read_text(p)
        w = len(WRITE_CALL_RE.findall(src))
        t = len(TRANSACTION_RE.findall(src))
        if w >= min_writes and t == 0:
            hits.append(relpath(p, base_dir))
    return sorted(hits)


def test_no_new_untransactional_write_file():
    """DEBT-A1：多写零事务的文件数不得上升（新文件必须自带事务，存量随批只减）。"""
    hits = _untransactional_write_files(SRV_APP)
    assert len(hits) <= UNTRANSACTIONAL_FILE_BASELINE, (
        "出现「写 ≥%d 却零事务」的新文件（现 %d 个 > 基线 %d）：%s"
        % (UNTRANSACTIONAL_WRITE_MIN, len(hits), UNTRANSACTIONAL_FILE_BASELINE, hits)
    )


def test_untransactional_detector_catches_violation(tmp_path):
    """守卫的守卫：5 条写零事务必须判入，带事务/写数不足不得误判。"""
    (tmp_path / "Heavy.ts").write_text(
        "await A.create({})\nawait A.update({})\nawait A.delete({})\n"
        "await B.create({})\nawait B.update({})\n", encoding="utf-8")
    (tmp_path / "Txn.ts").write_text(
        "await db.transaction(async (trx) => {\n  await A.create({})\n  await A.update({})\n"
        "  await A.delete({})\n  await B.create({})\n  await B.update({})\n})\n", encoding="utf-8")
    (tmp_path / "Light.ts").write_text("await A.create({})\nawait A.update({})\n", encoding="utf-8")
    hits = _untransactional_write_files(str(tmp_path))
    assert hits == ["Heavy.ts"], "多写零事务样本未被识别（或事务/小样本被误判）：%s" % hits
    assert _untransactional_write_files(str(tmp_path), min_writes=2) == ["Heavy.ts", "Light.ts"], \
        "阈值参数失效——判据不可调＝将来收口时只能放宽基线"
