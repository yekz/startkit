# -*- coding: utf-8 -*-
"""小程序 switchTab 单源 + 目标守卫（U-W-30，2026-09-17；navToTab 单源收编批 2026-09-30 扩展）。

背景①（坏链）：workbench「全部任务」入口曾跳未注册的 '/pages/task/index' —— switchTab 的目标
**必须**是 tabBar 已注册页，未注册时跳转 fail 且不抛可见异常（入口看着能点、点了没反应），
属「静默坏链」。本守卫断言目标（含 wx.switchTab 字面量与 this.navToTab 字面量）必 ∈ tabBar.list。

背景②（静默失败死页，待办 2026-09-30 login/splash 条）：裸 wx.switchTab 无 fail 处理，
切换被平台拒绝时端上零提示 → 「只剩 logo 的死页」。修法＝收进 utils/nav-behavior 的
navToTab(url)（复用防重复投递 + fail 落 toast + reLaunch 兜底），login/splash/workbench
调用点已全部收编；本守卫对**残留裸 wx.switchTab** 维护一份收敛中的豁免登记簿
（team×2 文件 / s-navbar / custom-tab-bar），新增裸调用点即红 = fail-closed。

排查要点（防误判）：
- switchTab 与 navigateTo 的目标集合**不同**：前者只认 tabBar.list，后者认 pages + 分包；
  所以本守卫只校验 switchTab，且基准集合是 tabBar.list 而非全量路由。
- 目标可能带前导 '/'（如 '/pages/approval/index'），比对前统一去掉。
- nav-behavior.ts 本体是 wx.switchTab 的唯一豁免源（url 走变量，正则扫不到字面量目标，
  其字面量目标校验由调用点 this.navToTab('...') 一侧承接）。
"""
import json
import os
import re

from _arch_util import ROOT

_MP = os.path.join(ROOT, "miniprogram")
_APP_JSON = os.path.join(_MP, "app.json")
_NAV_BEHAVIOR = os.path.join("miniprogram", "utils", "nav-behavior.ts")

# switchTab({ url: '/pages/x/y' }) / switchTab({url: "/pages/x/y"})
# 只认**完整字面量**：结尾引号后必须紧跟 `}` 或 `,`，以排除 `url: '/' + path` 这类
# 拼接形态（custom-tab-bar 的跳转目标由 tabBar 配置驱动，天然安全，否则会假阳性）。
_SWITCHTAB = re.compile(r"wx\.switchTab\(\s*\{\s*url\s*:\s*['\"]([^'\"]+)['\"]\s*[},]")
# this.navToTab('/pages/x/y') —— 收编后的字面量目标（与上面同口径校验 ∈ tabBar.list）
_NAV_TO_TAB = re.compile(r"navToTab\(\s*['\"]([^'\"]+)['\"]\s*\)")
# 任何形态的 wx.switchTab( 调用点（裸调用计数用，见豁免登记簿测试）
_SWITCHTAB_CALL = re.compile(r"wx\.switchTab\(")
# 动态拼接形态（仅登记用，不校验——断言它确实存在，防止有人改成字面量后本守卫静默漏管）
_SWITCHTAB_DYNAMIC = re.compile(r"wx\.switchTab\(\s*\{\s*url\s*:\s*['\"][^'\"]*['\"]\s*\+")

# 裸 wx.switchTab 豁免登记簿（相对仓库根路径 → 出现次数）。
# 收敛中名单：这些调用点与 login/splash/workbench 同族（无 fail 处理），待各自归属批
# 收编进 navToTab 后从这里删除；**新增文件出现裸 wx.switchTab 一律拦截**。
_BARE_SWITCHTAB_ALLOWED = {
    #   两条登记实测 0 处 ⇒ 按本簿纪律删除（残留被收编后登记留着即僵尸）。
    os.path.join("miniprogram", "components", "s-navbar", "index.ts"): 1,
    os.path.join("miniprogram", "custom-tab-bar", "index.ts"): 1,
}


def _iter_mp_sources():
    for dirpath, dirnames, filenames in os.walk(_MP):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".git")]
        for fn in filenames:
            if fn.endswith((".ts", ".js", ".wxml")):
                yield os.path.join(dirpath, fn)


def _strip_comment(line: str) -> str:
    """去掉行注释（小程序 ts 里 // 注释会伪装成调用点）。"""
    return re.sub(r"//.*$", "", line)


def tabbar_pages() -> set:
    with open(_APP_JSON, encoding="utf-8") as f:
        data = json.load(f)
    return {str(it.get("pagePath", "")).lstrip("/") for it in data.get("tabBar", {}).get("list", [])}


def all_pages() -> set:
    """已注册的全部路由（主包 + 分包），仅用于给报错信息更好的上下文。"""
    with open(_APP_JSON, encoding="utf-8") as f:
        data = json.load(f)
    routes = set(data.get("pages", []))
    # [批E·裁-13 W-附1] 单判微信官方小写键 subpackages；禁大小写双兼容（双兼容=放弃键名校验）
    for sub in data.get("subpackages", []):
        root = str(sub.get("root", "")).rstrip("/")
        for p in sub.get("pages", []):
            routes.add(f"{root}/{p}" if root else p)
    return routes


