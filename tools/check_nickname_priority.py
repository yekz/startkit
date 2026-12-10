# -*- coding: utf-8 -*-
"""展示名守卫：admin-web 模板层 + server 侧禁止「仅 nickname / nickname 优先于 display_name」。

2026-11-10 由 check_display_name.py 改名（原名与文案单源守卫 check_display_names.py 只差一个字母，易混）。

背景（2026-09-14 老板需求；2026-09-30 扩展到 server 侧）：大量位置用 `u.nickname || u.display_name`
（微信昵称优先）或模板直接 `{{ u.nickname }}`。微信昵称默认值是「微信用户」（含占位/未改名历史数据），
展示在审计/审批/收发记录等正式界面就是「原收件人：微信用户」这类失真；display_name 是
后台老板改的正式姓名（用户目录列），语义优先。同族失真生产实锤过一次：老板已把
users.display_name 改成真名，外发通知仍写「原收件人：微信用户」——因为拼名的代码只读 nickname。

判据 A（admin-web，只扫 `<template>` 块，script 赋值不拦——拉数据时已知字段面，真问题在显示层）：
  1. 模板插值/绑定中出现 `.nickname`；
  2. 同一行内无 `.display_name` 兜底（如 `{{ u.display_name || u.nickname }}` 已合规）；
  3. 豁免：整文件豁免 + 行内含「微信昵称」标签的专展（如「微信昵称：xxx（不可改）」）。

判据 B（server，扫 `server/app/**/*.ts`，2026-09-30 新增）：
  1. 行内出现 `.nickname` 且同行无 `.display_name` → 单读违规；
  2. 同一行 `.nickname` 出现在 `.display_name` **之前** → 优先序反了（display_name 应先）；
  3. 豁免六类（它们不是「姓名展示」，是数据搬运与占位判定）：
     ① `server/app/services/util.ts`（actorNameOf 单源实现自身）；
     ② 纯注释行（`//`、`*`、`/*` 开头）；
     ③ 行内含「微信用户」——占位判定口径（profile_complete）与兜底文案；
     ④ 写端 `x.nickname = ...`（登录 upsert 回写微信昵称）；
     ⑤ 入参宽容解析 `typeof <入参变量>.nickname`（正则按变量名通配，`body`／`data` 两形同豁免）；
     ⑥ 对象字面量键就叫 `nickname:`（wire 契约里的微信昵称专列，如后台用户列表双列的昵称列）；
  4. 存量违规走**只减不增基线** SERVER_BASELINE（文件 → 允许条数）：新文件出现违规、
     或既有文件超出基线条数即 FAIL。收编一条就把数字压小，禁往上加。

文件级豁免：
  - admin-web/src/pages/SettingsView.vue —— 用户列表有「昵称/显示名」双列，昵称列是
    专门展示微信昵称（表头即「昵称」），属老板点名的豁免场景。

用法：
  python tools/check_nickname_priority.py               # 全量（pytest 兜底 G-DN1）
  python tools/check_nickname_priority.py --files F…    # 增量（只扫给定文件）
  python tools/check_nickname_priority.py --server-baseline  # 打印 server 侧实测分布（收编后用）
退出码 0=通过 1=FAIL"""
import os
import re
import sys

def _disp(path, root=None):
    """守卫用的相对路径（报告标签 / 挂账键，POSIX 形）。

    Windows 上 pytest 的 tmp_path 在 C:、本仓在 E:，`os.path.relpath` 跨盘直接抛
    `ValueError`。同 gen_db_schema.py::_disp_path（及 test_canon_yaml_dup_keys.py::_disp）
    口径：跨盘退回 POSIX 化绝对路径；文件级豁免表全是仓库相对路径，探针不会误命中。
    """
    try:
        return (os.path.relpath(path, root) if root else os.path.relpath(path)).replace(os.sep, '/')
    except ValueError:
        return os.path.abspath(path).replace(os.sep, '/')


ROOT = 'admin-web/src'
SERVER_ROOT = 'server/app'
EXEMPT_FILES = {
    # 用户列表「昵称」专列（表头「昵称」+「显示名」双列），豁免
    'admin-web/src/pages/SettingsView.vue',
}
# server 侧豁免文件：actorNameOf 单源实现本身就要读原始 nickname 列
SERVER_EXEMPT_FILES = {
    'server/app/services/util.ts',
}
# 存量基线（文件 → 允许违规条数，只减不增）。server 侧取姓名一律走 services/util.ts 的
# actorNameOf()（含审批中心控制器，已全量收编）；进度见 docs/system/待办.md。
SERVER_BASELINE: dict[str, int] = {}
# 行内含此标签的 nickname 展示视为「微信昵称专展」豁免（RegionDashboardView 改名卡等）
_NICKNAME_LABEL_RE = re.compile(r'微信昵称')
# server 侧豁免判据（见头注释「判据 B · 3」）
_TS_COMMENT_RE = re.compile(r'^\s*(?://|/\*|\*)')
_TS_WRITE_RE = re.compile(r'\.nickname\s*=[^=]')
_TS_INPUT_PARSE_RE = re.compile(r'typeof\s+\w+\.nickname')
_TS_WIRE_KEY_RE = re.compile(r'(?:^|[{,\s])nickname\??:\s')


def is_skippable(path):
    rel = path.replace(os.sep, '/')
    if rel in EXEMPT_FILES:
        return True
    return any(seg in rel for seg in ('/node_modules/', '/.test.', '/__tests__/'))


