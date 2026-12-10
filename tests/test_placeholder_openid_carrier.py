# -*- coding: utf-8 -*-
"""占位用户 openid 承载守卫（老板裁定 2026-09-30 甲案：不改列 + 守卫）。

背景（docs/system/待办.md 2026-09-12 行 / docs/方案/2026-09-12-占位用户判定口径与小程序邀请绑定.md）：
`users.openid` 为 NOT NULL + UNIQUE(uk_users_openid)，实测 5 行清成 `''` 报 1062 整句回滚、
NULL 直接 1048——「空值即占位」结构性不可用，占位只能以假值族承载（判据单一事实源 =
`server/app/services/openid.ts`）。本闸钉住三件事：
  G1 假值族前缀不漂移：代码/种子写占位只许用已登记前缀（o_fake_ / o_fk_），
     且单一事实源头注必须同时记载全部登记族、种子 users 行的假值族恒为 o_fake_；
  G2 禁把空串/NULL 字面量写进 users.openid（含「重新引入干净占位迁移」：
     迁移里 openid 列出现 .nullable( 或 defaultTo('') 即红）；
  G3 形态启发式单源：openid 形态正则（`{27}`）全仓库代码只许存在于
     server/app/services/openid.ts，且消费方必须 import 而非复刻。
纯静态扫描，不连库。
"""
from __future__ import annotations

import os
import re
import shutil
import uuid
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

OPENID_TS = REPO_ROOT / "server" / "app" / "services" / "openid.ts"
SEEDER_TS = REPO_ROOT / "server" / "database" / "seeders" / "01_BaselineSeeder.ts"

# 已登记假值族前缀（新增族 = 同时改 openid.ts 头注 + 这里，守卫强制两处一致）
REGISTERED_FAKE_PREFIXES = ("o_fake_", "o_fk_")
# 种子/canon 数据侧唯一占位族（邀请/播种用户）
SEED_FAKE_PREFIX = "o_fake_"

# 假值族字面量头：`o_<小写词>_`（真实 openid 为 o+base64url 无下划线分段，不会误中）
FAKE_HEAD_RE = re.compile(r"\bo_([a-z]+)_")

# 空串/NULL 字面量赋给 openid（含 `openid: null` / `openid = ''` / 反引号空串）
EMPTY_OPENID_RE = re.compile(r"""openid['"]?\s*[:=]\s*(?:''|\"\"|``|null(?![\w]))""")

# 形态正则指纹：出现 `{27}` 且行内含 `^o[` 特征即视为复刻判据
SHAPE_RE = re.compile(r"\{27\}")

# users 表写路径锚（G2 只拦「写进 users 行」的空串/NULL：同行含锚，或对象字面量
# 起手行的最近 8 行内含锚；Actor/auth_user 等内存对象构造 openid:'' 不写库，不在本闸范围）
USERS_WRITE_ANCHOR_RE = re.compile(
    r"Users\s*\.\s*(?:create|insert|update|query|make|merge|save|bulk)\b"
    r"|INSERT\s+INTO\s+`?users`?\b|UPDATE\s+`?users`?\b"
)

# 豁免（(相对路径, strip 后整行) → 理由）。豁免必须精确到行，防整文件沦陷区。
EXEMPT: dict[tuple[str, str], str] = {
    #   ⇒ 它那条「已知违规」豁免同批摘除（留即僵尸条目）。
    (
        "server/tests/wx_subscription_truth.spec.ts",
        "await Users.query().where('id', userRowId).update({ openid: null })",
    ): "已知违规登记（2026-09-30 甲案守卫上线时现查）：直写 NULL 进 users.openid，"
       "非严格 sql_mode 下会降级成空串占位——待裁定改脏数据构造法（应换 o_fake_* 族）。"
       "2026-11-07 身份域归一：该用例的行内变量由 userId 拆成 userRowId（users.id）／"
       "userId（members.id），语义未变、仍是「造无 openid 脏数据」，故豁免按新行文本重钉。"
       "该行再改动此豁免即僵尸、守卫会点名删除",
}

# G2 扫描目录（生产写路径 + 种子 + 会真写库的 japa 测试）
G2_DIRS = ("server/app", "server/database", "server/tests")

