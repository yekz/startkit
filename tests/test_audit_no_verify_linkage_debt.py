# -*- coding: utf-8 -*-
"""`--no-verify` 跳闸提交欠账审计的守卫（2026-09-30 建，待办 L63 族子项④）。

要锁的行为：一笔**自述跳过钩子**的提交，若其文件集命中 `docs/checklist/*.md` 的某条触发面
却没带上对应同步件，审计必须点名（sha + 触发面 + 欠的同步件）并以 exit 1 收口。
背景实证：对端 `77a3f10e` 改 `tests/miniprogram` 六套（+230/−38）未带
`docs/testing/E2E-用户故事映射.md`，message 自述因 `scope=FULL` 超时而 `--no-verify`；
R2 这类跨面联动闸在被整体跳过的 pre-commit 里根本没机会开口，账转嫁给下一位 merge 方。

夹具姿势：`tmp_path` 起独立 git 仓库 + 一份**最小 docs/checklist 夹具**（规则源），
并把真实 `scripts/check_change_linkage.py` 拷进夹具供审计只读复用（禁改本体）。
禁拿本仓真实历史做断言——并行会话随时推进 HEAD，历史类断言必腐。
"""
from __future__ import annotations

import importlib.util
import io
import os
import shutil
import subprocess
import sys
from contextlib import redirect_stdout
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
AUDIT = REPO_ROOT / "scripts" / "audit_no_verify_linkage_debt.py"
LINKAGE = REPO_ROOT / "scripts" / "check_change_linkage.py"

# 夹具清单：触发面 = tests/miniprogram/*，需同步件 = docs/testing/E2E-映射.md。
# 「必须同步」命中 check_change_linkage 的 BLOCK 关键词，档位与真实 R2 条目同形；
# 第二条是 kind=manual（无路径判据），用来验证 manual 项永不计账。
CHECKLIST_FIXTURE = """# 检查清单 · 测试体系联动（夹具）

## 触发修改项

<!-- trigger: tests/miniprogram/* -->

## 需同步修改项

- [ ] 改测试 → `docs/testing/E2E-映射.md` 对应节同步（R2 联动守卫，必须同步）
- [ ] 改语义 → 人工做一次测试基座盘点 <!-- link: id=07.m kind=manual severity=BLOCK hint="人工项" -->
"""


def _run_git(args: list[str], cwd: Path) -> str:
    # 禁让 GIT_* 泄漏进夹具：钩子（pre-commit）派生的 pytest 进程带着 GIT_DIR/GIT_INDEX_FILE，
    # 它们会盖过 cwd 的仓库发现 ⇒ 夹具的 `git add`／`git commit` 打到本仓索引，且本仓门禁被递归触发。
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    proc = subprocess.run(["git", *args], cwd=str(cwd), capture_output=True,
                          text=True, encoding="utf-8", env=env)
    assert proc.returncode == 0, f"git {args} 失败：{proc.stdout}{proc.stderr}"
    return proc.stdout


@pytest.fixture()
def sandbox(tmp_path: Path) -> Path:
    """独立仓库 + 最小联动规则源 + 被复用解析器的只读副本。"""
    repo = tmp_path / "repo"
    (repo / "docs" / "checklist").mkdir(parents=True)
    (repo / "canon.d").mkdir()
    (repo / "scripts").mkdir()
    shutil.copyfile(LINKAGE, repo / "scripts" / "check_change_linkage.py")
    (repo / "docs" / "checklist" / "07-testing.md").write_text(CHECKLIST_FIXTURE, encoding="utf-8")
    _run_git(["init", "-b", "main", str(repo)], tmp_path)
    for cfg in (["config", "user.email", "t@example.com"], ["config", "user.name", "T"],
                ["config", "commit.gpgsign", "false"], ["config", "core.quotepath", "false"]):
        _run_git(cfg, repo)
    (repo / "README.md").write_text("seed\n", encoding="utf-8")
    _run_git(["add", "README.md"], repo)
    _run_git(["commit", "-m", "seed"], repo)
    return repo


