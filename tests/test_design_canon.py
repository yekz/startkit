# -*- coding: utf-8 -*-
"""设计体系 canon 守卫（2026-08-20 建）：
- G-D1 契约反查：validate_design.py 全量通过（coreTokens 值一致/主题白名单双向/page块唯一/
  组件对账/chrome 一致/⑦ 标题收口/⑨ 页面布局原语）
- G-D2 反查有效性自证：值漂移/缺失/白名单漂移/组件漂移必须被抓到（防守卫空壳）
- G-D3 对比度防新增回归：全主题失败集合必须为空（2026-09-11 起无豁免主题，见 KNOWN_FAIL_THEMES）
- G-D4 幽灵 token 引用：业务层 var() 引用必须有定义（迁移误配/孤立引用防回潮）
- G-D5 SSOT 漂移扫描：validate_canon 全仓通过 + 「将非现行设计版本标为现行」必须被抓
- G-D7 守卫的守卫：ssot_route 路由决策表 + --canon/--theme/--pages 增量模式非空壳
"""
import json
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _disp(path):
    """与 validate_design/_disp 同口径的挂账键——必须一致，否则探针的 ledger 行对不上命中键。

    Windows 上 pytest tmp_path 在 C:、本仓在 E:，`os.path.relpath` 跨盘直接抛 ValueError；
    跨盘退回 POSIX 绝对路径（先例 gen_db_schema.py::_disp_path）。
    """
    try:
        return os.path.relpath(path, ROOT).replace(os.sep, "/")
    except ValueError:
        return os.path.abspath(path).replace(os.sep, "/")


sys.path.insert(0, os.path.join(ROOT, "tools"))

from canon_schema import load_canon  # noqa: E402
from check_contrast import theme_contrast_report  # noqa: E402
from validate_design import (  # noqa: E402
    COMPONENTS_DIR,
    THEMES_DIR,
    check_components,
    check_core_tokens,
    check_theme_whitelist,
    validate_design,
)

# 已知对比度失败主题（须与 canon.d/design.yaml → knownIssues 登记同步；修好即从两处删除）。
#  清空：red-field 画布由品牌红 #EF3340 改浅红 #FAEAEB 后，29 主题 check_contrast 全绿，
# 长期挂在 canon knownIssues 的对比度债已清偿——本集合不再有任何豁免项。
# 新债必须**先修**再考虑登记；确需登记时同步写 canon knownIssues（否则本文件 ① 断言即 FAIL）。
KNOWN_FAIL_THEMES = set()


def _all_theme_ids():
    canon = load_canon().model_dump()
    design = canon["design"]
    # 主题 ID 唯一来源 = themeGroups（扁平化 list），与 gen_theme_code.py 同源；
    # 旧 canon["design"]["themes"]（hue 色系分组）已于  删除。
    theme_groups = design.get("themeGroups") or {}
    return [t for gcfg in theme_groups.values()
            for t in (gcfg.get("list", []) if isinstance(gcfg, dict) else [])]


def test_design_validate_passes():
    ok, probs = validate_design()
    assert ok, "设计体系契约反查 FAIL：\n%s" % "\n".join(probs)


def test_core_token_value_drift_caught():
    """G-D2a：契约值漂移必须被抓。"""
    base = {"--brand": "#EF3340"}
    probs = check_core_tokens({"brand": {"brand": "#EF3341"}}, base)
    assert any("漂移" in p for p in probs), "值漂移未被识别——守卫是空壳"


def test_core_token_missing_caught():
    """G-D2b：契约 token 缺失必须被抓。"""
    probs = check_core_tokens({"brand": {"brand-strong": "#C92B36"}}, {})
    assert any("缺失" in p for p in probs), "token 缺失未被识别——守卫是空壳"


def test_theme_whitelist_drift_caught():
    """G-D2c：白名单漂移必须被抓。"""
    probs = check_theme_whitelist({"brandRed": ["warm-aurora"], "info": [], "ip": []}, THEMES_DIR)
    assert probs, "白名单漂移未被识别——守卫是空壳"


def test_components_drift_caught():
    """G-D2d：组件清单漂移必须被抓。"""
    probs = check_components(["s-fake-component"], COMPONENTS_DIR)
    assert probs, "组件清单漂移未被识别——守卫是空壳"


def test_no_ghost_token_references():
    """G-D4：业务层 wxss 无幽灵 token 引用（var() 引用必须有定义）。
    2026-08-20 打卡胶囊阴影 bug 教训：迁移脚本把无定义的 --sh-badge 机械映射为
    --shadow-badge，意外赋予从未有过的视觉。本守卫防「引用未定义 token」回潮。
    2026-08-23：进程内调用 check_ghost_tokens（免 subprocess fork）。
    注意：check_ghost_tokens 模块 import 即做全仓定义收集，扫描结果稳定（定义集在
    themes/ + app.wxss，测试不改这些文件），故可直接调用 main()。"""
    import check_ghost_tokens
    code = check_ghost_tokens.main()
    assert code == 0, "幽灵 token 引用守卫 FAIL（存在引用未定义的 var()）"


def test_canon_drift_scan_passes():
    """G-D5a（2026-09-20 F4 窄化）：canon 值漂移全仓兜底（validate_canon 单工具）。

    原实现调 check_ssot.run_ssot_guards(inproc=True) 一次跑三件套（validate_canon +
    check_ghost_tokens + validate_design），与同文件 G-D1（validate_design 全量）、
    G-D4（check_ghost_tokens 全量）**逐项重复**，且与 pre-commit 的 run_canon_drift
    （tools/ssot_route.py 决策）构成「一次提交最多验 3 遍」（审计档 D3-4）。
    窄化后只保留**独占**的那一向：canon 值漂移全仓扫描（含 fact_self_check 事实形态
    自证）——G-D1/G-D4 覆盖不到它，pre-commit 只在 staged 命中路由项时跑，pytest 面
    唯一常跑兜底就是本用例。ghost/design 两向的等价性经篡改实验实证（同一致红于
    G-D4 与本用例双报，删并重跑后 G-D1/G-D4 仍各自常绿兜底）。
    """
    _argv = sys.argv
    sys.argv = [os.path.join(ROOT, "tools", "validate_canon.py")]  # 全仓模式，避开 pytest 参数误解析
    try:
        import validate_canon
        code = validate_canon.main()
    finally:
        sys.argv = _argv
    assert code == 0, "canon 值漂移全仓扫描 FAIL（活跃文档/代码出现 ≠ canon 的 SSOT 值）"


def test_canon_design_version_drift_caught():
    """G-D5b（自证）：将非现行设计版本（V2.1）标为现行必须被抓。
    防守卫空壳：若 validate_canon 不再扫描 design.version，本用例即 FAIL。
    注：自证文件放仓库根（与 REPO_ROOT 同盘，避免 Windows 跨盘 relpath 失败；
    且不在 tests/tools/scripts 跳过清单内，--files 增量口径下仍会被扫）。
    2026-08-23：验证调用改进程内 validate_canon.main()——必须走 --files 增量模式
    （探针在仓库根，全仓 collect_md_files 虽含根 .md，但有意用 --files 最窄范围，
    口径与原 subprocess 一致）。"""
    import contextlib
    import io
    bad = os.path.join(ROOT, "_drift-自证.md")
    try:
        with open(bad, "w", encoding="utf-8") as f:
            f.write("# 设计规范\n\n本规范为现行 **V2.1** 设计系统。\n")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import validate_canon
        old_argv = list(sys.argv)
        sys.argv = ["validate_canon.py", "--files", bad]
        try:
            buf = io.StringIO()
            with contextlib.redirect_stderr(buf):
                code = validate_canon.main()
            text = buf.getvalue()
        finally:
            sys.argv = old_argv
        assert code == 1, "应 FAIL：将 V2.1 标为现行未被拦截（守卫空壳！）"
        assert "设计版本漂移" in text, f"报错信息缺设计版本漂移:\n{text}"
    finally:
        if os.path.exists(bad):
            os.remove(bad)


def _run_validate_canon_files(path):
    """进程内走 validate_canon.main() --files 单文件模式，返回 (退出码, stderr 文本)。"""
    import contextlib
    import io
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_canon
    old_argv = list(sys.argv)
    sys.argv = ["validate_canon.py", "--files", path]
    try:
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            code = validate_canon.main()
        return code, buf.getvalue()
    finally:
        sys.argv = old_argv


def test_version_fact_ghost_current_claim_caught():
    """G-D5c（自证）：版本号语义守卫——旧版本被「当前」声明词括定为现行必须被抓。

    2026-08-25 建：版本号事实为「单调递增语义」，旧值仅当被当前/现行/最新等声明词
    括定（声称某旧版是现行）才判漂移；历史部署记录/中性引用默认豁免。本用例喂
    一行「当前版本 0.3.90」（≠ canon 0.3.93，且行内无历史豁免词）必须 FAIL——
    防语义守卫退化成「版本号完全不扫」的空壳。
    探针走仓库根 --files 通道（与 G-D5b 同口径）。"""
    import contextlib
    import io
    bad = os.path.join(ROOT, "_drift-版本自证-ghost.md")
    try:
        with open(bad, "w", encoding="utf-8") as f:
            f.write("# 运行说明\n\n当前版本 **0.3.90** 正在运行。\n")
        code, text = _run_validate_canon_files(bad)
        assert code == 1, "应 FAIL：旧版本被「当前」声明未被拦截（版本号守卫空壳！）"
        assert "体验版号 漂移" in text, f"报错信息缺体验版号漂移:\n{text}"
    finally:
        if os.path.exists(bad):
            os.remove(bad)