# gitignored 脚手架根由 _PRUNE_DIR_NAMES 的 tmp 剪掉，见该处）
G3_DIRS = (
    "server/app",
    "server/database",
    "server/tests",
    "admin-web/src",
    "miniprogram",
    "packages",
    "tests/miniprogram",
    "scripts",
    "tools",
)

_CODE_SUFFIXES = {".ts", ".js", ".vue"}
# `tmp` 一枚＝gitignored 脚手架根（scripts/tmp/、tools/tmp/、server/scripts/tmp/、server/tmp/）。
# 非可选项：`scripts/tmp/<name>` 正是本仓「基线对照用干净 HEAD 临时 worktree」的教落点（AGENTS.md
# 环境事实块），里面是**整份代码克隆**——不剪则任何会话留下的取证 worktree 都会把 tracked 文件的
# 副本读成「在单源之外复刻判据」，同一闸变成单跑绿、全量红的聚合面假红（实证：
# 一轮 FULL 里 15 枚红清零后新冒出的那枚即此因；同族第三例，前二＝`_drift-*` 残留条与
# 已退役架构视图守卫的 SCRATCH_DIR_* 条，见 CHANGE_CHECKLIST-PITFALLS ）。
# 口径与 `tests/_arch_util.EXCLUDE_DIRS` 的 "tmp" 一致，但**不整体 import 那份**：本守卫的
# G3_DIRS 含 `scripts`／`tests/miniprogram`，照抄会把真扫描面砍没（同族条目①的告诫）。
# 覆盖面零收窄＝现查 tracked 面里零枚文件带 tmp/ 路径段（自证见 test_scratch_probe_tree_…）。
_PRUNE_DIR_NAMES = {"node_modules", ".build", "dist", "__pycache__", "tmp"}


def _is_comment(stripped: str) -> bool:
    return stripped.startswith(("//", "*", "/*", "<!--"))


def _iter_code_files(rel_dirs: tuple[str, ...]):
    """代码面遍历：os.walk 就地剪枝，命中剪枝目录名即在下钻前从 dirnames 摘除。

    旧式 `sorted(base.rglob("*"))` 先把整棵树**物化**（含 node_modules／dist 的全部条目）
    再逐项 stat + 过滤，剪枝后置＝剪掉的只是判定结果，遍历成本一分没省；os.walk 的
    `dirnames[:] =` 是就地剪下钻，被剪的目录根连访问都不访问。
    口径不变的两条自证（第七批甲，2026-10-11 实测见 §十六）：
      ① 产出列表逐元素同序同值——五个调用面（G1／G2／G3／G3 形态／剪枝自证面）全量清单
         与旧实现 diff 为空，排序仍走同一 `sorted(list_of_Path)`（注意 Path 比较＝**逐路径段**
         比，不是 posix 字符串序：`a/query.ts` 排在 `a-gateway.ts` 前，实测 3.13.12）；
      ② 判据本体不动——后缀白名单、`is_file()`、剪枝名集合与 `tmp` 那段长注释所述一致。
    根目录自身也过一遍剪枝名（旧式靠 `relative_to(REPO_ROOT).parts` 连带首段命中，
    换 os.walk 后 base 不进 parts 判定，故在此显式补回，防止日后把 `scripts/dist`
    之类的目录写进 G3_DIRS 时静默放大面）。
    明令**不上内容缓存**：本文件各闸要读原文，缓存等于把「改了没 rebuild」这层风险
    请进守卫里（同批效率审计的裁定，见台账）。
    """
    for rel in rel_dirs:
        base = REPO_ROOT / rel
        if not base.is_dir():
            continue
        if _PRUNE_DIR_NAMES & set(base.relative_to(REPO_ROOT).parts):
            continue
        found: list[Path] = []
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = sorted(d for d in dirnames if d not in _PRUNE_DIR_NAMES)
            for name in filenames:
                path = Path(dirpath) / name
                if path.suffix in _CODE_SUFFIXES and path.is_file():
                    found.append(path)
        yield from sorted(found)


def _openid_shape_hits(text: str) -> list[str]:
    """行级：复刻形态判据（正则 `{27}`）的行；注释行不算。"""
    hits = []
    for line in text.splitlines():
        s = line.strip()
        if _is_comment(s) or not SHAPE_RE.search(s):
            continue
        hits.append(s)
    return hits


