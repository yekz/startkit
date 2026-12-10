"""seeder 扫描根卫生守卫（待办 2026-10-03 P3：`npm run seed` 收尾固定崩溃）

根因不是「json 内容有问题」，而是**目录归属**：lucid 的 `SeedersSource.getSeeders()` 用
@poppinss/utils 的 `isScriptFile` 过滤 `database/seeders/**`，而该过滤器把 `.json` 也算脚本件
（README 逐字：「ends with `.js`, `.json`, `.cjs`, `.mjs`, or `.ts`」；`.d.ts` 才排除），
每个命中件随后被 `importDefault` 取「默认导出的 seeder 类」⇒ 落在扫描根里的数据 json
会被当 seeder 加载，整条 `npm run seed` 以
`Invalid schema class exported by "database/seeders/<某数据目录>/index"` 非 0 退出（2026-10-20 失火源
`database/seeders/kb_initial/index.json` 已随知识库域删除），
并**截断其后目标 seeders**（04／05 已跑完所以核心造数未受累，但退出码是红的）。

本守卫把「扫描根内只允许真 seeder」钉成断言，判据与上游过滤器同口径（含 .json 这一枚），
这样将来任何人再往 `database/seeders/**` 丢数据件（json／mjs／cjs）都会当场红，而不是等到
下一次 seed 才炸。`.md` 不在此列（非脚本件），故不需要额外排除。
"""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
SEEDERS_DIR = REPO_ROOT / "server" / "database" / "seeders"

# default 导出必须是「类／函数／指向可调用符号」，与上游 `typeof source === 'function'` 同形；
# 刻意排除 `export default {`（对象字面量＝json 模块的默认导出形态，正是原红的形状）
DEFAULT_CALLABLE_RE = re.compile(r"^\s*export\s+default\s+(abstract\s+)?(class|function|[A-Za-z_$][\w$]*)", re.MULTILINE)

# 与 @poppinss/utils isScriptFile 同口径的后缀集（.d.ts 单独排除）
SCRIPT_SUFFIXES = {".js", ".json", ".cjs", ".mjs", ".ts"}


def _is_script_file(path: Path) -> bool:
    if path.suffix not in SCRIPT_SUFFIXES:
        return False
    # foo.d.ts → false（上游唯一例外）
    return path.name.endswith(".d.ts") is False


def test_seeders_dir_exists():
    assert SEEDERS_DIR.is_dir(), f"seeder 扫描根不存在：{SEEDERS_DIR}"


def test_no_data_script_files_under_seeders():
    """扫描根内不得有非 seeder 的脚本件（尤其 .json——上游把它当脚本件加载）。"""
    offenders = [
        p.relative_to(REPO_ROOT).as_posix()
        for p in SEEDERS_DIR.rglob("*")
        if p.is_file() and _is_script_file(p) and p.suffix != ".ts"
    ]
    assert not offenders, (
        "database/seeders 是 lucid seeder 的扫描根，isScriptFile 认 .json/.mjs/.cjs/.js 为脚本件，"
        "这些文件会被当作 seeder 类加载并让 `npm run seed` 以「Invalid schema class exported by ...」"
        f"非 0 退出、截断其后 seeders。请把数据件移出扫描根（现查命中：{offenders}）"
    )


def test_every_script_file_under_seeders_default_exports_a_callable():
    """扫描根内每个脚本件必须 `export default` 一个类／函数（判据与上游逐字同形）。

    上游 runner 的判定＝`typeof source === 'function'`，不是函数即抛
    `Invalid schema class exported by "<name>"`（本机原红正是 json 的默认导出为对象）。
    刻意**不**要求 `extends BaseSeeder`：仓内 03_ApprovalFormSeeder 就是不继承基类的
    duck-typed seeder（只有 `export default class`），按基类名判会假红。
    """
    offenders = []
    for p in sorted(SEEDERS_DIR.rglob("*")):
        if not p.is_file() or not _is_script_file(p):
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        if not DEFAULT_CALLABLE_RE.search(text):
            offenders.append(p.relative_to(REPO_ROOT).as_posix())
    assert not offenders, (
        "以下文件位于 seeder 扫描根、会被 isScriptFile 选中，却没有 default 导出的类／函数，"
        f"seed 时必抛「Invalid schema class exported by ...」：{offenders}；"
        "数据件请放 server/database/ 之外或改后缀（如 .md 便不被选中）"
    )

