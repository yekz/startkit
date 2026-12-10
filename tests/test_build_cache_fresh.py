# -*- coding: utf-8 -*-
"""ARCH-10 .build 编译缓存守卫（tests/test_build_cache_fresh.py，2026-08-26 建）。

背景（审计 §2.5 ARCH-10）：`.build` 缓存新鲜度此前靠「源码 mtime 与产物 mtime 比较」，
历史上 3 类 bug（08-19 并发 tsc 竞态、08-21 跑旧实现、08-23 孤儿产物强制重编）。
重构后：新鲜度 = **manifest 内容 hash**（manifest.key === 当前 key；mtime 不再参与），
并发由 `.build/.lock` 文件锁互斥；逃生口 `MP_NO_CACHE=1` / `MP_REBUILD=1`。

本守卫经 `node -e require('./tests/miniprogram/build-cache')` 探针验证**纯函数口径**
（build-cache.js 与 harness.js 共用同一模块，探针无 harness 副作用、不写仓库、不跑 tsc）：
  ① 篡改源码 hash 样本必须改变 key（防「key 不敏感 → 缓存永不失效」空壳）；
  ② 伪 manifest 篡改（key 不匹配）必须判不新鲜（fail-closed：宁重编不误判新鲜）；
  ③ 合法 manifest（key 匹配）判新鲜；非法 JSON / 版本不符 / 缺 key 判不新鲜；
  ④ collectSourceEntries 只收 .ts（静态资源不入 key，与 syncStaticAssets 解耦）。
  ⑤（2026-10-11 第十一批）静态资源同步＝进程内幂等：compile() 只许经 ensureStaticAssets 调用，
     且 MP_NO_CACHE/MP_REBUILD 那一路必须能强制重同步（逃生口语义不变）。

联动：harness.js compile() 消费同一批函数；test_mp_shard.sh 步骤 1 不再 MP_REBUILD 强制。
"""
import os
import re
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD_CACHE = os.path.join(ROOT, "tests", "miniprogram", "build-cache.js")


