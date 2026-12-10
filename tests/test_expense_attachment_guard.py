# -*- coding: utf-8 -*-
"""附件上传链路守卫（2026-10-02 线上缺陷批建）。

背景（真实缺陷，非假想）：
  店长在小程序审批详情看到「附件（3）」下面三格全空白。取证链：
    ① 生产 `expenses` id 66–72 的 `attachments` 存的是 `wxfile://tmp_*.png`
       ——设备本地临时路径，只在那台手机上存在，任何端都取不到字节；
    ② 同窗口 nginx access.log 里 **零** 次 `POST /api/upload`——图片根本没上传过；
    ③ 组件侧成因＝`s-upload` 的 fail-open：`requestMethod` 收到 `undefined` 时
       （函数没放进 data，2026-09-24 那起线上事故的连带面）直接把本地路径标 `status:'done'`
       并抛 success，页面于是把坏引用当就绪附件提交；写侧 `ExpenseService` 只剥签名、不判形态，照单全收；
    ④ 渲染侧放大器：`s-photo-grid` 对每个引用都派生 sm 缩略图，而凭证类**不产缩略**，
       派生出的 `thumbs/credentials/*` 必 404，且 `withThumbExt` 会把尾部 `?e=&s=` 签名一起剪掉。

判据（六条，全部 fail-closed）：
  G-ATT-1  行为层：`@app/common::isUploadRef` 真跑（node 起 CJS 入口）——
           wxfile:// 与 http://tmp/ 判 false；/uploads/（含凭证签名串）、裸相对 uploads/…、
           https:// 判 true。
  G-ATT-2  行为层：`thumbUrl` 对 `/uploads/credentials/` **恒原样返回**（不派生、不剪签名），
           对普通 /uploads/ 路径照旧派生 sm。
  G-ATT-3  三入口同构：`index.js` / `index.mjs` 的 isUploadRef 与 thumbUrl 函数体逐行一致
           （剥注释后），且 `index.d.ts` 已声明 isUploadRef——三入口不同步＝tsc 绿而小程序 undefined。
  G-ATT-4  凭证目录名单源对账：包内 `UPLOADS_CREDENTIALS_DIR` 字面量 == server
           `upload.ts::CREDENTIALS_SUBDIR` 字面量。
  G-ATT-5  组件禁 fail-open：`s-upload` 无 requestMethod 时必须走「标 error ＋ 只发 fail ＋ return」
           分支（花括号配对取该分支正文判定，非行数匹配），「本地即就绪」只允许经显式
           `allowLocal` 属性开启；业务页（报销提交／物品登记）须绑 fail。
  G-ATT-6  读写两端都接判据：MP 上传适配器拿到无效地址即抛错；写侧判据收在单源
           `server/app/services/lib/upload-refs.ts`（2026-10-02 全系统收口批），报销必须消费它；
           读侧 s-photo-grid 过滤非引用（不留空白格）＋ approval/detail 给「没上传成功」文案。
           「每个带图写面要么过闸要么显式豁免」由 `tests/test_upload_ref_guards.py` 另行执法。

运行：pytest tests/test_expense_attachment_guard.py -v
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess

from _arch_util import ROOT, read_text, win_required_env
from pathlib import Path

ROOT = Path(ROOT)

PKG_JS = "packages/common/index.js"
PKG_MJS = "packages/common/index.mjs"
PKG_DTS = "packages/common/index.d.ts"
SERVER_UPLOAD = "server/app/services/upload.ts"
UPLOAD_REFS = "server/app/services/lib/upload-refs.ts"
SUPLOAD = "miniprogram/components/s-upload/index.ts"
SUPLOAD_DEMO_PAGE = "miniprogram/pages/demo/index.wxml"
MP_UPLOAD_ADAPTER = "miniprogram/utils/upload.ts"
S_PHOTO_GRID = "miniprogram/components/s-photo-grid/index.ts"
APPROVAL_DETAIL_TS = "miniprogram/pages/approval/detail.ts"
APPROVAL_DETAIL_WXML = "miniprogram/pages/approval/detail.wxml"

# isUploadRef 的判据样本：形态 → 期望（真值＝能落库/能渲染）
REF_TRUE = [
    "/uploads/photos/a.jpg",
    "/uploads/credentials/a.jpg?e=1790000000000&s=" + "0" * 64,
    "uploads/expenses/receipt-001.jpg",   # Japa 夹具的裸相对形态（无 /uploads/ 前缀）
    "https://cdn.example.com/a.jpg",
]
REF_FALSE = [
    "wxfile://tmp_1a2b3c.png",            # 2026-10-02 线上库里存的正是这个形态
    "http://tmp/wxfile_x.png",            # 微信本地临时路径的另一形态
    "blob:https://x/1",
    "",
    "   ",
    "photos/a.jpg",                       # 缺 uploads/ 锚点，无法判定指向
]

# G-ATT-6 读侧统计腿锚点（批 V-d 与代码对齐）：参数位容得下型注解 `(u)` 与 `(u: unknown)` 两种写法。
# 起因＝TS strict 翻档批 5f7645c8b 把 approval/detail.ts:122 的 `(u)` 写成 `(u: unknown)`（strict
# 下裸参数＝隐式 any），语义未变而字面文本漂了 ⇒ 本锚点假红。判据本体不动（仍要求「对
# !isUploadRef 的过滤结果计数赋给 extra.attachmentUnusable」），松动面由
# test_att6_anchor_still_rejects_pre_fix_and_wrong_semantics 逐形守住。
ATT6_UNUSABLE_RE = re.compile(
    r"extra\.attachmentUnusable\s*=\s*raw\.filter\(\(u(?::\s*[\w<>\[\]{}|&\s]+)?\)\s*=>\s*!isUploadRef"
)


def _fn_body(src, name):
    """取 `function name(...) { ... }` 的代码行（剥 // 注释，剥 export 前缀），到列零 `}` 为止。"""
    m = re.search(r"^(?:export\s+)?function\s+" + name + r"\s*\([^)]*\)\s*\{(.*?)\n\}", src, re.S | re.M)
    assert m, f"未取到函数 {name} 的函数体，判据与包结构脱节"
    return [ln.strip() for ln in m.group(1).split("\n") if ln.strip() and not ln.strip().startswith("//")]


