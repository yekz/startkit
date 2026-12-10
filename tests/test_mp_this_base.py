# -*- coding: utf-8 -*-
"""miniprogram `this` 类型基座（`typings/mp-behavior-this.d.ts`）的回归面。

背景（待办「TypeScript strict:false 渐进开启」子项③ P3）：`noImplicitThis` 一开，behavior 经
`behaviors: [...]` 注入的成员不在 `Component()` 推导出的 `this` 类型里，全端 958 处报错中 237 处属
这一族。基座用**声明合并**把 behavior 公开成员挂进
`WechatMiniprogram.Component.InstanceProperties`（真 interface，被 `Instance` 交叉进去），一枚文件
收掉这一族，调用点零改动。基座于 2026-10-02 落地（老板当次裁「只落基座、不翻开关」），**开关已于
2026-10-03 随 `strict: true` 同批翻掉**（老板逐字「现在一起翻 `noImplicitThis` 和 `strict`」），
故本文件同时承担翻档后的反·回潮对账（见 ⑤）。

本文件钉五件事（缺任一，基座就是「在册但不起效」或「起效但会静默失效」的假地基）：
  ① 名册双射：behavior 的公开 methods ↔ 基座声明，两个方向都对得上
     （加成员忘登基座＝红；基座留幽灵声明＝红）；
  ② 锚点绊线：`InstanceProperties` 在被装 typings 里必须**仍是 interface**——上游一旦改成
     type alias，声明合并会静默不落地而名册照绿；
  ③ 真生效：以基座＋夹具现跑一次 tsc，基座内成员须绿、基座外成员仍须判红（防「合并没生效」
     与「this 被退化成 any 的假闸」）；
  ④ 基座本体零显式 any（本闸对 miniprogram 段生效，声明垫片同口径，不许开后门）。
"""
import json
import os
import re
import subprocess
import tempfile
from shutil import which

from _arch_util import ROOT

MINI = os.path.join(ROOT, "miniprogram")
BASE = os.path.join(MINI, "typings", "mp-behavior-this.d.ts")
TSCONFIG = os.path.join(MINI, "tsconfig.json")
TSC = os.path.join(MINI, "node_modules", "typescript", "bin", "tsc")
TYPINGS_COMPONENT_DTS = os.path.join(
    MINI, "node_modules", "miniprogram-api-typings", "types", "wx", "lib.wx.component.d.ts"
)

# behavior 本体（基座名册的唯一来源）：路径相对 miniprogram/
BEHAVIOR_FILES = (
    "utils/nav-behavior.ts",
    "utils/confirm-behavior.ts",
    "utils/team-picker-behavior.ts",
    "utils/theme-behavior.ts",
    "utils/submit-guard.ts",
    #   `git rm`（乙案＝删关注产品面、留主题偏好）；它对外只暴露 `initFollow`／`loadFollow`／
    #   `onFollowToggle` 三枚 `this` 成员，同批已从 `mp-behavior-this.d.ts` 的名册面摘除
    #   ⇒ 留本条目＝`_read` 直接 FileNotFoundError，且「基座声明了没人提供的成员」那条会假红。
    "utils/preview-behavior.ts",
    "utils/share-behavior.ts",
    "utils/keyboard-behavior.ts",
    "components/_s-debug-behavior/index.ts",
)

# 探针 tsconfig 落进 miniprogram/ 而非 tmp：`types: ["miniprogram-api-typings"]` 的解析依赖
# 从 tsconfig 所在目录向上找 node_modules，放仓外解析不到 typings＝假红。夹具本身仍进
# scripts/tmp/（铁律 3.3），名字带 __probe__ 前缀，且 tsconfig 的 include 只认 *.ts，
# 万一 finally 前进程被杀，残留的 .json 也不进任何构建/门禁路径。
PROBE_CFG = "__probe-this-base-tsconfig.json"

assert os.path.exists(BASE), f"基座缺失：{BASE}（P3 甲档的地基，禁摘）"


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def _behavior_public_methods():
    """各 behavior 文件 `methods: {…}` 块内的公开成员名。

    只认 `methods:` 块内 4 空格缩进的键——`data:` 的键走 `this.data.xxx`、`lifetimes:`/
    `pageLifetimes:` 是框架钩子，都不属「页面在 this 上调的成员」，混进来会让名册索要无关声明。
    `_` 前缀＝behavior 内部实现（`_kbApply`／`_withSelf` 一类），不进全局 this 名册。
    """
    out = set()
    for rel in BEHAVIOR_FILES:
        src = _read(os.path.join(MINI, rel))
        m = re.search(r"^  methods: \{$", src, re.M)
        if not m:
            continue
        for line in src[m.end():].split("\n"):
            # 只认「恰好 2 空格缩进」的兄弟节点/块闭合；4 空格的 `    },`（方法收尾）不是退出信号
            if re.match(r"^  \}", line) or re.match(r"^  [\w$]+\s*[({:]", line):
                break
            key = re.match(r"^    ([\w$]+)\s*[(:]", line)
            if key and not key.group(1).startswith("_"):
                out.add(key.group(1))
    return out


