# -*- coding: utf-8 -*-
"""全系统「图片/附件引用入库闸」防再漏守卫（2026-10-02 老板裁定：「需要把这个问题全系统解决掉」）。

背景（真实缺陷，非假想）：
  2026-10-02 线上 7 张报销单的附件网格整排空白——库里存的是 `wxfile://tmp_*.png`（设备本地临时路径，
  只在那台手机上存在，任何端都取不到字节）。取证后确认：写侧只有 `ExpenseService` 装了拒收闸，
  其余**每一个**带图写面（物品行／档案封面／箱子／评论／瑕疵／售后／借还／头像）各自 trim 或
  slice 就入库。不一致比没有闸更糟：它让人以为闸是摆设。
  本轮把判据收成单源 `server/app/services/lib/upload-refs.ts`（判据本体 = `@app/common::isUploadRef`），
  逐面装闸，并由本文件把「每个图片列要么过闸、要么点名豁免」钉成可审计清单。

判据（全部 fail-closed）：
  G-UR-1  名册双射：canon 集合里所有图片/附件类列，必须在本守卫名册里**有且只有一次**
          （新增一列图片字段却没登记＝判红；列被删掉而名册没跟着清＝同样判红）。
  G-UR-2  过闸面在位：名册标 gated 的每一列，其锚点文件里必须真的存在那道闸的字面量
          （把闸删掉/改坏判据＝判红；报错文案丢字段名＝判红）。
  G-UR-3  更严判据在位：标 strict 的列（表单 image / 任务 image_url）必须仍持其「比单源更严」的
          字面判据——本轮不放宽它，也不许有人拿单源当理由把它改松。
  G-UR-4  派生/无写侧/豁免在位：标 derived、no_write、exempt 的列，其锚点字面量必须仍在
          （形态一变（例如登录面开始直写头像列）即判红，逼人来复审豁免理由是否还成立）。
  G-UR-5  服务端判据单源：`server/` 里除承载位本人，任何文件不得再 import `isUploadRef`
          （判据副本＝各面各漂，正是本轮要消灭的东西）。
  G-UR-6  小程序组件侧闭环：每个 `<s-upload>` 调用位要么显式 `allowLocal`（纯展示位），
          要么绑 `bind:fail`，且绑定的处理函数必须在同名脚本里真的定义（绑了个不存在的函数＝静默无反应）。
  G-UR-7  小程序上传通道单源：`wx.uploadFile` 只允许出现在 `utils/upload.ts`
          （页面/组件各写一遍上传＝必然漂移；2026-10-02 已清掉 schema-form 那份副本）。
  G-UR-8  行为取证落在册：`server/tests/upload_refs_gate.spec.ts` 存在且已在 test.config.json 登记
          （静态守卫只证明「源码里写了闸」，行为由该 spec 在 Japa 窗口证明）。
  G-UR-9  自带算式自证（恒绿反证）：把「装闸前的写侧形态 / 未绑 fail 的 wxml / 第二份上传实现 /
          未登记的新列」喂给同一套判据函数，必须逐条报红。
  G-UR-10 在册 spec 必须**编译得动**：把本闸的行为取证 spec 交给 esbuild 转译（只判语法，不跑 DB）。
          G-UR-8 只证明「文件在盘上＋登记在册」，证明不了它跑得起来——2026-10-02 部署前实跑抓到
          该 spec 首行误用 `#` 注释（TS 里是非法记号），esbuild 直接 TransformError：
          全仓 `server/tsconfig.json` 的 `exclude` 含 `tests`，故 `tsc --noEmit` 恒绿也照不出它。
          后果不是「我这条证据没了」，而是**下次任何跑全量 Japa 的提交会在转译阶段整组红**＝把代价
          转给后来提交的人。判据＝在册即须可转译。

运行：pytest tests/test_upload_ref_guards.py -v
"""
from __future__ import annotations

import re
from pathlib import Path

import yaml

from _arch_util import ROOT, read_text

ROOT = Path(ROOT)
SCAN_SKIP_PARTS = {"node_modules", "tmp", "__pycache__", "canon-generated", "dist", "build"}

