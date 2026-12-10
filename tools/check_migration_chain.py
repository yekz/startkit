# -*- coding: utf-8 -*-
"""迁移链「完成度对账」闸（戊，老板 2026-10-07 裁「解决」）。

钉的缺陷本体＝**migration runner 非 fail-closed**（取证原文：
`❯ error database/migrations/120_create_xprj_shops_table` 的下一行即
`❯ migrating database/migrations/121_create_xprj_staff_table`，报错后一路跑到链尾才在末尾统一抛错）。
后果＝「这趟跑过 `migration:run`」不能证明整条链落完：中途炸掉的支会被跳过、而它后面的支照跑，
库落成「链的中间态」。这在两个场景里都是硬风险＝
  ① 从零建库（fresh）＝验收口径只有「表建出来了」，半链库照样看起来像成品；
  ② 发布链（`scripts/deploy-ecs.sh` 每发布必跑 `migration:run --force`）＝半链落进生产，
     下一趟发布把缺的那支当新枚重放，而它后面的列／索引可能早已存在。

在册两条候选（甲＝改 runner 首错即停／乙＝守卫侧硬对账）里，甲动的是框架侧执行体
（Lucid `MigrationRunner`，不在本仓可控面；且「首错即停」在生产里＝中断发布，风险高于收益），
故本闸走**乙＋甲的可观测面**＝不改 runner，把 runner 跳过的东西显式列出来，并钉成硬判据：

    链内迁移支数 ≡ 台账中「确属链内文件」的行数，且未应用清单必须逐枚点名。

规则（同一实现供 pytest 与命令行使用，禁另写一份口径）：
  C1 「支数 ≡ 行数」是**计数维**对账，不是集合维：`adonis_schema` 里同一支被登记两次（`id` 自增、
     `name` 同值）会让集合相等而计数不等＝静默吞掉「重放」这一事实。故 `reconcile()` 同时返回
     `duplicated_rows`，非空即红。
  C2 未应用清单＝链内文件 − 台账剥前缀后的基名。空表**不算绿**（见 C5），非空必逐枚点名，
     报错文案直接给出「哪几支没落」＝甲候选里「退出信息带未应用清单」那半句的落地。
  C3 孤儿清单＝台账行 − 链内文件。在册例外只有两类，且都必须点名＋带落点：
     ① `check_migration_history.SANCTIONED_RENUMBERS` 的旧名（改号后旧台账行按 B2 先例留为孤儿不删）；
     ② B3 归档出链的 `001–099` 旧方言件（`LEGACY_ORPHAN_PREFIX_RANGE`）。
     不在册的孤儿＝「改名／删除没走台账」，判红（与 B2/B3 同判据的另一观测面，不替代它们）。
  C4 名称归一化只按「基名」（无目录、无 `.ts` 后缀）比对：`database/migrations/xxx.ts` 全路径形、
     裸 `xxx.ts` 形、真库 `adonis_schema.name` 的裸基名形（dev 与生产实测均无 `.ts`）三形同判
     （现查＝dev／prod 台账存带前缀无后缀形，`tests/migration_content_ledger.txt` 存基名形，
     合成用例喂 `.ts` 形——三形若各写一份归一化，早晚在这里分叉；2026-10-16 WB33 实证
     「只剥前缀不剥 `.ts`」对真库恒报已应用 0 支，故双侧统一剥到基名）。
  C5 退化防空壳＝链目录为空或台账行数为 0 时判「输入退化」而非「全绿」（rc=3）。
     本闸挂在 CI/门禁上时**只喂合成样本**（见 `tests/test_migration_chain_guard.py`），
     与 `check_migration_history.py` 同一条纪律＝门禁不绑活库；连库读数只作为人工验收面的
     显式 opt-in（`--from-dsn`），且只执行 READ_ONLY_SQL 里那一条 SELECT。

零写面自证（禁把对账器变成写库器）：模块内所有 SQL 常量必须只含 SELECT／SHOW，
由 `tests/test_migration_chain_guard.py::test_the_tool_never_writes` 逐条扫死。

用法：
    # 人工验收（只读，显式点名才连库）
    python3 tools/check_migration_chain.py --from-dsn "$READ_DSN"
    # 离线对账（把台账名导出成 TSV 喂进来，零库零网络）
    mysql -N -B -e "select name from adonis_schema" <db> | python3 tools/check_migration_chain.py --rows-tsv -
    # 建库验收（fresh 跑完整链后必须恰为 0 未应用）
    python3 tools/check_migration_chain.py --rows-tsv applied.tsv --expect-full
退出码：0 绿／1 有未应用（--expect-full 下也算红）／2 有未在册孤儿或有重复登记行／3 输入退化／4 用法错
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
MIG_DIR = ROOT / "server" / "database" / "migrations"
SCHEMA_TABLE = "adonis_schema"

# 唯一被允许执行的取数语句（C3 的读侧；禁在此扩写成任何写语句，守卫逐条扫）
READ_ONLY_SQL = [
    f"SELECT `name` FROM `{SCHEMA_TABLE}`",
]

# 台账名的路径形前缀：Lucid 按「相对 server 的路径」登记，历史形有裸基名／带目录两种
NAME_PREFIX_RE = re.compile(r"^(?:\./)?(?:server/)?database/migrations/")
MIG_FILE_RE = re.compile(r"^\d+_.*\.ts$")

# B3：归档出链的旧方言件（`001–099`）留为孤儿行不删，是设计意图（见 check_migration_history B3 ④）
LEGACY_ORPHAN_PREFIX_RANGE = (1, 99)


def _load_sanctioned_old_names() -> set:
    """改号台账里的旧名（基名形）＝C3 唯一的一类在册孤儿。

    延迟 import：`check_migration_history` 在同目录，且守卫档会连 pytest 一起跑，禁在导入期炸整块。
    """
    sys.path.insert(0, str(ROOT / "tools"))
    try:
        import check_migration_history as hist  # noqa: WPS433（局部导入＝同目录兄弟模块）
    except Exception:  # pragma: no cover - 缺兄弟模块属环境退化，交由调用侧按「无在册例外」判
        return set()
    return {Path(old).name for old in hist.SANCTIONED_RENUMBERS}


def chain_files(mig_dir: Path = MIG_DIR) -> list:
    """链内迁移支（基名，升序）。只认 `\\d+_*.ts`：目录里的 `README.md` 与 `.js` 编译件不参与对账。"""
    return sorted(p.name for p in mig_dir.glob("*.ts") if MIG_FILE_RE.match(p.name))


def normalize_rows(rows) -> list:
    """台账行 → 基名（剥 `database/migrations/` 前缀＋剥 `.ts` 后缀；空行丢弃）。C4 的唯一归一化入口。"""
    out = []
    for raw in rows:
        name = (raw or "").strip().strip('"').strip("'")
        if not name:
            continue
        base = NAME_PREFIX_RE.sub("", name.split("?")[0]).split("/")[-1]
        out.append(base[:-3] if base.endswith(".ts") else base)
    return out


def _base_name(name: str) -> str:
    """链侧／豁免名册侧的基名归一（与 normalize_rows 同口径：剥路径＋剥 `.ts` 后缀）。"""
    base = str(name).split("/")[-1]
    return base[:-3] if base.endswith(".ts") else base


def _leading_number(name: str):
    m = re.match(r"^(\d+)_", name)
    return int(m.group(1)) if m else None


def reconcile(files, rows, sanctioned_old=None, legacy_range=LEGACY_ORPHAN_PREFIX_RANGE):
    """纯函数：链内支名 + 台账基名 → 对账结果。判定全在这里，CLI 与守卫共用（禁另写一份）。

    返回 dict：
      chain_total / rows_total（计数维）／applied（链内 ∩ 台账）／unapplied（链内 − 台账，升序）
      ／orphans（台账 − 链内 − 在册孤儿，升序）／duplicated_rows（同基名 ≥2 行）
      ／degenerate（链目录空或台账空＝输入退化）
    """
    if sanctioned_old is not None:
        sanctioned = {_base_name(s) for s in sanctioned_old}
    else:
        sanctioned = {_base_name(s) for s in _load_sanctioned_old_names()}
    chain = sorted(_base_name(f) for f in files)
    base_rows = normalize_rows(rows)
    row_set = set(base_rows)
    chain_set = set(chain)

    dup = sorted({n for n in base_rows if base_rows.count(n) > 1})
    unapplied = [f for f in chain if f not in row_set]
    orphan_rows = sorted(row_set - chain_set)
    orphans = []
    exempted_orphans = []
    for name in orphan_rows:
        num = _leading_number(name)
        if name in sanctioned:
            exempted_orphans.append(name)          # C3① 改号旧名
        elif num is not None and legacy_range[0] <= num <= legacy_range[1]:
            exempted_orphans.append(name)          # C3② B3 归档出链的旧方言件
        else:
            orphans.append(name)

    return {
        "chain_total": len(chain),
        "rows_total": len(base_rows),
        "applied": len(chain_set & row_set),
        "unapplied": unapplied,
        "orphans": orphans,
        "exempted_orphans": exempted_orphans,
        "duplicated_rows": dup,
        "degenerate": (not chain) or (not base_rows),
    }


def evaluate(res, expect_full=False) -> list:
    """把对账结果换成违规清单（同一判据的第三个观测面：命令行与 pytest 都走它）。"""
    if res["degenerate"]:
        return ["输入退化：链内 %d 支／台账 %d 行——空读数会让本闸恒绿（C5）"
                % (res["chain_total"], res["rows_total"])]
    violations = []
    if res["duplicated_rows"]:
        violations.append(
            "同一支被重复登记 %d 枚＝「支数 ≡ 行数」失守（重放痕迹，C1）：%s"
            % (len(res["duplicated_rows"]), "、".join(res["duplicated_rows"])))
    if res["orphans"]:
        violations.append(
            "台账有行、链内无件且未在册（＝改名/删除没走 B2/B3 台账，C3）：%s"
            % "、".join(res["orphans"]))
    if res["unapplied"]:
        msg = ("链内有件、台账无行＝未应用 %d 支：%s"
               % (len(res["unapplied"]), "、".join(res["unapplied"])))
        msg += ("（runner 非 fail-closed＝中途报错仍继续跑后面的支，故这清单只能靠对账得出，"
                "不能靠「跑过 migration:run」这句话推；修法见本档 docstring）")
        if expect_full:
            msg += "【--expect-full：验收口径要求整链落完，本清单必须为空】"
        violations.append(msg)
    return violations


def read_rows_tsv(path: str) -> list:
    if path == "-":
        return [ln for ln in sys.stdin.read().splitlines()]
    return [ln for ln in Path(path).read_text(encoding="utf-8").splitlines()]


def rows_from_dsn(dsn: str) -> list:
    """显式 opt-in 的只读取数（门禁绝不调用；只执行 READ_ONLY_SQL 里那一条 SELECT）。

    DSN 形如 `mysql://user:pass@host:3306/db`；缺库名则取 `DB_DATABASE`。零写面＝本函数体里
    不出现除 SELECT 之外的语句（守卫按 READ_ONLY_SQL 常量扫，见 test_the_tool_never_writes）。
    """
    m = re.match(r"mysql://(?P<u>[^:]+):(?P<p>[^@]*)@(?P<h>[^:/]+)(?::(?P<port>\d+))?/(?P<db>.*)$", dsn)
    if not m:
        raise ValueError("DSN 形如 mysql://user:pass@host:3306/db")
    import pymysql  # 延迟导入：离线对账路径不该要求驱动，DSN 校验失败也不该先碰驱动

    conn = pymysql.connect(
        host=m.group("h"), port=int(m.group("port") or 3306),
        user=m.group("u"), password=m.group("p"),
        database=m.group("db") or os.environ.get("DB_DATABASE") or None,
        read_timeout=15,)
    try:
        with conn.cursor() as cur:
            cur.execute(READ_ONLY_SQL[0])
            return [r[0] for r in cur.fetchall()]
    finally:
        conn.close()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="迁移链完成度对账（戊＝runner 非 fail-closed 的硬对账面）")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--rows-tsv", help="台账 `name` 列导出的 TSV（`-`＝stdin，零库）")
    src.add_argument("--from-dsn", help="显式只读连库取 adonis_schema.name（人工验收用，禁进门禁）")
    src.add_argument("--emit-sql", action="store_true", help="只打印那条 SELECT 并退出（零连接）")
    ap.add_argument("--expect-full", action="store_true",
                    help="验收口径＝整链必须落完（未应用清单非空即红）")
    ap.add_argument("--json", help="把对账结果写进该路径（父目录须已存在）")
    args = ap.parse_args(argv)

    if args.emit_sql:
        for sql in READ_ONLY_SQL:
            print(sql)
        return 0

    files = chain_files()
    try:
        rows = rows_from_dsn(args.from_dsn) if args.from_dsn else read_rows_tsv(args.rows_tsv)
    except Exception as exc:
        print("取数失败（本闸只读台账，不会写库）：%s" % exc)
        return 4

    res = reconcile(files, rows)
    violations = evaluate(res, expect_full=args.expect_full)

    if args.json:
        import json
        Path(args.json).write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")

    print("链内 %d 支／台账 %d 行／已应用 %d 支／在册孤儿 %d 枚"
          % (res["chain_total"], res["rows_total"], res["applied"], len(res["exempted_orphans"])))
    if not violations:
        print("✅ 链内支数 ≡ 台账中属链内的行数（未应用 0／未在册孤儿 0／重复登记 0）")
        return 0
    for v in violations:
        print("❌", v)
    # 退出码分档：退化（读数不可信）> 结构失守（重复登记／未在册孤儿）> 完成度（未应用清单非空）
    if res["degenerate"]:
        return 3
    if res["duplicated_rows"] or res["orphans"]:
        return 2
    return 1


if __name__ == "__main__":
    sys.exit(main())