def _base_declared_members():
    """基座 d.ts 里 `interface InstanceProperties` 块内声明的成员名。"""
    src = _read(BASE)
    head = re.search(r"interface InstanceProperties \{", src)
    assert head, "基座必须是对 InstanceProperties 做声明合并（换目标＝合并落不到 this 上）"
    names = set()
    for line in src[head.end():].split("\n"):
        if re.match(r"^\s{4}\}", line):
            break
        key = re.match(r"^\s{6}([\w$]+)\s*[(:]", line)
        if key:
            names.add(key.group(1))
    return names


# ---------- ① 名册双射 ----------

def test_roster_bijection_public_behavior_members():
    beh = _behavior_public_methods()
    base = _base_declared_members()
    assert beh, "behavior 公开成员名册解析为空＝提取式失效（改名/换缩进即失明，禁静默放行）"
    missing = sorted(beh - base)
    assert not missing, (
        f"behavior 公开成员未登基座（P3 翻开当天这些站点会判红）：{missing}")
    ghosts = sorted(base - beh)
    assert not ghosts, f"基座里有 behavior 中不存在的成员＝幽灵声明（误导后续批次）：{ghosts}"


def test_roster_covers_the_high_volume_members():
    """量级锚：这四枚是 958 里的大头，名册被误剪（如按字母排序手滑）必须当场红，
    而不是等到 P3 开工那天才发现地基少梁。"""
    base = _base_declared_members()
    for hot in ("navTo", "navToTab", "$confirm", "$guardRun", "currentTeamId"):
        assert hot in base, f"高频成员 {hot} 不在基座名册内"


# ---------- ② 锚点绊线 ----------

def test_merge_anchor_is_still_an_interface():
    """声明合并只对 interface 成立；上游把 InstanceProperties 改成 type alias 即静默失效。"""
    assert os.path.exists(TYPINGS_COMPONENT_DTS), (
        f"被装 typings 缺失：{TYPINGS_COMPONENT_DTS}——先跑 bash scripts/bootstrap-dev.sh 补 miniprogram 依赖")
    m = re.search(r"^    (interface|type) InstanceProperties\b",
                  _read(TYPINGS_COMPONENT_DTS), re.M)
    assert m, "typings 里已找不到 InstanceProperties（上游改名？）——基座目标须跟着改，禁留假绿"
    assert m.group(1) == "interface", (
        f"InstanceProperties 变成 {m.group(1)}：声明合并失效，基座须换成逐调用点第 4 泛型方案")


# ---------- ③ 真生效（tsc 现跑） ----------

_FIXTURE = """\
Component({
  data: { counts: 0 },
  methods: {
    ok() {
      this.navTo('/pages/x');
      this.navToTab('/pages/home/home');
      this.$confirm({ title: 't', onOk: () => {} });
      this.$guardRun('save', () => Promise.resolve(1));
      const sid: string = this.currentTeamId();
      this.initTeamPicker({ showAll: true });
      this.kbReset();
      const lift: boolean = this.kbShouldLift();
      return this.data.counts + (lift ? sid.length : 0);
    },
    bad() {
      this.navToNotDeclared();
    },
  },
});
"""


def _find_node():
    """node 解释器：优先 PATH，回退 nvm 下满足 engines（>=24）的版本（AGENTS.md 环境事实段）。"""
    found = which("node")
    if found:
        return found
    import glob as _glob

    cands = sorted(_glob.glob("/Users/kezhong/.nvm/versions/node/*/bin/node"), reverse=True)
    return cands[0] if cands else None


def _probe(fixture_dir):
    """基座＋夹具跑 tsc，返回 (rc, 合并输出)。夹具目录由调用方给（须在仓内 tmp）。"""
    fixture = os.path.join(fixture_dir, "fixture.ts")
    with open(fixture, "w", encoding="utf-8") as f:
        f.write(_FIXTURE)
    cfg = os.path.join(MINI, PROBE_CFG)
    body = {
        "compilerOptions": {
            # moduleResolution 取 NodeNext＝与 miniprogram/tsconfig.json 现态同口径（TS 6.0.3 起
            # 旧值 `node`/`node10` 直接报 TS5107 弃用错，会让探针在配置阶段就退出、拿不到夹具判定）
            "target": "ES2017", "module": "NodeNext", "moduleResolution": "NodeNext",
            "lib": ["ES2018"],
            "strict": False, "noImplicitThis": True, "noImplicitAny": False,
            "skipLibCheck": True, "esModuleInterop": True, "noEmit": True,
            "moduleDetection": "force", "types": ["miniprogram-api-typings"],
        },
        "files": [BASE.replace(os.sep, "/"), fixture.replace(os.sep, "/")],
    }
    try:
        with open(cfg, "w", encoding="utf-8") as f:
            f.write(json.dumps(body, indent=2) + "\n")
        node = _find_node()
        assert node, "找不到 node（PATH 与 nvm 皆空）"
        p = subprocess.run([node, TSC, "-p", cfg], capture_output=True, text=True, cwd=MINI)
        return p.returncode, p.stdout + p.stderr
    finally:
        if os.path.exists(cfg):
            try:
                os.remove(cfg)
            except OSError:
                pass


