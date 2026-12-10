# -*- coding: utf-8 -*-
"""L48 契约「可空位」盲区量化闸（候选乙＝只量化报警，不修生成器，2026-09-30 立项）。

现场触发：`shopping.done` 的 out 加了 `purpose_fallback`（源码类型 `'other' | null`），
重新生成后契约印成 `purpose_fallback: "other"`（**非空**）——端上据此写「一定有值」就是 bug，
只能人肉把该 action 登记进手工表 `EXACT_OUT_TYPES` 才有 `| null`。

根因两条同承载位（`server/scripts/gen_action_types.ts`）——**两条均已落地**：
  ① `getProgram()` 曾用 `strict: false` ⇒ `strictNullChecks` 关，TS 直接把 `| null` 从类型里抹掉；
     2026-10-01 老板逐字「开 strictNullChecks」⇒ 现为 `strict: false` ＋ `strictNullChecks: true`；
  ② `refineOut()` 的 R3 曾把**含 `null` 字样的推导类型整体判 loose 丢弃**（连对象一起不要）——
     2026-09-30 老板裁候选甲·步骤① 已落地（R3 只降级含 `any` 的）。

本闸怎么量化（**不复制推导逻辑**，避免「两套口径」新债）：
  把真生成器原样拷到 gitignored 的 `server/scripts/tmp/`，只打 4 处补丁（ROOT 多上跳一级、两枚 `./lib/…`
  相对 import 跟着上跳一级（in_type_guard＋out_member_prune）、以及把 `strictNullChecks: true` 锚成**恒等锚点**——生成器一旦把它摘掉，锚点命中数归 0，
  本闸先红在「探针失效」上）；落盘位置不靠补丁改常量，而是走真生成器自带的
  `--out-dir <目录>` 通道（与内容漂移闸 `tests/test_action_contract_freshness.py` 同一条），
  影子产物只落 `scripts/tmp/`，入库契约零覆盖风险。
  跑第二次编译得到「严格版契约该长的样子」，再与入库契约逐 action 比对：
  **strict 版比入库版多出的可空位 = 当前正在撒谎的字段数**，现应为 0。

台账语义 = 集合相等（不是上限）：
  · 新增撒谎位（源码有 `| null` 而契约印成非空）→ 红，这正是本闸要堵的口子；
  · 撒谎位变少（补了手工表或收窄了推导面）→ 红，把台账一并改小；
  · 台账现为空字典＝**硬零禁项**：任何条目重新出现即红，无须再等「候选甲落地」。
补丁锚点全部带 `count == 1` 断言：生成器一旦改形状，本闸先红在「探针失效」上，
不会悄悄给出一个假的 0（假绿比红更贵）。
"""
import inspect
import os
import re
import shutil

from _node_util import require_node
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GENERATOR = os.path.join(ROOT, "server", "scripts", "gen_action_types.ts")
PUBLISHED_CONTRACT = os.path.join(ROOT, "packages", "common", "action-contract.d.ts")
PROBE_SRC = os.path.join(ROOT, "server", "scripts", "tmp", "contract_nullable_probe.ts")
# 影子产物整体落独立目录，经真生成器的 `--out-dir` 通道写入（入库契约零覆盖风险）
PROBE_OUT_DIR = os.path.join(ROOT, "scripts", "tmp", "contract-nullable-probe")
PROBE_OUT = os.path.join(PROBE_OUT_DIR, "action-contract.d.ts")
PROBE_DTOS = os.path.join(PROBE_OUT_DIR, "dtos.d.ts")

# 撒谎台账 ＝ **硬零禁项**（候选甲·步骤② 落地后清零）。
# 落地前实测 14 个 action／26 处（`strict: false` 吞掉的可空位）；开 `strictNullChecks` 后
# 影子契约与入库契约逐 action 比 `| null` 位差应恒为 0——任一条目重新出现即＝可空位又在撒谎，本条直接红。
_HIDDEN_NULLABLE_BASELINE: dict = {}