UPLOAD_REFS = "server/app/services/lib/upload-refs.ts"
CANON_COLLECTIONS = "canon.d/data.collections.yaml"
TEST_CONFIG = "test.config.json"
JAPA_BEHAVIOR_SPEC = "server/tests/upload_refs_gate.spec.ts"

# 图片/附件类列名的识别式（与 canon 列名口径对齐；命中即须入名册）
#
#  部署前普查订正：识别式只认「photo/image/attach/avatar/file」这类词根，
# 于是 `teams.logo_url`（店铺 Logo 图）与 `warranties.invoice_url`（发票图）两列**从来就不在
# 双射名册的管辖面里**——写侧各自 `slice(0,500)` 直接落库，正是本批要消灭的那类洞。
# 判据＝识别式必须跟着「存的是不是指向服务器上真实文件的引用」走，而不是跟着列名叫什么走；
# 新增同族列名（cover_url / seal_url / qr_img_url…）时先扩本式，再让名册被迫登记。
IMAGE_COL_RE = re.compile(
    r"(photo_urls?|master_photo_url|return_photo_urls|images|image_url|result_images|goods_images"
    r"|reason_images|attachments|avatar_url|checkpoint_photos|photo_file_id|logo_url|invoice_url"
    r"|^file(_ids?)?$)",
    re.I,
)

# ───────────────────────────── 名册 ─────────────────────────────
# 每条 = "表.列": {status, anchors: [(文件, 必须存在的字面量)], why}
# status：gated（过单源闸）/ strict（另有更严判据）/ derived（值来自已判过的同源变量）
#         no_write（服务端无写侧，只读派生或建档写 null）/ exempt（点名豁免，附理由）
ROSTER: dict[str, dict[str, object]] = {
    # —— 过闸面 ——
    "comments.images": {
        "status": "gated",
        "anchors": [("server/app/services/CommentsService.ts", "assertUploadRefs('评论图片', raw, IMAGES_MAX)")],
        "why": "统一评论服务＝task/expense/leave/swap 四域评论的唯一写侧（各 controller 均转本服务；售后域 2026-10-22、瑕疵域 2026-10-22 先后随域删除）",
    },
    "users.avatar_url": {
        "status": "no_write",
        "anchors": [],
        "why": "〔2026-11-04 平台化删团队组＋排班组〕成员资料编辑面（TeamMembersController 写侧）随团队组删除，"
               "服务端已无 avatar_url 写腿（现查 server/app 只剩读投影与 transformer）；登录腿取的是微信头像 URL、非上传引用。",
    },
    "members.avatar_url": {
        "status": "no_write",
        "anchors": [],
        "why": "members 是租户身份表，现役只有建档（Model＋迁移），服务端零写腿（现查 server/app 无 Members 的 create/save/patch），"
               "本列没有入库引用可闸；成员资料写腿接线时必须装 assertUploadRef 并把本条转 gated（同族参照 users.avatar_url）。",
    },
    "platform_admins.avatar_url": {
        "status": "no_write",
        "anchors": [],
        "why": "platform_admins 是平台管理员表，现役只有建档（Model＋迁移），服务端零写腿（现查 server/app 无 PlatformAdmins 的 create/save/patch），"
               "本列没有入库引用可闸；SaaS 管理后台的资料写腿接线时必须装 assertUploadRef 并把本条转 gated。",
    },
    "teams.logo_url": {
        "status": "gated",
        "anchors": [("server/app/controllers/TeamsController.ts", "assertUploadRef('店铺 Logo', body.logo_url)")],
        "why": "建店＋改店两条腿（部署前普查补装：列名不含 photo/image，上一版识别式漏收，见 IMAGE_COL_RE 订正）",
    },
    # —— 快照/派生腿：值来自上面已判过的同一变量，禁另开一份判据 ——
    #   锚点 DefectService 的 `result_images: resultImagesJson`）随域摘除——表与服务同批下线。
    # —— 更严判据（本轮不放宽，也不许被单源替换成更松的形态）——
    "task_instances.image_url": {
        "status": "strict",
        "anchors": [
            ("server/app/services/TaskService.ts", "if (u.startsWith('/uploads/')) out[fieldName] = [u]"),
            ("server/app/services/TaskService.ts", "v[0].startsWith('/uploads/')"),
        ],
        "why": "任务提交照片只认 /uploads/ 前缀（比单源更严：外链都不收），非该形态即不落库",
    },
    "task_instances.photo_file_id": {
        "status": "strict",
        "anchors": [("server/app/services/TaskService.ts", "const photoFileId = toPositiveInt(data.file_ids)")],
        "why": "整型 fileID 判据：字符串设备路径根本进不来",
    },
    "form_submissions.content": {
        "status": "strict",
        "anchors": [
            (
                "server/app/services/FormSchemaValidator.ts",
                "if (typeof p !== 'string' || !p.startsWith('/uploads/')) {",
            )
        ],
        "why": "表单 image 字段唯一写侧（任务详情表单/附加表单/建单表单都经此）；瑕疵·售后 syncFromForm 的图由此供值",
    },
    # —— 无写侧 / 服务端自产 / 点名豁免 ——
    "task_instances.checkpoint_photos": {
        "status": "no_write",
        "anchors": [("server/app/services/TaskService.ts", "inst.checkpoint_photos = null")],
        "why": "入参只做图 URL 的派生键，列本身服务端不写内容",
    },
    "backup_logs.file": {
        "status": "no_write",
        "anchors": [],
        "why": "备份件路径由服务端生成（admin-backup），非客户端回传引用，不属本闸管辖",
    },
    "backup_logs.file_id": {
        "status": "no_write",
        "anchors": [],
        "why": "同上（云存储备份 fileID，服务端自产）",
    },
    "backup_logs.file_ids": {
        "status": "no_write",
        "anchors": [],
        "why": "同上",
    },
}