def _commit(repo: Path, message: str, **files: str) -> str:
    """写入 files（相对路径 → 内容）后提交，返回 sha。"""
    for rel, content in files.items():
        path = repo / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        _run_git(["add", "--", rel], repo)
    _run_git(["commit", "-m", message], repo)
    return _run_git(["rev-parse", "HEAD"], repo).strip()


def _load_audit():
    """按文件路径加载审计件（独立模块名，禁顶掉 tests/ 里已注册的 check_change_linkage）。"""
    spec = importlib.util.spec_from_file_location("audit_no_verify_linkage_debt", AUDIT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def _audit(repo: Path, argv_extra: list[str] | None = None) -> tuple[int, str]:
    mod = _load_audit()
    buf = io.StringIO()
    with redirect_stdout(buf):
        code = mod.main(["--repo", str(repo)] + (argv_extra or []))
    return code, buf.getvalue()


# ---------- 坏形必抓 ----------

def test_no_verify_commit_missing_doc_is_caught(sandbox: Path):
    """一笔 `--no-verify` 且只改测试的提交 → 必须抓到并点名 sha／触发面／欠的同步件。"""
    sha = _commit(sandbox, "test: 补覆盖（本批 scope=FULL 超时故 --no-verify）\n\n正文一行",
                  **{"tests/miniprogram/coverage-x.test.js": "x\n"})
    code, out = _audit(sandbox)
    assert code == 1, f"跳闸欠账未被判红：\n{out}"
    assert sha[:12] in out, f"须点名提交 sha：\n{out}"
    assert "docs/testing/E2E-映射.md" in out, f"须点名欠的同步件：\n{out}"
    assert "tests/miniprogram/coverage-x.test.js" in out, f"须点名触发面：\n{out}"
    assert "--no-verify" in out, f"须回显跳闸声明：\n{out}"
    assert "07.m" not in out, "kind=manual 的条目不得计账（永远无法由文件集满足 = 永久噪音）"


def test_no_verify_merge_commit_is_audited_against_first_parent(sandbox: Path):
    """merge 收口同属跳闸面：对侧带入测试文件、合并消息自述 --no-verify → 同样入账。"""
    _run_git(["checkout", "-b", "peer"], sandbox)
    _commit(sandbox, "test(peer): 新增覆盖", **{"tests/miniprogram/peer.test.js": "p\n"})
    _run_git(["checkout", "main"], sandbox)
    _commit(sandbox, "chore: 无关改动", **{"README.md": "seed2\n"})
    _run_git(["merge", "--no-ff", "-m", "merge peer（--no-verify：门禁被命令上限截断）", "peer"],
             sandbox)
    code, out = _audit(sandbox)
    assert code == 1, f"merge 跳闸欠账未被抓到：\n{out}"
    assert "tests/miniprogram/peer.test.js" in out, f"进内容须按第一父计算：\n{out}"


# ---------- 好形不误报 ----------

def test_no_verify_commit_with_doc_is_clean(sandbox: Path):
    """同批带上同步件 → 无欠账（不做「有 --no-verify 就红」的粗暴判定）。"""
    _commit(sandbox, "test: 补覆盖（--no-verify）",
            **{"tests/miniprogram/coverage-x.test.js": "x\n",
               "docs/testing/E2E-映射.md": "| 条目 1 |\n"})
    code, out = _audit(sandbox)
    assert code == 0, f"已同批带上同步件仍被判欠账：\n{out}"


def test_commit_without_no_verify_token_is_skipped(sandbox: Path):
    """默认只审跳闸提交：同一坏形没自述 --no-verify（钩子照跑，由闸自己拦）→ 不入账。"""
    _commit(sandbox, "test: 补覆盖", **{"tests/miniprogram/coverage-x.test.js": "x\n"})
    code, out = _audit(sandbox)
    assert code == 0, f"未跳闸的提交被误当欠账：\n{out}"
    code2, out2 = _audit(sandbox, ["--include-clean"])
    assert code2 == 1, f"--include-clean 未把未跳闸提交纳入核对：\n{out2}"


def test_commits_flag_bounds_the_scan(sandbox: Path):
    """`-n` 决定扫描窗口且必须有界：欠账落在窗口外就不该被翻出来（无界扫描会拖死调用方）。"""
    _commit(sandbox, "test: 早先一笔（--no-verify）",
            **{"tests/miniprogram/z.test.js": "z\n"})
    _commit(sandbox, "chore: HEAD 只动 README", **{"README.md": "head\n"})
    code, out = _audit(sandbox, ["-n", "1"])
    assert code == 0, f"-n 1 只看 HEAD，窗口外的旧账不得被翻出：\n{out}"
    code2, out2 = _audit(sandbox, ["-n", "10"])
    assert code2 == 1, f"把窗口放宽到 10 条应看见那笔旧账：\n{out2}"


# ---------- 判据纯度 ----------

def test_non_file_expectations_are_not_counted_as_debt():
    """`grep -rn "x" docs/`、`/pages/workbench`、`.timeline-*` 不是文件，
    永远无法由「同批 staged」满足——计账即永久噪音，exit 码也就没人再信。"""
    mod = _load_audit()
    keep = mod.file_shaped_expectations([
        r"docs/testing/E2E\-用户故事映射\.md",
        r"tests/test_structural_governance\.py",
        r"tests/test_themes\.py::test_modal_component_self_hosts_theme",
    ])
    assert keep == ["docs/testing/E2E-用户故事映射.md", "tests/test_structural_governance.py",
                    "tests/test_themes.py"], keep
    drop = mod.file_shaped_expectations([
        r"grep\ \-rn\ \"旧标识符\"\ docs/\ canon\.d/",
        r"/pages/workbench",
        r"\.timeline\-\[^\]\*",
        r"switchTab\ /pages/approval/index",
    ])
    assert drop == [], f"非文件形判据被当成欠账同步件：{drop}"


def test_repo_without_checklist_dir_fails_closed(tmp_path: Path):
    """没有规则源 = 没有判据 → 报错退出（exit 2），禁「零欠账」假绿。"""
    empty = tmp_path / "empty"
    (empty / "docs").mkdir(parents=True)
    (empty / "canon.d").mkdir()
    _run_git(["init", "-b", "main", str(empty)], tmp_path)
    code, out = _audit(empty)
    assert code == 2, f"缺规则源却静默放行：\n{out}"


def test_audit_never_hooks_itself_into_commit_gates():
    """本件定位＝**事后审计**，不是新钩子：`--no-verify` 同时关掉 pre-commit / commit-msg /
    pre-merge-commit，把判据搬到任一钩子位都会被同一个开关静音（那条路由由另一批施工持有，
    此处只锁本件不自挂）。判据取"是否被执行"而非"是否被提到"：pytest_scope.py 的裁剪映射
    把「改审计件」映射到「跑审计件的守卫测试」，是数据不是挂闸——唯一合法引用形态。"""
    src = AUDIT.read_text(encoding="utf-8")
    assert "pre-commit" not in src.split('"""')[2], "审计件不得自称钩子"
    watched = sorted((REPO_ROOT / "scripts" / "git-hooks").iterdir())
    watched.append(REPO_ROOT / "scripts" / "install-git-hooks.sh")
    for p in watched:
        if not p.is_file():
            continue
        for lineno, line in enumerate(p.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
            if "audit_no_verify_linkage_debt" not in line:
                continue
            legal = (
                p.name == "pytest_scope.py"
                and "test_audit_no_verify_linkage_debt.py" in line
                and "subprocess" not in line and "python" not in line
            )
            assert legal, (
                f"{p.name}:{lineno} 把事后审计挂进了提交钩子位（该路由不属本件，须撤销）：{line.strip()}"
            )