# (锚点原文, 替换文, 这一刀在做什么)
_PATCHES = (
    (
        "const ROOT = path.resolve(__dirname, '..', '..')",
        "const ROOT = path.resolve(__dirname, '..', '..', '..')",
        "探针落在 server/scripts/tmp/，多上跳一级才回到仓库根",
    ),
    (
        "      strict: false,\n      strictNullChecks: true,",
        "      strict: false,\n      strictNullChecks: true,",
        "候选甲根因①已于 2026-10-01 落地（老板逐字「开 strictNullChecks」）——本刀改为**恒等锚点**："
        "生成器一旦把 `strictNullChecks: true` 摘掉，锚点命中数归 0，本闸先红在「探针失效」上＝「禁回潮」守卫",
    ),
    (
        "from './lib/in_type_guard.js'",
        "from '../lib/in_type_guard.js'",
        "对端批 L-12 给生成器加了「入参键集退化闸」的相对 import；探针落在 server/scripts/tmp/，"
        "`./lib/…` 会指向 tmp/lib/（该目录从不存在）⇒ tsx 必报 ERR_MODULE_NOT_FOUND、影子编译跑不起来，"
        "本闸自那笔起退化成**恒红的哑守卫**（台账量不到任何数）。多上跳一级才回到真正的 server/scripts/lib/。"
        "锚点 count==1＝生成器若改这枚 import 的写法，本闸先红在「探针失效」上而不是给出假的 0",
    ),
    (
        "from './lib/out_member_prune.js'",
        "from '../lib/out_member_prune.js'",
        "2026-10-13 老板裁「甲·R5 按成员剪枝」给生成器新增的第二枚 `./lib/…` 相对 import——"
        "同上一刀的理由（探针落 tmp/ 时 `./lib/` 指向不存在的 tmp/lib/，tsx 必红），"
        "锚点 count==1＝生成器改写法时本闸先红在「探针失效」上",
    ),
    # 根因②（R3 因含 `null` 整包丢弃）已于  候选甲·步骤① 在真生成器落地，
    # 影子不再需要补这一刀；台账里剩下的差值全部只来自根因①（步骤② 待）。
    # 落盘位置不再靠补丁改常量：真生成器自带 `--out-dir <目录>` 通道（内容漂移闸同一条），
    # 影子跑同一通道 → 入库契约零覆盖风险，锚点面也从 5 刀缩到 3 刀（第三刀＝上面那枚相对 import 的
    # 落点随探针目录上跳，「甲·本批修基座并跑一次 FULL 取证」补上）。
)

# 条目本体一律单行打印，行尾可跟一枚 `// schema: <file>.<schema>` 溯源注记（批 L-30 片 2乙 起
# 每个 action 都显式落 `in`，带 schema 绑定的那些行因此多这段注记）。取段因此按「以 `}` 收尾、
# 其后只允许空白与行注释」配平，整段仍逐字交下游数 `| null` 位。
_ENTRY_RE = re.compile(r"^  '([A-Za-z0-9_.\-]+)': (.*\})(?:\s*//.*)?$", re.M)


def _node_exe():
    return require_node("TS 编译探针")


def _build_probe_source(gen_src: str) -> str:
    """逐刀打补丁；任一锚点不是恰好 1 处命中即抛错（探针失效必须显式红）。"""
    out = gen_src
    for old, new, why in _PATCHES:
        n = out.count(old)
        if n != 1:
            raise AssertionError(
                "gen_action_types.ts 探针锚点失配（命中 %d 处，期望 1 处）：%s\n"
                "这一刀的用意：%s\n生成器已改形状，先按新形状更新 _PATCHES，否则量化结果不可信。"
                % (n, old[:70], why)
            )
        out = out.replace(old, new)
    return out


def _entries(text: str) -> dict:
    """契约里的 `'action.x': ActionContractEntry & { ... }` 单行条目（行尾溯源注记不计入比对语义）。"""
    return {m.group(1): m.group(2) for m in _ENTRY_RE.finditer(text)}


_KEY_LINE_RE = re.compile(r"^  '([A-Za-z0-9_.\-]+)':", re.M)


def test_entry_parser_covers_every_top_level_key():
    """解析器覆盖自证：产物里每一枚缩进 2 的 `'action':` 键都得被 `_entries` 取到。

    条目行尾形态再变（注释写法／换行策略）时，这条先红在「解析器漏条目」上，
    而不是让盲区台账靠上面那道 `> 200` 地板兜住、给出一个偏小却看起来正常的读数。
    """
    with open(PUBLISHED_CONTRACT, encoding="utf-8") as fh:
        text = fh.read()
    keys = _KEY_LINE_RE.findall(text)
    got = _entries(text)
    assert keys, "入库契约里一枚顶层键都扫不到＝产物路径或形态失效"
    assert len(got) == len(keys), (
        "入库契约有 %d 枚顶层键、_entries 只取到 %d 条＝条目行尾形态漂开，"
        "漏掉的条目不参与盲区比对（台账会给出偏小的假 0）" % (len(keys), len(got))
    )
    assert set(got) == set(keys), (
        "解析出的键名与产物顶层键名不等：%s" % sorted(set(keys) ^ set(got))
    )


