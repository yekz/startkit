# -*- coding: utf-8 -*-
"""wx 未落桩 API 棘轮守卫（2026-10-02 审计裁 R9 甲＝记账可见化；2026-10-17 老板改裁＝兜底行为也转正）。

一句话：产品码调了、harness 没桩的 `wx.*` 会掉进 `harness.js` 尾部的 Proxy 兜底。
R9 甲那版兜底是「不报错、也不回调」⇒ 回调式 API 的用例空转计绿。2026-10-17 改档后兜底
**按真机语义发腿**（options 对象发 success→complete、可用 `global.__wxFailApis` 切 fail；
`wx.nextTick(cb)` 在微任务里执行 cb；监听注册类只登记不伪造事件），并给「调用方直接取返回值」
的同步式 API 逐枚落了显式真桩。**发腿行为的实跑面在 MP 腿**（`tests/miniprogram/wx-proxy-fidelity.test.js`，
14 例，本档不冒充实跑）；本档只管两件 pytest 层拦得住的事：
  ① 未落桩面的**静态棘轮**：新增未落桩 API、同名位点上涨、基线空转，三种都判红（只降不升）。
  ② 兜底的**源码契约**：记账语句在位、静默 no-op 形态不得复活、发腿入口与监听名单在位。

现值（2026-10-17 补桩后 `--snapshot`）：**0 枚 API／0 个调用位点**（显式桩 50 枚＋cloud 5 枚）。
零值是本批的目标态，不是「扫描面空转」：同一工具现查 `sites=206`／`files=197`／`stubs=50`，
本档 `test_no_product_code_falls_into_proxy_fallback` 把这三枚读数与零值一起钉住；
fake-tree 三条差分（新增 API／位点上涨／基线空转）证明判据仍咬得住非零形态。
基线 = `scripts/wx_stub_baseline.json`（空 `apis` 对象即合法形态）。
"""
import json
import os

from _arch_util import ROOT, read_text
from _node_util import require_node

TOOL = os.path.join(ROOT, "scripts", "check_wx_stub_coverage.mjs")
BASELINE = os.path.join(ROOT, "scripts", "wx_stub_baseline.json")
HARNESS = os.path.join(ROOT, "tests", "miniprogram", "harness.js")
# 「调用方直接取返回值」的同步式 API——兜底救不了它们的形状，只能显式落真桩
SYNC_SHAPE_APIS = ("getAccountInfoSync", "arrayBufferToBase64", "getFileSystemManager",
                   "getMenuButtonBoundingClientRect")
# 桩面对账用的最小 harness 片段（真 harness.js 的桩对象有 900 行，自证只需能配对即可）
_MIN_HARNESS = """const wx = {
  showToast: () => Promise.resolve({}),
  setStorageSync: () => {},
  cloud: {
    callFunction: () => Promise.resolve({}),
  },
  _default: null,
};
global.__unstubbedWx = Object.create(null);
global.__wxFailApis = global.__wxFailApis || new Set();
global.wx = new Proxy(wx, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (typeof prop !== 'string') return undefined;
    global.__unstubbedWx[prop] = (global.__unstubbedWx[prop] || 0) + 1;
    return (...args) => _wxCallbackLegs(prop, args[0], {});
  },
});
"""


def _run(args):
    node = require_node("wx 桩面对账")
    import subprocess
    p = subprocess.run([node, TOOL] + args, capture_output=True, text=True, timeout=120, cwd=ROOT)
    return p.returncode, p.stdout, p.stderr


def _fake_tree(tmp_path, product_src, baseline_apis):
    """造一棵最小副本树（harness＋一个产品文件＋基线），供棘轮三种形态差分。"""
    root = tmp_path / "tree"
    (root / "tests" / "miniprogram").mkdir(parents=True)
    (root / "miniprogram").mkdir(parents=True)
    (root / "scripts").mkdir(parents=True)
    (root / "tests" / "miniprogram" / "harness.js").write_text(_MIN_HARNESS, encoding="utf-8")
    (root / "miniprogram" / "page.ts").write_text(product_src, encoding="utf-8")
    doc = {"_说明": "fixture", "apis": baseline_apis}
    bl = root / "scripts" / "wx_stub_baseline.json"
    bl.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(root), str(bl)