def test_base_actually_takes_effect_under_tsc():
    """基座内成员必须绿、基座外成员必须仍红——两头都验，才叫「合并真落到 this 上」。"""
    assert os.path.exists(TSC), (
        f"未装 miniprogram 依赖（缺 {TSC}）——先跑 bash scripts/bootstrap-dev.sh")
    tmp_root = os.path.join(ROOT, "scripts", "tmp")
    with tempfile.TemporaryDirectory(dir=tmp_root) as td:
        rc, out = _probe(td)
    errs = [line for line in out.split("\n") if "error TS" in line]
    assert len(errs) == 1 and "navToNotDeclared" in errs[0], (
        f"探针须恰好 1 条红（基座外那枚 navToNotDeclared），实际 {len(errs)} 条：\n{out}")
    assert rc != 0, "基座外成员判红了 tsc 却 rc=0＝判据与退出码背离"


def test_every_roster_member_is_declared_in_a_callable_shape():
    """名册里每枚成员都须在基座内以「可调用形状」（`name(` 或 `name:` 函数型）出现——
    只登记名字却漏签名＝P3 翻开那天该站点仍红。"""
    src = _read(BASE)
    for name in sorted(_behavior_public_methods()):
        esc = re.escape(name)
        assert re.search(rf"^\s{{6}}{esc}\s*\(", src, re.M) \
            or re.search(rf"^\s{{6}}{esc}\s*:\s*\(", src, re.M), (
                f"{name} 在名册内但基座里没有可调用形状")


# ---------- ④ 基座本体零显式 any ----------

def test_base_file_has_no_explicit_any():
    """基座是新增文件（状态 A），miniprogram 段熔断闸同口径适用，声明垫片不许开后门。"""
    hits = []
    for ln, line in enumerate(_read(BASE).split("\n"), 1):
        if re.search(r"(\bas\s+any\b|:\s*any\b|\bany\s*\[\s*\]|keyof\s+any)", line):
            hits.append((ln, line.strip()))
    assert not hits, f"基座含显式 any：{hits}"


# ---------- ⑤ 翻档反·回潮钉（miniprogram/tsconfig.json）----------

# 为什么要有这一闸：翻档后 `typecheck` 恒绿，所以「谁把 `strict` 调回 false、或把
# `noImplicitAny: false` 加回来」不会让任何现有测试变红——它只会让严格面**静默缩小**。
# 唯一可靠的防线是把开关状态本身钉住（回潮＝当场红），而不是依赖「以后再测一次代价」。
_STRICT_FLAGS = (
    "strict",
    "noImplicitThis",
    "alwaysStrict",
    "strictFunctionTypes",
    "strictBindCallApply",
    "useUnknownInCatchVariables",
    "strictNullChecks",
    "strictPropertyInitialization",
)


def _strict_violations(opts: dict) -> list:
    """返回开关面违规清单（空＝合格）。与读盘分离，便于自造违规样本。"""
    bad = []
    for key in _STRICT_FLAGS:
        if opts.get(key) is not True:
            shown = "未声明" if key not in opts else repr(opts[key])
            bad.append(f"{key} 必须显式为 true（现为 {shown}）")
    # `noImplicitAny` 禁显式列出：TypeScript 先按 `strict` 伞形填默认值、再让显式单标志覆盖，
    # 写一行 `"noImplicitAny": false` 就把最大的一类（隐式 any 形参）从伞形里静默摘掉。
    if "noImplicitAny" in opts:
        bad.append("tsconfig 不得显式声明 noImplicitAny（真值由 strict 伞形给出）")
    return bad


def test_miniprogram_tsconfig_stays_flipped_to_strict():
    cfg = json.loads(_read(TSCONFIG))
    bad = _strict_violations(cfg.get("compilerOptions", {}))
    assert not bad, "miniprogram/tsconfig.json 严格面回潮：\n" + "\n".join(bad)


def test_tsconfig_flip_guard_catches_violation():
    """守卫的守卫：伞形调回 false、或补一行显式 noImplicitAny:false 都必须被认出来。"""
    good = {k: True for k in _STRICT_FLAGS}
    assert _strict_violations(dict(good)) == []
    relaxed = dict(good, strict=False)
    assert any("strict " in line for line in _strict_violations(relaxed)), "伞形回潮未被认出"
    shadowed = dict(good)
    shadowed["noImplicitAny"] = False
    assert any("noImplicitAny" in line for line in _strict_violations(shadowed)), (
        "显式 noImplicitAny:false 覆写未被认出")
    missing = {k: v for k, v in good.items() if k != "noImplicitThis"}
    assert any("noImplicitThis" in line for line in _strict_violations(missing)), (
        "P3 开关被摘未被认出")
