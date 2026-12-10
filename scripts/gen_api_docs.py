#!/usr/bin/env python3
# scripts/gen_api_docs.py —— API 路由「从代码派生」生成器（总表 + 接口参考）
#
# 真源：`server/app/api/registry.ts` 的 4 个注册表（ApiController.ts 只做 dispatch + re-export）：
#   - ACTION_TO_MODULE     → 路由前缀 → Controller 模块名
#   - ACTION_TO_HANDLER    → action → { module, method }（显式映射，优先于默认规则）
#   - ACTION_ID_PARAM      → action → id 参数名（可选）
#   - ACTION_META          → action → { auth, perms }（action 全集的定义性来源）
# 方法名解析与 ApiController dispatch 同口径：显式映射优先，缺省取 action 点后缀。
#
# 不解析 handler 体的请求/响应字段。文档的「请求字段/响应字段」标注为「见 Controller JSDoc」，
# 保持文档诚实不编造。
#
# 产物（两个，均顶部带「请勿手改」声明）：
#   docs/data/接口/api-routes-generated.md   —— 模块/action 总表（导航索引用）
#   docs/data/接口/api-reference-generated.md —— 逐 action 权限参考
#
# 解析为空 → 非零退出且不写盘（fail-closed）：真源路径失效时若照写，会把两份产物清空覆盖。
#
# 用法：
#   python3 scripts/gen_api_docs.py            # 生成两个产物
#   python3 scripts/gen_api_docs.py --check    # 仅校验是否过期（CI/钩子用，过期则非零退出）
#   新鲜度由 tests/test_gen_api_docs.py 把关（改注册表后须重跑本脚本）
import os, re, sys

# Windows 控制台默认 GBK，成功行的 ✅/❌ 会触发 UnicodeEncodeError 让退出码假红（内容其实新鲜）；
# 双端一律把 stdout/stderr 钉到 UTF-8（macOS 下是无操作），CI/钩子经管道捕获同样受益。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding='utf-8', errors='replace')
    except (AttributeError, ValueError):
        pass

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REGISTRY_PATH = os.path.join(REPO, 'server', 'app', 'api', 'registry.ts')
OUT = os.path.join(REPO, 'docs', 'data', '接口', 'api-routes-generated.md')
OUT_REF = os.path.join(REPO, 'docs', 'data', '接口', 'api-reference-generated.md')


# ---------------- 注册表解析 ----------------

def _parse_object_block(src, const_name):
    """从 TS 源码解析 `const NAME = { ... }` 对象字面量文本。

    定位：跳过类型声明（如 `Record<string, T>`），找到 `=` 后紧跟的 `{`，
    以 depth==0 匹配闭合 `}`。返回内部文本字符串。
    """
    idx = src.find(f'const {const_name}')
    if idx < 0:
        return ''
    # 跳过到 '=' 之后
    eq = src.find('=', idx)
    if eq < 0:
        return ''
    # 从 '=' 后找第一个顶层 '{'（depth 从 0 开始且之前只有空白/注释/类型声明）
    brace_open = eq + 1
    while brace_open < len(src) and src[brace_open] != '{':
        brace_open += 1
    if brace_open >= len(src):
        return ''
    depth = 0
    for i in range(brace_open, len(src)):
        if src[i] == '{':
            depth += 1
        elif src[i] == '}':
            depth -= 1
            if depth == 0:
                return src[brace_open + 1:i]
    return ''