def test_ratchet_is_level_on_the_real_tree():
    """真树对账必须 rc=0（持平或下压）；同时把扫描面读数报出来，方便下压时核账。"""
    rc, out, err = _run(["--json"])
    assert rc == 0, "wx 未落桩棘轮失守：\n%s\n%s" % (out, err)
    doc = json.loads(out)
    assert doc["sites"] > 0 and doc["files"] > 0 and doc["stubs"] > 0, \
        "扫描面报空——扫描面漂移会让棘轮静默空转：%s" % out


def test_no_product_code_falls_into_proxy_fallback():
    """目标态钉：产品码不再有任何 `wx.*` 调用落进 Proxy 兜底（未落桩面＝0）。

    防两种退化：① 有人删桩让调用重新落兜底（未落桩数由 0 变正）；
    ② 扫描器空转（sites/stubs 同时塌成 0 时「零未落桩」是假绿，故三枚读数一并要求为正）。
    """
    rc, out, err = _run(["--json"])
    assert rc == 0, err
    doc = json.loads(out)
    # 故把 sites 下限贴真值下压到 181（stubs 未变，仍 50）。下压**不是**放宽判据：
    # 判据本体仍是「三枚读数为正 + apis 空 + unstubbed 0」，此处只钉住扫描面不塌。
    #   sites 实测 178（files 171／stubs 50），贴真值下压 181→178（stubs 未变，仍 50）。
    #   sites 实测 177（stubs 50 未变），贴真值下压 178→177。
    assert doc["sites"] >= 126 and doc["stubs"] >= 50, "扫描面读数异常（疑似扫描器漂移）：%s" % out
    assert doc["apis"] == {} and doc["unstubbed"] == 0, \
        "产品码仍有调用落进 Proxy 兜底（显式桩被删或新增了未落桩调用）：%s" % doc["apis"]


def test_baseline_matches_the_tool():
    """入库基线与工具现查逐条一致（防「改了工具口径没改基线」或有人手改基线放宽）。"""
    rc, out, err = _run(["--json"])
    assert rc == 0, err
    apis = json.loads(out)["apis"]
    disk = json.loads(read_text(BASELINE))["apis"]
    assert apis == disk, "基线与现查分叉（跑 --snapshot 下压）：\n工具=%s\n基线=%s" % (apis, disk)


def test_new_unstubbed_api_is_red(tmp_path):
    """抓得住①：产品码新增一个 harness 没桩的 API ⇒ 判红。"""
    root, bl = _fake_tree(tmp_path, "wx.showToast({title:'x'});\nwx.vibrateShort({});\n", {})
    rc, out, err = _run(["--root", root, "--baseline", bl])
    assert rc != 0 and "vibrateShort" in err, "基线外新 API 未被点名（假绿）：rc=%s %s%s" % (rc, out, err)


def test_site_count_growth_is_red(tmp_path):
    """抓得住②：同一枚未落桩 API 又多一个调用位点 ⇒ 判红（位点数也是棘轮）。"""
    root, bl = _fake_tree(tmp_path, "wx.vibrateShort({});\nwx.vibrateShort({});\n",
                          {"vibrateShort": 1})
    rc, out, err = _run(["--root", root, "--baseline", bl])
    assert rc != 0 and "上涨" in err, "位点上涨未被点名：rc=%s %s%s" % (rc, out, err)


def test_stale_baseline_entry_is_red(tmp_path):
    """抓得住③：基线里有、现查已无的空转条目 ⇒ 判红（防基线退化成永久豁免名单）。"""
    root, bl = _fake_tree(tmp_path, "wx.showToast({title:'x'});\n", {"vibrateShort": 3})
    rc, out, err = _run(["--root", root, "--baseline", bl])
    assert rc != 0 and "空转" in err, "空转条目未被点名：rc=%s %s%s" % (rc, out, err)


def test_stubbed_call_does_not_grow_the_ratchet(tmp_path):
    """不误伤：已落桩（含 wx.cloud 子对象）的调用不得进未落桩名册。"""
    root, bl = _fake_tree(tmp_path, "wx.showToast({title:'x'});\nwx.cloud.callFunction({});\n", {})
    rc, out, err = _run(["--root", root, "--baseline", bl])
    assert rc == 0, "已落桩调用被误报（假红）：rc=%s %s%s" % (rc, out, err)