def switchtab_targets():
    """扫全仓小程序源码，摘出全部 switchTab **字面量**目标——两种来源同口径校验：
    ① 裸 wx.switchTab({ url: '...' })（豁免登记簿内残留），② this.navToTab('...')（单源调用点）。
    返回 目标(去 query、去前导斜杠) → [file:line]。"""
    out = {}
    for fp in _iter_mp_sources():
        try:
            with open(fp, encoding="utf-8") as f:
                src = f.read()
        except OSError:
            continue
        for i, line in enumerate(src.splitlines(), 1):
            code = _strip_comment(line)
            for pattern in (_SWITCHTAB, _NAV_TO_TAB):
                for m in pattern.finditer(code):
                    raw = m.group(1).split("?", 1)[0].lstrip("/")
                    out.setdefault(raw, []).append(f"{os.path.relpath(fp, ROOT)}:{i}")
    return out


def _bad(targets, tabs):
    return sorted(t for t in targets if t not in tabs)


def test_switchTab目标必须是tabBar已注册页():
    tabs = tabbar_pages()
    assert tabs, "app.json 应声明 tabBar.list，否则本守卫基准为空（环境异常）"
    targets = switchtab_targets()
    assert targets, "应扫到若干 switchTab 调用点，否则本守卫漏扫（环境异常）"
    bad = _bad(targets, tabs)
    msg = []
    for t in bad:
        msg.append(f"{t} ← {targets[t]}")
    assert not bad, (
        "switchTab 目标未注册在 tabBar（真机跳转静默失败）:\n  " + "\n  ".join(msg)
        + "\n已注册 tabBar: " + ", ".join(sorted(tabs))
    )


def test_navToTab调用点存在_单源已落地():
    """收编已落地：全仓应有 ≥4 处 this.navToTab('字面量') 调用点（login/splash/workbench×4）。
    若归零 = 单源被拆除或改名，目标校验将静默失去覆盖面。"""
    hits = 0
    for fp in _iter_mp_sources():
        if os.path.relpath(fp, ROOT) == _NAV_BEHAVIOR:
            continue  # 定义本体（navToTab(url: string) 无字面量参，天然不匹配，此为双保险）
        with open(fp, encoding="utf-8") as f:
            for line in f:
                hits += len(_NAV_TO_TAB.findall(_strip_comment(line)))
    assert hits >= 4, (
        f"navToTab 字面量调用点现登记 ≥4 处（login 1 + splash 1 + workbench 4），实测 {hits} 处——"
        "归零说明单源失守或本守卫正则失效"
    )


def test_禁新增裸wxswitchTab_豁免登记簿外一律拦截():
    """铁律 3.4 tabBar 半边：wx.switchTab 只允许出现在 utils/nav-behavior.ts（守卫本体）。
    豁免登记簿 = 收敛中的历史残留（逐字面量计数），新增即红；残留被收编后计数下降也即红
    （提醒从登记簿删除该条目，棘轮只进不退）。"""
    counts = {}
    for fp in _iter_mp_sources():
        rel = os.path.relpath(fp, ROOT)
        if rel == _NAV_BEHAVIOR:
            continue
        with open(fp, encoding="utf-8") as f:
            for i, line in enumerate(f, 1):
                for m in _SWITCHTAB_CALL.finditer(_strip_comment(line)):
                    counts.setdefault(rel, []).append(i)
    unexpected = {r: ls for r, ls in counts.items() if r not in _BARE_SWITCHTAB_ALLOWED}
    drift = {
        r: (len(ls), _BARE_SWITCHTAB_ALLOWED[r])
        for r, ls in counts.items()
        if r in _BARE_SWITCHTAB_ALLOWED and len(ls) != _BARE_SWITCHTAB_ALLOWED[r]
    }
    missing = {r: n for r, n in _BARE_SWITCHTAB_ALLOWED.items() if r not in counts}
    assert not unexpected and not drift and not missing, (
        "裸 wx.switchTab 越界/漂移（tabBar 跳转一律 this.navToTab，utils/nav-behavior.ts 为唯一实现源）：\n"
        + "".join(f"  新增未登记: {r}:{ls}\n" for r, ls in sorted(unexpected.items()))
        + "".join(f"  计数漂移: {r} 实有{n} ≠ 登记{a}（收编后请同步删除登记条目）\n" for r, (n, a) in sorted(drift.items()))
        + "".join(f"  登记已失效: {r}（实测 0 处，应从豁免登记簿删除）\n" for r in sorted(missing))
    )


def test_守卫未失效_虚构tabBar目标仍拦截():
    tabs = tabbar_pages()
    assert _bad({"pages/ghost/index"}, tabs), "虚构目标应被拦截，守卫不应失效"


def test_动态拼接目标已登记_改动即需同步本守卫():
    """custom-tab-bar 用 `url: '/' + path`（目标由 tabBar 配置驱动，天然安全，故不校验）。

    登记在此：若哪天它被改成字面量，本用例会红，提醒执行者「本守卫现在能管到它了」；
    反之若新增其它动态形态而这里仍是 1 处，也说明需要补登记。防的是守卫静默漏管。
    """
    hits = 0
    for dirpath, dirnames, filenames in os.walk(_MP):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".git")]
        for fn in filenames:
            if not fn.endswith((".ts", ".js")):
                continue
            with open(os.path.join(dirpath, fn), encoding="utf-8") as f:
                for line in f:
                    if _SWITCHTAB_DYNAMIC.search(_strip_comment(line)):
                        hits += 1
    assert hits == 1, (
        f"动态拼接 switchTab 现登记 1 处（custom-tab-bar），实测 {hits} 处——"
        "新增/消失都要同步本守卫的校验口径，否则漏管或误放行"
    )


def test_守卫未失效_已注册页不被误伤():
    """反例：tabBar 真实页必须放行，否则守卫是「一律拦」的假阳性。"""
    tabs = tabbar_pages()
    assert "pages/task/index/index" in tabs, "任务页 tabBar 注册路径变了，请同步更新本守卫"
    assert not _bad({"pages/task/index/index"}, tabs)
