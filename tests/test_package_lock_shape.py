# -*- coding: utf-8 -*-
"""Q2 乙 三端 package-lock 的 `@app/common` 锁形单一口径守卫（2026-10-03 批 Q2 乙）。

一句话：`server/`／`admin-web/`／`miniprogram/` 三把锁里 `@app/common` 必须是 npm 默认的
**link 形**，且 `ensure-deps.sh` 动手刷新副本那一路必须带 `--no-save`。两枚判据钉的是同一个缺陷
的两面＝**锁形会被「谁最后跑 npm」翻面，而翻面本身一声不响**。

## 为什么取 link 形（老板 2026-10-03 裁 Q2 乙）
  · 磁盘真相＝三端 `node_modules/@app/common` 现为**符号链接**（npm 默认装出来的形状），
    而入库的三把锁写的是 copy 形（`version` + `resolved: "file:…"`）＝锁与磁盘长期不一致；
  · link 形＝npm **不带任何旗标**时的自产形状。取它作单一口径意味着任何一次普通
    `npm install` 都不再改动这三把锁；反向统一成 copy 形则要求所有安装路径都带
    `--install-links=true`＝把「打包要实体拷贝」这一运行期约束泄漏进名册。
  · 实体化仍然必需（小程序打包不认软链），但那是**运行期动作**＝
    `--install-links=true --no-save`：只落磁盘、不回写名册。

## 三档探针对照（净态最小假仓库＋真 npm 11.11.0，2026-10-03 实跑，本守卫的口径来源）
  A 默认 `npm install` → 磁盘软链 ＋ 锁 link 形（`resolved: "../lib/dep", "link": true`）；
  B `--install-links=true --no-save` → 磁盘**实体拷贝** ＋ 锁**保持** link 形；
  C `--install-links=true`（无 `--no-save`）→ 磁盘实体拷贝 ＋ 锁翻成 copy 形
    （`"version": "1.0.0", "resolved": "file:../lib/dep"`）＝ G1b 记录的那次翻面。
⇒ `--no-save` 不是装饰，是 B 与 C 的唯一差别；该位的判据钉在 `tests/test_ensure_deps.py`
（e1／e4 钉「打印给人照抄的那行」，e6 钉「脚本自己跑的那条」），本档钉锁本身。

## 四条判据
  ① 三把锁在位、可 `json.load`、`lockfileVersion` 为 3、根条目对 `@app/common` 的声明为
     `file:../packages/common`（声明侧不动，只校锁形与声明对得上）；
  ② `packages["node_modules/@app/common"]` 键集合**恰为** `{resolved, link}`、
     `resolved` 逐字等于 `../packages/common`（**不得带 `file:` 前缀**）、`link` 为 `True`；
  ③ 链接目标条目 `packages["../packages/common"]` 在位、`name` 为 `@app/common`、
     `version` 与源包 `packages/common/package.json` **现读逐字相等**
     （防锁里钉死旧版本号；`engines` 等附带字段不钉＝源包改 engines 时 npm 本就该重写锁）；
  ④ 三把锁内**不得再出现任何** `"resolved": "file:…"` 形态
     （防第二条 `file:` 依赖沿用旧口径混进名册）。

## 守卫的守卫（②③④ 逐个证红／证放，不靠「正形绿」推「反形红」）
copy 形必拦／缺 `link` 必拦／`resolved` 带 `file:` 前缀必拦／多挂 `version`·`engines` 必拦／
`link` 非 `True`（缺省或字符串 `"true"`）必拦／目标条目缺席必拦／目标版本与源包不符必拦／
根声明缺失必拦／锁文件缺席必拦／锁内混入一条 copy 形样本必拦；正形与「源包 engines 变了」
一律必放（后者不属本判据，钉死它＝给下次正常升级埋一枚假红）。

零 npm、零 DB、只读四个 JSON 文件；单次全跑 <0.2s。
"""
import collections
import json
import os
import shutil
import tempfile

import pytest

from _arch_util import ROOT

ENDS = ("server", "admin-web", "miniprogram")
PKG = "@app/common"
NODE_KEY = "node_modules/@app/common"
TARGET_REL = "../packages/common"
SRC_PKG_JSON = os.path.join(ROOT, "packages", "common", "package.json")