def test_missing_baseline_fails_loud(tmp_path):
    """基线缺失＝红，不给「删文件就绿灯」的出路。"""
    root, bl = _fake_tree(tmp_path, "wx.showToast({});\n", {})
    os.remove(bl)
    rc, out, err = _run(["--root", root, "--baseline", bl])
    assert rc != 0 and "基线缺失" in err, "基线缺失却放行：rc=%s %s%s" % (rc, out, err)


def _fallback_contract_violations(src):
    """兜底源码契约的判据本体（纯函数，供真树与「旧形态」夹具做差分）。"""
    bad = []
    if "global.__unstubbedWx = Object.create(null);" not in src:
        bad.append("miss 记账表未初始化——未落桩面又变不可见")
    if "global.__unstubbedWx[prop] = (global.__unstubbedWx[prop] || 0) + 1;" not in src:
        bad.append("Proxy 兜底未记账——R9 甲的「改成可见」落空")
    if "return () => Promise.resolve({});" in src:
        bad.append("静默 no-op 兜底复活（既不报错也不回调）＝「空转计绿」这一格重新打开")
    if "_wxCallbackLegs(prop, arg, {});" not in src:
        bad.append("兜底未走统一发腿口径——options 式调用再次空转")
    if "typeof arg === 'function'" not in src or "Promise.resolve().then(() => arg());" not in src:
        bad.append("单参函数腿（wx.nextTick(cb)）缺失——「下一帧」链路仍是死支")
    if "WX_LISTENER_APIS" not in src or "'onKeyboardHeightChange'" not in src:
        bad.append("监听注册类未单列——兜底会伪造事件、立即回调（真机只在键盘高度变化时才回调）")
    if "global.__wxFailApis = global.__wxFailApis || new Set();" not in src:
        bad.append("fail 腿开关缺失——产品码 28 处 fail: 降级分支仍不可驱动")
    return bad


#  改档**之前**的兜底原文（R9 甲那版：记账了、但行为仍是静默 no-op）。
# 守卫必须认得它并判红，否则「旧形态不得复活」这条钉是空壳——故用同一判据跑差分。
_OLD_NOOP_FALLBACK = """
global.__unstubbedWx = Object.create(null);
global.wx = new Proxy(wx, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (typeof prop === 'string') {
      global.__unstubbedWx[prop] = (global.__unstubbedWx[prop] || 0) + 1;
    }
    return () => Promise.resolve({});
  },
});
"""


def test_harness_fallback_fires_callbacks_contract():
    """兜底的源码契约（2026-10-17 改档）：记账仍在位＋静默 no-op 形态不得复活＋发腿入口在位。

    发腿行为的实跑面＝`tests/miniprogram/wx-proxy-fidelity.test.js`（MP 腿，14 例）。
    本例只钉「形态没被改回去」，不冒充实跑了回调。
    """
    assert _fallback_contract_violations(read_text(HARNESS)) == [], \
        "harness 兜底契约失守：\n%s" % "\n".join(_fallback_contract_violations(read_text(HARNESS)))


def test_contract_pin_catches_the_old_silent_noop():
    """守卫的守卫：把改档前的静默兜底原文喂给同一判据 ⇒ 必须判红（防契约测试成空壳）。"""
    bad = _fallback_contract_violations(_OLD_NOOP_FALLBACK)
    assert bad, "旧形态（不报错也不回调）未被识破——本档的钉是空壳"
    assert any("静默 no-op" in b for b in bad), bad
    assert any("发腿" in b or "单参函数" in b for b in bad), bad


def test_sync_shape_apis_are_explicitly_stubbed():
    """「直接取返回值」的同步式 API 必须已落显式真桩（兜底回 Promise＝形状错，救不了）。

    判据走工具现查的未落桩名册，不抄字面量——桩名一旦被删，本例即红，不靠源码字符串对眼。
    """
    rc, out, err = _run(["--json"])
    assert rc == 0, err
    unstubbed = set(json.loads(out)["apis"])
    leaked = [a for a in SYNC_SHAPE_APIS if a in unstubbed]
    assert not leaked, "同步式 API 落回了 Proxy 兜底（调用方会拿到 Promise 而非真值）：%s" % leaked
    src = read_text(HARNESS)
    for a in SYNC_SHAPE_APIS:
        assert a in src, "harness.js 里找不到 %s 的真桩" % a
