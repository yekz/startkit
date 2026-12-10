# -*- coding: utf-8 -*-
"""文档漂移守卫 check_doc_drift 的行为回归件（生产端点裸副本进比对集）。

check_doc_drift 是 fail-closed 闸门，挂在全仓提交路径（scripts/git-hooks/pre-commit）。
本件双向钉死，防两类退化：
  ① 现绿：对真实 docs/ 跑 main() 必须返回 0——生产端点 pattern 由 canon 现值动态登记，且活文档
     裸副本已全部改为行内指向 ENV_REFERENCE 的指针行。
  ② 坏形必抓：把裸生产 URL（不指向 ENV_REFERENCE/STATE_CANON）塞进临时活文档，守卫必须判红。
  ③ 豁免不误伤：同 URL 出现在 fenced 代码块 / 行内指向 ENV_REFERENCE / historical 台账
     （发布与回滚）/ 方案归档四种形态下不得误伤（否则会把可执行示例与历史记录连坐挡死提交）。
"""
import os
import sys
from pathlib import Path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import check_doc_drift as drift  # noqa: E402


def _env_urls():
    truth = drift.load_truth()
    be = next(iter(truth["backend.productionBaseUrl"]))
    ad = next(iter(truth["admin.productionBaseUrl"]))
    return be, ad


def _run_on(docs_dir, repo_root):
    """把守卫扫描根临时改到 docs_dir（跑完还原），返回 main() 退出码。"""
    old_root, old_docs = drift.ROOT, drift.DOCS
    drift.ROOT = Path(str(repo_root))
    drift.DOCS = Path(str(docs_dir))
    try:
        return drift.main()
    finally:
        drift.ROOT, drift.DOCS = old_root, old_docs


def _write(repo_root, rel, text):
    fp = os.path.join(str(repo_root), rel)
    os.makedirs(os.path.dirname(fp), exist_ok=True)
    with open(fp, "w", encoding="utf-8") as f:
        f.write(text)


# ---------------------------------------------------------------- ① 现绿（真实 docs/）
def test_live_repo_passes():
    """登记两类 pattern 后，真实 docs/ 必须全绿（裸副本清零 + 豁免生效）。"""
    assert drift.main() == 0, "生产端点 pattern 已登记，但真实 docs/ 现跑判红——裸副本未清零或豁免漏配"


# ---------------------------------------------------------------- pattern 接线自证
def test_production_url_patterns_registered():
    """生产端点类目必须由 canon 现值动态接线（防空接线/幽灵扫描），且比对集里不落地 URL 字面量。"""
    truth = {k: v for k, v in drift.load_truth().items() if v}
    assert truth.get("backend.productionBaseUrl"), "canon 缺 backend.productionBaseUrl 真值"
    assert truth.get("admin.productionBaseUrl"), "canon 缺 admin.productionBaseUrl 真值"
    pats = drift.build_patterns(truth)
    assert "productionBaseUrl" in pats, "canon 有真值却未登记进比对集"
    be, ad = _env_urls()
    # findall 返回全串（非捕获组），且命中串等于 canon 权威值 → 落「孤立当前副本」分支
    assert pats["productionBaseUrl"].findall(be) == [be]
    assert pats["productionBaseUrl"].findall(ad) == [ad]


def test_guard_source_has_no_endpoint_literal():
    """守卫源码内不得出现生产端点 URL 字面量——那既是第二份会漂移的副本，也撞零外链棘轮。"""
    src = Path(drift.__file__).read_text(encoding="utf-8")
    be, ad = _env_urls()
    assert be not in src and ad not in src, "check_doc_drift 写死了 canon 权威 URL 字面量"


