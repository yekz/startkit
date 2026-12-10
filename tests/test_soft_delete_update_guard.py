# -*- coding: utf-8 -*-
"""U-W-06 软删 update 谓词机器闸（待办 L95，2026-09-30 立项）。

背景（机理已在 `server/app/models/AppBaseModel.ts` 头注写死，这里只复述结论）：
Lucid 22.4.2 **没有**全局 scope，软删过滤是挂在 `before:find / before:fetch / before:paginate`
三个**读取**终端上的钩子。写侧的 `Model.query().update()` 是 query builder 的 bulk 通道，
**不经实例、不触发 before:save/before:update**（实例 `save()` 才触发），所以：

    软删模型上的 bulk update = 一条「能改到 deleted_at 非空行」的裸 SQL。

这不是理论风险——历史事故形态是对软删行改写 `team_id`，同一份数据在错店复现。
读取侧有 scope 兜着、写侧全靠调用点自觉补 `whereNull('deleted_at')`，此前**零机器闸**。

判什么：`server/app/**` 里「软删模型（`static softDeletes = true`，本守卫现扫模型层得出，
不硬编码名单）经 `.query()` 起的链式 `.update()` / `.patch()`」，链上必须出现软删谓词
（`deleted_at` 条件 / `withTrashed()` 显式放行）。

存量口径 = **硬零禁项**：`_BASELINE` 现为空表，任何文件出现一条无软删谓词的 bulk update 即红
（新文件违规、既有文件再涨一条都走同一条红路）。历史上这里是「计数棘轮只进不退」，存量
35 处／8 文件已于 2026-09-30 全部消化完毕（补谓词或带理由豁免），故基线清空、闸收紧。

行内豁免语法与守卫族统一（`test-db-allow` / `catch-allow` / `fixture-allow`）：
`// soft-delete-allow: <理由>`，无理由的裸标记不算豁免；每条豁免只放行它所在的那一行，
且必须写明「为什么这个写点本就该改到软删行」。
"""
import os
import re

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_DIR = os.path.join(ROOT, "server", "app")
MODELS_DIR = os.path.join(APP_DIR, "models")

# 存量基线（key = 相对仓库根路径，value = 该文件无软删谓词的 bulk update 站点数）。
# 现值 = 空表＝硬零禁项：任何一条无谓词的软删 bulk update 都直接红（含既有文件新增一条）。
# 清空前提＝原 8 文件 35 处已逐点判完（补 `.whereNull('deleted_at')`，或确属有意改到软删行
# 的写点带理由豁免）；今后要放行新点须走评审，禁止把文件重新登记回这张表。
_BASELINE: dict = {}

_ALLOW_RE = re.compile(r"//\s*soft-delete-allow\b\s*:?\s*(.*)$")


def _is_allowed(raw_line: str) -> bool:
    m = _ALLOW_RE.search(raw_line)
    if not m:
        return False
    return bool(m.group(1).strip().lstrip(":").strip())


def _strip_comments(src: str) -> str:
    """剥注释保行号（历史注释里写旧调用形状是常态，不能当违规）。"""
    src = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), src, flags=re.S)
    return "\n".join(re.sub(r"//.*$", "", line) for line in src.splitlines())


def _soft_delete_models() -> set:
    """现扫模型层：`static [override] softDeletes = true` 的类名（禁硬编码名单——模型会增删）。"""
    names: set = set()
    for dp, _dirs, fns in os.walk(MODELS_DIR):
        for fn in fns:
            if not fn.endswith(".ts"):
                continue
            raw = open(os.path.join(dp, fn), encoding="utf-8").read()
            src = _strip_comments(raw)
            if not re.search(r"static\s+(?:override\s+)?softDeletes\s*=\s*true", src):
                continue
            for m in re.finditer(r"(?:export default\s+)?class\s+(\w+)", src):
                names.add(m.group(1))
    return names


# 谓词：软删列出现在链上（whereNull('deleted_at') / where('deleted_at', null) / withTrashed 显式放行）
_PREDICATE_RE = re.compile(r"withTrashed|deleted_at", re.I)
_QUERY_RE = re.compile(r"([A-Za-z_$][\w$]*)\s*\.\s*query\s*\(\s*$")
_UPDATE_RE = re.compile(r"\.\s*(?:update|patch)\s*\(")

# 回看窗口：链式调用最长实测 ~10 行。超过即认为 `.query(` 与 `.update(` 不属同一条链。
_LOOKBACK = 700
# 同一条链的边界：**只认分号**（`{}` 不能当边界——`query({ client: trx })` 与 update 载荷都是对象字面量）。
# 已知判据面边界：先 `const q = Model.query()...` 存 builder、后 `q.update()` 的写法不在本闸面
# （`.update(` 的接收者是变量名，静态上认不出是哪个模型）；新增这类通道须走 review，后续再补。
_BREAK_RE = re.compile(r"[;]")
# `withTrashed(Model.query())` 的包装名出现在 `.query(` **之前**，谓词判定须回看前缀
_WRAPPER_LOOKBACK = 80


