# -*- coding: utf-8 -*-
"""build_docs.py 生成式文档引擎单测（2026-08-21 建，P5 收尾补测试）。

覆盖引擎心脏的五个契约：
  1. 块级注入：锚点区间替换为渲染产物、锚点自描述保留、幂等（再注入零漂移）。
  2. fail-closed：块未成对 / 未注册块 / 块产物为空 / 值级坏路径 → 抛错。
  3. 值级注入：{{path.to.value}} 解析；无锚点文档返回 None（不入收口范围）。
  4. compile_all 新鲜度：apply=False 零写盘、drift 判定、meta 头部写盘与幂等。
  5. 收归守卫：render_generated 五份产物非空；categories 全部 ∈ components.list。
"""
import os
import re
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

import build_docs  # noqa: E402
from canon_schema import load_canon  # noqa: E402


@pytest.fixture(scope="module")
def canon():
    """真实 canon 模型 dump（块/值注入的真实数据源）。"""
    return load_canon().model_dump()


# ---------------------------------------------------------------------------
# 1. 块级注入
# ---------------------------------------------------------------------------
def test_block_inject_replaces_anchor(canon):
    """GEN:BLOCK 锚点区间被渲染产物替换，且锚点标记自描述保留。"""
    text = "主题：\n<!-- GEN:BLOCK themes -->\n旧内容\n<!-- /GEN:BLOCK -->\n结尾"
    out = build_docs._inject(text, canon, "test")
    assert "<!-- GEN:BLOCK themes -->" in out, "注入产物应保留 GEN:BLOCK 锚点标记"
    assert "<!-- /GEN:BLOCK -->" in out, "注入产物应保留闭合锚点"
    assert "旧内容" not in out, "旧内容应被渲染产物替换"
    assert "品牌红" in out, "渲染产物（v2 分组标题，来自 themeGroups SSOT）应注入"           # 渲染产物（v2 分组标题，来自 themeGroups SSOT，随主题库演进稳定存在）
    assert out.endswith("结尾"), "注入不应破坏锚点后的尾部内容"


def test_block_inject_idempotent(canon):
    """幂等性：注入一次后的产物再注入，内容零变化（--check 不误报漂移）。"""
    text = "<!-- GEN:BLOCK themes -->\nX\n<!-- /GEN:BLOCK -->"
    once = build_docs._inject(text, canon, "test")
    twice = build_docs._inject(once, canon, "test")
    assert once == twice, "幂等注入：注入一次后的产物再注入应零变化"


def test_demo_catalog_block(canon):
    """demo_catalog 块渲染：含分类表头与组件数（§6.3 组件分类口径，读 canon categories）。"""
    out = build_docs._block_demo_catalog(canon)
    assert "| 分类 | 组件数 | 组件 |" in out, "demo_catalog 块应含分类表头"
    assert "| 业务件 |" in out, "demo_catalog 块应含业务件分类"
    assert "`s-toast`" in out, "demo_catalog 块应含组件 s-toast"


# ---------------------------------------------------------------------------
# 2. fail-closed
# ---------------------------------------------------------------------------
def test_block_unclosed_raises(canon):
    """块缺闭合标记 → ValueError（fail-closed，禁止半注入状态）。"""
    with pytest.raises(ValueError, match="缺少闭合标记"):
        build_docs._inject("<!-- GEN:BLOCK themes -->\n无闭合", canon, "test")


def test_block_unregistered_raises(canon):
    """引用未注册块 → ValueError（渲染器能力库封闭）。"""
    with pytest.raises(ValueError, match="未注册块"):
        build_docs._inject("<!-- GEN:BLOCK not_a_real_block -->\nX\n<!-- /GEN:BLOCK -->", canon, "test")


def test_block_empty_product_raises(canon, monkeypatch):
    """块渲染产物为空 → ValueError（生成器未产出内容时禁止覆盖正文）。"""
    monkeypatch.setitem(build_docs.BLOCKS, "empty_block", lambda d: "   \n  ")
    with pytest.raises(ValueError, match="产物为空"):
        build_docs._inject("<!-- GEN:BLOCK empty_block -->\nX\n<!-- /GEN:BLOCK -->", canon, "test")


