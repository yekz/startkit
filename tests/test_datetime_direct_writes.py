#!/usr/bin/env python3
"""G-DTW 守卫：query builder 直写 datetime 列的形态扫描（2026-09-12 全量扫描收口后的防复发机制）。

背景（docs/CHANGE_CHECKLIST-PITFALLS.md [2026-09-12] + docs/方案/2026-09-12-datetime直写全量扫描报告.md）：
Lucid `Model.query().update()` / db builder `insert/update` 直传 knex，**绕过模型
`@column({ prepare: normalizeDateTime })` 钩子**（lucid 22.4.2 源码实证：base_model/index.js:933
仅实例 save 走 prepareForAdapter；orm/query_builder/index.js:549 update 直传）。任何
`'Z'` 后缀 ISO（toISOString() 产物）落 datetime 列 → 生产严格模式 ERROR 1292 → 500；
测试环境 sql_mode 放宽截断 → 静默假绿。`new Date()` Date 对象则按 mysql2 进程本地时区
序列化，TZ≠+8 环境静默偏移 8 小时。

规则：
- 扫 server/app/**/*.ts 中全部 `.update({...})` / `.insert({...})` 调用块
  （模型实例路径 create/save/updateOrCreate 走 prepare，不在扫描面）。
- 落到 datetime 列的值表达式：
  🔴 含 toISOString( / new Date( / Date.now( / DateTime.now( / 'Z' 字符串后缀
  变量值做单层回溯（const name = expr），解析到危险形态同样 🔴。
- 白名单：null / util.now() / east8Iso(...) / db.raw(...) / 东八区形态字面量（空格或 +08:00）。

datetime 列清单 SSOT = server/database/schema.ts（@column.dateTime 派生，禁手抄列名）。
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "server"
APP = SERVER / "app"
SCHEMA = SERVER / "database" / "schema.ts"

DANGER_PATTERNS = (
    "toISOString(",
    "new Date(",
    "Date.now(",
    "DateTime.now(",
)
DANGER_Z = re.compile(r"['\"][^'\"]*Z['\"]")  # 'Z' 后缀字符串字面量（粗抓，含 'Z' 结尾 ISO）
SAFE_FORM = re.compile(
    r"^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}"  # 空格/T 形态（MySQL 可接受）
)


def _camel_to_snake(name: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


def load_datetime_columns() -> set:
    """从 schema.ts 提取全部 @column.dateTime 属性名（snake_case 键 + camelCase 原名）。"""
    schema = SCHEMA.read_text(encoding="utf-8")
    attrs = set()
    prev_dt = False
    for line in schema.splitlines():
        if "@column.dateTime" in line:
            prev_dt = True
            continue
        if prev_dt:
            m = re.search(r"declare\s+(?:public\s+)?(\w+)", line)
            if m:
                attrs.add(m.group(1))
            prev_dt = False
    keys = set()
    for a in attrs:
        keys.add(a)
        keys.add(_camel_to_snake(a))
    return keys


def _extract_balanced(text: str, start: int) -> str:
    """从 text[start]=='(' 起做括号配平，返回内部内容（含括号）。"""
    depth = 0
    for j in range(start, len(text)):
        if text[j] == "(":
            depth += 1
        elif text[j] == ")":
            depth -= 1
            if depth == 0:
                return text[start : j + 1]
    return ""


def _value_is_dangerous(expr: str, assigns: dict, depth: int = 0) -> bool:
    """判定 datetime 列右值表达式是否危险。变量做单层回溯。"""
    expr = expr.strip().rstrip(",")
    if depth < 2 and re.fullmatch(r"[\w$]+", expr) and expr in assigns:
        return _value_is_dangerous(assigns[expr], assigns, depth + 1)
    if expr in ("null", "undefined", ""):
        return False
    if any(p in expr for p in DANGER_PATTERNS):
        return True
    if DANGER_Z.search(expr):
        return True
    # 安全形态：now() / east8Iso / db.raw / 东八区字面量
    stripped = expr.lstrip()
    for safe in ("now(", "east8Iso(", "db.raw(", "east8Now("):
        if stripped.startswith(safe):
            return False
    m = re.match(r"^['\"]([^'\"]*)['\"]$", expr)
    if m and (SAFE_FORM.match(m.group(1)) or m.group(1).endswith("+08:00")):
        return False
    # 条件表达式等复合形态：内含的标识符已单层回溯，字符串拼接/模板未回溯的按字面判
    return False


def _collect_assignments(text: str) -> dict:
    """抓 `const|let name(: type)? = expr`（单行）用于变量回溯。"""
    assigns = {}
    for m in re.finditer(r"(?:const|let)\s+(\w+)\s*(?::[^=\n]+)?=\s*([^;\n]+)", text):
        assigns.setdefault(m.group(1), m.group(2))
    return assigns


def scan() -> list:
    dt_cols = load_datetime_columns()
    findings = []
    for f in sorted(APP.rglob("*.ts")):
        text = f.read_text(encoding="utf-8")
        assigns = _collect_assignments(text)
        for m in re.finditer(r"\.(update|insert)\s*\(", text):
            inner = _extract_balanced(text, m.end() - 1)
            if not inner or "{" not in inner:
                # 变量实参：回溯到赋值块再扫（FlowEngine updatePayload 模式）
                arg = inner[1:-1].strip() if inner else ""
                if re.fullmatch(r"[\w$]+", arg) and arg in assigns:
                    inner = assigns[arg]
                else:
                    continue
            for col in dt_cols:
                for km in re.finditer(rf"(?<![\w$]){col}(?![\w$])\s*:\s*([^,\n}}]+)", inner):
                    if _value_is_dangerous(km.group(1), assigns):
                        line = text.count("\n", 0, m.start()) + 1
                        findings.append(
                            f"{f.relative_to(SERVER)}:{line} [{m.group(1)}] {col} = {km.group(1).strip()}"
                        )
                        break  # 同一块同一列只报一次
    return findings


def test_no_dangerous_datetime_direct_writes():
    findings = scan()
    if findings:  # 失败时逐条打印，便于定位
        print("\n".join(findings), file=sys.stderr)
    assert not findings, (
        "发现 query builder 直写 datetime 列的危险形态（'Z' ISO / Date 对象）——\n"
        "builder 不走 Lucid prepare 归一化，严格模式 1292 / 时区偏移。改用 util.now()（东八区）。\n"
        + "\n".join(findings)
    )