def _load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def source_version():
    return _load(SRC_PKG_JSON)["version"]


def _check_entries(pk, src_version):
    """判据②③：只看两条 app 条目本身，返回问题清单（空＝通过）。"""
    problems = []
    node = pk.get(NODE_KEY)
    if node is None:
        problems.append("缺条目：%s" % NODE_KEY)
    else:
        if list(node.keys()) != ["resolved", "link"]:
            problems.append(
                "%s 键集合须恰为 [resolved, link]，现为 %s（copy 形＝npm 带 --install-links "
                "且不带 --no-save 时写下的形状）" % (NODE_KEY, sorted(node.keys())))
        if node.get("resolved") != TARGET_REL:
            problems.append("%s.resolved 须逐字为 %r，现为 %r"
                            % (NODE_KEY, TARGET_REL, node.get("resolved")))
        if node.get("link") is not True:
            problems.append("%s.link 须为布尔 true，现为 %r" % (NODE_KEY, node.get("link")))

    sibling = pk.get(TARGET_REL)
    if sibling is None:
        problems.append("缺链接目标条目：%r（npm 写 link 形时必同时写这条）" % TARGET_REL)
    else:
        if sibling.get("name") != PKG:
            problems.append("%r 的 name 须为 %r，现为 %r" % (TARGET_REL, PKG, sibling.get("name")))
        if sibling.get("version") != src_version:
            problems.append("%r 的 version 须与源包现读值一致（%r），现为 %r"
                            % (TARGET_REL, src_version, sibling.get("version")))
    return problems


def _check_file_resolved_leak(pk):
    """判据④：锁里任何条目都不得再有 `resolved` 以 file: 开头。"""
    leaks = sorted(k for k, v in pk.items()
                   if isinstance(v, dict) and str(v.get("resolved", "")).startswith("file:"))
    return ["以下条目仍是 file: 形态（须统一到 link 形）：%s" % "、".join(leaks)] if leaks else []


def check_lock(path, src_version):
    """跑完 ①②③④，返回问题清单（空＝该端锁形合规）。"""
    if not os.path.isfile(path):
        return ["锁文件缺席：%s" % path]
    try:
        doc = _load(path)
    except ValueError as exc:
        return ["锁文件不是合法 JSON：%s（%s）" % (path, exc)]
    problems = []
    if doc.get("lockfileVersion") != 3:
        problems.append("lockfileVersion 须为 3，现为 %r" % doc.get("lockfileVersion"))
    pk = doc.get("packages")
    if not isinstance(pk, dict):
        return problems + ["缺 packages 段"]
    declared = (pk.get("", {}).get("dependencies", {}) or {}).get(PKG)
    if declared != "file:%s" % TARGET_REL:
        problems.append("根条目对 %s 的声明须为 %r，现为 %r"
                        % (PKG, "file:%s" % TARGET_REL, declared))
    problems += _check_entries(pk, src_version)
    problems += _check_file_resolved_leak(pk)
    return problems


def lock_paths():
    return [os.path.join(ROOT, e, "package-lock.json") for e in ENDS]


# --------------------------------------------------------------------------- 真判据

def test_三端锁的_app_common_都是_link_形():
    """①②③④ 逐端跑：任何一条不合即红，且报错须点名是哪端哪条。"""
    src_version = source_version()
    bad = {}
    for path in lock_paths():
        problems = check_lock(path, src_version)
        if problems:
            bad[os.path.relpath(path, ROOT)] = problems
    assert not bad, "@app/common 锁形不合规：\n%s" % "\n".join(
        "%s：%s" % (k, "；".join(v)) for k, v in sorted(bad.items()))


def test_三端锁形逐字相同():
    """三端口径必须**一致**——只校「各自合规」会漏掉一端漂到另一种形状而仍合规的形。"""
    forms = set()
    for path in lock_paths():
        pk = _load(path)["packages"]
        forms.add(json.dumps([pk.get(NODE_KEY), pk.get(TARGET_REL)], sort_keys=True))
    assert len(forms) == 1, "三端 app 锁形出现分叉，现 %d 种：\n%s" % (
        len(forms), "\n".join(sorted(forms)))