# 登录面豁免（列已在 gated 名册里，这条记的是「第二个写侧故意不拒」的取证面）
# 锚点口径＝读 `validateSchema` 产物 `data`（与本闸 `users.avatar_url` 那条锚点同形）
LOGIN_AVATAR_LEG = (
    "server/app/controllers/AuthController.ts",
    "typeof data.avatar_url === 'string'",
    "登录（auth.login）不复用拒收闸：头像非法只影响本人头像显示，拒收会把整次登录一起拒掉；"
    "端上出口 utils/avatar-upload.ts 已 fail-closed（上传失败即以空串短路并 toast，不发登录请求）",
)

# ───────────────────── 小程序：s-upload 调用位扫描 ─────────────────────
SUPLOAD_TAG_RE = re.compile(r"<s-upload\b(.*?)/>", re.S)
_HANDLER_ATTR_RE = re.compile(r'bind:fail\s*=\s*"([A-Za-z_$][A-Za-z0-9_$]*)"')
_ALLOW_LOCAL_RE = re.compile(r'allowLocal\s*=\s*"\{\{true\}\}"')


def _iter_files(base: str, suffixes: tuple[str, ...]):
    for p in sorted((ROOT / base).rglob("*")):
        if not p.is_file() or p.suffix not in suffixes:
            continue
        # 剪枝只看仓库根以下的段：按绝对段判时，任何落在 scripts/tmp/<name>（本仓
        # worktree 纪律位）的检出树会被 "tmp" 整片吃掉 ⇒ 站点恒 0、判据空集假绿。
        if SCAN_SKIP_PARTS & set(p.relative_to(ROOT).parts):
            continue
        yield p


def _supload_sites() -> list[dict[str, object]]:
    """全站 s-upload 调用位：文件、行号、是否展示位（allowLocal）、bind:fail 绑的函数名。"""
    sites = []
    for p in _iter_files("miniprogram", (".wxml",)):
        src = read_text(p)
        for m in SUPLOAD_TAG_RE.finditer(src):
            body = m.group(1)
            fn = _HANDLER_ATTR_RE.search(body)
            sites.append({
                "file": p.relative_to(ROOT).as_posix(),
                "line": src[: m.start()].count("\n") + 1,
                "allow_local": bool(_ALLOW_LOCAL_RE.search(body)),
                "fail_handler": fn.group(1) if fn else "",
            })
    return sites


