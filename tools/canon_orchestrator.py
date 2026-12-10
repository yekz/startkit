"""canon 重编统一编排器（Single Source of Recompile Truth）。

背景
----
仓库里「design.yaml / _base.wxss / theme.ts」等事实源变更后，下游有三类产物需重编：

  - docs_dist/ 文档产物            ← tools/build_docs.py:compile_all
  - miniprogram/utils/theme.generated.ts (+ auth.js 白名单 / test_themes.py)
                                   ← tools/gen_theme_code.py:main
  - docs/design/小程序端/component-demo-v3.1.html
                                   ← scripts/gen_component_demo.py（顶层执行，subprocess 隔离）

历史上这三条链路各自独立、各自 watch / 各自在 pre-commit 散落调用，缺统一编排，
导致「改 design.yaml 没反应」这类事实源变更未全量重编的债务。

本模块把「源 → 动作」映射、去重、依赖排序、dry-run、降级收口到**单一入口**
`orchestrate()`，让 serve_docs watcher / pre-commit 钩子 / CI fresh 守卫共用同一个
「一改全刷」逻辑，而非各调散落命令。

设计约束
--------
- 纯编排：不新增任何生成逻辑，只调度既有三个动作。
- gen_component_demo.py 生成逻辑在模块顶层执行（无 main()），import 有副作用，
  故强制 subprocess 调起，与调用方运行环境隔离。
- gen_theme_code.main() / build_docs.compile_all() 均可 import 调用，无顶层副作用。
  （2026-09-10 起 theme_code 亦改 subprocess 隔离，杜绝「调用方进程缓存旧生成器代码」。）
- 长驻调用方（scripts/serve_docs.py watcher）须传 `exclude_actions=CODE_ASSET_ACTIONS`：
  dev server 只写文档层，不写代码资产——理由见 CODE_ASSET_ACTIONS 处的事故说明。
- 任一动作失败不中断其余动作（降级 + 错误收集），符合 serve 场景的健壮性要求。
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

# Windows 控制台默认 GBK：收尾那行 ✅/❌ 汇总会抛 UnicodeEncodeError，把「哪一步失败」整块吞掉
# （实测 ：JSON 已打全，人类汇总行崩掉 ⇒ 门禁结论只能靠读 JSON 猜）。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# ---------------------------------------------------------------------------
# 源 → 动作映射（单一事实源）
# ---------------------------------------------------------------------------
# 每个源文件（仓库相对路径）变动时，应触发哪些重编动作。
# 目录前缀以 '/' 结尾；精确文件路径直接列出。
SOURCE_MAP = {
    # design.yaml 是主题事实源，同时驱动文档 / 主题代码 / 组件演示页三类产物
    "canon.d/design.yaml": ["compile", "theme_code", "component_demo"],
    # 其余 canon.d — 文档编译 + schema 漂移检测 + Factory 漂移检测
    "canon.d": ["compile", "db_schema_check", "factory_check"],
    "canon.yaml": ["compile"],
    # 主题中文名注入基 + 主题代码产物源 → 主题代码重编
    "miniprogram/utils/theme.ts": ["theme_code", "compile"],
    # wxss token 事实源 → 组件演示页
    "miniprogram/styles/themes": ["component_demo"],
    # 小程序端静态资源根（server/public/mp/**）：图片内容变更 → URL 内内容 hash 变化
    # → theme.generated.ts 的 img/tabIcons 必须重编（否则客户端吃旧图，守卫 test_themes 会红）
    "server/public/mp": ["theme_code"],
    # 文档模板变动 → 文档编译 + SSOT 报告刷新（docs_dist 产物在 snapshot 中跳过，避免回环）
    "docs": ["compile", "ssot_report"],
    "outputs": ["output"],
    # 三端契约层：validator 的 *_ACTIONS 映射表或 ACTION_META 变更 → action-contract.d.ts 重编
    "server/app/validators": ["action_contract"],
    "server/app/controllers/ApiController.ts": ["action_contract"],
    # Factory 文件自身变更 → 漂移检测（验证 Factory 实现未被手写改坏）
    "server/database/factories": ["factory_check"],
}

# 动作执行顺序（依赖无关，但固定顺序便于日志与可预测性）
ACTION_ORDER = ["validate", "canon_js", "field_docs", "relations_doc", "coverage",
                "db_schema_check", "factory_check",
                "compile", "theme_code", "component_demo", "ssot_report", "output", "action_contract"]


# ---------------------------------------------------------------------------
# 代码资产动作（写 miniprogram/ server/ packages/ 等「非 docs 路径」的 git 跟踪文件）
# ---------------------------------------------------------------------------
#  P0 事故后新增，单一事实源：**长驻进程（scripts/serve_docs.py 本地文档
# dev server）一律禁跑这类动作**。
#
# 理由：serve_docs watcher 在本进程内 import 生成器并调 orchestrate()，于是「生成器模块
# 代码」与「canon 快照」都被进程级缓存冻结在启动瞬间；canon 改写后它仍按启动快照重编，
# 把旧值静默写回跟踪文件。实测其将 miniprogram/utils/theme.generated.ts 的主题资源路径
# 篡改型用例会物理改写 canon.d/design.yaml（正落在 dev server 的 watch 列表内），
# 表现为「跑完完整 pytest 生成物就变旧」——测试基座被外部长驻进程污染。
#
# 边界：代码资产层的唯一合法写入通道 = 显式 `python tools/canon_orchestrator.py --all`
# （pre-commit fresh 锁亦调它）。dev server 只负责「文档层」实时预览（docs_dist/ 产物 +
# docs/ 内嵌 GEN:BLOCK），与稳定性分层「代码资产由 pre-commit 守卫」的口径一致。
CODE_ASSET_ACTIONS = frozenset({
    "theme_code",       # → miniprogram/utils/theme.generated.ts + tests/test_themes.py + styles/themes/index.wxss
    "canon_js",         # → server/app/**/canon-*.generated.* + server/miniprogram 两份 display-names.generated.ts
    "coverage",         # → canon.d/data.coverage.yaml
    "db_schema_check",  # → server/database/migrations/100_init_mysql_schema.ts + server/app/models/*.ts
    "action_contract",  # → packages/common/action-contract.d.ts
})


def _actions_for_source(rel: str) -> list[str]:
    """返回单个源文件 rel 应触发的动作列表（去重、按 ACTION_ORDER 排序）。"""
    hits: list[str] = []
    for prefix, actions in SOURCE_MAP.items():
        if prefix.endswith("/"):
            if rel == prefix.rstrip("/") or rel.startswith(prefix):
                hits.extend(actions)
        else:
            if rel == prefix or rel.startswith(prefix + "/"):
                hits.extend(actions)
    # 去重并按 ACTION_ORDER 排序
    seen = set()
    ordered = []
    for a in ACTION_ORDER:
        if a in hits and a not in seen:
            ordered.append(a)
            seen.add(a)
    return ordered


def resolve_actions(sources: list[str]) -> list[str]:
    """将一组变动源文件解析为去重、有序、待执行的动作列表。"""
    merged: list[str] = []
    seen = set()
    for rel in sources:
        for a in _actions_for_source(rel):
            if a not in seen:
                merged.append(a)
                seen.add(a)
    return merged


# ---------------------------------------------------------------------------
# 三个动作的执行器（薄封装，内聚降级）
# ---------------------------------------------------------------------------
def _run_compile(apply: bool) -> dict:
    from canon_schema import load_canon
    from build_docs import compile_all
    d = load_canon().model_dump()
    # compile_all 返回四元组：
    #   (generated_rows, inline_rows, n_gen_changed, n_inline_changed)
    # 其中 n_gen_changed / n_inline_changed 为「发生漂移/更新的产物数」（int），
    # 旧代码误把第二个返回值 inline_rows（list）当作 changed 计数，导致下游 sum() 出现 int+list。
    _gen_rows, _inline_rows, n_gen_changed, n_inline_changed = compile_all(d, apply=apply)
    changed = n_gen_changed + n_inline_changed
    generated = n_gen_changed + n_inline_changed
    return {"action": "compile", "ok": True, "changed": changed, "generated": generated}


def _run_theme_code(apply: bool) -> dict:
    """主题代码重编（theme.generated.ts + tests/test_themes.py EXPECTED_THEMES + index.wxss @import）。

    2026-09-10 P0 事故后改为 **subprocess 隔离**（原为进程内 `import gen_theme_code`）：
    进程内 import 会把「生成器模块代码」冻结在调用方进程启动瞬间 —— 长驻进程
    （scripts/serve_docs.py dev server）在生成器被修改后仍跑旧代码（实测其写出的
    theme.generated.ts 不含 ?v= 内容 hash，即旧版逻辑的产物）。子进程每次都读磁盘
    最新代码，与 _run_component_demo 口径一致。
    另：本动作属 CODE_ASSET_ACTIONS，长驻调用方（dev server）应显式排除。
    """
    if not apply:
        return {"action": "theme_code", "ok": True, "changed": None, "generated": None}
    script = os.path.join(os.path.dirname(os.path.realpath(__file__)), THEME_GENERATOR)
    _env = {**os.environ, "PYTHONIOENCODING": "utf-8"}  # 子进程独立 python，需显式注入 utf-8
    res = subprocess.run(
        [sys.executable, script],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
        env=_env,
    )
    if res.returncode != 0:
        raise RuntimeError(
            f"gen_theme_code rc={res.returncode}: {res.stderr.strip()[-500:] or res.stdout.strip()[-500:]}"
        )
    return {"action": "theme_code", "ok": True, "changed": None, "generated": "theme.generated.ts"}


def _run_component_demo(apply: bool) -> dict:
    if not apply:
        return {"action": "component_demo", "ok": True, "changed": None, "generated": None}
    script = os.path.join(REPO_ROOT, "scripts", "gen_component_demo.py")
    _env = {**os.environ, "PYTHONIOENCODING": "utf-8"}  # 子进程独立 python，需显式注入 utf-8（2026-08-22）
    res = subprocess.run(
        [sys.executable, script],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",  # 父进程读管道用 utf-8 解码（与子进程 PYTHONIOENCODING 双保险，避免 Windows GBK 下 readerthread fh.read 崩溃）
        timeout=120,
        env=_env,
    )
    if res.returncode != 0:
        raise RuntimeError(
            f"gen_component_demo rc={res.returncode}: {res.stderr.strip()[-500:]}"
        )
    return {"action": "component_demo", "ok": True, "changed": None, "generated": "component-demo-v3.1.html"}


def _run_ssot_report(apply: bool) -> dict:
    """刷新 SSOT 完备性报告 docs/testing/SSOT-完备性报告.md（2026-08-23 起 git 不跟踪）。

    由 tools/check_ssot_completeness.py 生成（stdout 重定向写盘）。该报告是
    docs/ 文档产物之外、独立脚本生成的「测试守卫产物」，此前不在 build_docs
    编译链路内，导致 design.yaml / 代码变更后常忘重刷 → test_report_doc_is_fresh
    漂移失败。纳入编排器后随 canon 事实源变更自动刷新。

    幂等写盘（2026-08-23 彻底方案）：先渲染到内存，与磁盘现内容逐字节比对，
    无变化则跳过写盘（不碰 mtime）——消除 serve_docs watcher 每次 docs/ 变动
    都重刷、造成工作区/磁盘抖动的噪声源。
    """
    if not apply:
        return {"action": "ssot_report", "ok": True, "changed": None, "generated": None}
    script = os.path.join(REPO_ROOT, "tools", "check_ssot_completeness.py")
    out_path = os.path.join(REPO_ROOT, "docs", "testing", "SSOT-完备性报告.md")
    _env = {**os.environ, "PYTHONIOENCODING": "utf-8"}  # 子进程独立 python，需显式注入 utf-8（2026-08-22）
    res = subprocess.run(
        [sys.executable, script],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",  # 父进程读管道用 utf-8 解码（双保险，避免 Windows GBK readerthread 崩溃）
        timeout=120,
        env=_env,
    )
    if res.returncode != 0:
        raise RuntimeError(
            f"check_ssot_completeness rc={res.returncode}: {res.stderr.strip()[-500:]}"
        )
    new_content = res.stdout
    try:
        with open(out_path, encoding="utf-8") as f:
            old_content = f.read()
        if old_content == new_content:
            return {"action": "ssot_report", "ok": True, "changed": False, "generated": "SSOT-完备性报告.md（无变化，未写盘）"}
    except FileNotFoundError:
        pass  # 首次生成：文件尚不存在，正常写盘
    with open(out_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(new_content)
    return {"action": "ssot_report", "ok": True, "changed": True, "generated": "SSOT-完备性报告.md"}


def _run_output(apply: bool) -> dict:
    if not apply:
        return {"action": "output", "ok": True, "changed": None, "generated": None}
    if "gen_output_docs" not in sys.modules:
        sys.path.insert(0, os.path.join(REPO_ROOT, "scripts"))
        import gen_output_docs  # noqa: F401
    import gen_output_docs as god
    god.main()
    return {"action": "output", "ok": True, "changed": None, "generated": "outputs/*"}


# ---------------------------------------------------------------------------
# 数据域生成器（改 canon.d/*.yaml 或生成器本体后由 --all 统一重编的代码资产 + 人读视图文档）
# 产物路径与 docs/checklist/01-canon-ssot.md「生成物与消费方映射」表同一口径；
# 该表逐条受闸门 tests/test_generator_path_truth.py 校验路径存在，本表注释随其同步。
# 人读视图四枚（gen_us_list / gen_rbac_matrix / gen_action_index / gen_dedup_matrix）取数
# 一律直连 canon 或代码，互不解析对方的 markdown ⇒ 彼此无先后依赖，可同池并行。
# ---------------------------------------------------------------------------
CANON_JS_GENERATORS = [
    # 四端枚举：三份 canon-enums.generated.ts（admin-web/src/api、miniprogram/utils、server/app）
    # + packages/common/canon-enums.types.ts
    "gen_enums_js.py",
    "gen_collections_js.py",  # data.collections → server/app/utils/canon-collections.generated.cjs
    "gen_schema_js.py",       # data.collections/enums → server/app/services/lib/canon-schema.generated.json
    "gen_rbac_js.py",         # data.rbac → server/app/utils/canon-rbac.ts
    # 三端错误码：miniprogram/utils + admin-web/src/api + server/app/services/lib 各一份
    # canon-error-codes.generated.ts
    "gen_error_codes_js.py",
    "gen_notify_js.py",       # data.notify_types → server/app/services/lib/canon-notify.generated.js
    "gen_business_js.py",     # data.business → miniprogram/utils/canon-business.generated.ts + server/app/utils/canon-business.generated.cjs
    "gen_rules_js.py",        # data.rules → 不落盘（--stdout 文本供守卫比对，盘点文档由 build_docs 编译）
    "gen_holidays_js.py",     # data.holidays → server/app/services/lib/canon-holidays.generated.ts
    "gen_config_js.py",       # config → server/app/services/lib/canon-config.generated.ts
    # （CORS 白名单与小程序 apiBase 生产分支由其派生；模板类消费方走比对守卫
    #   tests/test_endpoint_ssot.py，不进生成链）
    "gen_endpoints.py",
    "gen_display_names.py",   # display_names → server/miniprogram 各一份 display-names.generated.ts + docs/data/展示名.md
    "gen_rbac_docs.py",       # data.rbac → docs/prd/权限清单-内置角色模板.md 的 GEN:BLOCK rbac_roles
    "gen_rbac_perms_js.py",   # data.rbac → admin-web/src/api/rbac-perms.generated.ts
    "gen_design_tokens.py",   # 代码 token（wxss/theme.css）→ docs/design/**/视觉规范.md 的 GEN:BLOCK
    # design.statusColor（业务 status 枚举 → s-tag 语义档 单源表，R-UI-1）→ 小程序端取色表
    "gen_status_color_js.py",
    "gen_approval_registry.py",  # data.capabilities → server/app/approval-registry.generated.ts
    # ── 人读视图文档（canon/代码直取，禁解析另一份 markdown）──
    "gen_us_list.py",         # data.us → docs/prd/US-清单.md（新鲜度守卫 tests/test_us_list_fresh.py）
    "gen_rbac_matrix.py",     # data.rbac + data.us → docs/testing/RBAC-矩阵总览.md（守卫 tests/test_rbac_matrix_fresh.py）
    "gen_action_index.py",    # registry + tests/miniprogram → docs/testing/action-权威覆盖索引.md（守卫 G-2 arch01）
    "gen_dedup_matrix.py",    # test-dedup.yaml + 两轨扫描 → docs/testing/覆盖去重矩阵.md + 跨轨双钉对账单.md
]

# theme 生成器走独立动作 theme_code（subprocess 隔离，见 _run_theme_code），不在 canon_js 并行集内；
# 但 01-canon-ssot 对照表同样登记它，故「对照表 ⊆ 已接线生成器」闸门须把它算进来。
THEME_GENERATOR = "gen_theme_code.py"  # design.themeRegistry → miniprogram/utils/theme.generated.ts
ORCHESTRATED_GENERATORS = tuple(CANON_JS_GENERATORS) + (THEME_GENERATOR,)

# 需要显式写盘参数的生成器（其余生成器无参数即写盘）。registry 生成器缺省只打印预览，
# 须显式 --apply 才落盘（其 --stdout/--write 语义保留给人工调用）。
CANON_JS_GENERATOR_EXTRA_ARGS = {
    "gen_approval_registry.py": ["--apply"],
    # 默认无参调用是「校验器」（不出账），归口要的是出账通道；--generate 会回写 SSOT yaml，禁用
    "gen_dedup_matrix.py": ["--write-docs"],
}

# COLLECTION_FIELDS 户籍模板（git 跟踪）——G-2 守卫对账对象；build_docs 永不写回源，
# 唯一合法更新通道 = gen_field_docs.render() 回写 GEN:BLOCK collections 区间。
FIELD_SRC = os.path.join(REPO_ROOT, "docs", "data", "COLLECTION_FIELDS.md")
_GEN_BLOCK_RE = re.compile(r"(<!--\s*GEN:BLOCK\s+collections\s*-->)(.*?)(<!--\s*/GEN:BLOCK\s*-->)", re.S)

# RELATIONS 关系户籍模板（git 跟踪）——G-2 守卫对账对象；
# 唯一合法更新通道 = gen_relations_doc.render() 回写 GEN:BLOCK relations 区间。
RELATIONS_SRC = os.path.join(REPO_ROOT, "docs", "data", "RELATIONS.md")
_GEN_BLOCK_RELATIONS_RE = re.compile(r"(<!--\s*GEN:BLOCK\s+relations\s*-->)(.*?)(<!--\s*/GEN:BLOCK\s*-->)", re.S)


def _gen_block_sub(body: str):
    """GEN:BLOCK 回写用的替换闭包（collections／relations 两个锚点共用）。

    闭标记前留一个空行收束表格：`<!-- /GEN:BLOCK -->` 紧贴表体最后一行时，GFM 会把注释
    当表格续行、整表断裂（守卫 `tools/check_md_table_structure.py` 判据 S4）。
    """
    def _sub(m: re.Match) -> str:
        return m.group(1) + "\n" + body + "\n\n" + m.group(3)
    return _sub


def _run_validate(apply: bool) -> dict:
    """canon 装配合法性校验（改 canon.d/*.yaml 后的第一道门）。"""
    if not apply:
        return {"action": "validate", "ok": True, "changed": None, "generated": None}
    script = os.path.join(REPO_ROOT, "tools", "validate_canon.py")
    res = subprocess.run([sys.executable, script], cwd=REPO_ROOT, capture_output=True,
                         text=True, encoding="utf-8", timeout=120)
    if res.returncode != 0:
        raise RuntimeError(f"validate_canon rc={res.returncode}: {res.stderr.strip()[-500:] or res.stdout.strip()[-500:]}")
    return {"action": "validate", "ok": True, "changed": None, "generated": None}


def _run_canon_js(apply: bool) -> dict:
    """数据域生成器并行重编（清单 = CANON_JS_GENERATORS；互不依赖、写不同文件；任一失败收集上报不中断）。"""
    if not apply:
        return {"action": "canon_js", "ok": True, "changed": None, "generated": None}
    _env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    procs = []
    for g in CANON_JS_GENERATORS:
        procs.append(subprocess.Popen(
            [sys.executable, os.path.join(REPO_ROOT, "tools", g), *CANON_JS_GENERATOR_EXTRA_ARGS.get(g, [])],
            cwd=REPO_ROOT, env=_env, stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE, text=True, encoding="utf-8"))
    errs = []
    for g, p in zip(CANON_JS_GENERATORS, procs):
        _, err = p.communicate(timeout=120)
        if p.returncode != 0:
            errs.append(f"{g} rc={p.returncode}: {err.strip()[-300:]}")
    if errs:
        raise RuntimeError("；".join(errs))
    return {"action": "canon_js", "ok": True, "changed": None, "generated": f"canon-*.generated.* ×{len(CANON_JS_GENERATORS)}"}


def _run_field_docs(apply: bool) -> dict:
    """COLLECTION_FIELDS 户籍模板回写（GEN:BLOCK collections 区间 ← gen_field_docs.render()）。

    幂等写盘：渲染结果与现区间逐字节一致则跳过写盘（不碰 mtime）。
    """
    if not apply:
        return {"action": "field_docs", "ok": True, "changed": None, "generated": None}
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from gen_field_docs import render  # noqa: PLC0415
    body = render().rstrip("\n")
    with open(FIELD_SRC, encoding="utf-8") as f:
        text = f.read()

    new, n = _GEN_BLOCK_RE.subn(_gen_block_sub(body), text)
    if n != 1:
        raise RuntimeError(f"GEN:BLOCK collections 锚点应恰好 1 处，实际 {n}")
    if new == text:
        return {"action": "field_docs", "ok": True, "changed": False, "generated": "COLLECTION_FIELDS.md（无变化，未写盘）"}
    with open(FIELD_SRC, "w", encoding="utf-8", newline="\n") as f:
        f.write(new)
    return {"action": "field_docs", "ok": True, "changed": True, "generated": "COLLECTION_FIELDS.md"}


def _run_relations_doc(apply: bool) -> dict:
    """RELATIONS 关系户籍模板回写（GEN:BLOCK relations 区间 ← gen_relations_doc.render()）。

    幂等写盘：渲染结果与现区间逐字节一致则跳过写盘（不碰 mtime）。
    """
    if not apply:
        return {"action": "relations_doc", "ok": True, "changed": None, "generated": None}
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from gen_relations_doc import render  # noqa: PLC0415
    body = render().rstrip("\n")
    with open(RELATIONS_SRC, encoding="utf-8") as f:
        text = f.read()

    new, n = _GEN_BLOCK_RELATIONS_RE.subn(_gen_block_sub(body), text)
    if n != 1:
        raise RuntimeError(f"GEN:BLOCK relations 锚点应恰好 1 处，实际 {n}")
    if new == text:
        return {"action": "relations_doc", "ok": True, "changed": False, "generated": "RELATIONS.md（无变化，未写盘）"}
    with open(RELATIONS_SRC, "w", encoding="utf-8", newline="\n") as f:
        f.write(new)
    return {"action": "relations_doc", "ok": True, "changed": True, "generated": "RELATIONS.md"}


def _run_coverage(apply: bool) -> dict:
    """coverage 派生（miniprogram 源码 → canon.d/data.coverage.yaml ＋ 二维覆盖矩阵报告）。

    两腿同一批跑：yaml 腿是 canon 事实，md 腿（docs/testing/覆盖矩阵报告.md，gitignored）是它的
    人读视图。md 腿此前不在归口内＝「改 canon 不重编视图」的第三态（老板 2026-11-05 裁 K9 甲收进本步）。
    """
    if not apply:
        return {"action": "coverage", "ok": True, "changed": None, "generated": None}
    _env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    generated = []
    for script, product in (("gen_coverage_yaml.py", "canon.d/data.coverage.yaml"),
                            ("gen_coverage_matrix.py", "docs/testing/覆盖矩阵报告.md")):
        res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "tools", script)],
                             cwd=REPO_ROOT, capture_output=True,
                             text=True, encoding="utf-8", timeout=180, env=_env)
        if res.returncode != 0:
            raise RuntimeError(f"{script} rc={res.returncode}: {res.stderr.strip()[-500:] or res.stdout.strip()[-500:]}")
        generated.append(product)
    return {"action": "coverage", "ok": True, "changed": None, "generated": " + ".join(generated)}


def _run_action_contract(apply: bool) -> dict:
    """三端契约层：validator *_ACTIONS + api/registry.ts ACTION_META → packages/common/action-contract.d.ts。

    链路：gen_action_contract.py 先做「validator _ACTIONS ↔ ACTION_META」一致性预检（守卫：
    能抓出 validator 绑定了但 ACTION_META 未登记的孤儿 action），再 --write 委托
    server/scripts/gen_action_types.ts（TS compiler API）产出精确 in/out 类型。
    2026-09-06 注：预检曾因 ACTION_META 从 ApiController.ts 迁至 api/registry.ts 而读到 0 actions
    → 全部 58 个绑定判为孤儿 → exit(1) 空转。已在 gen_action_contract.py 内修正读取路径（P1）。

    产物内容漂移闸不在本步（check 模式与本表其余步一致＝不重跑生成器）：单点守卫＝
    `tests/test_action_contract_freshness.py`——生成器以 `--out-dir` 在临时目录重跑一次，
    与磁盘上的 action-contract.d.ts／dtos.d.ts 逐字节对账。
    """
    if not apply:
        return {"action": "action_contract", "ok": True, "changed": None, "generated": None}
    script = os.path.join(REPO_ROOT, "tools", "gen_action_contract.py")
    _env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    res = subprocess.run([sys.executable, script, "--write"], cwd=REPO_ROOT, capture_output=True,
                         text=True, encoding="utf-8", timeout=300, env=_env)
    if res.returncode != 0:
        raise RuntimeError(f"gen_action_contract rc={res.returncode}: {res.stderr.strip()[-500:] or res.stdout.strip()[-500:]}")
    generated = None
    for line in res.stdout.split('\n'):
        if '写入' in line and 'bytes' in line:
            generated = line.split('写入')[-1].strip()
    return {"action": "action_contract", "ok": True, "changed": True, "generated": generated or "action-contract.d.ts"}


def _run_db_schema_check(apply: bool) -> dict:
    """canon collections → 整包 migration + Lucid Model @column 漂移检测/重编。

    gen_db_schema.py 负责从 canon 的 data.collections 派生：
      - server/database/migrations/100_init_mysql_schema.ts（整包，全部 55 表）
      - server/app/models/*.ts（@column 装饰器块）
    canon 字段/索引变更后，这两处生成物若未重跑会漂移 → Model 读写行为与 DB 真实结构
    不一致（如新增 NOT NULL 字段但 Model 未声明 → Factory 造数落库失败）。

    整包模式（--init-bundle）自 2026-09-02 MySQL 迁移起取代旧单表 _create_.ts，
    旧增量 --all 已无权（55 表全跳过，恒绿死代码）；P2 report_cache 唯一索引
    曾只能手写进 migration，--init-bundle 重跑即被抹除——本段在 apply 时跑整包生成
    落盘（含 canon Collection.unique → table.unique 渲染），并联动 factory 漂移检查。

    纯检查不写盘：--check 守卫（test_structural_governance.py::test_g2_mysql_init_bundle_is_fresh）
    直接 import
    gen_db_schema.generate_init_bundle(check_only=True)，不经过本节。
    """
    if not apply:
        return {"action": "db_schema_check", "ok": True, "changed": None, "generated": None}
    script = os.path.join(REPO_ROOT, "tools", "gen_db_schema.py")
    _env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    res = subprocess.run([sys.executable, script, "--init-bundle", "--factory-check"],
                         cwd=REPO_ROOT, capture_output=True,
                         text=True, encoding="utf-8", timeout=120, env=_env)
    if res.returncode != 0:
        raise RuntimeError(
            f"gen_db_schema --init-bundle rc={res.returncode}: {res.stderr.strip()[-500:] or res.stdout.strip()[-500:]}"
        )
    return {"action": "db_schema_check", "ok": True, "changed": True,
            "generated": "100_init_mysql_schema.ts + 全部 model（整包重编，含 unique 渲染）"}


def _run_factory_check(apply: bool) -> dict:
    """Factory 与 canon NOT NULL 字段漂移检测（P2-17 测试数据基建）。

    canon 的 data.collections 变更（加/删字段、改 nullable）后，
    Factory faker 回调 return 对象可能漏掉新 NOT NULL 字段 → 测试 spec
    落库时因 NOT NULL 约束失败。此脚本自动比对并报告。

    仅检查不落盘（--check）；--fix 需显式调用。
    """
    if not apply:
        return {"action": "factory_check", "ok": True, "changed": None, "generated": None}
    script = os.path.join(REPO_ROOT, "tools", "check_factory_sync.py")
    _env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    res = subprocess.run([sys.executable, script, "--check"], cwd=REPO_ROOT, capture_output=True,
                         text=True, encoding="utf-8", timeout=60, env=_env)
    if res.returncode != 0:
        raise RuntimeError(
            f"check_factory_sync rc={res.returncode}: {res.stderr.strip()[-500:] or res.stdout.strip()[-500:]}"
        )
    return {"action": "factory_check", "ok": True, "changed": None, "generated": "factory NOT NULL 漂移 0"}


_RUNNERS = {
    "compile": _run_compile,
    "theme_code": _run_theme_code,
    "component_demo": _run_component_demo,
    "ssot_report": _run_ssot_report,
    "output": _run_output,
    "validate": _run_validate,
    "canon_js": _run_canon_js,
    "field_docs": _run_field_docs,
    "relations_doc": _run_relations_doc,
    "coverage": _run_coverage,
    "action_contract": _run_action_contract,
    "db_schema_check": _run_db_schema_check,
    "factory_check": _run_factory_check,
}

# 全域全量动作（--all）：canon 数据域 → 户籍回写 → schema 漂移 → factory 漂移 → 文档 → 主题域 → 报告/产物
ALL_ACTIONS = ["validate", "canon_js", "field_docs", "relations_doc", "coverage",
               "db_schema_check", "factory_check",
               "compile", "theme_code", "component_demo", "ssot_report", "output",
               "action_contract"]

# 清单不变式：ALL_ACTIONS 的每一项都必须在 _RUNNERS 有执行器（防止动作名写错或新增 runner 漏接线）。
assert set(ALL_ACTIONS) == set(_RUNNERS), (
    "ALL_ACTIONS 与 _RUNNERS 不一致："
    f"仅 ALL_ACTIONS={set(ALL_ACTIONS) - set(_RUNNERS)}，"
    f"仅 _RUNNERS={set(_RUNNERS) - set(ALL_ACTIONS)}"
)

# 动作分组：并行头＝写**互不相交**产物、且不被后续动作读取的生成器；
# 顺序尾＝compile → ssot_report → output → action_contract（按 ALL_ACTIONS 次序串行）。
# 分组依据＝逐个 _run_* 的输入/输出面，不是「看起来独立」。
# action_contract 原在并行头与 canon_js 同跑，但它读 canon_js 产物：
#   server/app/validators/invitations.ts:9 导入 canon-enums.generated.js；
#   gen_action_types.ts / survey_contract_in_blast.js 对 validator 做 TS 类型检查。
# 冷启首跑会拿到半成品产物 → 移入尾段，待整个头池（含 canon_js）完成后再串行执行。
# 尾段留顺序是因为 compile/output 读 docs/，而 ssot_report 写 docs/。
_PARALLEL_HEAD = (
    "validate", "canon_js", "field_docs", "relations_doc", "coverage",
    "db_schema_check", "factory_check", "theme_code", "component_demo",
)
_PARALLEL_WORKERS = 4


# ---------------------------------------------------------------------------
# 主入口
# ---------------------------------------------------------------------------
def orchestrate(sources: list[str], apply: bool = True, canon=None, all_actions: bool = False,
                exclude_actions=None) -> dict:
    """统一编排重编。

    参数
    ----
    sources : 变动的源文件仓库相对路径列表（如 ["canon.d/design.yaml"]）。
              空列表表示「全部重编」（用于启动预刷 / pre-commit 全量校验）。
    apply   : True=写盘执行；False=dry-run（只返回将执行的动作，不触碰产物）。
    canon   : 预留（当前各动作自行加载 canon，无需外部传入）。
    all_actions : True=canon 全域全量（--all：validate → 数据域生成器 → 户籍回写
              → coverage → 文档编译 → 主题域 → 报告/产物）。AI 手动改动 canon 后的
              「统一归口」入口；与空源（serve 启动预刷三动作）互不干扰。
    exclude_actions : 本次禁跑的动作集合（None=不排除）。长驻调用方（scripts/serve_docs.py
              dev server）传 `CODE_ASSET_ACTIONS`，禁写代码资产——理由见 CODE_ASSET_ACTIONS
              处的事故说明。被排除的动作在返回值的 `excluded` 字段中列出，便于调用方提示。

    返回
    ----
    {
      "apply": bool,
      "requested_sources": list,
      "actions": list[str],        # 去重有序、且已剔除 excluded 的动作
      "excluded": list[str],       # 因 exclude_actions 被跳过的动作
      "results": [ {action, ok, changed, generated, error?} ],
      "ok": bool,                  # 是否全部动作成功
    }
    """
    if all_actions:
        actions = list(ALL_ACTIONS)
    elif not sources:
        # 空源 = 全量重编：显式触发三类产物（与 SOURCE_MAP 覆盖等价的全集）
        actions = ["compile", "theme_code", "component_demo"]
    else:
        actions = resolve_actions(sources)

    excluded_set = set(exclude_actions or ())
    excluded = [a for a in actions if a in excluded_set]
    if excluded:
        actions = [a for a in actions if a not in excluded_set]

    by_action: dict[str, dict] = {}

    def _run_one(a: str) -> None:
        runner = _RUNNERS.get(a)
        if runner is None:
            by_action[a] = {"action": a, "ok": False, "error": f"未知动作 {a}"}
            return
        try:
            by_action[a] = runner(apply)
        except Exception as _e:  # 降级：单动作失败不影响其余
            by_action[a] = {"action": a, "ok": False, "error": str(_e)}

    head = [a for a in actions if a in _PARALLEL_HEAD]
    tail = [a for a in actions if a not in _PARALLEL_HEAD]
    if len(head) > 1:
        with ThreadPoolExecutor(max_workers=min(_PARALLEL_WORKERS, len(head))) as _ex:
            list(_ex.map(_run_one, head))
    else:
        for a in head:
            _run_one(a)
    for a in tail:
        _run_one(a)

    # results 恒按 actions 顺序回填——并行不改变对外可观测的顺序与结构
    results = [by_action[a] for a in actions]
    ok = all(r.get("ok") for r in results)
    return {
        "apply": apply,
        "requested_sources": sources,
        "actions": actions,
        "excluded": excluded,
        "results": results,
        "ok": ok,
    }


# 便捷封装：serve_docs / pre-commit 直接调
def recompile_all(apply: bool = True) -> dict:
    """全量重编（无源变更输入时）。"""
    return orchestrate([], apply=apply)


if __name__ == "__main__":
    # CLI：python tools/canon_orchestrator.py [--all] [--dry-run] [rel_source ...]
    import argparse
    ap = argparse.ArgumentParser(description="canon 重编统一编排器")
    ap.add_argument("sources", nargs="*", help="变动源文件相对路径（空=全量三动作）")
    ap.add_argument("--all", action="store_true",
                    help="canon 全域全量重编（统一归口：validate→数据域生成器→COLLECTION_FIELDS 户籍回写→coverage→文档→主题域→报告/产物）")
    ap.add_argument("--dry-run", action="store_true", help="只解析动作不写盘")
    args = ap.parse_args()
    out = orchestrate(args.sources, apply=not args.dry_run, all_actions=args.all)
    import json
    print(json.dumps({k: v for k, v in out.items() if k != "results"}, ensure_ascii=False, indent=2))
    for r in out["results"]:
        mark = "✅" if r.get("ok") else "❌"
        err = f"  err={r.get('error')}" if not r.get("ok") else ""
        print(f"  {mark} {r['action']}{err}")
    sys.exit(0 if out["ok"] else 1)