def test_version_fact_history_references_immune():
    """G-D5d（自证）：版本号语义守卫——历史部署记录旧值必须豁免（2026-08-25 根治）。

    症状：部署升体验版号后，PROJECT_STATE.md 的历史部署记录（v0.3.92 等旧值）被
    canon 漂移误拦，需人工补「（此前版本）」豁免词（#13/#15 已各踩一次）。
    根治：版本号事实旧值默认视为历史回叙（版本单调递增），仅当被当前/现行/最新等
    声明词括定才判 FAIL。本用例喂三类无传统豁免词的历史/中性引用（此前版本部署、
    已部署 v0.3.92、中性 v0.3.90 引用）必须 PASS——防语义守卫对版本号误伤历史记录。
    探针走仓库根 --files 通道（与 G-D5b 同口径）。"""
    bad = os.path.join(ROOT, "_drift-版本自证-history.md")
    try:
        with open(bad, "w", encoding="utf-8") as f:
            f.write(
                "# 版本历史\n\n"
                "- 2026-08-25 部署：体验版 **v0.3.92**（deploy.sh，commit 5321c14b）。\n"
                "- 2026-08-25 #12 排班编辑（commit 951b0940，**已部署 v0.3.92**）\n"
                "- 数据说明：格式兼容 v0.3.90 起的导出文件\n"
            )
        code, text = _run_validate_canon_files(bad)
        assert code == 0, f"历史部署记录旧版本号被误拦（应豁免）：\n{text}"
    finally:
        if os.path.exists(bad):
            os.remove(bad)


def test_fact_pattern_self_match():
    """G-D5e：每条漂移事实的形态正则必须命中自己的 canon 现值——脱钩即 FAIL（不当假绿闸门）。

    漂移扫描「零命中」有两种读法：文档干净 / 形态与 canon 脱钩（canon 值演进后 pattern 停在旧
    形状）。第二种全仓无人可辨，且恰恰是最危险的时候——所有人以为「这个事实有守卫罩着」。
    validate_canon.fact_self_check 把它变成显式 FAIL；本用例钉住闸门自身可变红（非空壳）。
    """
    import copy
    import re

    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_canon as vc
    facts = vc.build_facts(vc.load_canon().model_dump())
    assert facts, "facts 清单为空 —— build_facts 是空壳"
    assert vc.fact_self_check(facts) == [], (
        "存在事实形态失效（pattern 不命中 canon 现值），漂移闸门恒不命中：%s"
        % vc.fact_self_check(facts)
    )

    scalars = [f for f in facts if f["expected"] is not None]
    assert scalars, "无非集合事实可校验（自证空壳）"
    dead = copy.deepcopy(scalars)
    for f in dead:
        f["regex"] = re.compile(r"(?!x)x_never_matches")
    errs = vc.fact_self_check(dead)
    assert len(errs) == len(scalars), (
        "脱钩形态未被逐条报出（fact_self_check 空壳）：%s" % errs)

    # 集合事实（owner openid）：有成员却全不命中 = 形态脱钩必须报；canon 无成员值时不得误报
    #（换机/新克隆没配 canon.secrets.yaml 是常态，闸门不能反过来拦环境）。
    coll = [f for f in facts if f["expected"] is None]
    if coll:
        dead_coll = copy.deepcopy(coll)
        dead_coll[0]["regex"] = re.compile(r"(?!x)x_never_matches")
        assert vc.fact_self_check(dead_coll, members={"oNOPE000000"}), (
            "集合事实脱钩未被报出（成员判定空壳）")
        assert vc.fact_self_check(dead_coll, members=set()) == [], (
            "canon 无集合值时误报（成员判定不该拦空环境）")


def test_archive_layer_out_of_drift_scan():
    """归档层不入漂移扫描面（双向自证：剪枝生效 + 未把整个 docs 剪成空扫）。

    归档档的本职是抄录「当时」的旧值（旧版号 / 旧 envId），拿现行 canon 比对必然假红；
    但剪枝若写宽（如按 rel 前缀误伤）会把现行依据一并放过，故两向都要钉。
    """
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_canon as vc
    files = [os.path.relpath(p, vc.REPO_ROOT).replace(os.sep, "/")
             for p in vc.collect_md_files()]
    assert any(f.startswith("docs/") for f in files), "docs 整棵树被剪空 —— 漂移扫描面失效"
    assert not [f for f in files if "/archive/" in f], (
        "归档层进了漂移扫描面（归档行引用旧值即假红）：%s" % files[:3])


def test_new_file_ghost_caught_incremental():
    """G-D6a（自证）：新增业务文件的幽灵 token 必须被「增量」抓到。
    精确路由（v3）：新增/修改业务文件走 check_ghost --files 增量——定义集（themes +
    app.wxss）可信（本次变更触发全量/上次已验），只扫变更文件即可判定引用有效性，
    不需要全仓重扫。若增量模式漏抓，说明定义集收集或路径匹配有 bug。
    2026-08-23：验证调用改进程内 check_ghost_tokens.scan_file()（探针文件物理写入
    不能省——scan_file 按磁盘路径读取）。
    2026-08-23（探针迁移）：探针文件原放 miniprogram/components/_probe-ssot-gd6/，
    Windows 下 shutil.rmtree 偶发清理失败残留 → 污染 check_components 目录对账 +
    ghost 全量扫描（随机 seed 下偶发 FAIL，docs/system/待办.md P2）。
    现移到 scripts/tmp/（gitignored、守卫对账域外）：scan_file 接受任意路径，
    该探针不在 node_modules/miniprogram_npm 跳过域内，仍会被增量扫到——自证语义不变，
    残留不再影响任何对账。"""
    import contextlib
    import io
    probe_dir = os.path.join(ROOT, "scripts", "tmp")
    os.makedirs(probe_dir, exist_ok=True)
    probe = os.path.join(probe_dir, "_probe-ssot-gd6.wxss")
    try:
        with open(probe, "w", encoding="utf-8") as f:
            f.write(".probe { background: var(--ghost-token-gd6-undefined); }\n")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import check_ghost_tokens
        burp = io.StringIO()
        with contextlib.redirect_stdout(burp):
            issues = check_ghost_tokens.scan_file(probe)
        assert issues, "应 FAIL：增量模式漏抓新增文件的幽灵 token（定义集 bug！）"
        assert any("--ghost-token-gd6-undefined" in i for i in issues), (
            f"增量模式未报告幽灵 token:\n{issues}"
        )
    finally:
        if os.path.exists(probe):
            os.remove(probe)


def test_forbidden_alias_var_caught():
    """G-D6d（自证，2026-09-15 建）：禁用别名 token（--bg-page/--bg-card/--bg-input）的消费必须被抓。

    背景（真实 bug）：`--bg-card: var(--bg-surface)` 这类别名定义在 page 元素上，WXSS 的
    var() 在**声明处**解析——主题文件在页面内部 .theme-* 覆盖 --bg-surface 也改变不了
    别名的值，别名恒为基层浅色。实例：points/manage.wxss 消费 --bg-card → 黑主题下
    summary-card/流水卡白底。三者已按 canon 2026-08-22 收敛口径废弃，guards.yaml
    ghost.forbidden_vars 登记，check_ghost_tokens 扫描拦截——本用例锁定拦截面不退化。"""
    import contextlib
    import io
    probe_dir = os.path.join(ROOT, "scripts", "tmp")
    os.makedirs(probe_dir, exist_ok=True)
    probe = os.path.join(probe_dir, "_probe-ssot-gd7.wxss")
    try:
        with open(probe, "w", encoding="utf-8") as f:
            f.write(".probe { background: var(--bg-card); }\n")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import check_ghost_tokens
        issues = check_ghost_tokens.scan_file(probe)
        assert issues and any("禁用别名 token --bg-card" in i for i in issues), (
            f"应 FAIL：禁用别名 --bg-card 未被拦（forbidden_vars 扫描面退化！）:\n{issues}"
        )
        # 对照：角色语义 token 不得被误拦
        with open(probe, "w", encoding="utf-8") as f:
            f.write(".probe { background: var(--bg-surface); }\n")
        issues_ok = check_ghost_tokens.scan_file(probe)
        assert not issues_ok, f"角色语义 token --bg-surface 被误拦：\n{issues_ok}"
    finally:
        if os.path.exists(probe):
            os.remove(probe)