def test_var_bad_path_raises(canon):
    """值级占位符引用 canon 不存在的路径 → KeyError（幽灵占位符 fail-closed）。"""
    with pytest.raises(KeyError, match="占位符解析失败"):
        build_docs._inject("值：{{project.nonexistent}}", canon, "test")


# ---------------------------------------------------------------------------
# 3. 值级注入 / 无锚点文档
# ---------------------------------------------------------------------------
def test_var_inject_resolves(canon):
    """{{path.to.value}} 解析为 canon 值并包 span（.canon-val ⚡ 徽标载体）。"""
    appid = canon["project"]["appId"]
    out = build_docs._inject("AppID 是 {{project.appId}}。", canon, "test")
    # 现行 _sub_var 返回带 span 包裹的注入产物（CSS .canon-val::before 画 ⚡），
    #  修正：旧断言裸值未跟随 _sub_var 改版（值级图标改 CSS 绘制）
    assert f'AppID 是 <span class="canon-val" title="canon 派生值 · project.appId">{appid}</span>。' == out, "{{project.appId}} 应解析为带 span 的 canon 值"


def test_var_inject_inline_code_plain(canon):
    """行内代码（单反引号）内的 {{var}} 用纯值替换，禁用 span。

    2026-08-23 修复：marked 对 code span 内 HTML 一律转义，span 包裹会显示原始
    <span class="canon-val"> 标签（文档示例 `theme-{{design.defaultTheme}}` 曾现此 bug）。
    行内代码内应输出 ⚡纯值（与 fenced code 一致）。
    """
    appid = canon["project"]["appId"]
    out = build_docs._inject("路径 `prefix-{{project.appId}}` 后缀", canon, "test")
    assert f"`prefix-⚡{appid}`" in out, "行内代码内占位符应替换为 ⚡纯值"
    assert "<span class=\"canon-val\"" not in out, "行内代码内不应出现 span 包裹"


def test_block_rbac_roles(canon):
    """rbac_roles 块：内建角色/权限点数与权限清单来自 canon data.rbac（真源）。"""
    rbac = canon["data"]["rbac"]
    out = build_docs._block_rbac_roles(canon)
    assert f"**{len(rbac['builtin_roles'])} 个内置角色**" in out, "rbac 块应含内置角色数"
    assert f"**{len(rbac['all_perms'])} 个权限点**" in out, "rbac 块应含权限点数"
    assert "| 老板 |" in out and "| 店长 |" in out and "| 员工 |" not in out, \
        ("rbac 块应含老板与店长两枚成员角色模板（2026-11-05 裁 A：owner 才是老板、"
         "manager/staff 为成员角色模板）；区域主管随 2026-11-04 区域面退役，出现即漂移")
    assert "**成员兜底注入" in out, "rbac 块应含成员兜底注入说明"


def test_block_notify_templates(canon):
    """notify_templates 块：通知点 key 来自 canon data.notify_types（真源）。

    本域不含 env_var 字段（订阅消息模板占位面归零），块内不应再出现模板 ID 环境变量列。
    """
    types = canon["data"]["notify_types"]
    out = build_docs._block_notify_templates(canon)
    assert f"共 **{len(types)} 个**" in out, "notify 块应含模板总数"
    for t in types:
        assert f"`{t['key']}`" in out, f"notify 块应含通知点 {t['key']} 的 key"
        assert "TEMPLATE_ID" not in out, "notify 块不应再含 *_TEMPLATE_ID 环境变量面"


def test_block_api_lib(canon):
    """api_lib 块：控制器清单来自磁盘扫描（server/app/controllers/ 目录为真源）。
    """
    import os
    ctrl_dir = os.path.join(ROOT, "server", "app", "controllers")
    controllers = sorted(x[:-3] for x in os.listdir(ctrl_dir) if x.endswith(".ts"))
    out = build_docs._block_api_lib(canon)
    assert f"共 **{len(controllers)} 个**" in out, "api_lib 块应含控制器总数"
    for m in controllers:
        assert m in out, f"api_lib 块应含控制器 {m}"