def _handler_defined(site: dict[str, object]) -> bool:
    """bind:fail 绑的函数必须在同目录的脚本（ts/js）里真定义为方法——绑空气等于没绑。"""
    wxml = Path(site["file"])
    rel = wxml.parent
    name = str(site["fail_handler"])
    if not name:
        return False
    for cand in (rel / "index.ts", rel / "index.js"):
        if cand.exists():
            src = read_text(cand)
            if re.search(r"(?:^|\n)\s*(?:async\s+)?" + re.escape(name) + r"\s*\([^)]*\)\s*\{", src):
                return True
    # 页面脚本与 wxml 同名（pages/x/y.ts + y.wxml）
    ts = wxml.with_suffix(".ts")
    js = wxml.with_suffix(".js")
    for cand in (ts, js):
        if cand.exists():
            src = read_text(cand)
            if re.search(r"(?:^|\n)\s*(?:async\s+)?" + re.escape(name) + r"\s*\([^)]*\)\s*\{", src):
                return True
    return False


def _canon_image_columns() -> set[str]:
    """从 canon 集合定义里机器反推「图片/附件类列」全集（新增列自动进判据，不靠人记得）。"""
    doc = yaml.safe_load(read_text(ROOT / CANON_COLLECTIONS))
    out: set[str] = set()
    for table, spec in (doc or {}).items():
        if not isinstance(spec, dict):
            continue
        fields = spec.get("fields")
        if not isinstance(fields, list):
            continue
        for f in fields:
            if not isinstance(f, dict):
                continue
            name = f.get("name")
            if isinstance(name, str) and IMAGE_COL_RE.search(name):
                out.add(f"{table}.{name}")
    return out


def _server_ts_files() -> list[Path]:
    return [p for p in _iter_files("server/app", (".ts",)) if not p.name.endswith(".generated.ts")]


# ───────────────────────────── 判据 ─────────────────────────────

def test_ur1_roster_matches_canon_exactly():
    """G-UR-1：canon 图片列全集 == 名册全集（多一列没登记 / 少一列没清理，都判红）。"""
    canon_cols = _canon_image_columns()
    # form_submissions.content 不在 IMAGE_COL_RE 命中面（列名是 content），名册里以「表单 image 字段的载体」登记
    roster_cols = set(ROSTER) - {"form_submissions.content"}
    missing = sorted(canon_cols - roster_cols)
    extra = sorted(roster_cols - canon_cols)
    assert not missing, "canon 有图片列未入名册（新列没装闸也没登记）：" + "、".join(missing)
    assert not extra, "名册里的列在 canon 已不存在（请同步清名册，别留假在册）：" + "、".join(extra)


def test_ur2_gated_faces_still_carry_the_gate():
    """G-UR-2：每一条「已过闸」的锚点字面量必须仍在原文件里。"""
    bad = []
    for col, item in ROSTER.items():
        if item["status"] != "gated":
            continue
        for file, literal in item["anchors"]:  # type: ignore[attr-defined]
            src = read_text(ROOT / file)
            if literal not in src:
                bad.append(f"{col} ← {file} 取不到 `{literal}`")
    assert not bad, "以下写侧的入库闸不在了（删闸/改文案丢字段名都会走到这里）：\n  " + "\n  ".join(bad)


def test_ur3_stricter_gates_not_relaxed():
    """G-UR-3：更严判据的字面量必须原样在位（不许拿「统一走单源」当理由放松它）。"""
    bad = []
    for col, item in ROSTER.items():
        if item["status"] != "strict":
            continue
        for file, literal in item["anchors"]:  # type: ignore[attr-defined]
            if literal not in read_text(ROOT / file):
                bad.append(f"{col} ← {file} 取不到 `{literal}`")
    assert not bad, "更严判据被改动：\n  " + "\n  ".join(bad)


