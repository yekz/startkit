# -*- coding: utf-8 -*-
"""幻影列对账闸门（`tools/check_phantom_columns.py`）的回归面。

为什么挂这里（判据单源在工具头注，此不复述）：`as any).<列名>` 天然遮蔽类型检查、tsc 恒绿，
读一个库里不存在的列不报错只恒 undefined——对账若不成为常设闸，同类缺陷下次仍无人拦。
本文件只钉三件事：
  ① 真仓库现跑：白名单外命中数必须为 0（闸的「当前为绿」自证）；
  ② 变异自证：合成源码注入一个 canon 不存在的列形状标识符 ⇒ 工具必须判红（exit 1 且点名该
     标识符），撤掉注入 ⇒ 复绿（exit 0）。夹具全在 tmp_path（`--basetemp=scripts/tmp/...`），
     不落真实文件、不碰数据库；
  ③ 判据边界：camel→snake 归一、canon 点号字段的拍平形态（`settings.inventory_public` 是
     在册列的物理形态，禁误报）、方法调用位（`whereRaw(`）不报、白名单每条必须带书面理由。
"""
import importlib.util
import os
import subprocess
import sys
import textwrap

from _arch_util import ROOT

_TOOL = os.path.join(ROOT, "tools", "check_phantom_columns.py")