def _empty_openid_hits(text: str) -> list[str]:
    """行级：空串/NULL 字面量赋给 openid 的行；注释行不算。"""
    hits = []
    for line in text.splitlines():
        s = line.strip()
        if _is_comment(s) or not EMPTY_OPENID_RE.search(s):
            continue
        hits.append(s)
    return hits


def _unregistered_fake_prefixes(text: str) -> list[str]:
    """行级：出现未登记假值族前缀（o_<词>_ 且前缀不在 REGISTERED）；注释行不算。"""
    bad = []
    for line in text.splitlines():
        s = line.strip()
        if _is_comment(s):
            continue
        for m in FAKE_HEAD_RE.finditer(s):
            prefix = f"o_{m.group(1)}_"
            if prefix not in REGISTERED_FAKE_PREFIXES:
                bad.append(prefix)
    return sorted(set(bad))


# ─────────────────────────── G1 前缀不漂移 ───────────────────────────

def test_registered_prefixes_documented_at_single_source():
    """每个登记假值族必须记载于 openid.ts 头注（文档与守卫同源，防暗族）。"""
    header = OPENID_TS.read_text(encoding="utf-8")
    missing = [p for p in REGISTERED_FAKE_PREFIXES if p not in header]
    assert not missing, f"openid.ts 头注未记载已登记假值族：{missing}"


def test_seed_account_rows_openid_carrier_family():
    """种子三张账号表的 openid 承载：只许「标准形态真值」或 o_fake_ 族假值，禁空串／NULL／异族。

    行式随 BaselineSeeder 改版，守卫不再吃元组列序——按 const 块取全部字符串字面量，
    再按 openid 形态筛（长度 ≥12 且以 o 开头者），逐条判真值／登记假值。
    """
    real_re = re.compile(r"^o[A-Za-z0-9_-]{27}$")
    fake_re = re.compile(r"^o_fake_[A-Za-z0-9_-]+$")
    text = SEEDER_TS.read_text(encoding="utf-8")
    blocks = {}
    for name in ("MEMBERS", "PLATFORM_ADMINS", "END_USERS"):
        head = "const %s" % name
        i = text.index(head)
        j = text.index("\n    ]", i)
        blocks[name] = text[i:j]
    bad = []
    for name, block in blocks.items():
        carriers = [t for t in re.findall(r"'([^']*)'", block)
                    if t == "" or (len(t) >= 12 and t.startswith("o"))]
        assert carriers, "%s 块里没解析到任何 openid 承载（种子结构变了先改守卫）" % name
        for t in carriers:
            if t == "":
                bad.append("%s：空串承载 openid" % name)
            elif real_re.match(t) or fake_re.match(t):
                continue
            else:
                bad.append("%s：非登记族的 openid 形态 %r" % (name, t))
    assert not bad, "种子账号行 openid 承载违规：" + " / ".join(bad)


def test_no_unregistered_fake_prefix_in_code():
    for path in _iter_code_files(("server/app", "server/database")):
        bad = _unregistered_fake_prefixes(path.read_text(encoding="utf-8", errors="replace"))
        assert not bad, (
            f"{path.relative_to(REPO_ROOT).as_posix()} 出现未登记假值族前缀 {bad}："
            "新增占位承载族须老板裁定后同步登记 openid.ts 头注 + 本守卫 REGISTERED_FAKE_PREFIXES"
        )


# ─────────────────────── G2 空串/NULL 禁写 users.openid ───────────────────────

def _users_write_openid_violations(text: str) -> list[tuple[int, str]]:
    """行级：空串/NULL 赋给 openid 且处于 users 表写路径（同行或上溯 8 行含写锚）。"""
    lines = text.splitlines()
    viol: list[tuple[int, str]] = []
    for i, line in enumerate(lines):
        s = line.strip()
        if _is_comment(s) or not _empty_openid_hits(s):
            continue
        ctx = lines[max(0, i - 8) : i + 1]
        if any(USERS_WRITE_ANCHOR_RE.search(c) for c in ctx):
            viol.append((i + 1, s))
    return viol