def scan_issues(path):
    """扫单个 .vue 文件的 template 块，返回违规清单 [rel:行: 内容]。
    模板块提取：首 `<template ...>` 到首个 `</template>`（根块；嵌套 template 计入）。
    """
    abs_path = os.path.abspath(path)
    rel = _disp(abs_path)
    text = open(abs_path, encoding='utf-8').read()
    m = re.search(r'<template\b[^>]*>', text)
    if not m:
        return []
    tpl = text[m.end():]
    # 截到配平后的 </template>（简单取第一个 `</template>`；组件内子模板同文件连写场景极少）
    end = tpl.find('</template>')
    if end >= 0:
        tpl = tpl[:end]
    # 换算行号 = rel 行号 + 模板体偏移（找出 template 开始前的行数）
    base_lines = text.count('\n', 0, m.end()) + 1

    out = []
    for line_no, line in enumerate(tpl.split('\n'), start=base_lines):
        if '.nickname' not in line:
            continue
        # 有 display_name 兜底 or 微信昵称专展 → 合规
        if '.display_name' in line or _NICKNAME_LABEL_RE.search(line):
            continue
        out.append(f"{rel}:{line_no} 模板显示层单独用 .nickname（应 display_name 优先） <- {line.strip()[:70]}")
    return out


def scan_ts_issues(path):
    """扫单个 .ts 文件（server 侧姓名口径），返回违规清单 [rel:行: 内容]。判据见头注释「判据 B」。"""
    abs_path = os.path.abspath(path)
    rel = _disp(abs_path)
    if rel in SERVER_EXEMPT_FILES or '/node_modules/' in rel:
        return []
    text = open(abs_path, encoding='utf-8').read()
    out = []
    for line_no, line in enumerate(text.split('\n'), start=1):
        if '.nickname' not in line:
            continue
        if _TS_COMMENT_RE.match(line):
            continue
        if '微信用户' in line or _NICKNAME_LABEL_RE.search(line):
            continue
        if _TS_WRITE_RE.search(line) or _TS_INPUT_PARSE_RE.search(line) or _TS_WIRE_KEY_RE.search(line):
            continue
        nick_at = line.find('.nickname')
        disp_at = line.find('.display_name')
        if disp_at < 0:
            out.append(f"{rel}:{line_no} 单独读 .nickname（应走 actorNameOf：display_name 优先） <- {line.strip()[:70]}")
        elif nick_at < disp_at:
            out.append(f"{rel}:{line_no} .nickname 优先于 .display_name（优先序反了） <- {line.strip()[:70]}")
    return out


def scan_server_tree():
    """全量扫 server/app：返回 (违规清单, 文件→条数分布)。"""
    issues, counts = [], {}
    for root, _dirs, names in os.walk(SERVER_ROOT):
        for n in names:
            if not n.endswith('.ts'):
                continue
            abs_path = os.path.join(root, n)
            found = scan_ts_issues(abs_path)
            if found:
                counts[_disp(abs_path)] = len(found)
            issues += found
    return issues, counts


def check_server_baseline(issues, counts):
    """基线闸（全量档）：逐文件过 gate_ts，未登记文件零容忍、已登记文件超出才报。"""
    over = []
    for rel, cnt in sorted(counts.items()):
        found = [i for i in issues if i.startswith(f'{rel}:')]
        over += gate_ts(rel, found)
    return over


def gate_ts(rel, found):
    """单文件基线闸（--files 增量档用）：未登记文件零容忍；已登记文件超出条数才报。"""
    allowed = SERVER_BASELINE.get(rel)
    if allowed is None:
        return found
    if len(found) > allowed:
        return [f"{rel} 违规 {len(found)} 条 > 基线 {allowed} 条（只减不增；`--server-baseline` 查实测分布）"]
    return []


def main():
    if '--server-baseline' in sys.argv:
        _srv_issues, counts = scan_server_tree()
        print("# server 侧存量违规分布（收编后把对应数字压小；归零的文件从基线删除）")
        for rel, cnt in sorted(counts.items()):
            print(f"    '{rel}': {cnt},")
        return 0

    files = []
    if '--files' in sys.argv:
        idx = sys.argv.index('--files')
        files = [a for a in sys.argv[idx + 1:] if not a.startswith('-') and (a.endswith('.vue') or a.endswith('.ts'))]
        if not files:
            print("check_nickname_priority --files 需要至少一个 .vue/.ts 文件", file=sys.stderr)
            return 2
        issues = []
        for f in files:
            if is_skippable(f):
                continue
            issues += scan_ts_issues(f) if f.endswith('.ts') else scan_issues(f)
        scanned = len(files)
    else:
        vue_files = []
        for root, _dirs, names in os.walk(ROOT):
            for n in names:
                if n.endswith('.vue'):
                    vue_files.append(os.path.join(root, n))
        issues = []
        for f in vue_files:
            if is_skippable(f):
                continue
            issues += scan_issues(f)
        srv_issues, srv_counts = scan_server_tree()
        # 全量档只报「基线外」的违规（未登记文件 or 超条数），存量按只减不增放行
        issues += check_server_baseline(srv_issues, srv_counts)
        scanned = len(vue_files)

    if issues:
        print(f"[FAIL] 展示名 nickname 非 display_name 优先 {len(issues)} 处：")
        for it in issues[:50]:
            print("  " + it)
        print("\n处理：显示层改 `{{ x.display_name || x.nickname }}`；server 侧取姓名一律走 "
              "services/util.ts 的 actorNameOf()。SettingsView 用户列表昵称列与「微信昵称」专展已豁免；"
              "server 存量见本文件 SERVER_BASELINE（只减不增，`--server-baseline` 查实测分布）。")
        return 1
    print(f"[OK] 展示名守卫通过（admin-web {scanned} 个 .vue + server/app 全量 .ts，"
          f"豁免 {len(EXEMPT_FILES)} + {len(SERVER_EXEMPT_FILES)} 个文件）")
    return 0


if __name__ == '__main__':
    sys.exit(main())