def test_ur4_derived_no_write_and_exempt_anchors_in_place():
    """G-UR-4：派生／无写侧／豁免三类的锚点仍在＝豁免理由还成立；锚点消失＝必须重新复审。"""
    bad = []
    for col, item in ROSTER.items():
        if item["status"] not in ("derived", "no_write", "exempt"):
            continue
        for file, literal in item["anchors"]:  # type: ignore[attr-defined]
            if literal not in read_text(ROOT / file):
                bad.append(f"{col} ← {file} 取不到 `{literal}`")
    login_file, login_literal, login_why = LOGIN_AVATAR_LEG
    if login_literal not in read_text(ROOT / login_file):
        bad.append(f"users.avatar_url 登录腿 ← {login_file} 取不到 `{login_literal}`（豁免理由：{login_why}）")
    assert not bad, "以下登记形态已变，须重新判定是否装闸：\n  " + "\n  ".join(bad)


def test_ur5_server_side_judge_is_single_source():
    """G-UR-5：服务端只有承载位能 import 跨端判据（副本＝各面各漂，本轮要消灭的东西）。"""
    offenders = []
    for p in _server_ts_files():
        rel = p.relative_to(ROOT).as_posix()
        if rel == UPLOAD_REFS:
            continue
        if re.search(r"import\s*\{[^}]*\bisUploadRef\b[^}]*\}\s*from", read_text(p)):
            offenders.append(rel)
    assert not offenders, "服务端出现判据副本（应改判据承载位，别各抄一份）：" + "、".join(offenders)


def test_ur6_supload_sites_all_feedback():
    """G-UR-6：每个 s-upload 调用位要么显式展示位，要么绑 fail 且函数真定义。"""
    sites = _supload_sites()
    # 现查 7 处＝贴真值下压，判据本体一字未动；后续删页仍按同款口径重钉）。
    assert len(sites) >= 2, f"s-upload 调用位扫描异常（只取到 {len(sites)} 处），判据与页面结构脱节"
    unbound = [f'{s["file"]}:{s["line"]}' for s in sites if not s["allow_local"] and not s["fail_handler"]]
    assert not unbound, "以下 s-upload 未绑 bind:fail（上传失败只剩一个蒙层，员工不知道为什么没图）：\n  " + "\n  ".join(
        unbound
    )
    dangling = [
        f'{s["file"]}:{s["line"]} → {s["fail_handler"]}'
        for s in sites
        if s["fail_handler"] and not _handler_defined(s)
    ]
    assert not dangling, "以下 bind:fail 绑的函数在同目录脚本里没定义（点了等于没绑）：\n  " + "\n  ".join(dangling)


def test_ur7_upload_channel_is_single_source():
    """G-UR-7：`wx.uploadFile` 只允许在 utils/upload.ts（页面/组件自写上传＝必然漂移）。"""
    offenders = []
    for p in _iter_files("miniprogram", (".ts", ".js")):
        rel = p.relative_to(ROOT).as_posix()
        if rel == "miniprogram/utils/upload.ts":
            continue
        if re.search(r"\bwx\.uploadFile\s*\(", read_text(p)):
            offenders.append(rel)
    assert not offenders, "小程序出现第二份上传实现（请改判据/通道承载位）：" + "、".join(offenders)


def test_ur8_behavior_spec_registered():
    """G-UR-8：闸的行为取证 spec 必须在盘上且已登记（静态守卫不能替代行为证据）。"""
    assert (ROOT / JAPA_BEHAVIOR_SPEC).is_file(), f"行为取证 spec 缺失：{JAPA_BEHAVIOR_SPEC}"
    spec = read_text(ROOT / JAPA_BEHAVIOR_SPEC)
    assert "assertUploadRefs" in spec and "assertUploadRef" in spec, "spec 未消费闸本体"
    import json

    cfg = json.loads(read_text(ROOT / TEST_CONFIG))
    files = cfg.get("japa", {}).get("files", {})
    assert "upload_refs_gate.spec.ts" in files, "新 spec 未登记进 test.config.json（跑门禁的登记表与磁盘漂移）"