def _diff_against(published: str, strict: str) -> dict:
    """入库契约 vs 候选甲契约：返回 {action: 入库少印的 `| null` 位数}。"""
    a, b = _entries(published), _entries(strict)
    out = {}
    for action, pub_line in a.items():
        strict_line = b.get(action)
        if strict_line is None:
            continue
        delta = strict_line.count("| null") - pub_line.count("| null")
        if delta > 0:
            out[action] = delta
    return out


def _measure():
    """跑影子生成器，返回 (撒谎台账, 入库条目数, strict 条目数)。node/tsx 缺失时 skip。"""
    node = _node_exe()
    server_node_modules = os.path.join(ROOT, "server", "node_modules")
    if not os.path.isdir(server_node_modules):
        pytest.skip("server/node_modules 缺失：探针无法 import typescript/tsx（先跑 scripts/bootstrap-dev.sh）")

    with open(GENERATOR, encoding="utf-8") as fh:
        gen_src = fh.read()
    probe_src = _build_probe_source(gen_src)
    os.makedirs(os.path.dirname(PROBE_SRC), exist_ok=True)
    os.makedirs(PROBE_OUT_DIR, exist_ok=True)
    with open(PROBE_SRC, "w", encoding="utf-8") as fh:
        fh.write(probe_src)
    # tsx 的模块解析按**文件位置**逐级上找 node_modules，故探针必须落在 server/ 子树内
    cmd = [node, "--import", "tsx", os.path.relpath(PROBE_SRC, os.path.join(ROOT, "server")),
           "--out-dir", PROBE_OUT_DIR]
    try:
        res = subprocess.run(
            cmd, cwd=os.path.join(ROOT, "server"), capture_output=True, text=True, timeout=180
        )
        if res.returncode != 0:
            raise AssertionError("影子生成器跑挂（exit %s）：\n%s\n%s" % (res.returncode, res.stdout[-800:], res.stderr[-800:]))
        if not os.path.exists(PROBE_OUT):
            raise AssertionError("影子生成器未产出探针契约文件：%s" % PROBE_OUT)
        with open(PROBE_OUT, encoding="utf-8") as fh:
            strict_text = fh.read()
        with open(PUBLISHED_CONTRACT, encoding="utf-8") as fh:
            published_text = fh.read()
        entries = _entries(published_text)
        return _diff_against(published_text, strict_text), len(entries), len(_entries(strict_text))
    finally:
        for p in (PROBE_SRC, PROBE_DTOS, PROBE_OUT):
            try:
                os.remove(p)
            except OSError:
                pass
        shutil.rmtree(PROBE_OUT_DIR, ignore_errors=True)


def test_probe_patches_apply_cleanly():
    """探针锚点自查：每刀各命中一次（生成器改形状时本条先红，而不是给出假的量化数）。"""
    with open(GENERATOR, encoding="utf-8") as fh:
        gen_src = fh.read()
    src = _build_probe_source(gen_src)
    assert "strictNullChecks: true" in src
    assert "const OUT_BASE = OUT_DIR ?? PKG_COMMON_DEFAULT" in src, (
        "落盘基准行挪位＝--out-dir 通道对影子失效，影子会写进 packages/common"
    )


def test_probe_writes_only_through_out_dir():
    """影子落盘单通道＝`--out-dir` 指向 gitignored 的 scripts/tmp/ 子目录（入库契约零覆盖）。"""
    assert PROBE_OUT_DIR.startswith(os.path.join(ROOT, "scripts", "tmp")), "影子产物目录须落 scripts/tmp/ 下"
    assert '"--out-dir", PROBE_OUT_DIR' in inspect.getsource(_measure), (
        "影子必须经 --out-dir 落盘；改回常量重导＝入库契约有被覆盖的风险"
    )