def test_ghost_with_fallback_and_comment_handling():
    """G-D6c（自证，2026-09-11 建）：带 fallback 的幽灵引用必须被抓；注释里的 var() 不得误报。

    背景（真实 bug）：`var(--bg-elevated, #fff)` 形态长期逃逸——旧 VAR_RE 为
    `var\\(\\s*(--[\\w-]+)\\s*\\)`，**不匹配含逗号的写法**，于是「引用一个从不存在的 token」
    被兜底值静默掩盖：全仓 34 处未定义 token 引用无人拦，直到深色主题下卡片恒为写死白底、
    正文浅灰压白底（对比度 1.52:1 不可读）才由用户肉眼发现。G-D6a 的探针不带 fallback，
    恰好绕开了这条盲区——故本用例专门盯它。

    三条断言：
      ① 带 fallback 的未定义 token → 必须 FAIL（本次盲区）
      ② 已定义 token + fallback → 不得误报（兜底写法本身不违规，藏 bug 才违规）
      ③ 注释里的 var() → 不得误报（历史说明常写「原 var(--x, #y) 已改 --z」）"""
    import check_ghost_tokens

    probe_dir = os.path.join(ROOT, "scripts", "tmp")
    os.makedirs(probe_dir, exist_ok=True)
    probe = os.path.join(probe_dir, "_probe-ssot-gd6c.wxss")
    try:
        with open(probe, "w", encoding="utf-8") as f:
            f.write("/* 历史说明：原 var(--ghost-in-comment-gd6c, #fff) 已改 --soft */\n")
            f.write(".a { background: var(--ghost-fallback-gd6c, #fff); }\n")
            f.write(".b { color: var(--soft, #F5F4F2); }\n")
            f.write(".c { background: var(--ghost-plain-gd6c); }\n")
        issues = check_ghost_tokens.scan_file(probe)
        joined = "\n".join(issues)

        # ① 带 fallback 的未定义 token 必须被抓
        assert any("--ghost-fallback-gd6c" in i for i in issues), (
            f"带 fallback 的幽灵 token 未被抓——本次盲区未根治:\n{issues}"
        )
        # ①b 不带 fallback 的（既有能力）仍须被抓
        assert any("--ghost-plain-gd6c" in i for i in issues), (
            f"不带 fallback 的幽灵 token 未被抓:\n{issues}"
        )
        # ② 已定义 token 带 fallback 不得误报
        assert "--soft" not in joined, f"已定义 token 被误报:\n{issues}"
        # ③ 注释里的 var() 不得误报
        assert "ghost-in-comment-gd6c" not in joined, f"注释里的 var() 被误报:\n{issues}"
    finally:
        if os.path.exists(probe):
            os.remove(probe)


def test_canon_added_token_unsynced_caught():
    """G-D6b（自证）：canon 契约源新增 token 但 _base.wxss 未同步 → validate_design 必抓。
    精确路由（v3）：canon.d/ 契约源变更是唯一「全量」场景（它是所有定义源的上游）；
    新增 token 未同步渲染层 = 契约漂移，validate_design check_core_tokens 应 FAIL。
    2026-08-23：验证调用改进程内 validate_design.run_validate_design()（探针写入
    canon.d/design.yaml 物理篡改不能省——守卫读磁盘）。"""
    import contextlib
    import io
    import re as _re
    canon_path = os.path.join(ROOT, "canon.d", "design.yaml")
    with open(canon_path, encoding="utf-8") as f:
        orig = f.read()
    try:
        # 在 coreTokens 块内最后一个 token 行（dur-mid）后插入 probe token
        probe_line = '    probe-ssot-gd6: "#123456"           # G-D6b 自证探针\n'
        anchor = '    dur-mid: "0.18s ease"'
        assert anchor in orig, "coreTokens 锚点 dur-mid 未找到（结构变了？）"
        modified = orig.replace(anchor, anchor + "\n" + probe_line, 1)
        with open(canon_path, "w", encoding="utf-8") as f:
            f.write(modified)
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import validate_design
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            code, text = validate_design.run_validate_design([], force_canon=True)
        full = text + buf.getvalue()
        assert code == 1, "应 FAIL：canon 新增 token 未同步 _base.wxss 未被抓（契约漂移守卫空壳！）"
        assert "契约token缺失" in full, f"报错信息缺契约token缺失:\n{full}"
    finally:
        # 幂等恢复（加固）：无论 orig 是否已被历史残留污染，都强制移除
        # probe 行；且 newline="\n" LF 写回——Windows 文本模式会把 \n 转 \r\n，
        # 曾致 design.yaml 被 CRLF 污染（下次 anchor 匹配失败）+ probe 自蔓延残留
        # （finally 写回「已含 probe 的 orig」→ 永久残留 → check_ssot/validate_design 误报）。
        import re as _re2
        clean = _re2.sub(r"^    probe-ssot-gd6:.*\n?", "", orig, flags=_re2.M)
        with open(canon_path, "w", encoding="utf-8", newline="\n") as f:
            f.write(clean)


def test_code_design_version_drift_caught():
    """G-D5c（自证）：代码文件里的「现行 V2.1」声明也必须被抓。
    2026-08-20 代码层加固：theme.ts 主题描述曾写「现行 V2.1」漏网（validate_canon
    原先只扫 .md）。本用例验证代码文件（.ts）的设计版本声明同样受 canon 单源约束。
    2026-08-23：验证调用改进程内 validate_canon.main()——必须走 --files 增量模式
    （全仓 collect_code_files 有固定扫描面，不覆盖仓库根探针文件；
    --files 明确指定路径是最窄有效范围）。"""
    import contextlib
    import io
    bad = os.path.join(ROOT, "_drift-code-自证.ts")
    try:
        with open(bad, "w", encoding="utf-8") as f:
            f.write("// 主题描述\nconst desc = '现行 V2.1 · 冷灰骨架';\n")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import validate_canon
        # 进程内重建 sys.argv → --files 增量模式（与原 subprocess 口径一致）
        old_argv = list(sys.argv)
        sys.argv = ["validate_canon.py", "--files", bad]
        try:
            buf = io.StringIO()
            with contextlib.redirect_stderr(buf):
                code = validate_canon.main()
            text = buf.getvalue()
        finally:
            sys.argv = old_argv
        assert code == 1, "应 FAIL：代码里将 V2.1 标为现行未被拦截（代码层守卫空壳！）"
        assert "设计版本漂移" in text, f"报错信息缺设计版本漂移:\n{text}"
    finally:
        if os.path.exists(bad):
            os.remove(bad)


def test_contrast_no_new_fails_beyond_known():
    """G-D3：对比度防新增回归（双向，2026-08-23 合并重复定义）：
    ① KNOWN_FAIL_THEMES 常量必须 ⊆ canon knownIssues 登记（防常量-登记双源漂移）；
    ② 实际对比度失败主题必须 ⊆ KNOWN_FAIL_THEMES（防新增失败未登记）。
    注：原 72 行旧版只查①且与 215 行同名被静默覆盖（永不执行），现合并进本函数。"""
    # ① 常量 ↔ canon 登记一致性（原 72 行旧版逻辑）
    canon = load_canon().model_dump()
    known_issues = canon["design"]["knownIssues"]
    for tid in KNOWN_FAIL_THEMES:
        assert any(tid in issue for issue in known_issues), (
            f"{tid} 在 KNOWN_FAIL_THEMES 但未登记 canon.d/design.yaml knownIssues——两处须同步"
        )
    # ② 运行时失败 ⊆ 常量（原 215 行逻辑）
    fail_themes = set()
    for tid in _all_theme_ids():
        _, fails = theme_contrast_report(tid)
        if fails:
            fail_themes.add(tid)
    unexpected = fail_themes - KNOWN_FAIL_THEMES
    assert not unexpected, (
        f"对比度新增失败主题（未登记 knownIssues）: {sorted(unexpected)}——新增漂移须修复后登记"
    )


@pytest.mark.parametrize("tid", ["signal-ink", "black-red"])
def test_contrast_known_good_themes_pass(tid):
    """G-D3b：标杆主题必须持续达标（signal-ink 默认基准 / black-red 暗色）。"""
    _, fails = theme_contrast_report(tid)
    assert fails == 0, f"{tid} 出现对比度失败（基线 ≥4.5:1）"


# ---------------- G-D7：守卫的守卫（路由决策 + 增量模式非空壳） ----------------
# 用户关切：pre-commit 的 SSOT 精确路由（v5）本身有没有被测试？
# 之前路由是 bash 内联逻辑，pytest 无法验证——v5 抽成 tools/ssot_route.py 纯函数，
# 本组用例证明：① 路由决策正确（哪个文件变 → 哪个守卫组合）② --canon/--theme
# 增量模式不是空壳（该抓的漂移必抓）。