def test_no_empty_or_null_users_openid_writes():
    hits = []
    for path in _iter_code_files(G2_DIRS):
        rel = path.relative_to(REPO_ROOT).as_posix()
        exempt_lines = {k[1] for k in EXEMPT if k[0] == rel}
        text = path.read_text(encoding="utf-8", errors="replace")
        for lineno, s in _users_write_openid_violations(text):
            if s in exempt_lines:
                continue
            hits.append(f"{rel}:{lineno}: {s}")
    assert not hits, (
        "发现把空串/NULL 字面量写进 users.openid 的行（NOT NULL + UNIQUE(uk_users_openid)："
        "'' 第二行即 1062 整句回滚、NULL 直接 1048——占位只能以 o_fake_*/o_fk_* 假值承载；"
        "确属非 users 写场景请登记 EXEMPT 并注明理由）：\n" + "\n".join(hits)
    )


def test_migrations_never_clean_placeholder_users_openid():
    """迁移禁把 openid 列改可空 / 默认空串（「干净占位」结构改造未获批即红）。"""
    bad = []
    mig_dir = REPO_ROOT / "server" / "database" / "migrations"
    for path in sorted(mig_dir.glob("*.ts")):
        for lineno, line in enumerate(
            path.read_text(encoding="utf-8", errors="replace").splitlines(), 1
        ):
            s = line.strip()
            if _is_comment(s) or "openid" not in s:
                continue
            if ".nullable(" in s and "notNullable" not in s:
                bad.append(f"{path.name}:{lineno}: {s}")
            if re.search(r"""defaultTo\(\s*(''|""|``)\s*\)""", s):
                bad.append(f"{path.name}:{lineno}: {s}")
    assert not bad, (
        "users/身份表 openid 列出现「干净占位」形态（nullable / 默认空串）——"
        "违反占位假值承载不变式（甲案裁定），须改列方案另行审批：\n" + "\n".join(bad)
    )


def test_exempt_list_not_stale():
    dead = []
    for (rel, line) in EXEMPT:
        f = REPO_ROOT / rel
        if not f.is_file():
            dead.append(f"{rel}（文件不存在）")
            continue
        if line not in [ln.strip() for ln in f.read_text(encoding="utf-8").splitlines()]:
            dead.append(f"{rel}: {line}")
    assert not dead, f"EXEMPT 僵尸豁免（对应行已不存在，须删除登记）：{dead}"


# ─────────────────────────── G3 形态启发式单源 ───────────────────────────

def test_shape_heuristic_only_in_single_source():
    offenders = []
    for path in _iter_code_files(G3_DIRS):
        rel = path.relative_to(REPO_ROOT).as_posix()
        if rel == OPENID_TS.relative_to(REPO_ROOT).as_posix():
            continue
        hits = _openid_shape_hits(path.read_text(encoding="utf-8", errors="replace"))
        if hits:
            offenders.append(f"{rel}: {hits}")
    assert not offenders, (
        "openid 形态判据（'{27}' 正则）在单一事实源之外被复刻——一律 import "
        "server/app/services/openid.ts 的 isRealOpenid/isPlaceholderOpenid：\n"
        + "\n".join(offenders)
    )


def test_openid_consumers_import_single_source():
    """server/app 内使用 isRealOpenid/isPlaceholderOpenid 的文件必须 import 单源。"""
    offenders = []
    for path in _iter_code_files(("server/app",)):
        rel = path.relative_to(REPO_ROOT).as_posix()
        if rel.endswith("services/openid.ts"):
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        used = re.search(r"\bis(Real|Placeholder)Openid\s*\(", text)
        if used and "services/openid.js" not in text and "./openid.js" not in text:
            offenders.append(rel)
    assert not offenders, f"未 import 单源却调用形态判据的文件：{offenders}"


# ─────────────────────────── 守卫自证（防空转） ───────────────────────────

