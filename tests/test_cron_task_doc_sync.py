"""定时任务清单表 ↔ server/app/tasks/*.task.ts 对账守卫。

被校对象（两处真相）：
  - 代码侧 = `server/app/tasks/*.task.ts` 的 `static options.schedule` 字面量（运行期唯一生效值）
  - 文档侧 = `docs/ops/定时任务.md`「定时任务清单」表的 Task 文件列 + cron 列

判据（对应待办「清单表与 *.task.ts 无机器校验，且 cron 表达式是手写副本」）：
  ① 两侧文件名集合必须完全相等（新增 task 不登记 = 红；文档留死行 = 红）
  ② 同一 task 的 cron 表达式必须逐字相等（文档抄错/改码不改文档 = 红）
  ③ 任一侧解析为空、或出现「有文件无 schedule 字面量」= 红（防扫描面退化成恒真）
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TASK_DIR = ROOT / "server" / "app" / "tasks"
DOC_PATH = ROOT / "docs" / "ops" / "定时任务.md"

_SCHEDULE_RE = re.compile(r"schedule:\s*'([^']+)'")
_TASK_FILE_RE = re.compile(r"^\|\s*`([^`]+\.task\.ts)`\s*\|")
_CRON_CELL_RE = re.compile(r"`([^`]+)`")


def scan_task_dir(task_dir):
    """{文件名: cron}；文件存在但取不到 schedule 字面量 → 值为 None（禁静默跳过）。"""
    found = {}
    for path in sorted(Path(task_dir).glob("*.task.ts")):
        match = _SCHEDULE_RE.search(path.read_text(encoding="utf-8"))
        found[path.name] = match.group(1) if match else None
    return found


def parse_doc_table(doc_path):
    """{文件名: cron}；只认首列为 `*.task.ts` 的表行，其余表行（运维步骤表等）忽略。"""
    rows = {}
    for line in Path(doc_path).read_text(encoding="utf-8").splitlines():
        head = _TASK_FILE_RE.match(line)
        if not head:
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        cron = _CRON_CELL_RE.search(cells[1]) if len(cells) > 1 else None
        rows[head.group(1)] = cron.group(1) if cron else None
    return rows


def diff(code_side, doc_side):
    """两侧对账结果：(只在代码侧的文件, 只在文档侧的文件, cron 不一致明细)。"""
    only_code = sorted(set(code_side) - set(doc_side))
    only_doc = sorted(set(doc_side) - set(code_side))
    cron_diff = {
        name: (code_side[name], doc_side[name])
        for name in sorted(set(code_side) & set(doc_side))
        if code_side[name] != doc_side[name]
    }
    return only_code, only_doc, cron_diff


# --------------------------------------------------------------------------
# ①② 对账本体

def test_task_files_match_doc_table_rows():
    code, doc = scan_task_dir(TASK_DIR), parse_doc_table(DOC_PATH)
    only_code, only_doc, _ = diff(code, doc)
    assert not only_code, "这些 task 文件未登记进 docs/ops/定时任务.md 清单表：%s" % only_code
    assert not only_doc, "清单表里有磁盘不存在的 task 行（死行）：%s" % only_doc


def test_cron_expressions_match_doc_table():
    code, doc = scan_task_dir(TASK_DIR), parse_doc_table(DOC_PATH)
    _, _, cron_diff = diff(code, doc)
    assert not cron_diff, "清单表 cron 与代码 schedule 不一致（代码为准）：%s" % cron_diff


# --------------------------------------------------------------------------
# ③ 防空壳：扫描面与解析本身必须有效（G-2 反回归族「目录没了 → 恒真」的同族教训）

def test_code_side_scan_covers_every_task_file():
    expected = {p.name for p in TASK_DIR.glob("*.task.ts")}
    code = scan_task_dir(TASK_DIR)
    assert expected, "server/app/tasks/ 下没有 *.task.ts —— 扫描面已失效，本守卫恒真是假绿"
    assert set(code) == expected
    unscheduled = sorted(name for name, cron in code.items() if cron is None)
    assert not unscheduled, "这些 task 取不到 static options.schedule 字面量，对账无从判起：%s" % unscheduled


def test_doc_side_parse_is_effective():
    doc = parse_doc_table(DOC_PATH)
    assert len(doc) >= 5, "清单表只解析出 %d 行 —— 表结构或列序变了，本守卫会恒绿" % len(doc)
    assert all(cron for cron in doc.values()), "清单表存在 cron 列无反引号表达式的行：%s" % [
        k for k, v in doc.items() if not v]


# --------------------------------------------------------------------------
# 守卫的守卫：注入真破损必须被拦下

def test_guard_catches_violation(tmp_path):
    fake_code = tmp_path / "tasks"
    fake_code.mkdir()
    for name, cron in (("a.task.ts", "0 1 * * *"), ("b.task.ts", "*/30 * * * *")):
        (fake_code / name).write_text(
            "static options: TaskOptions = { schedule: '%s' }\n" % cron, encoding="utf-8")

    full = tmp_path / "full.md"
    full.write_text(
        "| Task 文件 | schedule（cron，+08:00） | 职责 |\n|---|---|---|\n"
        "| `a.task.ts` | `0 1 * * *`（每日 01:00） | 甲 |\n"
        "| `b.task.ts` | `*/30 * * * *`（每 30 分钟） | 乙 |\n", encoding="utf-8")
    code = scan_task_dir(fake_code)
    assert diff(code, parse_doc_table(full)) == ([], [], {})

    # 漏登记新增 task
    dropped = tmp_path / "dropped.md"
    dropped.write_text(
        "| Task 文件 | schedule（cron，+08:00） | 职责 |\n|---|---|---|\n"
        "| `a.task.ts` | `0 1 * * *`（每日 01:00） | 甲 |\n", encoding="utf-8")
    only_code, only_doc, _ = diff(code, parse_doc_table(dropped))
    assert only_code == ["b.task.ts"], "漏登记 task 未被拦：%s" % only_code
    assert not only_doc

    dead = tmp_path / "dead.md"
    dead.write_text(
        "| Task 文件 | schedule（cron，+08:00） | 职责 |\n|---|---|---|\n"
        "| `a.task.ts` | `0 1 * * *`（每日 01:00） | 甲 |\n"
        "| `b.task.ts` | `*/30 * * * *`（每 30 分钟） | 乙 |\n"
        "| `ghost.task.ts` | `0 3 * * *`（每日 03:00） | 幽灵 |\n", encoding="utf-8")
    _, only_doc, _ = diff(code, parse_doc_table(dead))
    assert only_doc == ["ghost.task.ts"], "文档死行未被拦：%s" % only_doc

    # cron 抄错（5 段 vs 6 段这类反向改法）
    tampered = tmp_path / "tampered.md"
    tampered.write_text(
        "| Task 文件 | schedule（cron，+08:00） | 职责 |\n|---|---|---|\n"
        "| `a.task.ts` | `0 2 * * *`（每日 02:00） | 甲 |\n"
        "| `b.task.ts` | `*/30 * * * *`（每 30 分钟） | 乙 |\n", encoding="utf-8")
    _, _, cron_diff = diff(code, parse_doc_table(tampered))
    assert cron_diff == {"a.task.ts": ("0 1 * * *", "0 2 * * *")}, "cron 漂移未被拦：%s" % cron_diff