def parse_actions(registry_path=None):
    """从注册表解析所有 action 的元信息。

    action **全集**取自 `scripts/lib/route_actions.scan_newside_actions()`（与 ARCH-16/19/01、
    gen_action_index 同一扫描口径，禁在本脚本另立一份「有哪些 action」的真相）；
    本脚本只负责补充每个 action 的元信息字段（auth / perms / module / method / id 参数）。

    返回按 action 名排序的列表：[
        { 'action': 'item.create', 'module': 'ItemsCtrl', 'method': 'create',
          'auth': [true], 'perms': 'item:create', 'has_id_param': true },
        ...
    ]
    任一数据源落空或两口径集合不一致 → 返回 []（由 main() fail-closed 拒写）。
    """
    path = registry_path or REGISTRY_PATH
    if not os.path.isfile(path):
        print(f'[gen_api_docs] ❌ 找不到注册表：{path}', file=sys.stderr)
        return []

    sys.path.insert(0, os.path.join(REPO, 'scripts', 'lib'))
    from route_actions import scan_newside_actions

    declared = scan_newside_actions(path)
    src = open(path, encoding='utf-8').read()

    # ---- ACTION_TO_MODULE（前缀 → Controller 模块） ----
    to_module_text = _parse_object_block(src, 'ACTION_TO_MODULE')
    to_module = {}
    for m in re.finditer(r"(\w+)\s*:\s*(\w+)", to_module_text):
        to_module[m.group(1)] = m.group(2)

    # ---- ACTION_TO_HANDLER（action → { module, method }） ----
    to_handler_text = _parse_object_block(src, 'ACTION_TO_HANDLER')
    # 格式：'action.name': { module: XxxCtrl, method: 'yyy' }
    to_handler = {}
    for m in re.finditer(
        r"'([^']+)'\s*:\s*\{[^}]*module\s*:\s*(\w+)[^}]*method\s*:\s*'(\w+)'",
        to_handler_text,
        re.DOTALL,
    ):
        to_handler[m.group(1)] = (m.group(2), m.group(3))

    # ---- ACTION_ID_PARAM（action → id 参数名） ----
    id_param_text = _parse_object_block(src, 'ACTION_ID_PARAM')
    id_params = set()
    for m in re.finditer(r"'([^']+)'", id_param_text):
        id_params.add(m.group(1))

    # ---- ACTION_META（action → { auth, perms }） ----
    meta_text = _parse_object_block(src, 'ACTION_META')
    meta = {}
    # 格式：'action.name': { auth: [true/false/...], perms?: 'xxx' }
    # 每个 entry 跨多行，逐 action 块解析
    for entry_match in re.finditer(r"'([^']+)'\s*:\s*\{([^}]*)\}", meta_text, re.DOTALL):
        action = entry_match.group(1)
        body = entry_match.group(2)
        auth_m = re.search(r'auth\s*:\s*\[([^\]]*)\]', body)
        auth_vals = []
        if auth_m:
            auth_vals = [a.strip() for a in auth_m.group(1).split(',') if a.strip()]
        # perms 支持 string | string[]（注册表既有两种形态；数组按本脚本既有排版习惯
        # 以「, 」连接后单格渲染，勿拆成多格或多行，否则整表重排）
        perms_val = ''
        perms_m = re.search(r"perms\s*:\s*'([^']+)'", body)
        if perms_m:
            perms_val = perms_m.group(1)
        else:
            perms_arr_m = re.search(r"perms\s*:\s*\[([^\]]*)\]", body, re.DOTALL)
            if perms_arr_m:
                perms_val = ', '.join(
                    s.strip() for s in re.findall(r"'([^']+)'", perms_arr_m.group(1)))
        meta[action] = {'auth': auth_vals, 'perms': perms_val}

    # ---- 两口径自对账：action 全集以 route_actions 为准，块解析须逐条对得上 ----
    if not declared:
        print('[gen_api_docs] ❌ route_actions 扫描为空：注册表数据源失效', file=sys.stderr)
        return []
    if set(meta) != declared:
        print('[gen_api_docs] ❌ ACTION_META 块解析与 route_actions 扫描不一致，拒绝生成：'
              '\n  仅扫描有：%s\n  仅块解析有：%s' % (
                  sorted(declared - set(meta))[:10], sorted(set(meta) - declared)[:10]),
              file=sys.stderr)
        return []

    # ---- 合并输出（模块/方法解析与 ApiController dispatch 同口径） ----
    results = []
    for action in sorted(declared):
        handler = to_handler.get(action)
        prefix, _, suffix = action.partition('.')
        module_name = handler[0] if handler else to_module.get(prefix, 'Unknown')
        method = handler[1] if handler else suffix
        m = meta[action]
        results.append({
            'action': action,
            'module': module_name,
            'method': method,
            'auth': m['auth'],
            'perms': m['perms'],
            'has_id_param': action in id_params,
        })

    return results