def _violations_for(text: str, models: set):
    """返回 [(行号, 模型名, 链片段)]——软删模型经 .query() 起链、无软删谓词的 bulk 写点。"""
    out = []
    raw_lines = text.splitlines()
    clean = _strip_comments(text)
    for m in _UPDATE_RE.finditer(clean):
        start = max(0, m.start() - _LOOKBACK)
        back = clean[start:m.start()]
        qi = back.rfind(".query(")
        # `.query (` / `.query\n(` 之类写法：rfind 落不到时按空白容忍再找一次
        if qi < 0:
            alt = list(re.finditer(r"\.\s*query\s*\(", back))
            if not alt:
                continue
            qi = alt[-1].start()
        chain = back[qi:]
        if _BREAK_RE.search(chain):
            continue
        recv = _QUERY_RE.search(back[: qi + len(".query(")])
        if not recv:
            continue
        model = recv.group(1)
        if model not in models or model == "AppBaseModel":
            continue
        # 谓词：链上的 deleted_at 条件，或 `.query()` 外层被 withTrashed() 显式放行
        if _PREDICATE_RE.search(chain) or "withTrashed" in back[max(0, qi - _WRAPPER_LOOKBACK): qi]:
            continue
        lineno = clean.count("\n", 0, m.start()) + 1
        raw = raw_lines[lineno - 1] if lineno - 1 < len(raw_lines) else ""
        if _is_allowed(raw):
            continue
        out.append((lineno, model, " ".join(chain.split())[-90:]))
    return out


def _scan_all():
    """返回 {relpath: [违规条目]}。"""
    models = _soft_delete_models()
    result = {}
    for dp, _dirs, fns in os.walk(APP_DIR):
        for fn in sorted(fns):
            if not fn.endswith(".ts"):
                continue
            fp = os.path.join(dp, fn)
            rel = os.path.relpath(fp, ROOT).replace(os.sep, "/")
            hits = _violations_for(open(fp, encoding="utf-8").read(), models)
            if hits:
                result[rel] = hits
    return result


def test_soft_delete_model_list_is_non_empty():
    """模型层现扫必须拿到软删模型（扫空 = 判据失效，整闸变空壳）。"""
    models = _soft_delete_models()
    # 现查贴真值下压，不是放宽判据；后续每删一个带软删模型的产品域仍按同款口径重钉）。
    # DefectStatusLogs 非软删故不计数。现查贴真值下压，判据本体一字未动）。
    assert len(models) >= 4, "软删模型现扫仅 %d 个，判据面可疑（模型基类写法变了？先修守卫）" % len(models)
    assert "Teams" in models and "TaskInstances" in models, "Teams/TaskInstances 应在软删集内，实际：%s" % sorted(models)


def test_bulk_update_on_soft_delete_model_needs_predicate():
    """U-W-06：软删模型的 bulk update 链必须带软删谓词（硬零禁项，基线清空即判据）。"""
    assert not _BASELINE, "基线表须保持为空——把文件重新登记进去＝把已收紧的闸放宽"
    found = _scan_all()
    problems = [
        "【违规】%s：%d 条无软删谓词的 bulk update：\n%s"
        % (rel, len(hits), "\n".join("    :%d %s …%s" % h for h in hits))
        for rel, hits in sorted(found.items())
    ]

    assert not problems, (
        "U-W-06 软删 bulk update 谓词闸未过：\n%s\n"
        "修复：链上补 `.whereNull('deleted_at')`（或经 `Model.withTrashed(Model.query())` 显式放行并写理由）；"
        "确属有意改到软删行 → 该行加 `// soft-delete-allow: <理由>`。"
        % "\n".join(problems)
    )


# ======================================================================
# 守卫的守卫（防空壳 / 防误伤）
# ======================================================================

def test_guard_catches_bare_bulk_update():
    """喂一条无谓词的软删 bulk update 必须被抓到（否则本闸是空壳）。"""
    src = (
        "await Items.query({ client: trx })\n"
        "  .where('team_id', teamId)\n"
        "  .update({ team_id: other })\n"
    )
    hits = _violations_for(src, {"Items"})
    assert len(hits) == 1, "无谓词裸 update 未被识别（命中 %s）" % hits


def test_guard_allows_predicated_and_marked():
    """带谓词 / 显式 withTrashed / 带理由豁免的三种写法不得误报。"""
    models = {"Items"}
    ok_cases = (
        "await Items.query().where('id', id).whereNull('deleted_at').update({ qty: 1 })",
        "await Items.withTrashed(Items.query()).where('id', id).update({ deleted_at: null })",
        "// soft-delete-allow: 撤销软删专用通道\nawait Items.query().where('id', id).update({ a: 1 }) "
        "// soft-delete-allow: 本行即回写软删位",
    )
    for src in ok_cases:
        assert not _violations_for(src, models), "合法写法被误报：%s" % src


def test_guard_ignores_non_softdelete_and_instance_paths():
    """非软删模型、实例 save() 路径不得计入（闸只针对 builder bulk 通道）。"""
    assert not _violations_for("await Leaves.query().where('id', id).update({ status: 'x' })", {"Items"})
    assert not _violations_for("item.team_id = 3; await item.save()", {"Items"})


def test_guard_does_not_chain_across_statements():
    """两条独立语句不得被拼成一条链误判（`.query()` 属于上一句、`.update()` 属于下一句）。"""
    src = (
        "const rows = await Items.query().where('team_id', s).exec();\n"
        "await Boxes.query().where('id', b).update({ n: 1 });\n"
    )
    hits = _violations_for(src, {"Items", "Boxes"})
    assert len(hits) == 1 and hits[0][1] == "Boxes", "跨语句误拼或漏报：%s" % hits


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
