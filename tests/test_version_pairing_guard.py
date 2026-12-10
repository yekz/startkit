# -*- coding: utf-8 -*-
"""三端版本对账守卫（P2-23 ③，2026-10-02）。

判什么：
  1. **体验版号两处逐字相等**：`canon.d/deploy.yaml currentExperienceVersion`（SSOT）
     == `miniprogram/version.ts` 的 version。此前两处只靠 deploy.sh 单向回写串起来，
     **全仓零测试覆盖**——手工改任一侧（或回写笔漏 commit）照绿，即「三端版本比对」
     名存实亡。本条把这条线钉成机器闸。
  2. **后台版本闸接线在册**（P2-23 ①）：构建戳注入插件 + 登录/挂载双触发点 + 顶栏角标
     任一被摘掉即红（闸失效通常是静默的，不红就没人发现）。
  3. **版本轴定性有单源文档**：三端 `package.json` 的 version 与体验版号**刻意解耦**
     （内部包版本轴），这条定性必须写在 `docs/system/术语与版本.md`，否则每批都要重新
     争论「为什么后端还是 1.0.0」。

不判什么：SRV/ADMIN 自身的对外版本身份（本批老板裁「甲·前端自检」＝零服务端改动，
后端不自报版本；现网 release 身份 = `deploy-ecs.sh` 的 releases/<ts> 目录 ＋
deploy.yaml 的 srvCommit，由 tests/test_deploy_commit_pairing.py 对账，本文件不重复）。
"""
import os
import re
import sys

import yaml

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT, read_text  # noqa: E402

_YAML = os.path.join(ROOT, "canon.d", "deploy.yaml")
_MP_VERSION = os.path.join(ROOT, "miniprogram", "version.ts")
_VITE = os.path.join(ROOT, "admin-web", "vite.config.ts")
_GATE = os.path.join(ROOT, "admin-web", "src", "utils", "version-gate.ts")
_AUTH = os.path.join(ROOT, "admin-web", "src", "teams", "auth.ts")
_LAYOUT = os.path.join(ROOT, "admin-web", "src", "layouts", "AdminLayout.vue")
_TERMS = os.path.join(ROOT, "docs", "system", "术语与版本.md")

_VER_RE = re.compile(r'^\s*version:\s*"([0-9.]+)"', re.M)
_EXP_RE = re.compile(r"content:\s*buildStamp\(\)")


def canon_experience_version():
    """SSOT：deploy.yaml 的体验版号。"""
    with open(_YAML, encoding="utf-8") as f:
        return str(yaml.safe_load(f)["currentExperienceVersion"])


def mp_version_literal():
    """miniprogram/version.ts 里写死的 version 字面量。"""
    m = _VER_RE.search(read_text(_MP_VERSION))
    assert m, "miniprogram/version.ts 未匹配到 `version: \"x.y.z\"` 字面量（文件形态变了？）"
    return m.group(1)


def check_version_pairing(canon_value, mp_value):
    """纯函数便于自证：返回违规描述列表，空 = 对账通过。"""
    errs = []
    if not re.match(r"^\d+\.\d+\.\d+$", str(canon_value)):
        errs.append("canon 体验版号非 x.y.z 形态: %r" % canon_value)
    if str(canon_value) != str(mp_value):
        errs.append(
            "体验版号两处不等：canon.d/deploy.yaml=%s != miniprogram/version.ts=%s"
            "（deploy.sh 回写只串单向，任一侧手改/漏 commit 即此形态）" % (canon_value, mp_value)
        )
    return errs


def test_体验版号两处逐字相等():
    assert not check_version_pairing(canon_experience_version(), mp_version_literal())


def test_对账守卫未失效_不等样本必被拦():
    """反例自证：守卫不是恒真（同族纪律见 test_batch_c_guard.py 的「守卫未失效」条）。"""
    errs = check_version_pairing("1.0.18", "1.0.17")
    assert len(errs) == 1 and "两处不等" in errs[0], errs
    assert check_version_pairing("1.0.18", "1.0.18") == []
    assert any("x.y.z" in e for e in check_version_pairing("v1.0", "1.0.18"))


# ── P2-23 ①：后台版本闸接线在册 ─────────────────────────────────────────────

def test_构建戳注入插件在册且只在生产构建生效():
    src = read_text(_VITE)
    assert "name: 'app-build-stamp'" in src, "vite 缺构建戳注入插件（版本闸失去判据来源）"
    assert "apply: 'build'" in src, "构建戳插件必须 apply: 'build'，否则 dev 也注入会让闸在本地误报"
    assert _EXP_RE.search(src), "注入的 meta 必须是 content={buildStamp()} 形态"
    assert "name: 'app-build'" in src, "meta 的 name 须为 app-build（version-gate.ts 按它解析）"


def test_版本闸在登录口与挂载点双触发():
    gate = read_text(_GATE)
    assert "no-store" in gate, "现役 index.html 必须 no-store 拉取，否则比的是自己的缓存 ⇒ 闸恒绿"
    assert "app-build" in gate
    auth = read_text(_AUTH)
    assert "void checkReleaseDrift()" in auth, "登录收尾未触发版本闸（P2-23 ① 的主诉求点）"
    layout = read_text(_LAYOUT)
    assert "void checkReleaseDrift()" in layout, "刷新/重开带旧 token 进入时无登录口，须靠挂载点补判"


def test_顶栏版本角标在册():
    layout = read_text(_LAYOUT)
    assert "buildBadge" in layout, "顶栏版本角标被摘（老板要的版本可见位）"
    assert "localBuildStamp()" in layout, "角标须读所载包构建戳"


# ── P2-23 ③：版本轴定性单源 ────────────────────────────────────────────────

def test_版本轴定性写在术语与版本档():
    src = read_text(_TERMS)
    for kw in ("体验版号", "package.json", "test_version_pairing_guard.py"):
        assert kw in src, f"docs/system/术语与版本.md 缺「{kw}」——版本轴定性必须先有权威源，禁散文化到各批"


def test_三端内部包版本轴不跟体验版号():
    """定性校验：三端 package.json 若被「顺手」改成体验版号，本条即红（两轴解耦是裁定，不是巧合）。"""
    import json

    versions = {}
    for rel in (
        os.path.join("server", "package.json"),
        os.path.join("admin-web", "package.json"),
        os.path.join("packages", "common", "package.json"),
    ):
        with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
            versions[rel] = json.load(f)["version"]
    exp = canon_experience_version()
    drift = [rel for rel, v in versions.items() if v == exp]
    assert not drift, f"内部包版本轴被写成体验版号 {exp}（{drift}）——两轴解耦，见 术语与版本.md"