# G-D7a 路由决策表（重构 B3：7 个独立用例 → 表驱动）。
# 字段：(描述, files, new_files, must_sub 必须含片段, must_exact 必须含精确命令,
#              not_sub 不得含片段, not_exact 不得含精确命令 c == m)
# 精确命令语义：`tools/validate_design.py`（无参数）才是"全量"；`--canon`/`--theme X`
# 是带参变体，子串 `validate_design.py` 无法区分，故全量判定一律用 must_exact/not_exact。
ROUTE_CASES = [
    ("canon.d 变更 → 契约对账 + 值漂移全仓，不跑 ghost",
     ["canon.d/design.yaml"], None,
     ["validate_design.py --canon", "tools/validate_canon.py"], [],
     ["check_ghost"], []),
    ("_base 变更 → validate_design 全量（唯一圈所有主题场景）",
     ["miniprogram/styles/themes/_base.wxss"], None,
     [], ["tools/validate_design.py"],
     [], []),
    ("themes/X 变更 → 只验 X（--theme + 幽灵 + 漂移），不触发全量",
     ["miniprogram/styles/themes/red-obsidian.wxss"], None,
     ["--theme red-obsidian",
      "check_ghost_tokens.py --files miniprogram/styles/themes/red-obsidian.wxss",
      "validate_canon.py --files miniprogram/styles/themes/red-obsidian.wxss"], [],
     [], ["tools/validate_design.py"]),
    ("页面 wxss 变更 → 三增量（含页面扫描 ⑦/⑨），不触发任何全量",
     ["miniprogram/pages/attendance/attendance.wxss"], None,
     ["validate_canon.py --files", "check_ghost_tokens.py --files",
      "validate_design.py --pages"], [],
     [], ["tools/validate_design.py"]),
    ("非页面业务文件/文档 → 双增量，不跑页面扫描",
     ["miniprogram/components/s-card/index.wxss",
      "docs/design/小程序端/视觉规范.md"], None,
     ["validate_canon.py --files", "check_ghost_tokens.py --files"], [],
     ["validate_design.py --pages"], ["tools/validate_design.py"]),
    ("canon+theme 同时变 → 两分支都触发（v4 隐藏 bug：不能 if/elif 短路）",
     ["canon.d/design.yaml", "miniprogram/styles/themes/red-obsidian.wxss"], None,
     ["--canon", "--theme red-obsidian"], [],
     [], []),
    ("新增主题文件（A）→ 全量清单对账 + 差异块增量",
     ["miniprogram/styles/themes/neon-dark.wxss"],
     {"miniprogram/styles/themes/neon-dark.wxss"},
     ["--theme neon-dark"], ["tools/validate_design.py"],
     [], []),
    ("修改主题文件（M）→ 不触发全量，只圈变更主题",
     ["miniprogram/styles/themes/red-obsidian.wxss"], set(),
     ["--theme red-obsidian"], [],
     [], ["tools/validate_design.py"]),
]


@pytest.mark.parametrize(
    "desc,files,new_files,must_sub,must_exact,not_sub,not_exact",
    ROUTE_CASES, ids=[c[0] for c in ROUTE_CASES])
def test_route_gates(desc, files, new_files, must_sub, must_exact, not_sub, not_exact):
    """G-D7a 路由决策表驱动：ssot_route.route_staged 的输入-命令序列断言。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from ssot_route import route_staged
    cmds = [c for c, _ in route_staged(files, new_files=new_files or set())]
    for m in must_sub:
        assert any(m in c for c in cmds), f"[{desc}] 缺命令片段 {m!r}: {cmds}"
    for m in must_exact:
        assert m in cmds, f"[{desc}] 缺精确命令 {m!r}: {cmds}"
    for m in not_sub:
        assert not any(m in c for c in cmds), f"[{desc}] 不应含片段 {m!r}: {cmds}"
    for m in not_exact:
        assert m not in cmds, f"[{desc}] 不应含精确命令 {m!r}: {cmds}"


def test_design_canon_mode_not_empty():
    """G-D7b（自证）：validate_design --canon 不是空壳——canon 新增 token 未同步 _base 必抓。
    2026-08-23：验证调用改进程内 run_validate_design(["--canon"])。"""
    import contextlib
    import io
    canon_path = os.path.join(ROOT, "canon.d", "design.yaml")
    with open(canon_path, encoding="utf-8") as f:
        orig = f.read()
    try:
        probe_line = '    probe-ssot-gd7: "#123456"           # G-D7b 自证探针\n'
        anchor = '    dur-mid: "0.18s ease"'
        modified = orig.replace(anchor, anchor + "\n" + probe_line, 1)
        with open(canon_path, "w", encoding="utf-8") as f:
            f.write(modified)
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import validate_design
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            code, text = validate_design.run_validate_design(["--canon"], force_canon=True)
        full = text + buf.getvalue()
        assert code == 1, "应 FAIL：--canon 模式漏抓 canon 新增 token 未同步（空壳！）"
        assert "契约token缺失" in full, f"--canon 缺契约token缺失: {full}"
    finally:
        # 幂等恢复（同 G-D6b 加固）：强制移除 probe-ssot-gd7 行 + LF 写回（防 CRLF 污染/自蔓延）
        import re as _re3
        clean = _re3.sub(r"^    probe-ssot-gd7:.*\n?", "", orig, flags=_re3.M)
        with open(canon_path, "w", encoding="utf-8", newline="\n") as f:
            f.write(clean)


def test_design_theme_mode_not_empty():
    """G-D7c（自证）：validate_design --theme X 不是空壳——X 差异块含契约外变量必抓。
    注意：--theme 模式跳过清单级对账（②③④⑤⑦），但仍要抓 ①契约值漂移 + ⑥差异块⊆契约。
    2026-08-23（探针迁移）：探针原放 miniprogram/styles/themes/_probe-theme-gd7.wxss，
    Windows 下 os.remove 偶发失败残留 → 污染 theme 白名单双向对账（目录有而 canon 无）
    + page 块唯一性对账（docs/system/待办.md P2）。
    现移到 scripts/tmp/（gitignored、对账域外）：check_theme_vars_in_contract 支持
    --theme 传完整路径（以 .wxss 结尾且含分隔符 = 路径分支），探针残留不再影响
    白名单/对账。"""
    import contextlib
    import io
    probe_dir = os.path.join(ROOT, "scripts", "tmp")
    os.makedirs(probe_dir, exist_ok=True)
    probe = os.path.join(probe_dir, "_probe-theme-gd7.wxss")
    try:
        with open(probe, "w", encoding="utf-8") as f:
            f.write(".theme-_probe-theme-gd7 {\n  --probe-ghost-var: #123456;\n}\n")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import validate_design
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            code, text = validate_design.run_validate_design(
                ["--theme", os.path.join("scripts", "tmp", "_probe-theme-gd7.wxss")])
        full = text + buf.getvalue()
        assert code == 1, "应 FAIL：--theme 模式漏抓契约外变量（空壳！）"
        assert "契约外变量" in full, f"--theme 缺契约外变量: {full}"
    finally:
        if os.path.exists(probe):
            os.remove(probe)


# ---------------- G-D8：页面布局原语收口（⑨）+ --pages 模式非空壳 ----------------
# 背景：app.wxss 注释长期写着「页面禁止重复定义 .page」，但没有任何守卫执行它，
# 结果 5 个页面各自重定义 .page，以「同特异性、页面样式后加载」压掉全局规则，同时打断
# ① s-navbar 的 -16rpx/-24rpx 负边距贴顶 ② .page--safe 的 tabBar 留白（内容被 tabBar 遮挡）。
# 本组用例锁两件事：原语集合确实从 app.wxss 派生（不空转）+ 页面重定义会被抓（不是空壳）。


def test_page_primitives_derived_from_app_wxss():
    """G-D8a：原语集合从 app.wxss 派生，含关键原语且不误收非原语类（防守卫空转）。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import page_primitives
    prims = page_primitives()
    assert prims, "未能从 app.wxss 派生任何页面布局原语——⑨ 守卫将静默空转（幽灵 token 同类教训）"
    assert {".page", ".page--safe"} <= prims, f"派生原语集合缺关键原语: {sorted(prims)}"
    # 非原语类（同前缀但非布局原语）不得被误收，否则页面自有类会遭误报
    for decoy in (".page-bg-gradient", ".page-tip"):
        assert decoy not in prims, f"误收非原语类 {decoy}: {sorted(prims)}"


def test_page_layout_primitive_redefinition_caught(tmp_path):
    """G-D8b（自证）：探针页面 wxss 重定义 .page 必被抓；页面自有 .page-* 类不得误报。

    用 tmp_path 合成页面目录——不写真实 pages/，避免残留污染主题白名单/清单对账
    （教训见 G-D7c 探针迁移）。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import check_page_layout_primitives
    probe = tmp_path / "probe-page.wxss"

    probe.write_text(".page { padding: 24rpx 24rpx 160rpx; }\n", encoding="utf-8")
    probs = check_page_layout_primitives(str(tmp_path))
    assert probs, "页面重定义 .page 未被抓——⑨ 是空壳"
    assert "⑨布局原语" in probs[0] and ".page" in probs[0], f"报错信息不达意: {probs}"

    probe.write_text(".page-tip { color: red; }\n", encoding="utf-8")
    assert not check_page_layout_primitives(str(tmp_path)), "页面自有 .page-* 类被误报（会逼人绕过守卫）"


def test_pages_mode_not_empty(tmp_path, monkeypatch):
    """G-D8c（自证）：validate_design --pages 不是空壳——页面重定义经该入口必须 FAIL。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    monkeypatch.setattr(validate_design, "PAGES_DIR", str(tmp_path))
    (tmp_path / "probe-page.wxss").write_text(".page { padding: 0; }\n", encoding="utf-8")
    code, text = validate_design.run_validate_design(["--pages"])
    assert code == 1, f"--pages 模式漏抓页面重定义（空壳）: {text}"
    assert "⑨布局原语" in text, f"--pages 缺 ⑨ 明细: {text}"