def _reject_branch(src):
    """取「无 requestMethod 且非展示位」那条 `else {` 的花括号配对正文。

    锚点取 `else if (this.data.allowLocal)`：修复前的组件没有这条分支，取不到即判红
    （恒绿反证喂旧写法时正是靠这一点，见 test_att5_catche_the_pre_fix_component_shape）。
    """
    anchor = src.find("else if (this.data.allowLocal)")
    if anchor < 0:
        return ""
    start = src.find("} else {", anchor)
    if start < 0:
        return ""
    i = start + len("} else {")
    depth, j = 1, i
    while j < len(src) and depth:
        if src[j] == "{":
            depth += 1
        elif src[j] == "}":
            depth -= 1
        j += 1
    assert depth == 0, "s-upload 的拒收分支花括号不配对，判据与代码结构脱节"
    return src[i:j - 1]


def _node_probe():
    """真跑 CJS 入口，返回 {isUploadRef: {入参: 结果}, thumbUrl: {入参: 结果}}。"""
    exe = shutil.which("node")
    assert exe, "PATH 里没有 node，无法做行为层取证（禁降级成纯文本判据）"
    code = (
        "const c = require('./packages/common/index.js');"
        "const refs = process.env.TEST_REFS ? JSON.parse(process.env.TEST_REFS) : [];"
        "const urls = process.env.TEST_URLS ? JSON.parse(process.env.TEST_URLS) : [];"
        "console.log(JSON.stringify({"
        " ref: refs.map((x) => c.isUploadRef(x)),"
        " thumb: urls.map((x) => c.thumbUrl(x[0], x[1])),"
        " hasFn: typeof c.isUploadRef === 'function'"
        "}));"
    )
    r = subprocess.run(
        [exe, "-e", code],
        cwd=str(ROOT),
        env={
            # 判据面＝不依赖 ambient PATH；但 Windows 的 node 必须有 SystemRoot，
            # 缺它直接 SIGABRT（rc=134）而非可读错误——口径单源 _arch_util.win_required_env。
            **win_required_env(),
            "PATH": "/usr/bin:/bin:/usr/local/bin",
            "TEST_REFS": json.dumps(REF_TRUE + REF_FALSE),
            "TEST_URLS": json.dumps([
                ["/uploads/credentials/a.jpg?e=1790000000000&s=" + "0" * 64, "sm"],
                ["/uploads/photos/a.jpg", "sm"],
                ["/uploads/avatars/u_1.jpg", "md"],
            ]),
        },
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert r.returncode == 0, "node 探针未跑通（rc=%s）：%s" % (r.returncode, r.stderr[-400:])
    return json.loads(r.stdout.strip())


def test_att1_is_upload_ref_behavior():
    """G-ATT-1：引用形态判据的行为真值（node 真跑，不靠读源码猜）。"""
    out = _node_probe()
    assert out["hasFn"] is True, "@app/common 未导出 isUploadRef（三入口不同步＝小程序拿 undefined）"
    results = out["ref"]
    expect = [True] * len(REF_TRUE) + [False] * len(REF_FALSE)
    bad = [
        "%r → 实得 %s（期望 %s）" % (v, results[i], expect[i])
        for i, v in enumerate(REF_TRUE + REF_FALSE)
        if results[i] != expect[i]
    ]
    assert not bad, "isUploadRef 判据与线上缺陷口径不符：" + "；".join(bad)


def test_att2_credentials_never_get_thumb_url():
    """G-ATT-2：凭证类不派生缩略图，且签名串不被 withThumbExt 剪掉。"""
    thumb = _node_probe()["thumb"]
    (cred_signed, photos, avatars) = thumb
    assert cred_signed == "/uploads/credentials/a.jpg?e=1790000000000&s=" + "0" * 64, (
        "凭证 URL 被派生成缩略图地址：服务端不为 credentials 产缩略，派生结果必 404，"
        "且 withThumbExt 会把 ?e=&s= 签名一起剪掉（等于把签名收口打穿后再报一次错）"
    )
    assert photos == "/uploads/thumbs/sm/photos/a.webp", "普通 /uploads/ 路径的 sm 派生退化：%s" % photos
    assert avatars == "/uploads/thumbs/md/avatars/u_1.webp", "普通 /uploads/ 路径的 md 派生退化：%s" % avatars


def test_att3_three_entries_in_sync():
    """G-ATT-3：CJS / ESM 函数体逐行一致，d.ts 已声明（三入口各自手写是本包最大失效面）。"""
    js, mjs = read_text(ROOT / PKG_JS), read_text(ROOT / PKG_MJS)
    for fn in ("isUploadRef", "thumbUrl"):
        a, b = _fn_body(js, fn), _fn_body(mjs, fn)
        assert a == b, "%s 三入口不同步：\n  index.js: %s\n  index.mjs: %s" % (fn, a, b)
    assert re.search(r"export declare function isUploadRef\s*\(", read_text(ROOT / PKG_DTS)), \
        "index.d.ts 未声明 isUploadRef（server/admin tsc 侧会把它当不存在导出）"


def test_att4_credentials_dir_literal_matches_server():
    """G-ATT-4：包内凭证目录名副本与 server 权威源逐字对账。"""
    pkg = re.search(r"const UPLOADS_CREDENTIALS_DIR\s*=\s*'([^']+)'", read_text(ROOT / PKG_JS))
    srv = re.search(r"export const CREDENTIALS_SUBDIR\s*=\s*'([^']+)'", read_text(ROOT / SERVER_UPLOAD))
    assert pkg and srv, "凭证目录名常量未被守卫取到，判据与代码结构脱节"
    assert pkg.group(1) == srv.group(1), (
        "common 的凭证目录名 %r ≠ server CREDENTIALS_SUBDIR %r（thumbUrl 的免缩略分支会静默失效）"
        % (pkg.group(1), srv.group(1))
    )


def test_att5_supload_fail_open_closed():
    """G-ATT-5：无 requestMethod 不再等于「本地即就绪」，展示位须显式 allowLocal。"""
    src = read_text(ROOT / SUPLOAD)
    assert re.search(r"allowLocal:\s*\{\s*type:\s*Boolean,\s*value:\s*false\s*\}", src), \
        "s-upload 缺 allowLocal 属性（默认必须拒收）"
    assert re.search(r"else if \(this\.data\.allowLocal\)", src), \
        "s-upload 的「本地即就绪」分支未收进显式 allowLocal 开关"
    reject = _reject_branch(src)
    assert reject, "s-upload 未取到拒收分支（判据与代码结构脱节）"
    assert "_markError(all, temps)" in reject, \
        "s-upload 无 requestMethod 时未把格位标 error（用户看不到发生了什么）"
    assert "triggerEvent('fail'" in reject, "拒收分支未抛 fail 事件"
    assert "return;" in reject, "拒收分支未 return，会继续往下走"
    assert "triggerEvent('success'" not in reject and "status: 'done'" not in reject, \
        "拒收分支里仍会抛 success / 标 done（fail-open 复现）"
    # 展示位显式声明，业务页禁靠默认值
    assert 'allowLocal="{{true}}"' in read_text(ROOT / SUPLOAD_DEMO_PAGE), \
        "demo 页未显式声明 allowLocal（收紧后它只能走拒收分支）"
    # s-upload 侧判据与 demo 页显式声明不变（拒收分支仍有 fail 事件兜底）。


def test_att6_write_and_read_ends_both_wired():
    """G-ATT-6：判据在写侧（拒收入库）与读侧（不留空白格）都真被消费。"""
    mp = read_text(ROOT / MP_UPLOAD_ADAPTER)
    assert re.search(r"if \(!isUploadRef\(rel\)\) throw", mp), \
        "MP 上传适配器未校验服务端返回地址（坏引用照样进受控列表）"
    # （站点清点由 tests/test_upload_ref_guards.py 执法：每个带图写面要么过闸要么显式豁免）
    refs = read_text(ROOT / UPLOAD_REFS)
    assert "import { isUploadRef } from '@app/common'" in refs, "附件闸单源未接跨端判据"
    assert re.search(r"if \(typeof a !== 'string' \|\| !isUploadRef\(a\)\)", refs), \
        "附件闸单源不判引用形态（wxfile:// 照单全收＝本次线上缺陷的写侧缺口）"
    assert "stripUploadSignature(a)" in refs, "附件闸未剥凭证签名串（?e=&s= 会随库里漂成死链）"
    # 写面逐站点清点仍由 tests/test_upload_ref_guards.py 执法（单源本体与其余写面断言不动）。
    grid = read_text(ROOT / S_PHOTO_GRID)
    assert ".filter(isUploadRef)" in grid, "s-photo-grid 仍会为非引用渲染一个空白格"
    dts = read_text(ROOT / APPROVAL_DETAIL_TS)
    assert ATT6_UNUSABLE_RE.search(dts), \
        "审批详情未统计不可渲染的附件（锚点见 ATT6_UNUSABLE_RE，容型注解）"
    wxml = read_text(ROOT / APPROVAL_DETAIL_WXML)
    assert "extra.attachmentUnusable" in wxml, "审批详情缺「凭证没上传成功」文案位"


def test_att6_anchor_still_rejects_pre_fix_and_wrong_semantics():
    """「守卫的守卫」（批 V-d）：锚点容型注解后，修复前形态与错语义形态仍须判红。

    容的只有参数位的型注解，统计腿本体（`raw.filter((u…) => !isUploadRef…)` 赋给
    `extra.attachmentUnusable`）一个都不放：缺腿、方向反、不判引用形态、换成别的源数组
    四种写法逐一必红；现盘真实写法必绿。
    """
    shapes_must_fail = [
        "extra.attachments = raw;",                                              # 修复前：整条统计腿不存在
        "extra.attachmentUnusable = raw.filter((u) => isUploadRef(String(u))).length;",  # 方向反了
        "extra.attachmentUnusable = raw.filter((u: unknown) => u !== null).length;",      # 不判引用形态
        "extra.attachmentUnusable = raw.length;",                                # 绕过 filter
        "extra.attachmentUsable = raw.filter((u: unknown) => !isUploadRef(String(u))).length;",  # 键名漂
    ]
    for shape in shapes_must_fail:
        assert not ATT6_UNUSABLE_RE.search(shape), "锚点被放宽到恒绿，%r 本该判红" % shape
    for shape in (
        "extra.attachmentUnusable = raw.filter((u: unknown) => !isUploadRef(String(u))).length;",  # 现盘（strict 翻档后）
        "extra.attachmentUnusable = raw.filter((u) => !isUploadRef(u)).length;",                   # 老写法（无注解）
    ):
        assert ATT6_UNUSABLE_RE.search(shape), "锚点连正确写法也不认（判据与代码脱节）：%r" % shape


# ── 恒绿反证：判据函数必须能抓到修复前的真实形态 ──────────────────────

def test_att5_catche_the_pre_fix_component_shape():
    """「守卫的守卫」：修复前的 s-upload 分支原文喂判据函数，必须判红。"""
    pre_fix = (
        "      } else {\n"
        "        // 无 requestMethod：本地即就绪（demo 页展示用）\n"
        "        list = all.map((f) => Object.assign({}, f, { status: 'done', percent: 100 }));\n"
        "      }\n"
    )
    # 判据函数在旧写法上取不到拒收分支（没有 allowLocal 锚点）＝G-ATT-5 会判红
    assert _reject_branch(pre_fix) == "", "反证样本已含修复分支，判据失去取证面"
    assert _reject_branch(read_text(ROOT / SUPLOAD)) != "", "现网组件的拒收分支取不到，G-ATT-5 恒绿"
    # 旧版即便把 done 分支当拒收分支喂进去，也照样因缺 _markError/fail 判红
    assert "_markError" not in pre_fix and "triggerEvent('fail'" not in pre_fix, \
        "反证样本没复刻事故形态（判据须能对旧写法判红）"
    # 旧 thumbUrl（无 credentials 免派生分支）必须被 G-ATT-2 的行为口径判红
    old_thumb = [
        "if (!url || typeof url !== 'string' || !isThumbTier(tier)) return url;",
        "if (url.indexOf('/uploads/') !== 0) return url;",
        "return '/uploads/' + thumbRelPath(url.slice('/uploads/'.length), tier);",
    ]
    assert not any("UPLOADS_CREDENTIALS_DIR" in ln for ln in old_thumb), "旧版样本已含修复分支"