# ---------------- 产物 1：总表 ----------------
def render_table(rows):
    by_mod = {}
    for r in rows:
        by_mod.setdefault(r['module'], []).append(r)

    total = len(rows)
    L = []
    L.append('# API 路由总表（自动生成）\n')
    L.append('> ⚠️ **本文件由 `scripts/gen_api_docs.py` 从 `server/app/api/registry.ts` 的注册表自动生成，请勿手改。**\n')
    L.append('> 所有 action 统一经 `POST /api` 入口调用：\n')
    L.append('> ```js\n> POST /api\n> { "action": "<module>.<op>", "data": { ... } }\n> ```\n')
    L.append('> 方法列 = `ACTION_TO_HANDLER` 显式映射，缺省按运行时默认规则取 action 点后缀。\n')
    L.append(f'> 生成统计：**{total} 个 action**，**{len(by_mod)} 个模块**。\n')

    L.append('## 模块汇总\n')
    L.append('| Controller | action 数 | 鉴权方式 |')
    L.append('|---|---|---|')
    for mod in sorted(by_mod):
        mod_actions = by_mod[mod]
        auth_types = set()
        for a in mod_actions:
            for auth in a['auth']:
                auth_types.add(auth)
        auth_str = ', '.join(sorted(auth_types)) if auth_types else '—'
        L.append(f'| `{mod}` | {len(mod_actions)} | {auth_str} |')
    L.append('')

    for mod in sorted(by_mod):
        L.append(f'## {mod}\n')
        L.append('| action | 方法 | 权限 | id 参数 |')
        L.append('|---|---|---|---|')
        for a in by_mod[mod]:
            perms = f"`{a['perms']}`" if a['perms'] else '—'
            id_p = '✅' if a['has_id_param'] else ''
            L.append(f"| `{a['action']}` | `{a['method']}()` | {perms} | {id_p} |")
        L.append('')

    return '\n'.join(L) + '\n'


# ---------------- 产物 2：接口参考 ----------------
def render_reference(rows):
    by_mod = {}
    for r in rows:
        by_mod.setdefault(r['module'], []).append(r)

    L = []
    L.append('# API 接口参考（自动生成 · 权限视图）\n')
    L.append('> ⚠️ **本文件由 `scripts/gen_api_docs.py` 从 `server/app/api/registry.ts` 的 ACTION_META / ACTION_TO_HANDLER / ACTION_ID_PARAM 注册表自动生成，请勿手改。**\n')
    L.append('> 请求字段/响应字段 **不在此文档**——请直接参考对应 Controller 方法的 JSDoc 或源码。此文档聚焦「调用方必须知道的元信息」：action 名 → Controller 方法 → 鉴权要求 → 权限声明。\n')
    L.append('> 请求体统一格式：\n')
    L.append('> ```json\n> { "action": "<module>.<op>", "data": { ... } }\n> ```\n')
    L.append('> 响应体统一：`{ code, msg, data }`（错误码语义见 `docs/system/术语与版本.md`）。\n')

    # Action → 鉴权方式速查
    auth_desc = {
        'true': '✅ 需登录',
        'false': '🚫 公开访问',
        '[]': '🚫 公开访问（空数组）',
    }

    for mod in sorted(by_mod):
        L.append(f'## {mod}\n')
        for a in by_mod[mod]:
            L.append(f'### `{a["action"]}`\n')
            L.append(f'- **处理方法**：`{a["module"]}.{a["method"]}()`')
            # 鉴权
            auth = a['auth']
            if not auth or auth == ['false'] or auth == []:
                auth_label = '🚫 公开（无需登录）'
            elif 'true' in auth:
                auth_label = '✅ 需登录'
            else:
                auth_label = f'🔐 自定义：`{auth}`'
            L.append(f'- **鉴权**：{auth_label}')
            # 权限
            if a['perms']:
                L.append(f'- **权限声明**：`{a["perms"]}`（RBAC 守卫会据此校验角色是否拥有该权限）')
            else:
                L.append(f'- **权限声明**：（无显式 perms 字段——鉴权守卫可能走其他规则，见 `server/app/auth/`）')
            # id 参数
            if a['has_id_param']:
                L.append(f'- **含 id 参数**：是（`ACTION_ID_PARAM` 已登记参数名）')
            L.append('')

    return '\n'.join(L) + '\n'


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    check_only = '--check' in argv
    rows = parse_actions()
    if not rows:
        # fail-closed：真源解析为空多半是路径失效，此时写盘等于清空两份产物
        print('[gen_api_docs] ❌ 未解析到任何 action，拒绝写盘（真源注册表路径失效？）',
              file=sys.stderr)
        return 1
    table = render_table(rows)
    ref = render_reference(rows)
    if check_only:
        ok = True
        for path, content in ((OUT, table), (OUT_REF, ref)):
            if not os.path.exists(path) or open(path, encoding='utf-8').read() != content:
                print(f'[gen_api_docs] ❌ 已过期：{path}', file=sys.stderr)
                ok = False
        print('[gen_api_docs] ✅ 两份产物均最新' if ok else '[gen_api_docs] ❌ registry.ts 注册表已过期')
        return 0 if ok else 1
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(table)
    with open(OUT_REF, 'w', encoding='utf-8', newline='\n') as f:
        f.write(ref)
    print(f'[gen_api_docs] ✅ 已生成 {OUT} 与 {OUT_REF}（{len(rows)} 个 action，{len(set(r["module"] for r in rows))} 个模块）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