def test_block_code_stats_tab_dynamic(canon):
    """code_stats 块：custom-tab-bar Tab 数与文案来自 app.json（曾写死「四 Tab」实为 5）。

    2026-08-23 修复：tab 枚举改读 miniprogram/app.json → tabBar.list，杜绝 Tab 增删漂移。
    """
    import json
    import os
    app_path = os.path.join(ROOT, "miniprogram", "app.json")
    with open(app_path, encoding="utf-8") as f:
        app = json.load(f)
    tabs = [t.get("text", "?") for t in app.get("tabBar", {}).get("list", [])]
    out = build_docs._block_code_stats(canon)
    assert f"{len(tabs)} Tab（{'/'.join(tabs)}）" in out, "code_stats 块应含 Tab 数与文案（读 app.json 真源）"
    assert "TDesign Miniprogram 集成" not in out, "code_stats 块不应含已移除的 TDesign 集成"
    assert "TDesign 已移除" in out, "code_stats 块应标注 TDesign 移除事实"
    assert f"**{canon['design']['components']['count']}**" in out, "code_stats 块组件数应来自 canon 真源（非写死 47）"


def test_render_inline_no_anchor_returns_none(canon, tmp_path):
    """无 GEN:BLOCK / {{}} 的文档返回 None（不属于原地注入范围，不误标已刷新）。"""
    p = tmp_path / "plain.md"
    p.write_text("纯散文，无锚点。", encoding="utf-8")
    assert build_docs.render_inline_file(str(p), canon) is None, "无锚点文档应返回 None（不属于原地注入范围）"


# ---------------------------------------------------------------------------
# 4. compile_all 新鲜度 + meta
# ---------------------------------------------------------------------------
def test_compile_all_freshness_and_meta(canon, tmp_path, monkeypatch):
    """compile_all：drift 判定（apply=False 零写盘）、meta 写盘、meta 幂等剥离。"""
    rel = "docs_dist/system/_TEST_FRESHNESS.md"
    target = tmp_path / rel
    monkeypatch.setattr(build_docs, "REPO_ROOT", str(tmp_path))
    monkeypatch.setattr(build_docs, "render_generated", lambda d: {rel: "版本 0.3.61 内容"})
    monkeypatch.setattr(build_docs, "inline_all", lambda d, apply=False, only=None: ([], 0))

    # ① 目标不存在 → 视为漂移（clone 后缺失即需编译）
    gen_rows, _, n_gen, _ = build_docs.compile_all(canon, apply=False)
    assert n_gen == 1, "目标不存在应计 1 个漂移生成"
    assert gen_rows[0][3] is True, "漂移行应标记为 changed"
    assert not target.exists(), "apply=False 不得写盘"

    # ② apply=True 写盘且带 GEN:META 头
    build_docs.compile_all(canon, apply=True)
    assert target.exists(), "apply=True 应写盘产物文件"
    head = target.read_text(encoding="utf-8")
    assert "<!-- GEN:META source-sha=" in head.splitlines()[0], "产物首行应含 GEN:META source-sha"
    assert "版本 0.3.61 内容" in head, "产物应含渲染内容"

    # ③ meta 剥离后与纯内容一致（幂等：meta 不参与新鲜度判定）
    assert build_docs._strip_meta(head) == "版本 0.3.61 内容", "剥离 meta 后应与纯内容一致（meta 不参与新鲜度判定）"
    # ④ 内容未变 → 无漂移（时间戳不造成伪漂移）
    gen_rows2, _, n_gen2, _ = build_docs.compile_all(canon, apply=False)
    assert n_gen2 == 0, "内容未变不应再生成"
    assert all(not r[3] for r in gen_rows2), "内容未变应无漂移行"