def test_primitive_group_anchors_derive_protected_set():
    """G-D8d（扩面自证·防空转）：⑨ 受保护集须含 app.wxss 锚点段内的行/文字原语，
    且不得把段外的页面局部类误收（收多了逼人绕守卫）。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import page_primitives
    prims = page_primitives()
    must = {".name", ".link", ".row", ".between", ".grow", ".wrap",
            ".text-secondary", ".text-muted", ".mt8", ".mt16", ".badge"}
    missing = must - prims
    assert not missing, f"锚点段派生缺原语 {sorted(missing)}——⑨ 扩面名不副实（仍只守 .page）"
    for decoy in (".nav-veil", ".load-more-hint", ".emoji-icon", ".tag-row"):
        assert decoy not in prims, f"段外页面局部类 {decoy} 被误收为原语"


def test_page_primitive_redefinition_caught(tmp_path):
    """G-D8e（自证）：探针页整体重定义 .name / .row 必被抓；状态叠加写法不误报。

    判据要点：只拦「同名选择器整体重定义」，放行 .name.done / .row.between ——
    后者是给全局原语加状态，不是覆盖它。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import check_page_layout_primitives
    probe = tmp_path / "probe-page.wxss"

    probe.write_text(".name { font-size: 40rpx; }\n", encoding="utf-8")
    probs = check_page_layout_primitives(str(tmp_path))
    assert any(".name" in p for p in probs), f"页面重定义 .name 未被抓（⑨ 扩面空转）: {probs}"

    probe.write_text(".row, .col { display: block; }\n", encoding="utf-8")
    probs = check_page_layout_primitives(str(tmp_path))
    assert any(".row" in p for p in probs), f"选择器组里的 .row 重定义漏抓: {probs}"

    probe.write_text(
        ".name.done { color: var(--success-ink); }\n"
        ".row.between { justify-content: space-between; }\n"
        ".meta { font-size: var(--font-sm); }\n",
        encoding="utf-8")
    assert not check_page_layout_primitives(str(tmp_path)), \
        "状态叠加 / 页面自有新类被误报（会逼人绕守卫而非改守卫）"


def test_page_primitive_anchor_missing_fails_loud(tmp_path, monkeypatch):
    """G-D8f（自证·防空转）：app.wxss 锚点段被删 → ⑨ 必须报「扩面将空转」而非静默降级为只守 .page。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    stripped = tmp_path / "app-no-anchor.wxss"
    stripped.write_text(".page { padding: 16rpx 24rpx; }\n.row { display: flex; }\n", encoding="utf-8")
    monkeypatch.setattr(validate_design, "APP_WXSS", str(stripped))
    probs = validate_design.check_page_layout_primitives(str(tmp_path / "pages"))
    assert any("空转" in p for p in probs), f"锚点段消失未扫红（静默降级为只守 .page）: {probs}"


def test_page_primitive_ledger_no_idle_rows():
    """G-D8g（台账防空转）：⑨ 存量台账 2026-09-24 已清零——三条历史违例全部改挂页面差异叠加类收口，
    台账空 + 真实 pages/ 零命中，双向锁死「整改完即删行、禁留僵尸豁免」。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import PAGES_DIR, check_page_primitive_ledger, _page_primitive_ledger
    rows = _page_primitive_ledger()
    assert rows == set(), f"⑨ 存量台账已清零，不得再挂历史违例行（新增违例须直接改齐）: {sorted(rows)}"
    probs = check_page_primitive_ledger(PAGES_DIR)
    assert not probs, f"台账空转未清（整改后须删行）：\n" + "\n".join(probs)


# ---------------- G-D9：页面尺度裸值收口（⑩）----------------
# 背景：标尺 24(12px) 与 28(14px) 之间长期缺档，业务层自己造 25/26/27rpx，
# 同一语义三个值。本组锁三件事：标尺从 _base.wxss 派生（不空转）+ 裸值必被抓 + 豁免不误放。


def test_scale_rulers_derived_from_base_wxss():
    """G-D9a：三套标尺从 _base.wxss 派生，含新立的 13px 档（防守卫空转）。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import scale_rulers
    r = scale_rulers()
    for prop in ("font-size", "border-radius", "gap"):
        assert r[prop], f"{prop} 标尺为空——⑩ 守卫将静默空转（正则或路径失效）"
    assert 26 in r["font-size"], f"13px 档（--font-xs2）未进字号标尺: {sorted(r['font-size'])}"
    assert 999 in r["border-radius"], "pill(999) 未进圆角标尺"
    assert 12 in r["gap"], f"--sp-xs2(12) 未进间距标尺: {sorted(r['gap'])}"


def test_page_scale_raw_value_caught(tmp_path):
    """G-D9b（自证）：探针页面写裸 rpx 必被抓；走 token 不得误报。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import check_page_scale_raw_values
    probe = tmp_path / "probe-scale.wxss"

    probe.write_text(".foo { font-size: 31rpx; }\n", encoding="utf-8")
    probs = check_page_scale_raw_values(str(tmp_path))
    assert probs and "⑩尺度裸值" in probs[0], f"裸字号未被抓——⑩ 是空壳: {probs}"
    assert "31rpx" in probs[0], f"报错未点明裸值: {probs[0]}"

    probe.write_text(".foo { font-size: var(--font-xs2); }\n", encoding="utf-8")
    assert not check_page_scale_raw_values(str(tmp_path)), "已走 token 的写法被误报"

    probe.write_text(".foo { border-radius: 12rpx; }\n", encoding="utf-8")
    probs = check_page_scale_raw_values(str(tmp_path))
    assert probs and "border-radius" in probs[0], f"裸圆角未被抓: {probs}"


def test_scale_exempt_is_selector_scoped(tmp_path, monkeypatch):
    """G-D9c（自证）：豁免按「文件+选择器」生效——豁免选择器放过，同文件其它选择器照抓。

    防止豁免被放大成整文件放行（那等于给该文件开一张永久免检通行证）。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    probe = tmp_path / "probe-exempt.wxss"
    rel = _disp(str(probe))
    monkeypatch.setattr(validate_design, "SCALE_RAW_EXEMPT",
                        ((rel, ".probe-exempt-badge", "font-size"),))

    probe.write_text(".probe-exempt-badge {\n  font-size: 14rpx;\n}\n", encoding="utf-8")
    assert not validate_design.check_page_scale_raw_values(str(tmp_path)), \
        "豁免选择器被误报（会逼人绕过守卫）"

    probe.write_text(".fm-other {\n  font-size: 14rpx;\n}\n", encoding="utf-8")
    probs = validate_design.check_page_scale_raw_values(str(tmp_path))
    assert probs, "同文件非豁免选择器漏抓——豁免被放大成整文件放行"


# ---------------- G-D10：页面自造卡片容器收口（⑪，建）----------------
# 背景（真实 bug）：pages/*/ 长期自造「容器底色 + 圆角 + 卡级内距」的内容卡（.item-card /
# 此类自造容器复发。老板指令「加守卫 禁止自造卡片容器」。本组锁三件事：自造卡必被抓 +
# 控件/通栏不误报 + 两张清单只按「文件+类」生效且条目指向真实代码。


def _card_rules():
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from canon_schema import load_guards
    return load_guards()["design"]["card_container_rules"]


def test_card_container_probe_caught(tmp_path):
    """G-D10a（自证）：页面自造卡片容器（容器底色 + 圆角 + 卡级内距）必须被抓。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import check_page_card_containers
    probe = tmp_path / "probe-card.wxss"

    probe.write_text(
        ".probe-card {\n  background: var(--bg-surface);\n  border-radius: var(--radius);\n"
        "  padding: var(--sp-md);\n}\n", encoding="utf-8")
    probs = check_page_card_containers(str(tmp_path))
    assert probs and "⑪自造卡片" in probs[0], f"自造卡片容器漏抓——⑪ 是空壳: {probs}"
    assert ".probe-card" in probs[0], f"报错未点明类名: {probs[0]}"