def test_源包版本号变了锁须跟着走():
    """③ 的版本比对取**现读**值：拿假版本号去校真锁必须红（防空转＝恒真判据）。"""
    real = source_version()
    for path in lock_paths():
        assert _load(path)["packages"][TARGET_REL]["version"] == real
        assert check_lock(path, src_version="9.9.9-not-the-source") != [], \
            "版本比对不认现读值＝该判据对真实升级零感知"


# ------------------------------------------------------------------- 守卫的守卫

def _copy_real_lock_into_tmp(tmp, name):
    dst = os.path.join(tmp, name + ".package-lock.json")
    shutil.copy(lock_paths()[0], dst)
    return dst


def _mutate(path, mutate):
    doc = _load(path)
    mutate(doc["packages"])
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
        f.write("\n")
    return doc


def test_真npm写的link形_必放():
    """把 npm 自己在探针树里写出的那条 link 形原样贴回锁里 → 必须零问题（正形对照）。"""
    tmp = tempfile.mkdtemp(prefix="app-lock-shape-")
    try:
        path = _copy_real_lock_into_tmp(tmp, "server")
        npm_written = collections.OrderedDict([
            ("resolved", TARGET_REL),
            ("link", True),
        ])
        _mutate(path, lambda pk: pk.update({NODE_KEY: npm_written}))
        assert check_lock(path, source_version()) == []
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


@pytest.mark.parametrize("label,mutate", [
    ("copy 形（npm 带 --install-links 不带 --no-save 写下的形状）",
     lambda pk: pk.update({NODE_KEY: {"version": "0.1.0", "resolved": "file:%s" % TARGET_REL}})),
    ("缺 link 旗标",
     lambda pk: pk.update({NODE_KEY: {"resolved": TARGET_REL}})),
    ("resolved 仍带 file: 前缀",
     lambda pk: pk.update({NODE_KEY: {"resolved": "file:%s" % TARGET_REL, "link": True}})),
    ("link 形里多挂了 version（半翻面）",
     lambda pk: pk.update({NODE_KEY: {"version": "0.1.0", "resolved": TARGET_REL, "link": True}})),
    ("link 写成字符串 true",
     lambda pk: pk.update({NODE_KEY: {"resolved": TARGET_REL, "link": "true"}})),
    ("条目整枚缺席",
     lambda pk: pk.pop(NODE_KEY, None)),
    ("链接目标条目缺席（只翻一半）",
     lambda pk: pk.pop(TARGET_REL, None)),
    ("链接目标 name 不符",
     lambda pk: pk[TARGET_REL].update({"name": "@app/other"})),
    ("根声明换成 registry 版本（脱离 file: 口径）",
     lambda pk: pk[""]["dependencies"].update({PKG: "^0.1.0"})),
    ("混进第二条 file: 依赖（判据④）",
     lambda pk: pk.update({"node_modules/@app/other":
                          {"version": "1.0.0", "resolved": "file:../packages/other"}})),
])
def test_十种坏形_逐个必拦(label, mutate):
    """mutation：每种坏形单独贴进真锁副本都必须判红，且报错点名到具体条目。"""
    tmp = tempfile.mkdtemp(prefix="app-lock-mut-")
    try:
        path = _copy_real_lock_into_tmp(tmp, "server")
        _mutate(path, mutate)
        problems = check_lock(path, source_version())
        assert problems, "坏形未被拦＝该判据空转（%s）" % label
        assert any((NODE_KEY in p) or (TARGET_REL in p) or ("file:" in p) or ("声明" in p)
                   for p in problems), \
            "报错没点名到条目（%s）：%s" % (label, problems)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_源包engines变化_不该由本守卫判红():
    """判据③ 只钉 name／version：engines 属源包→npm 重写锁的正常升级面，钉死它＝埋假红。"""
    tmp = tempfile.mkdtemp(prefix="app-lock-eng-")
    try:
        path = _copy_real_lock_into_tmp(tmp, "server")
        _mutate(path, lambda pk: pk[TARGET_REL].update({"engines": {"node": ">=99.0.0"}}))
        assert check_lock(path, source_version()) == [], \
            "engines 漂移被判红＝把正常升级动作钉成了假红"
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_锁文件缺席_必拦():
    """① 的缺席面：路径不存在不得静默放行（三端少一把锁的坏形）。"""
    assert check_lock(os.path.join(tempfile.gettempdir(), "app-no-such-lock.json"),
                      source_version()) != []


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))