def test_inline_all_check_only_no_write(canon, monkeypatch, tmp_path):
    """inline_all(apply=False)：漂移只报告不写盘（pre-commit --check 语义，隔离版）。

    新模型下源 docs/ 是模板（含 GEN:BLOCK 锚点，未注入），产物在 docs_dist/；
    故先 apply=True 落盘编译产物，再 apply=False 比对应无漂移（否则守卫会误报）。

    隔离改造（2026-08-23）：原实现真实落盘到仓库 docs_dist/（与 pre-commit run_build_docs_check
    / 并发 build_docs --compile 共享同一目录），对并发写敏感导致偶发 failed。改为把 DIST_DIR
    monkeypatch 到 tmp_path，所有磁盘 I/O 在隔离目录，消除外部状态依赖，仍守住引擎契约。
    """
    # 隔离产物目录，避免触碰仓库真实 docs_dist/（并发写冲突源）
    monkeypatch.setattr(build_docs, "DIST_DIR", str(tmp_path / "docs_dist"), raising=False)
    # 先编译落盘（隔离目录），再比对只报告不写盘
    build_docs.compile_all(canon, apply=True)
    rows, changed = build_docs.inline_all(canon, apply=False)
    assert changed == 0, f"存在未注入的块漂移: {[r[0] for r in rows if r[3]]}"
    # apply=False 不得改动任何磁盘文件（隔离 docs_dist 与 docs/ 源均不受影响）
    build_docs.compile_all(canon, apply=False)
    drifted = [r for r in rows if r[3]]
    assert not drifted, f"apply=False 仍报告漂移: {[r[0] for r in drifted]}"


# ---------------------------------------------------------------------------
# 5. 收归守卫
# ---------------------------------------------------------------------------
def test_render_generated_all_nonempty(canon):
    """整篇机器文档全部产物非空（生成器不产出空壳），数量与 GEN_TPL 一致。"""
    for rel, text in build_docs.render_generated(canon).items():
        assert rel.startswith("docs_dist/"), rel
        assert text.strip(), f"{rel} 产物为空"
    assert len(build_docs.render_generated(canon)) == len(build_docs.GEN_TPL), (
        f"应生成与 GEN_TPL 等量的机器文档，实际 {len(build_docs.render_generated(canon))} / 预期 {len(build_docs.GEN_TPL)}"
    )


def test_categories_subset_of_list(canon):
    """categories 所有组件 ∈ components.list（组件原生分类的集合约束）。"""
    comps = canon["design"]["components"]
    full = set(comps["list"])
    for cat, items in comps.get("categories", {}).items():
        for c in items:
            assert c in full, f"分类 {cat} 含未在册组件 {c}"


def test_generated_docs_registry_points_to_existing_source(canon):
    """GENERATED_DOCS 注册表逐份代码资产层机器文档：docs/ 源文件必须存在。

    视觉标记守卫：机器生成文档靠注册表识别并注入 🔄 banner——若源文件被删/改名但注册表
    未同步，站点产物会悄悄失去「机器生成」标记（看起来像手写）。此守卫锁死注册表与磁盘同步。
    """
    for rel, _tool in build_docs.GENERATED_DOCS.items():
        src = os.path.join(ROOT, "docs", rel)
        assert os.path.isfile(src), f"GENERATED_DOCS 登记 {rel} 但 docs/ 下无源文件（注册表未同步）"
    assert len(build_docs.GENERATED_DOCS) >= build_docs.GENERATED_DOCS_MIN, (
        f"机器文档注册表缩水（现 {len(build_docs.GENERATED_DOCS)} < 下限 "
        f"{build_docs.GENERATED_DOCS_MIN}）——下限单源在 tools/build_docs.py::GENERATED_DOCS_MIN，"
        "摘除登记项须同批改那里并写理由"
    )