def test_guard_catches_violations():
    """注入违规文本必须被检出（守卫本体失灵的哨兵）。"""
    assert _empty_openid_hits("await Users.query().update({ openid: null })")
    assert _empty_openid_hits("""db.rawQuery(\"UPDATE users SET openid = ''\")""")
    assert not _empty_openid_hits("openid: auth_user.openid || undefined")
    assert _unregistered_fake_prefixes("openid: `o_temp_1_${id}`") == ["o_temp_"]
    assert not _unregistered_fake_prefixes("openid: `o_fake_rec_${Date.now()}`")
    assert _openid_shape_hits("const RE = /^o[A-Za-z0-9_-]{27}$/")
    assert not _openid_shape_hits("// 形态 = o + 27 位 base64url，正则 {27} 见单源")
    # users 写锚上下文判定：锚下 create 块内的 '' 必红；无锚上下文（Actor 构造）不拦
    assert _users_write_openid_violations(
        "const u = await Users.create({\n  nickname: 'x', openid: '',\n})"
    )
    assert _users_write_openid_violations(
        "await Users.query().where('id', 1).update({ openid: null })"
    )
    assert not _users_write_openid_violations(
        "const actor: Actor = { id: 0, openid: '' }"
    )


def test_scratch_probe_tree_is_pruned_not_the_heuristic():
    """剪枝自证（三段，防「把遍历口径调瞎」与「剪枝失效」两头都假绿）。

    落点用 `scripts/tmp/<随机名>/`——AGENTS.md 教的基线探针 worktree 就在这一层，且该根
    已 gitignored（tests/conftest.py 的 TAMPERING_TARGETS 登记判据明列 gitignored 路径不入库），
    残留不进任何提交面。
    """
    scratch = REPO_ROOT / "scripts" / "tmp" / f"openid-prune-canary-{uuid.uuid4().hex[:8]}"
    cloned = scratch / "server" / "app" / "services"
    cloned.mkdir(parents=True, exist_ok=True)
    victim = cloned / "openid.ts"
    shape_line = "const WECHAT_OPENID_RE = /^o[A-Za-z0-9_-]{27}$/"
    try:
        victim.write_text(shape_line + "\n", encoding="utf-8")
        # ① 判据本体照旧认这段文本＝剪的是遍历口径，不是把 G3 的判据调瞎
        assert _openid_shape_hits(victim.read_text(encoding="utf-8")), (
            "G3 形态判据本身失灵（注入的复刻行都认不出），本闸已退化成空壳"
        )
        # ② 探针残留不再进扫描面＝同一闸不会再因别人留了个 worktree 而恒红
        scanned = {
            p.relative_to(REPO_ROOT).as_posix() for p in _iter_code_files(("scripts", "server"))
        }
        assert victim.relative_to(REPO_ROOT).as_posix() not in scanned, (
            "脚手架根没被剪掉：取证 worktree 的克隆件会被当成「单源之外复刻判据」"
        )
        # ③ 反向自证：两个被扫目录**仍有真文件进面**（否则 ② 的「不在 scanned 里」恒真＝
        #    把扫描面整体砍没也能骗绿，这正是同族条目①警告过的照抄剪枝集形态）
        single_src = OPENID_TS.relative_to(REPO_ROOT).as_posix()
        assert single_src in scanned, f"单源本体不在面内（server/ 面被砍没）：{single_src}"
        assert any(r.startswith("scripts/") for r in scanned), "scripts/ 面被扫成空集"
    finally:
        shutil.rmtree(scratch, ignore_errors=True)


# G3 面的规模地板（第七批甲钉：os.walk 就地剪枝换掉 rglob 后，「剪过头」的唯一显形口）。
# 这不是增长棘轮、只防「把面砍没」：地板贴现查实算值，任何「目录名写进剪枝集＝该族整根消失」
# 或整批减面的改动都会当场点名，减面同批复查 `git ls-files` 重贴。
_G3_FACE_FLOOR = 881  # 重贴依据＝身份腿删除 TeamMembers／UserRoleTeams／UserRoleStores 三枚死模型与一枚随行文件；G3_DIRS 与剪枝集未变
                      # （server/app/services/lib/punch-form-mirror.ts 零引用、seed_punch_checklist.ts、
                      # system_punch_templates_seeder.ts、seed_aftersale_form.ts、seed_defect_form.ts），
                      # `git log --diff-filter=D 3660578d1..HEAD -- server` 逐枚对上；非剪枝集或 G3_DIRS 被砍。