def _node_probe(js):
    """spawn node 执行探针（require build-cache 绝对路径；cwd=ROOT 供相对路径稳定）。"""
    code = "const b=require(%s);\n%s" % (repr(BUILD_CACHE), js)
    r = subprocess.run(["node", "-e", code], cwd=ROOT, capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, "node 探针失败: %s" % r.stderr
    return r.stdout.strip()


def test_cache_key_sensitive_to_source_content():
    """守卫①：篡改源码 hash 样本必须改变 key（缓存判定不空壳）。"""
    out = _node_probe(
        "const e1=[{rel:'pages/a/a.ts',sha:'abc'}], e2=[{rel:'pages/a/a.ts',sha:'abd'}];\n"
        "const k1=b.computeCacheKey(e1,'tcfg'), k2=b.computeCacheKey(e2,'tcfg');\n"
        "console.log(k1!==k2 ? 'OK' : 'SAME');"
    )
    assert out == "OK", "篡改源码内容后 key 未变 —— 缓存判定是空壳"


def test_cache_key_deterministic_and_order_independent():
    """守卫①b：同集合 key 确定且与条目顺序无关（按 rel 排序后 hash）。"""
    out = _node_probe(
        "const e1=[{rel:'b.ts',sha:'x'},{rel:'a.ts',sha:'y'}];\n"
        "const e2=[{rel:'a.ts',sha:'y'},{rel:'b.ts',sha:'x'}];\n"
        "console.log(b.computeCacheKey(e1,'c')===b.computeCacheKey(e2,'c') ? 'OK' : 'DIFF');"
    )
    assert out == "OK", "同集合不同顺序 key 应一致（按 rel 排序）"


def test_manifest_tamper_detected():
    """守卫②：伪 manifest 篡改（key 不匹配）必须判不新鲜（fail-closed）。"""
    out = _node_probe(
        "const m=b.parseManifest(JSON.stringify({version:2,key:'wrong',files:{}}));\n"
        "console.log(b.manifestFresh(m,'right-key') ? 'FRESH' : 'STALE');"
    )
    assert out == "STALE", "manifest key 不匹配仍判新鲜 —— fail-closed 失守"


def test_manifest_valid_fresh_and_invalid_stale():
    """守卫③：key 匹配判新鲜；非法 JSON / 版本不符 / 缺 key 判不新鲜（宁重编不误判）。"""
    out = _node_probe(
        "const ok=b.parseManifest(JSON.stringify({version:2,key:'K',files:{}}));\n"
        "const bad1=b.parseManifest('not json');\n"
        "const bad2=b.parseManifest(JSON.stringify({version:1,key:'K'}));\n"
        "const bad3=b.parseManifest(JSON.stringify({version:2}));\n"
        "console.log([b.manifestFresh(ok,'K'), bad1===null, bad2===null, bad3===null].join(','));"
    )
    assert out == "true,true,true,true", "合法/非法 manifest 判定异常: %s" % out


def test_collect_source_entries_ts_only():
    """守卫④：collectSourceEntries 只收 .ts（静态资源不入缓存 key，与 syncStaticAssets 解耦）。"""
    out = _node_probe(
        "const fs=require('fs'),path=require('path'),os=require('os');\n"
        "const d=fs.mkdtempSync(path.join(os.tmpdir(),'bctest-'));\n"
        "fs.mkdirSync(path.join(d,'pages','a'),{recursive:true});\n"
        "fs.writeFileSync(path.join(d,'app.ts'),'// app');\n"
        "fs.writeFileSync(path.join(d,'pages','a','a.ts'),'// a');\n"
        "fs.writeFileSync(path.join(d,'pages','a','a.wxml'),'<view/>');\n"
        "const es=b.collectSourceEntries(d, ['app.ts','pages']);\n"
        "console.log(es.length + ':' + es.map(e=>e.rel).sort().join(','));\n"
        "fs.rmSync(d,{recursive:true,force:true});"
    )
    assert out == "2:app.ts,pages/a/a.ts", "collectSourceEntries 应只收 2 个 .ts（不含 .wxml）: %s" % out


# ── 守卫⑤（第十一批·落地丙）：静态资源同步＝进程内幂等 ──────────────
# 立据不是推测，而是本批位级计时（harness.js 的 P 行）的全量读数：`compile` 一趟被调
# **1 024 次 / 10.8s**（159 支文件 × 平均 6.4 次，页面驱动经 ensureCompiled→loadPage 反复调），
# 而同一进程内没人改 miniprogram/ 源码 ⇒ 第 2..N 次的两棵全树 statSync 遍历必然全判「新鲜」，
# 是纯空转（去重后实测：10.8s → 2.8s，n 仍 1 024）。
# 为什么钉静态判据而不是行为探针：跑真 compile 会写 `.build`、抢 `.build/.lock`，
# 在门禁并行组里就是他人档的争用源（本文件的在册纪律＝「探针无 harness 副作用、不写仓库」）。
HARNESS = os.path.join(ROOT, "tests", "miniprogram", "harness.js")


def _harness_src():
    with open(HARNESS, "r", encoding="utf-8") as f:
        return f.read()


def test_static_asset_sync_is_per_process_idempotent():
    """compile() 不得每轮重走静态资源同步；幂等标志与逃生口必须同时在位。"""
    text = _harness_src()
    assert "function ensureStaticAssets(force) {" in text, "静态资源同步的幂等包装不在了（每轮全树遍历回潮）"
    assert "_staticSynced && !force" in text, "幂等早退条件漂移（force 语义丢了＝强制重建路径不再重同步）"
    m = re.search(r"^function compile\(\) \{$", text, re.M)
    assert m, "compile() 结构漂移，本判据无法静态核验"
    body = text[m.end(): m.end() + 1200]
    assert "ensureStaticAssets(forceRebuild)" in body, "compile() 不再走幂等包装"
    assert re.search(r"^\s*syncStaticAssets\(\);", body, re.M) is None, \
        "compile() 里还留着裸 syncStaticAssets()（幂等被绕过＝空转回潮）"
    assert 'process.env.MP_NO_CACHE || process.env.MP_REBUILD' in body, \
        "forceRebuild 判据不在 compile 头部（逃生口与静态同步的联动断线）"


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
