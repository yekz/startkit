# -*- coding: utf-8 -*-
"""通知／审批文案「· 单号 #」后缀的五腿同款绊线（2026-10-17 老板裁「乙」新增）。

为什么有这枚守卫：
    `· 单号 #<id>` 这枚后缀由多条产出腿各自手写在自己的模板字面量里，一致性**纯靠约定**：
    断言侧要么只钉了部分腿的字面量、要么只断 `content.includes('#' + id)`（不钉
    `· 单号 ` 前缀）、要么走微信 thing-data 另一条渲染路（thing3＝裸 `#id`、标签由
    KEY_LABELS 补）⇒ 改了其中几腿不会红。

    老板 2026-10-17 裁「乙·不收键，只加『同款』绊线」＝不把它收进 canon 单源槽
    （那要新开域＋新类别＋共用 helper，并改写既有断言），只补这枚绊线。
    判据强度＝**只加不减**：本守卫不改动任何一条既有断言。
    现存腿＝`server/app/services/lib/ApprovalRemind.ts` 3 条（催办＋待审批）；通知侧
    handler 已整批摘除（现查 0 处），故 EXPECT_LEGS 只有一键。

判据（两条，缺一不可）：
    ① 腿数与归属文件钉死＝全仓产出面里命中该后缀的文件→腿数映射必须**逐键等于**
       EXPECT_LEGS。多一腿（有人复制粘贴新开一条）、少一腿（有人删了）、搬家
       （腿被挪到第三个文件）三种都红。
    ② 各处片段逐字相同＝用**宽松**正则捞出所有「单号 + `#${`」形态的片段，每一处
       都必须逐字等于 DOC_NO_CANON。某一腿被改成 `· 单号：#${` 或掉了 `·` 即红
       ——这正是①抓不到的那类（腿数没变、字面变了）。

扫描面＝只扫**产出面**（server/app、miniprogram、admin-web/src），不含 server/tests
    与 tests/：断言侧本来就该出现该字面量，扫进去会自咬。

行号说明＝EXPECT_LEGS **刻意只钉腿数、不钉行号**：这两份文件在长，钉行号会随每次
    无关改动后漂。行号只出现在失败信息里，供人定位。
"""
import os
import re

from _arch_util import ROOT

# 产出腿的规范字面量。现查三腿逐字相同，任一处偏离即判「静默改文案」。
DOC_NO_CANON = "· 单号 #${"

# 宽松形：把「单号 + `#${`」的各种写法都捞出来（含掉 `·`、换成 `单号：#`、多空格），
# 捞出来再逐处与 DOC_NO_CANON 比对。宽松只是为了**捞得全**，判据仍落在逐字相等上。
# 分隔点写成可选整组 `(?:[·•‧]\s*)?` 而非 `[·•‧]?\s*`＝后者在前导无分隔点时会把上一个
# 词的空格一起吃进 group(0)，让「掉 `·` 的变体」多带一个前导空格、比对结果失真。
DOC_NO_LOOSE_RE = re.compile(r"(?:[·•‧]\s*)?单号\s*[:：]?\s*#\s*\$\{")

# 归属文件 → 腿数。键是仓库相对路径（正斜杠），逐键相等比对，不钉行号。
# 通知 handler 整批摘除（现查 0 处）；ApprovalRemind 三腿（催办＋待审批）保留。5→**3**。
EXPECT_LEGS = {
    "server/app/services/lib/ApprovalRemind.ts": 3,
}

SCAN_ROOTS = ("server/app", "miniprogram", "admin-web/src")
SCAN_EXTS = (".ts", ".js", ".wxml", ".vue")
SKIP_DIRS = frozenset(("node_modules", ".build", "dist", "tmp", "unpackage"))


def _iter_scan_files():
    for root in SCAN_ROOTS:
        base = os.path.join(ROOT, root)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
            for fn in filenames:
                if fn.endswith(SCAN_EXTS):
                    yield os.path.join(dirpath, fn)


def scan_doc_no_legs(text_by_relpath):
    """{相对路径: 文本} → {相对路径: [命中的片段字面量, …]}。

    纯函数（不读盘）＝为了让「守卫的守卫」能喂合成文本，而不必篡改仓库里的真文件
    （真产出腿是已跟踪件，篡改残留会让别的新鲜度闸假红）。
    """
    out = {}
    for rel, text in text_by_relpath.items():
        hits = [m.group(0) for m in DOC_NO_LOOSE_RE.finditer(text)]
        if hits:
            out[rel] = hits
    return out


def _read_scan_face():
    texts = {}
    for path in _iter_scan_files():
        rel = os.path.relpath(path, ROOT).replace(os.sep, "/")
        try:
            with open(path, encoding="utf-8") as f:
                texts[rel] = f.read()
        except (OSError, UnicodeDecodeError):
            continue
    return texts