def test_card_container_controls_not_false_positive(tmp_path):
    """G-D10b（自证）：控件（行内/胶囊/tag 后缀）与通栏区域不得被误报——会逼人绕过守卫。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from validate_design import check_page_card_containers
    probe = tmp_path / "probe-ctrl.wxss"

    for css in (
        ".probe-tag { background: var(--bg-control); border-radius: var(--radius-pill); padding: 4rpx 12rpx; display: inline-block; }\n",
        ".probe-chip { background: var(--brand-weak); border-radius: var(--radius-sm); padding: 8rpx 16rpx; display: inline-flex; }\n",
        ".probe-zone { background: var(--bg-canvas); border-radius: var(--radius); padding: 32rpx 0; }\n",
        ".probe-tiny { background: var(--bg-control); border-radius: var(--radius-xs); padding: var(--sp-sm); }\n",
    ):
        probe.write_text(css, encoding="utf-8")
        assert not check_page_card_containers(str(tmp_path)), f"控件/通栏被误报（守卫过严会逼人绕过）: {css}"


def test_card_container_lists_are_file_class_scoped(tmp_path, monkeypatch):
    """G-D10c（自证）：exempt/legacy 按「文件 + 类名」生效——登记项放过，同文件其它类照抓。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    probe = tmp_path / "probe-scope.wxss"
    rel = _disp(str(probe))
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", {
        "card_container_rules": _card_rules(),
        "card_container_legacy": {"values": [f"{rel}::legacy-card::存量内容卡，待迁 s-card"]},
        "card_container_exempt": {"values": [f"{rel}::exempt-block::非卡片，说明块"]},
    })

    probe.write_text(
        ".legacy-card { background: var(--bg-surface); border-radius: var(--radius); padding: var(--sp-md); }\n"
        ".exempt-block { background: var(--bg-control); border-radius: var(--radius-sm); padding: var(--sp-md); }\n",
        encoding="utf-8")
    assert not validate_design.check_page_card_containers(str(tmp_path)), \
        "已登记的 exempt/legacy 被误报（清单失效）"

    probe.write_text(
        ".new-card { background: var(--bg-surface); border-radius: var(--radius); padding: var(--sp-md); }\n",
        encoding="utf-8")
    assert validate_design.check_page_card_containers(str(tmp_path)), \
        "同文件未登记类漏抓——清单被放大成整文件放行"


def test_card_container_registry_points_to_real_code():
    """G-D10d：两张清单每条必须「文件存在 + 该类在文件里真出现」——防清单漂移成空文/幽灵条目。

    legacy 已清零，允许空表；exempt 是永久例外清单，仍须非空防空壳。
    """
    import re
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from canon_schema import load_guards
    g = load_guards()["design"]
    for key in ("card_container_legacy", "card_container_exempt"):
        rows = g[key]["values"]
        if key == "card_container_exempt":
            assert rows, f"{key} 为空——⑪ 守卫无永久例外登记（清单被清空）"
        for row in rows:
            parts = [x.strip() for x in row.split("::")]
            assert len(parts) == 3 and all(parts), f"{key} 条目须为「文件::类名::理由」三段: {row!r}"
            rel, cls, reason = parts
            path = os.path.join(ROOT, rel)
            assert os.path.exists(path), f"{key} 条目指向不存在的文件: {rel}"
            assert len(reason) >= 8, f"{key} 条目理由过短（须写清为什么不是/是卡）: {row!r}"
            with open(path, encoding="utf-8") as f:
                text = f.read()
            assert re.search(r"\." + re.escape(cls) + r"(?![\w-])", text), \
                f"{key} 条目 {rel}::{cls} 在该文件中找不到该类——清单已漂移"


# ---------------- G-D11：页面层 WXML 组件对齐收口（⑫，建，UI 审计 §五-5）----------------
# 背景：批1/批2 收口（batch 裸 input → s-input、9 页 .card → s-card、全局 .empty → s-empty）后，
# 页面 wxml 层四类绕过（裸 <input> / 原生 <picker> / 全局 .card / 自造 empty* 类名）无守卫，
# AI 生成代码可无声复发。口径 SSOT = canon.d/guards.yaml design.wxml_*（input 硬零豁免表；
# picker/card/empty 存量挂账只减不增）。本组锁：四类必被抓 + 挂账按「文件+token+×N」生效
# 且空转即 FAIL + 真仓扫描与挂账账实一致（棘轮锚点）。
#  增第五类 control（⑫-e 手写控件壳，「建 s-select + 守卫」）：输入/选择控件
# 页面 wxml 只应有 s-input / s-select 两种写法，历史手写壳类名硬零（G-D11f 自证）。


def _wxml_empty_guards():
    return {
        "wxml_input_exempt": {"values": []},
        "wxml_picker_legacy": {"values": []},
        "wxml_card_legacy": {"values": []},
        "wxml_empty_legacy": {"values": []},
        "wxml_control_shell_exempt": {"values": []},
    }


def test_wxml_alignment_probe_caught(tmp_path, monkeypatch):
    """G-D11a（自证）：裸 input / 原生 picker（含无 mode=selector 默认）/ 全局 card / 自造 empty 必被抓；wxml 注释内的 <input/> 不误报。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", _wxml_empty_guards())
    probe = tmp_path / "probe.wxml"
    probe.write_text(
        '<input class="i" />\n'
        '<picker mode="selector" range="{{a}}"><view>x</view></picker>\n'
        "<picker><view>y</view></picker>\n"
        '<view class="card">c</view>\n'
        '<view class="probe-empty">e</view>\n'
        "<!-- 注释里的 <input/> 与 class=\"card\" 不算命中 -->\n",
        encoding="utf-8")
    probs = "\n".join(validate_design.check_page_wxml_alignment(str(tmp_path)))
    assert "token=input" in probs, f"裸 <input> 漏抓: {probs}"
    assert "命中 2 > 挂账 0，token=selector" in probs, \
        f"原生 picker（含默认 mode）漏抓/计数错: {probs}"
    assert "token=card" in probs, f"全局 .card 漏抓: {probs}"
    assert "token=probe-empty" in probs, f"自造空态漏抓: {probs}"
    assert probs.count("token=input") == 1, "注释内 <input/> 被误报"


def test_wxml_alignment_ledger_scoped_counted_and_spinning(tmp_path, monkeypatch):
    """G-D11b（自证）：挂账按「文件+token+×N」生效——登记数内放过、超数 FAIL、账实不符的空转条目 FAIL。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    probe = tmp_path / "b.wxml"
    rel = _disp(str(probe))
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", {
        "wxml_input_exempt": {"values": []},
        "wxml_picker_legacy": {"values": [f"{rel}::selector×2::存量选择器，待老板裁定口径后收敛"]},
        "wxml_card_legacy": {"values": [f"{rel}::card::存量内容卡，待迁 s-card 说明"]},
        "wxml_empty_legacy": {"values": [
            f"{rel}::probe-empty::存量空态，待迁 s-empty 说明",
            f"{other_rel(rel)}::ghost-empty::该条目对应代码不存在（挂账漂移）",
        ]},
        "wxml_control_shell_exempt": {"values": []},
    })

    probe.write_text(
        '<picker mode="selector" range="{{a}}"><view>x</view></picker>\n'
        '<view class="card">c</view>\n'
        '<view class="probe-empty">e</view>\n',
        encoding="utf-8")
    probs = "\n".join(validate_design.check_page_wxml_alignment(str(tmp_path)))
    assert "条目空转" in probs and "ghost-empty" in probs, f"空转条目未被扫红: {probs}"
    assert "token=selector" not in probs and "token=card" not in probs, f"挂账内命中被误报: {probs}"

    probe.write_text(
        '<picker mode="selector" range="{{a}}"><view>x</view></picker>\n'
        '<picker mode="selector" range="{{b}}"><view>z</view></picker>\n'
        '<picker mode="selector" range="{{c}}"><view>w</view></picker>\n'
        '<view class="card">c</view>\n'
        '<view class="probe-empty">e</view>\n',
        encoding="utf-8")
    probs = "\n".join(validate_design.check_page_wxml_alignment(str(tmp_path)))
    assert "token=selector" in probs and "命中 3 > 挂账 2" in probs, f"超挂账数未扫红: {probs}"


def other_rel(rel):
    return rel.replace("b.wxml", "nonexistent.wxml")


def test_wxml_alignment_repo_matches_ledger():
    """G-D11c（棘轮锚点）：真仓扫描账实一致——五类命中 ⊆ 挂账且无空转条目。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    from canon_schema import load_guards
    g = load_guards()["design"]
    # picker/card/empty 三张存量挂账均已清零＝硬零。滚轮/多列例外仍登记 wxml_allowed_raw。
    # 账实一致断言继续执法：新增绕过或未删的空转条目都会红。
    probs = validate_design.check_page_wxml_alignment(
        os.path.join(ROOT, "miniprogram", "pages"))
    assert not probs, "⑫ 账实漂移（新增绕过或挂账空转）：\n" + "\n".join(probs)


def test_wxml_alignment_rows_shape():
    """G-D11d：五张清单每条须「文件::token[×N]::理由」三段且理由 ≥8 字——防空理由稀释。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from canon_schema import load_guards
    g = load_guards()["design"]
    for key in ("wxml_input_exempt", "wxml_picker_legacy", "wxml_card_legacy",
                "wxml_empty_legacy", "wxml_control_shell_exempt", "wxml_allowed_raw"):
        for row in g[key]["values"]:
            parts = [p.strip() for p in row.split("::")]
            assert len(parts) == 3 and all(parts), f"{key} 条目须三段「文件::token::理由」: {row!r}"
            assert len(parts[2]) >= 8, f"{key} 条目理由过短: {row!r}"
            assert os.path.exists(os.path.join(ROOT, parts[0])), f"{key} 条目指向不存在文件: {row!r}"