def test_generated_docs_inject_banner(canon):
    """代码资产层机器文档镜像时注入 🔄 横幅（content 相同也补，过渡态不丢标记）。"""
    for rel, _tool in build_docs.GENERATED_DOCS.items():
        src = os.path.join(ROOT, "docs", rel)
        with open(src, encoding="utf-8") as f:
            text = f.read()
        injected = build_docs._inject(text, canon, "test")
        # 无锚点文档返回 None 时走原样复制，再经 _write(add_meta=True) 注入 banner
        if injected is None:
            injected = text
        out = build_docs.inject_banner(injected, _tool, rel="docs_dist/" + rel)
        assert "GEN:BANNER" in out, f"{rel} 注入后应含 GEN:BANNER"
        assert _tool in out, f"{rel} banner 应署名生成器 {_tool}"


# ---------------------------------------------------------------------------
# 6. 代码段内的占位符：真值照注、示例不阻断构建（收面批⑱）
#    判据单源 = tools/md_code_scan.py（围栏切分须行首锚定 + 闭合串等长，禁再各自 split("```")）
# ---------------------------------------------------------------------------
def test_inline_code_example_placeholder_does_not_break_build(canon):
    """正文有真占位符的文档里，行内代码中的语法示例不得被当占位符解析（现版本抛 KeyError 阻断 --compile）。"""
    text = "当前版本 {{design.version}}；语法示例写作 `{{bogus.path}}`。"
    out = build_docs._inject(text, canon, "t")
    assert "canon-val" in out, "正文真占位符仍须 span 包裹注入"
    assert "{{bogus.path}}" in out, "行内代码内的示例须原样保留"
    assert "{{design.version}}" not in out, "正文占位符不得残留原文"


def test_fence_real_placeholder_still_injected_as_plain(canon):
    """围栏内「依赖代码段内也注入」的既有用法（现盘 14 处）必须保住；解析不了的示例保留原样。"""
    text = "正文 {{design.version}}\n```js\nconst v = '{{design.version}}';\nconst bad = '{{bogus.path}}';\n```\n尾部"
    out = build_docs._inject(text, canon, "t")
    fence = out.split("```")[1]
    assert "<span" not in fence, "围栏内禁注 span（marked 会转义 HTML，显示成原始标签）"
    assert "⚡" in fence, "围栏内真占位符仍按纯值注入"
    assert "{{bogus.path}}" in fence, "围栏内示例占位符原样保留"


def test_four_backtick_fence_does_not_shift_segment_parity(canon):
    """四反引号围栏档：围栏后的正文不得因切分错位被当成行内代码（徽标丢失＝静默降级）。"""
    text = "正文 A {{design.version}} 说明\n````md\n围栏内文字\n````\n正文 B {{design.version}} 结尾"
    out = build_docs._inject(text, canon, "t")
    assert out.count("canon-val") == 2, "两处正文占位符都须拿到 span 徽标（现版本第二处被误判成行内代码）"
    assert "<span" not in out.split("````")[1], "围栏内禁现 span"


def test_code_segment_scanner_is_single_source():
    """代码段口径全仓只有一把尺：消费方接 md_code_scan，禁自带占位符正则与围栏切分副本。"""
    import check_canon_refs
    import md_code_scan

    assert build_docs._body_only is md_code_scan.body_only
    assert check_canon_refs._body_only is md_code_scan.body_only
    for name in ("build_docs.py", "check_canon_refs.py", "check_ssot_completeness.py"):
        with open(os.path.join(ROOT, "tools", name), encoding="utf-8") as f:
            src = f.read()
        assert 'split("```")' not in src, f"{name} 自带围栏切分（四反引号档必失配）"
        assert not re.search(r"^(VAR_RE|INLINE_CODE_RE)\s*=\s*re\.compile", src, re.M), (
            f"{name} 自带占位符/行内代码正则副本（口径必漂）"
        )
    text = "正文\n````md\n围栏内 {{a.b}}\n````\n尾"
    assert md_code_scan.body_only(text) == "正文\n尾", "四反引号围栏内容须被剔除且不留残反引号"
    src = "正文 `code {{a.b}}` 与\n````md\n围栏\n````\n尾 `未闭合反引号"
    assert "".join(s for _k, s in md_code_scan.segments(src)) == src, (
        "切分必须无损，否则「分段替换后拼回」会吃掉定界符"
    )