def test_nullable_blind_spot_ledger():
    """L48 台账：入库契约相对「候选甲契约」少印的 `| null` 位，逐 action 计数须与台账完全一致。"""
    hidden, pub_n, strict_n = _measure()
    assert pub_n > 100 and strict_n > 100, "契约条目数异常（入库 %s / strict %s），比对基准不可信" % (pub_n, strict_n)
    added = {k: v for k, v in hidden.items() if _HIDDEN_NULLABLE_BASELINE.get(k) != v}
    vanished = {k: _HIDDEN_NULLABLE_BASELINE[k] for k in _HIDDEN_NULLABLE_BASELINE if k not in hidden}
    changed = {k: (hidden[k], _HIDDEN_NULLABLE_BASELINE[k]) for k in hidden if k in _HIDDEN_NULLABLE_BASELINE
               and hidden[k] != _HIDDEN_NULLABLE_BASELINE[k]}
    assert not added and not vanished and not changed, (
        "契约可空位盲区台账与现网不符（入库 %d 条 / strict %d 条，当前撒谎位合计 %d）：\n"
        "  新增或变多（端上会按「一定有值」写代码）：%s\n"
        "  消失或变少（改好了就把台账数字改小）：%s\n"
        "判据来源＝候选甲落地后的影子契约与入库契约逐 action 比 `| null` 位差；"
        "要把某个数字清零，正规做法是补进 gen_action_types.ts 的手工表 EXACT_OUT_TYPES（或直接落地候选甲）。"
        % (pub_n, strict_n, sum(hidden.values()), added or "无", {**vanished, **changed} or "无")
    )


# ---------- 推导器 handler 解析回归钉（本批 `extractBraceBlock` 起点修复） ----------
# 坑的形状：`const data: SomeType = { ... }` 这类**带类型标注**的返回对象，起点若取
# `= {` 里的 `{` 之前的冒号段（旧写法从 `:` 处起算），大括号配对落进类型标注 ⇒ 整段 out 解析失败
# ⇒ 该 action 在契约里退化成无 `out`（端上拿到 unknown）。这类 action 只能靠显式
# ACTION_TO_HANDLER 映射命中，默认命名式取不到，所以它们是这条通路唯一的活体探针。
_EXPLICIT_MAP_ONLY_ACTIONS = (
    "user.prefs.get",       # → UserPrefsCtrl.get（user 前缀指向 UserController，非显式不可达）
    "user.prefs.set",
    "audit.export",         # → AuditLogsCtrl.exportItems（旧名 export，语义收窄改名）
    "client.error.report",  # 点号分段多，默认式取不到
)


def test_explicit_map_actions_keep_derived_out():
    """契约侧钉住：显式映射专属 action 必须带 `out:`（起点修复回潮时本条先红）。"""
    with open(PUBLISHED_CONTRACT, encoding="utf-8") as fh:
        text = fh.read()
    missing = []
    for action in _EXPLICIT_MAP_ONLY_ACTIONS:
        m = re.search(r"^[ \t]*'%s':.*$" % re.escape(action), text, re.M)
        if m is None or not re.search(r"\bout:", m.group(0)):
            missing.append(action)
    assert missing == [], (
        "以下 action 在契约里 out 缺失（＝handler 解析没走显式 ACTION_TO_HANDLER，"
        "疑 `extractBraceBlock` 起点落进类型标注）：" + ", ".join(missing)
    )


# ======================================================================
# 守卫的守卫（比对逻辑本身防空壳 / 防误报）
# ======================================================================
def test_diff_logic_catches_and_ignores():
    """比对器自查：多一个 `| null` 必须计 1；完全相同不得报；`| undefined` 属噪音不计。"""
    published = "  'a.b': ActionContractEntry & { out: { n: number; } }\n"
    strict = "  'a.b': ActionContractEntry & { out: { n: number | null; } }\n"
    assert _diff_against(published, strict) == {"a.b": 1}, "漏报：strict 多出可空位却没计入台账"
    assert _diff_against(published, published) == {}, "误报：两侧相同仍报撒谎位"
    opt = "  'a.b': ActionContractEntry & { out: { n?: string | undefined; } }\n"
    assert _diff_against(published, opt) == {}, "可选位 `| undefined` 不算撒谎（不是可空语义）"
    gone = "  'zz.zz': ActionContractEntry & { out: { n: number | null; } }\n"
    assert _diff_against(published, published + gone) == {}, "只在 strict 侧新增的 action 不该当撒谎位报"


def test_probe_source_rejects_moved_anchor():
    """锚点漂移必须显式抛错（不许静默产出「盲区已清零」的假绿）。"""
    with pytest.raises(AssertionError):
        _build_probe_source("const ROOT = path.resolve(__dirname, '..')\n其余各处原文照抄"
                            + "\n".join(p[0] for p in list(_PATCHES)[1:]))


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