# ---------------------------------------------------------------- ② 坏形必抓
def test_bare_production_url_fails(tmp_path):
    """活文档散文里裸写生产 URL（行内无指向）必须判红。"""
    be, ad = _env_urls()
    repo = tmp_path
    _write(repo, "docs/ops/live.md", f"# 标题\n\n后端入口是 {be}，请照此配置。\n")
    assert _run_on(repo / "docs", repo) == 1, "裸 backend 生产 URL 未被守卫抓到——pattern 形同虚设"

    _write(repo, "docs/ops/live.md", f"# 标题\n\n后台入口是 {ad}。\n")
    assert _run_on(repo / "docs", repo) == 1, "裸 admin 生产 URL 未被守卫抓到"


# ---------------------------------------------------------------- ③ 豁免不误伤
def test_pointer_line_passes(tmp_path):
    """同 URL 行内含 ENV_REFERENCE.md / STATE_CANON.md 指向 → 放行。"""
    be, _ = _env_urls()
    repo = tmp_path
    _write(repo, "docs/ops/live.md",
           f"# 标题\n\n生产端点 {be}（值见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)）。\n")
    assert _run_on(repo / "docs", repo) == 0, "行内已指向生成源仍被判红"


def test_fenced_code_block_passes(tmp_path):
    """URL 出现在 fenced 代码块内（可执行示例）→ 不计、放行。"""
    be, _ = _env_urls()
    repo = tmp_path
    _write(repo, "docs/ops/live.md",
           "# 标题\n\n```bash\ncurl -I " + be + "/health\n```\n\n正文无 URL。\n")
    assert _run_on(repo / "docs", repo) == 0, "fenced 代码块内的可执行示例被误伤"


def test_historical_and_archive_pass(tmp_path):
    """historical 台账（发布与回滚）与 docs/方案/ 归档板块内出现裸 URL → 豁免放行。"""
    be, _ = _env_urls()
    repo = tmp_path
    _write(repo, "docs/ops/发布与回滚.md", f"# 记录\n\n历史入口曾用 {be}。\n")
    assert _run_on(repo / "docs", repo) == 0, "发布与回滚历史记录被误伤"
    _write(repo, "docs/方案/2026-01-01-x.md", f"# 方案\n\n示例域 {be}。\n")
    assert _run_on(repo / "docs", repo) == 0, "方案归档板块被误伤"


def test_todo_ledger_row_must_carry_pointer(tmp_path):
    """待办台账不在文件级豁免内：行内无指向判红、补上 ENV_REFERENCE 指向即放行（活文档口径一致）。"""
    be, _ = _env_urls()
    repo = tmp_path
    _write(repo, "docs/system/待办.md", f"# 取证\n\n实测 curl -I `{be}/uploads` 返回 200。\n")
    assert _run_on(repo / "docs", repo) == 1, "待办台账裸 URL 未判红——文件级豁免又漏回来了"
    _write(repo, "docs/system/待办.md",
           f"# 取证\n\n实测 curl -I `{be}/uploads` 返回 200（端点值单源见 [ENV_REFERENCE.md](/ops/ENV_REFERENCE)）。\n")
    assert _run_on(repo / "docs", repo) == 0, "待办台账已行内指向生成源仍被判红"


def test_stale_variant_fails(tmp_path, monkeypatch):
    """pattern 命中但 ≠ canon 当前值（陈旧/变体），活文档判「可疑陈旧引用」红——防值轮换后旧副本隐身。

    复现：把 backend 真值临时改成与 pattern 命中串不等值的另一 URL，则文档里出现的 pattern 命中串
    既等于旧形状又 ≠ 新真值 → 落入陈旧分支。
    """
    be, _ = _env_urls()
    stale_truth = {
        "appId": {"wx" + "0" * 16},
        "ai": set(),
        "backend.productionBaseUrl": {be + "/rotated"},  # 与 pattern 命中串不等值
        "admin.productionBaseUrl": set(),
    }
    monkeypatch.setattr(drift, "load_truth", lambda: stale_truth)
    repo = tmp_path
    _write(repo, "docs/ops/live.md", f"# t\n\n后端入口 {be}。\n")
    assert _run_on(repo / "docs", repo) == 1, "命中 pattern 但 ≠ canon 真值的陈旧串未被判红"