def test_doc_no_suffix_legs_match_the_registered_roster():
    """判据①：命中该后缀的文件→腿数映射必须逐键等于 EXPECT_LEGS（多腿／少腿／搬家都红）。"""
    found = scan_doc_no_legs(_read_scan_face())
    counts = {rel: len(hits) for rel, hits in found.items()}

    extra = {k: v for k, v in counts.items() if k not in EXPECT_LEGS}
    missing = {k: v for k, v in EXPECT_LEGS.items() if k not in counts}
    drifted = {
        k: (EXPECT_LEGS[k], counts[k])
        for k in EXPECT_LEGS
        if k in counts and counts[k] != EXPECT_LEGS[k]
    }
    assert not (extra or missing or drifted), (
        "「· 单号 #」后缀的产出腿名册对不上（现查 %d 腿／登记 %d 腿）：\n"
        "  未登记的新腿（有人复制粘贴新开一条？）＝%s\n"
        "  登记了却扫不到的腿（被删或搬走？）＝%s\n"
        "  腿数变了（登记值, 现查值）＝%s\n"
        "处置：先确认改动是有意的，再同批改 EXPECT_LEGS；禁只改名册不查产出面。"
        % (sum(counts.values()), sum(EXPECT_LEGS.values()), extra, missing, drifted)
    )


def test_doc_no_suffix_every_leg_is_byte_identical():
    """判据②：每一处命中都必须逐字等于 DOC_NO_CANON（腿数没变、字面变了即红）。"""
    face = _read_scan_face()
    found = scan_doc_no_legs(face)
    bad = []
    for rel, hits in sorted(found.items()):
        for i, frag in enumerate(hits, 1):
            if frag != DOC_NO_CANON:
                bad.append(
                    "%s 第 %d 处（约 :%d）＝%r"
                    % (rel, i, _first_lineno(face.get(rel, ""), frag), frag)
                )
    assert not bad, (
        "「· 单号 #」后缀被某一腿单独改写＝五腿不再同款（规范形 %r）：\n  %s\n"
        "处置：改回规范形，或**五腿一起改**并同步 server/tests/notify_copy_audit.spec.ts "
        "里钉该字面量的两枚断言；禁只改一侧。" % (DOC_NO_CANON, "\n  ".join(bad))
    )


def _first_lineno(text, frag):
    for i, line in enumerate(text.split("\n"), 1):
        if frag in line:
            return i
    return 0


# ======================================================================
# 守卫的守卫（必失败用例）：三条反例都得被抓住，否则上面两枚是空壳／恒绿。
# 全部喂合成文本，零篡改仓库真文件。
# ======================================================================
def test_doc_no_guard_catches_an_unregistered_sixth_leg():
    """反例 A：有人把后缀复制粘贴到未登记文件＝判据① 必须红。"""
    face = {
        "server/app/services/lib/ApprovalRemind.ts": "c · 单号 #${z}" * 3,
        "server/app/services/leave/new-leg.ts": "d · 单号 #${w}",   # 未登记的新腿
    }
    counts = {k: len(v) for k, v in scan_doc_no_legs(face).items()}
    extra = {k: v for k, v in counts.items() if k not in EXPECT_LEGS}
    assert extra == {"server/app/services/leave/new-leg.ts": 1}, (
        "判据① 抓不到未登记的新腿 —— 名册闸是空壳（现读 %s）" % counts
    )


def test_doc_no_guard_catches_a_reworded_leg():
    """反例 B：腿数不变、某一腿把 `· 单号 #` 改成 `· 单号：#`＝判据② 必须红。"""
    variants = ["· 单号：#${", "单号 #${", "·  单号  #${", "·单号#${"]
    for v in variants:
        found = scan_doc_no_legs({"x.ts": "a %s b" % v})
        assert found.get("x.ts") == [v], "宽松正则漏捞变体 %r —— 判据② 有盲区" % v
        assert v != DOC_NO_CANON, "变体 %r 竟等于规范形 —— 反例造错了" % v


def test_doc_no_guard_accepts_the_canonical_face():
    """反例 C（防误报）：在册三腿全是规范形时，两条判据都必须干净。"""
    face = {
        "server/app/services/lib/ApprovalRemind.ts": "c · 单号 #${z}" * 3,
    }
    found = scan_doc_no_legs(face)
    counts = {k: len(v) for k, v in found.items()}
    assert counts == EXPECT_LEGS, "规范面被误判成名册漂移 —— 判据① 误报（现读 %s）" % counts
    assert all(f == DOC_NO_CANON for hits in found.values() for f in hits), (
        "规范面被误判成字面漂移 —— 判据② 误报"
    )