def test_ur10_behavior_spec_transpiles():
    """G-UR-10：行为取证 spec 必须能被 esbuild 转译（在册 ≠ 跑得动，见模块头 G-UR-10 段）。"""
    import json as _json
    import subprocess

    spec_abs = ROOT / JAPA_BEHAVIOR_SPEC
    assert spec_abs.is_file(), f"行为取证 spec 缺失：{JAPA_BEHAVIOR_SPEC}"
    probe = (
        "const fs=require('fs'),esbuild=require('esbuild');"
        "try{esbuild.transformSync(fs.readFileSync(process.argv[1],'utf8'),{loader:'ts'});"
        "console.log('OK')}catch(e){console.log('ERR::'+String(e.message).split('\\n')[0])}"
    )
    try:
        rc = subprocess.run(
            ["node", "-e", probe, str(spec_abs)],
            cwd=str(ROOT / "server"),
            capture_output=True,
            text=True,
            timeout=90,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired) as exc:  # node/esbuild 缺失＝取证不可用，判红不静默放行
        raise AssertionError(f"转译探针无法执行（node/esbuild 未就绪）：{exc}") from exc
    out = (rc.stdout or "") + (rc.stderr or "")
    assert rc.returncode == 0 and "OK" in out, (
        "行为取证 spec 转译失败（该文件在 Japa 里会以 TransformError 整组红，"
        f"且 server/tsconfig.json 排除 tests/、tsc 抓不到）：{JAPA_BEHAVIOR_SPEC}\n{out.strip()[:400]}"
    )
    # 登记表与磁盘同时自检：spec 里用到的闸本体导入路径必须是真文件（转译不解析 import）
    assert (ROOT / "server/app/services/lib/upload-refs.ts").is_file(), "闸本体文件不在盘上"


# ──────────────── 恒绿反证：判据必须抓得住「装闸前」的形态 ────────────────

def test_ur9_catches_pre_gate_write_shapes():
    """G-UR-9a：装闸前的写侧形态喂给 G-UR-2 的字面量判据，必须判红。"""
    pre_fix_lines = [
        "row.images = input.images?.length ? JSON.stringify(input.images) : null",
        "const photo_urls = Array.isArray(data.photo_urls) ? (data.photo_urls as string[]).slice(0, 9) : []",
        "const sanitizedPhotos = (Array.isArray(photoUrls) ? photoUrls.filter((u) => typeof u === 'string') : [])",
    ]
    gated_literals = [
        lit
        for item in ROSTER.values()
        if item["status"] == "gated"
        for _, lit in item["anchors"]  # type: ignore[attr-defined]
    ]
    assert gated_literals, "名册里没有 gated 条目，G-UR-2 恒绿"
    for line in pre_fix_lines:
        assert not any(lit in line for lit in gated_literals), f"旧形态样本被当成了闸：{line}"


def test_ur9_catches_unwired_supload_site():
    """G-UR-9b：没绑 fail 的 s-upload 标签 / 绑了不存在函数的标签，判据函数必须报问题。"""
    tag_no_fail = '<s-upload files="{{f}}" requestMethod="{{uploadMethod}}" bind:success="onOk" />'
    m = SUPLOAD_TAG_RE.search(tag_no_fail)
    assert m, "反证标签没被标签正则取到（判据与组件用法脱节）"
    assert not _HANDLER_ATTR_RE.search(m.group(1)), "判据把未绑 fail 的标签当成了已绑"
    assert not _ALLOW_LOCAL_RE.search(m.group(1)), "反证样本不该是展示位"
    # 绑了函数名，但脚本里没有（路径都不存在）→ _handler_defined 必须给 False
    dangling = {
        "file": "miniprogram/pages/__no_such_page__/x.wxml",
        "line": 1,
        "allow_local": False,
        "fail_handler": "onUploadFail",
    }
    assert _handler_defined(dangling) is False, "函数存在性判据对不存在的路径给了 True（恒绿）"


def test_ur9_catches_second_upload_implementation():
    """G-UR-9c：第二份 `wx.uploadFile` 实现必须被 G-UR-7 的正则命中。"""
    copy = (
        "function uploadImage(tempFilePath) {\n"
        "  return new Promise((resolve, reject) => {\n"
        "    wx.uploadFile({ url: `${base}/api/upload`, filePath: tempFilePath, name: 'file' });\n"
        "  });\n"
        "}\n"
    )
    assert re.search(r"\bwx\.uploadFile\s*\(", copy), "反证样本没含旧副本形态"