def _load():
    spec = importlib.util.spec_from_file_location("check_phantom_columns", _TOOL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


assert os.path.exists(_TOOL), "幻影列对账工具缺失：" + _TOOL
_mod = _load()


# ---------- ① 真仓库：白名单外命中为 0 ----------

def test_real_repo_zero_phantoms():
    res = _mod.analyze(_mod.Path(ROOT))
    assert res["total"] > 0, "扫描集为空 = 扫描式失效，闸门失去判别力（禁静默放行）"
    assert res["buckets"].get("幻影", 0) == 0, (
        "检出白名单外命中（像列名、canon 里一个都没有），逐条见下：\n"
        + "\n".join(f"{f}:{ln}  [as any).{ident}]" for f, ln, ident in res["phantoms"])
    )
    # 分类账必须自洽：各桶之和 == 全仓命中数（桶漏一条就是静默吞命中）
    assert sum(res["buckets"].values()) == res["total"]


def test_real_repo_canon_columns_loaded():
    cols = _mod.load_canon_columns(_mod.Path(ROOT))
    # （断「加载成功」只需量级下限，禁钉死具体数）。
    assert len(cols) >= 180, f"canon 列名加载异常：仅 {len(cols)} 个"
    assert "team_id" in cols and "id" in cols


# ---------- ② 变异自证：注入幻影列判红、撤掉复绿 ----------

_CANON_FIXTURE = textwrap.dedent("""\
    items:
      fields:
      - name: id
        type: integer
      - name: team_id
        type: integer
      - name: settings.inventory_public
        type: boolean
    teams:
      fields:
      - name: name
        type: string
    """)

_SRC_CLEAN = textwrap.dedent("""\
    const sid = (row as any).team_id            // canon 在册列 ⇒ 不报
    const pub = (src as any).settings_inventory_public  // 点号字段拍平形态 ⇒ 不报
    const rows = await (q as any).whereRaw('1=1') // 调用位＝方法，非列读取 ⇒ 不报
    const s = (x as any).toString                 // JS 内建 ⇒ 不报
    const c = (r as any).cnt                      // 白名单③ 派生计数 ⇒ 不报
    """)

_SRC_INJECTED = _SRC_CLEAN + "const bad = (row as any).totally_absent_column\n"


def _fixture_root(tmp_path):
    (tmp_path / "canon.d").mkdir()
    (tmp_path / "server" / "app" / "services").mkdir(parents=True)
    (tmp_path / "canon.d" / "data.collections.yaml").write_text(_CANON_FIXTURE, encoding="utf-8")
    src = tmp_path / "server" / "app" / "services" / "demo.ts"
    return tmp_path, src


def _run_cli(root):
    return subprocess.run(
        [sys.executable, _TOOL, "--root", str(root)],
        capture_output=True, text=True,
    )


def test_mutation_injected_phantom_is_red(tmp_path):
    root, src = _fixture_root(tmp_path)
    src.write_text(_SRC_INJECTED, encoding="utf-8")
    proc = _run_cli(root)
    assert proc.returncode == 1, f"注入幻影列后工具必须判红，实际输出：\n{proc.stdout}{proc.stderr}"
    assert "totally_absent_column" in proc.stdout, "判红输出必须点名注入的标识符"
    # analyze 层同样可见：桶计数与幻影清单逐条对上
    res = _mod.analyze(_mod.Path(str(root)))
    assert [h[2] for h in res["phantoms"]] == ["totally_absent_column"]
    assert res["buckets"].get("幻影") == 1


def test_mutation_removed_phantom_is_green(tmp_path):
    root, src = _fixture_root(tmp_path)
    src.write_text(_SRC_CLEAN, encoding="utf-8")
    proc = _run_cli(root)
    assert proc.returncode == 0, f"干净夹具应绿，实际输出：\n{proc.stdout}{proc.stderr}"
    assert "白名单外命中数：0" in proc.stdout


def test_camel_shape_phantom_also_red(tmp_path):
    """camel 形态的幻影（归一后 canon 仍无）同判——变异注入不许只拦 snake 一种形状。"""
    root, src = _fixture_root(tmp_path)
    src.write_text(_SRC_CLEAN + "const o = (row as any).ghostRelationX\n", encoding="utf-8")
    res = _mod.analyze(_mod.Path(str(root)))
    assert [h[2] for h in res["phantoms"]] == ["ghostRelationX"]


# ---------- ③ 判据边界 ----------

def test_camel_to_snake_normalization():
    c2s = _mod.camel_to_snake
    assert c2s("itemMaster") == "item_master"
    assert c2s("boxItems") == "box_items"
    assert c2s("useTransaction") == "use_transaction"
    assert c2s("whereNotNull") == "where_not_null"
    assert c2s("item_count") == "item_count"
    assert c2s("cnt") == "cnt"
    assert c2s("_autoKey") == "_auto_key"


def test_dotted_canon_field_flattened(tmp_path):
    """canon 点号字段（`settings.x`）拍平后的物理列名（`settings_x`）算在册。

    〔2026-11-04 平台化删团队组＋排班组〕现仓 canon 已无点号字段（`teams.settings.*` 两枚
    随库存域／团队组摘除）⇒ 判据改走夹具现证（夹具 canon 仍声明 `settings.inventory_public`），
    判据本体（点号与拍平两种形态都算在册）一字未动。
    """
    root, _src = _fixture_root(tmp_path)
    cols = _mod.load_canon_columns(_mod.Path(str(root)))
    assert "settings.inventory_public" in cols
    assert "settings_inventory_public" in cols


def test_call_site_not_reported(tmp_path):
    """标识符后紧跟 `(` 是方法调用，不属「列读取」——即便归一后 canon 没有（如 where_raw）。"""
    root, src = _fixture_root(tmp_path)
    src.write_text("const q = (query as any).whereRaw('x');\n", encoding="utf-8")
    res = _mod.analyze(_mod.Path(str(root)))
    assert res["phantoms"] == []
    assert res["buckets"].get("方法调用/内建") == 1


def test_whitelist_entries_carry_written_reason():
    """白名单每条必须落四类之一且带书面理由——防「为降噪塞表」。"""
    assert set(_mod.CATEGORY_NAMES) == {"①", "②", "③", "④"}
    for ident, (cat, reason) in _mod.WHITELIST.items():
        assert cat in _mod.CATEGORY_NAMES, f"{ident}: 类别 {cat} 不在四类之内"
        assert len(reason) >= 8, f"{ident}: 理由过短，须书面说明它实际是什么"
        assert reason != ident, f"{ident}: 理由不得同义反复"


def test_precommit_wiring_present():
    """快闸接线在册：pre-commit 仅在 staged 含 server/app/** 时调用本工具（受控层最小改动）。"""
    hook = os.path.join(ROOT, "scripts", "git-hooks", "pre-commit")
    with open(hook, encoding="utf-8") as f:
        text = f.read()
    assert "tools/check_phantom_columns.py" in text, "幻影列快闸未接入 pre-commit"
    seg = text.split("run_fast_gates() {", 1)[1]
    assert "_HAS_SERVER_APP" in seg, "快闸须复用既有的 staged server/app 判定，禁全量连坐"