def test_wxml_allowed_raw_exempts_picker_modes_but_never_selector(tmp_path, monkeypatch):
    """G-D11e（批D 裁定落地，2026-09-17 老板裁定）：wxml_allowed_raw 中 picker-mode 条目
    获得 ⑫ 豁免力——date/time/multiSelector 命中被放过、无对应命中也不空转 FAIL；
    selector 永不可豁免（单列必须走 s-picker），登记进 allowed_raw 也照常扫红。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    probe = tmp_path / "e.wxml"
    rel = _disp(str(probe))
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", {
        "wxml_input_exempt": {"values": []},
        "wxml_picker_legacy": {"values": []},
        "wxml_card_legacy": {"values": []},
        "wxml_empty_legacy": {"values": []},
        "wxml_control_shell_exempt": {"values": []},
        "wxml_allowed_raw": {"values": [
            f"{rel}::date::日期滚轮 s-picker 无 date 模式，明文豁免",
            f"{rel}::multiSelector::多列联动 s-picker 单列不支持，明文豁免",
            f"{rel}::selector::单列 selector 不应获得豁免力",
            f"{other_rel(rel)}::time::该页已无 time 命中——豁免表不设只减不增，不空转",
        ]},
    })
    probe.write_text(
        '<picker mode="date"><view>d</view></picker>\n'
        '<picker mode="multiSelector"><view>m</view></picker>\n'
        '<picker mode="selector"><view>s</view></picker>\n',
        encoding="utf-8")
    probs = "\n".join(validate_design.check_page_wxml_alignment(str(tmp_path)))
    assert "token=date" not in probs, f"date 明文豁免未生效: {probs}"
    assert "token=multiSelector" not in probs, f"multiSelector 明文豁免未生效: {probs}"
    assert "token=time" not in probs, f"allowed_raw 空转条目被误扫红: {probs}"
    assert "命中 1 > 挂账 0，token=selector" in probs, \
        f"selector 被 allowed_raw 违规豁免（老板裁定：永不豁免）: {probs}"


def test_wxml_control_shell_caught_and_exemptable(tmp_path, monkeypatch):
    """G-D11f（⑫-e 控件壳自证，2026-09-22 建）：页面 wxml 手写控件壳类名必被抓——
    含条件类名写法（class="input {{…}}"）与原生 picker 内壳（.picker-val）；登记进
    wxml_control_shell_exempt 后放过，条目空转同样 FAIL；含子串但语义不同的类名
    （s-input-control / input-bar / error-input / f-cell）不误报。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    probe = tmp_path / "f.wxml"
    rel = _disp(str(probe))
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", {
        "wxml_input_exempt": {"values": []},
        "wxml_picker_legacy": {"values": []},
        "wxml_card_legacy": {"values": []},
        "wxml_empty_legacy": {"values": []},
        "wxml_control_shell_exempt": {"values": [
            f"{rel}::rep-date-pill::工具栏筛选胶囊档，非表单控件（刻意保留）",
            f"{other_rel(rel)}::item-pick::该处已无命中（豁免空转应扫红）",
        ]},
        "wxml_allowed_raw": {"values": [
            f"{rel}::date::日期滚轮 s-picker 无 date 模式，明文豁免（消噪，与本用例无关）",
        ]},
    })
    probe.write_text(
        '<view class="input" bindtap="openA">a</view>\n'
        '<view class="input {{c ? \'text-muted\' : \'\'}}">b</view>\n'
        '<picker mode="date"><view class="picker-val">{{d}}</view></picker>\n'
        '<view class="rep-date-pill">e</view>\n'
        '<view class="s-input-control">f</view>\n'
        '<view class="input-bar">g</view>\n'
        '<view class="error-input">h</view>\n'
        '<view class="f-cell">i</view>\n',
        encoding="utf-8")
    probs = "\n".join(validate_design.check_page_wxml_alignment(str(tmp_path)))
    assert "命中 2 > 挂账 0，token=input" in probs, f"手写 .input（含条件类名）漏抓: {probs}"
    assert "token=picker-val" in probs, f"原生 picker 内壳 .picker-val 漏抓: {probs}"
    assert "token=rep-date-pill" not in probs, f"已登记豁免被误报: {probs}"
    assert "条目空转" in probs and "item-pick" in probs, f"豁免空转未扫红: {probs}"
    for leak in ("token=s-input-control", "token=input-bar",
                 "token=error-input", "token=f-cell"):
        assert leak not in probs, f"含子串类名被误报: {leak}\n{probs}"


# ---------------- G-D12：Toast 统一收口（⑬，建，「封装层+s-toast 落地」）----------------
# 背景：全仓 180+ 处 wx.showToast 直调绕开组件库（不跟主题、无统一时长/样式），
# 且页面挂载 <s-toast> 数为 0。批C 立 utils/toast.ts 为唯一入口，⑬ 双守卫锁死：
# ① ts 层禁直调 wx.showToast（唯一豁免=封装层本身，登记 design.toast_direct_exempt，只减不增）；
# ② 每页（app.json pages+subpackages 全集）必须挂载 <s-toast id="s-toast"> 且注册组件。


def test_toast_direct_probe_caught(tmp_path, monkeypatch):
    """G-D12a（自证）：ts 里 wx.showToast( 直调必被抓（带行号）；登记的豁免文件不报；注释内不算命中；node_modules/typings 不扫。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    (tmp_path / "pages" / "a").mkdir(parents=True)
    (tmp_path / "pages" / "a" / "a.ts").write_text(
        'wx.showToast({ title: "one" })\n'
        '// 注释里的 wx.showToast({ title: "x" }) 不算命中\n'
        'wx.showToast({ title: "two", icon: "none" })\n',
        encoding="utf-8")
    (tmp_path / "utils").mkdir()
    toast_ts = tmp_path / "utils" / "toast.ts"
    toast_ts.write_text('wx.showToast(opts)\n', encoding="utf-8")
    (tmp_path / "node_modules" / "x").mkdir(parents=True)
    (tmp_path / "node_modules" / "x" / "dep.ts").write_text('wx.showToast({})\n', encoding="utf-8")
    (tmp_path / "typings").mkdir()
    (tmp_path / "typings" / "wx.d.ts").write_text('wx.showToast(o: any): void;\n', encoding="utf-8")
    rel = _disp(str(toast_ts))
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", {
        "toast_direct_exempt": {"values": [f"{rel}::封装层内部回退原生，唯一入口本身"]}})
    probs = "\n".join(validate_design.check_ts_toast_direct_calls(str(tmp_path)))
    assert "a.ts:1" in probs and "a.ts:3" in probs, f"直调漏抓/行号错: {probs}"
    assert "a.ts:2" not in probs, f"注释内直调被误报: {probs}"
    assert rel not in probs, f"豁免文件被报: {probs}"
    assert "node_modules" not in probs and "typings" not in probs, f"依赖/声明目录被误扫: {probs}"
    assert "[⑬Toast直调]" in probs


def test_toast_direct_exempt_idle(tmp_path, monkeypatch):
    """G-D12b（自证）：豁免条目空转（该文件已无直调）必须 FAIL——改了必见。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    (tmp_path / "utils").mkdir()
    gone_ts = tmp_path / "utils" / "gone.ts"
    gone_ts.write_text('module.exports = {};\n', encoding="utf-8")
    rel = _disp(str(gone_ts))
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", {
        "toast_direct_exempt": {"values": [f"{rel}::已不直调，留账看空转"]}})
    probs = "\n".join(validate_design.check_ts_toast_direct_calls(str(tmp_path)))
    assert "空转" in probs and rel in probs, f"空转豁免未扫红: {probs}"