def test_face_floor_catches_a_dropped_root():
    """地板抓得住下降（合成样本自证，禁删）：从现查面里整根摘掉任一根，剩余枚数必须跌破地板。

    挡的坏形＝地板被贴得比「全面 − 最大根」还低：那样整根消失（＝该族全部文件不再被扫）
    照样绿，地板退化成装饰。现查最大根 admin-web/src，摘掉它剩 635 枚 < 地板。
    """
    face = list(_iter_code_files(G3_DIRS))
    assert len(face) >= _G3_FACE_FLOOR, (
        f"盘上的面 {len(face)} 枚已跌破地板 {_G3_FACE_FLOOR}：先按现查重贴地板，再谈自证"
    )
    per_root = {rel: len(list(_iter_code_files((rel,)))) for rel in G3_DIRS}
    empty = sorted(rel for rel, n in per_root.items() if n == 0)
    assert not empty, f"请求根 {empty} 扫成空集＝该根整根消失，本自证失去对象"
    worst = min(len(face) - n for n in per_root.values())
    assert worst < _G3_FACE_FLOOR, (
        f"地板 {_G3_FACE_FLOOR} 抓不住整根消失（最小剩余面 {worst}）——地板已退化成装饰"
    )


def test_code_face_contract_survives_the_walk_rewrite():
    """遍历契约钉桩：逐根全序 + 拼接口径 + 无剪枝段 + 只含代码后缀 + 不越根。

    第七批甲把 `_iter_code_files` 从 `rglob("*")` 后置过滤换成 os.walk 就地剪枝，
    等价性是**一次性磁盘取证**（五面清单逐元素同序同值，见台账 §十六），磁盘证据不追改；
    本闸钉的是此后依旧要成立的口径，谁改动遍历实现都会在这里被撞出来：
      ① 每个请求根内产出全序＝`sorted(list_of_Path)`：各闸报「首个命中」，顺序漂＝报告口径漂，
         且与那份磁盘取证基线不可比。两处注意（都是第七批甲现查出来的）：全序是**逐根**的，
         多根之间按请求顺序串联，并非整张面全局排序（写成全局排序这条会自己红）；
         排序货币是 Path 比较＝**逐路径段**比，不是 posix 字符串序——实测 3.13.12 下
         形如 `<dir>/query.ts` 的行排在 `<dir>-gateway.ts` 之前
         （段比看目录名 < 文件名，串比则 `-`(0x2d) < `/`(0x2f) 反序）。
         哪天有人把 `sorted(paths)` 改成 `sorted(str_paths)`，命中报告顺序就静默漂了；
      ② 多根面 == 逐根面串联＝无跨根串味／重复下钻；
      ③ 面内零剪枝段：就地剪枝若漏了软链或根段，漏网在这里现形；
      ④ 只含 `_CODE_SUFFIXES`：防止有人为省事改成整棵吐出去再由调用方过滤；
      ⑤ 全部落在请求根之下：防止 base 判定换成 cwd 相对后把仓库外文件扫进来。
    """
    face = list(_iter_code_files(G3_DIRS))
    assert len(face) >= _G3_FACE_FLOOR, (
        f"G3 面只剩 {len(face)} 枚（地板 {_G3_FACE_FLOOR}）：剪枝集或 G3_DIRS 被改砍，"
        "不是文件真的少了——现查 `git ls-files` 面自证"
    )
    per_root = []
    for rel in G3_DIRS:
        single = list(_iter_code_files((rel,)))
        assert single == sorted(single), f"{rel} 面不再全序＝命中报告口径随文件系统顺序漂移"
        assert len(set(single)) == len(single), f"{rel} 面出现重复路径"
        per_root.append(single)
    assert face == [p for single in per_root for p in single], (
        "多根拼接口径漂了：整张面不再等于逐根面按请求顺序串联"
    )
    for path in face:
        rel_path = path.relative_to(REPO_ROOT)
        assert not (_PRUNE_DIR_NAMES & set(rel_path.parts)), (
            f"剪枝漏网：{rel_path.as_posix()}"
        )
        assert path.suffix in _CODE_SUFFIXES, f"非代码后缀进面：{rel_path.as_posix()}"
        assert any(
            rel_path.as_posix().startswith(rel + "/") for rel in G3_DIRS
        ), f"扫描越根：{rel_path.as_posix()}"