def test_clipboard_direct_scan_and_exempt(tmp_path, monkeypatch):
    """G-D13a（自证）：⑭ 剪贴板直调漏抓/行号错/注释误报/豁免/依赖目录 五面一次钉死。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    (tmp_path / "pages" / "a").mkdir(parents=True)
    (tmp_path / "pages" / "a" / "a.ts").write_text(
        'wx.setClipboardData({ data: "one" })\n'
        '// 注释里的 wx.setClipboardData({ data: "x" }) 不算命中\n'
        'wx.setClipboardData({ data: "two", success: () => {} })\n',
        encoding="utf-8")
    (tmp_path / "utils").mkdir()
    clip_ts = tmp_path / "utils" / "clipboard.ts"
    clip_ts.write_text('wx.setClipboardData({ data: String(text) })\n', encoding="utf-8")
    (tmp_path / "node_modules" / "x").mkdir(parents=True)
    (tmp_path / "node_modules" / "x" / "dep.ts").write_text('wx.setClipboardData({})\n', encoding="utf-8")
    (tmp_path / "typings").mkdir()
    (tmp_path / "typings" / "wx.d.ts").write_text('wx.setClipboardData(o: any): void;\n', encoding="utf-8")
    rel = _disp(str(clip_ts))
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", {
        "clipboard_direct_exempt": {"values": [f"{rel}::封装层本体，唯一入口"]}})
    probs = "\n".join(validate_design.check_ts_clipboard_direct_calls(str(tmp_path)))
    assert "a.ts:1" in probs and "a.ts:3" in probs, f"直调漏抓/行号错: {probs}"
    assert "a.ts:2" not in probs, f"注释内直调被误报: {probs}"
    assert rel not in probs, f"豁免文件被报: {probs}"
    assert "node_modules" not in probs and "typings" not in probs, f"依赖/声明目录被误扫: {probs}"
    assert "[⑭剪贴板直调]" in probs


def test_clipboard_direct_exempt_idle(tmp_path, monkeypatch):
    """G-D13b（自证）：⑭ 豁免条目空转（该文件已无直调）必须 FAIL——改了必见。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    (tmp_path / "utils").mkdir()
    gone_ts = tmp_path / "utils" / "gone.ts"
    gone_ts.write_text('module.exports = {};\n', encoding="utf-8")
    rel = _disp(str(gone_ts))
    monkeypatch.setattr(validate_design, "_DESIGN_GUARDS", {
        "clipboard_direct_exempt": {"values": [f"{rel}::已不直调，留账看空转"]}})
    probs = "\n".join(validate_design.check_ts_clipboard_direct_calls(str(tmp_path)))
    assert "空转" in probs and rel in probs, f"空转豁免未扫红: {probs}"


def test_clipboard_direct_repo_hard_zero():
    """G-D13c（棘轮锚点）：真仓 miniprogram/**/*.ts 直调硬零（唯一豁免=utils/clipboard.ts）。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    from canon_schema import load_guards
    g = load_guards()["design"]
    rows = g["clipboard_direct_exempt"]["values"]
    assert rows, "clipboard_direct_exempt 被清空——⑭ 直调守卫空壳化"
    assert any("utils/clipboard.ts" in r for r in rows), \
        "封装层 utils/clipboard.ts 必须在豁免表（它是唯一合法直调点）"
    probs = validate_design.check_ts_clipboard_direct_calls(os.path.join(ROOT, "miniprogram"))
    assert not probs, "⑭ 直调未硬零：\n" + "\n".join(probs)


def test_toast_mount_probe(tmp_path):
    """G-D12c（自证）：页面缺挂载 / 缺注册分别 FAIL 且互不掩盖；subpackage 页同样在扫描面。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    for d in ("pages/ok", "pages/bare", "pages/entry"):
        (tmp_path / d).mkdir(parents=True)
    (tmp_path / "pages/ok/ok.wxml").write_text('<view/>\n<s-toast id="s-toast"/>\n', encoding="utf-8")
    (tmp_path / "pages/ok/ok.json").write_text(
        json.dumps({"usingComponents": {"s-toast": "/components/s-toast/index"}}), encoding="utf-8")
    (tmp_path / "pages/bare/bare.wxml").write_text('<view/>\n', encoding="utf-8")
    (tmp_path / "pages/bare/bare.json").write_text("{}", encoding="utf-8")
    (tmp_path / "pages/entry/entry.wxml").write_text(
        '<s-toast id="s-toast"></s-toast>\n', encoding="utf-8")
    (tmp_path / "pages/entry/entry.json").write_text("{}", encoding="utf-8")
    (tmp_path / "app.json").write_text(json.dumps({
        "pages": ["pages/ok/ok", "pages/bare/bare"],
        "subpackages": [{"root": "pages/entry", "pages": ["entry"]}],
    }), encoding="utf-8")
    probs = validate_design.check_page_toast_mount(str(tmp_path))
    joined = "\n".join(probs)
    assert "bare.wxml" in joined and "缺 <s-toast" in joined, f"缺挂载未扫红: {joined}"
    assert "bare.json" in joined and "未注册 s-toast" in joined, f"缺注册未扫红: {joined}"
    assert "entry.json" in joined and "未注册 s-toast" in joined, f"子包页缺注册未扫红: {joined}"
    assert "entry.wxml" not in joined, f"已挂载的子包页被误报缺挂载: {joined}"
    assert "pages/ok" not in joined, f"合规页被误报: {joined}"
    assert all(p.startswith("[⑬Toast挂载]") for p in probs), f"前缀缺失: {joined}"


def test_toast_mount_probe_global_registration(tmp_path):
    """G-D12c2（自证）：app.json 全局 usingComponents 注册可替代页内注册，但不豁免 wxml 挂载。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    for d in ("pages/g", "pages/h"):
        (tmp_path / d).mkdir(parents=True)
    (tmp_path / "pages/g/g.wxml").write_text('<s-toast id="s-toast"/>\n', encoding="utf-8")
    (tmp_path / "pages/g/g.json").write_text("{}", encoding="utf-8")
    (tmp_path / "pages/h/h.wxml").write_text('<view/>\n', encoding="utf-8")
    (tmp_path / "pages/h/h.json").write_text("{}", encoding="utf-8")
    (tmp_path / "app.json").write_text(json.dumps({
        "pages": ["pages/g/g", "pages/h/h"],
        "usingComponents": {"s-toast": "/components/s-toast/index"},
    }), encoding="utf-8")
    joined = "\n".join(validate_design.check_page_toast_mount(str(tmp_path)))
    assert "pages/g" not in joined, f"全局注册未生效被误报: {joined}"
    assert "h.wxml" in joined and "h.json" not in joined, f"全局注册错误豁免了缺挂载: {joined}"


def test_toast_mount_requires_app_json(tmp_path):
    """G-D12d（自证防空转）：app.json 读不到/无页面清单时守卫必须报「将空转」而非静默通过。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    probs = "\n".join(validate_design.check_page_toast_mount(str(tmp_path)))
    assert "app.json" in probs and "空转" in probs, f"缺 app.json 未扫红: {probs}"


def test_toast_direct_repo_hard_zero():
    """G-D12e（棘轮锚点）：真仓 miniprogram/**/*.ts 直调硬零（唯一豁免=utils/toast.ts，豁免表非空）。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    from canon_schema import load_guards
    g = load_guards()["design"]
    rows = g["toast_direct_exempt"]["values"]
    assert rows, "toast_direct_exempt 被清空——⑬ 直调守卫空壳化"
    assert any("utils/toast.ts" in r for r in rows), "封装层 utils/toast.ts 必须在豁免表（它是唯一合法回退点）"
    probs = validate_design.check_ts_toast_direct_calls(os.path.join(ROOT, "miniprogram"))
    assert not probs, "⑬ 直调未硬零：\n" + "\n".join(probs)


def test_toast_mount_repo_all_pages():
    """G-D12f（棘轮锚点）：真仓全部页面（pages+subpackages）已挂载 s-toast 且注册。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    probs = validate_design.check_page_toast_mount(os.path.join(ROOT, "miniprogram"))
    assert not probs, "⑬ 挂载缺口：\n" + "\n".join(probs)


# ---------------- G-D14：主题导航去红守卫（⑭，建，「品牌红三主题删除，铁律原文不动」）----------------
# 背景：functionalColorLaw 铁律「导航栏/TabBar 禁用品牌红」长期无守卫，
# red-field/red-white navBg=#EF3340、red-night navBg=#8E1225 公然违反（canon knownIssues 挂账）。
# 删除三主题后，本守卫锁死铁律全域成立：任何主题 navBg 命中品牌红常量即 FAIL。


def test_chrome_red_probe_caught():
    """G-D14a（自证纯函数）：navBg 命中三品牌红之一必被抓（大小写不敏感）；合规色/无 navBg 字段放过。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    reg = {
        "bad-upper": {"navBg": "#EF3340"},
        "bad-lower": {"navBg": "#c92b36"},
        "bad-night": {"navBg": "#8E1225"},
        "ok-white": {"navBg": "#FFFFFF"},
        "ok-soft": {"navBg": "#FDF9F4"},
        "no-nav": {"name": "无导航字段"},
    }
    probs = validate_design.check_theme_chrome_red(reg)
    joined = "\n".join(probs)
    assert "bad-upper" in joined and "bad-lower" in joined and "bad-night" in joined, f"品牌红漏抓: {joined}"
    assert "ok-white" not in joined and "ok-soft" not in joined and "no-nav" not in joined, f"误报: {joined}"
    assert "[⑭导航去红]" in joined


def test_chrome_red_repo_clean():
    """G-D14b（棘轮锚点）：真 canon themeRegistry 全部主题 navBg 禁品牌红——删除三主题后铁律全域成立。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import validate_design
    canon = load_canon().model_dump()
    probs = validate_design.check_theme_chrome_red(canon["design"]["themeRegistry"])
    assert not probs, "⑭ 导航品牌红违规：\n" + "\n".join(probs)
