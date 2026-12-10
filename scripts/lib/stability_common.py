# -*- coding: utf-8 -*-
"""稳定性分层判定公共模块（2026-08-26 建）。

设计：docs/architecture/稳定性分层治理.md（已拍板 2026-08-26）。
职责：把「staged 文件 × canon.d/stability.yaml 分层清单」的判定做成纯函数，
     供 pre-commit（--mode=precommit）、commit-msg（--mode=commitmsg）与
     pytest（tests/test_stability_guard.py 必失败探针）三方复用——守卫逻辑单点。

分层语义（与设计文档 §3 一致）：
  frozen     冻结层：默认禁止修改；pre-commit **放行并触发自动 QA 审查**（审查报告落盘 outputs/），
             实际拦截由 commit-msg 承担（强制 commit message 带 [FROZEN-APPROVED:<理由>]）；
             若 commit-msg hook 缺失则 pre-commit 仍 fail-closed（defense-in-depth）。
  controlled 受控层：owner 审批 + CHANGE_CHECKLIST 联动 + 全量回归；pre-commit
             仅 warn（不阻断正常受控修改）；commit-msg 强制 [STABLE-CORE]。
  active     活跃层：默认放行。
  volatile   自由层：豁免目录（gitignored/一次性产物），不拦截。

结构强制：每个 layer 必须带 note（缺 note 抛错，同 guards.yaml node_ratchet 先例）。
"""
from __future__ import annotations

import fnmatch
import json
import os
import re
import subprocess
import sys
from datetime import datetime

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from canon_schema import GuardsConfigError, _load_yaml_with_includes  # noqa: E402

STABILITY_YAML = os.path.join(ROOT, "canon.d", "stability.yaml")

# commit 标记（设计 §8）：冻结层 [FROZEN-APPROVED:<理由>]，受控层 [STABLE-CORE]；二者可同时出现。
FROZEN_MARKER_RE = re.compile(r"\[FROZEN-APPROVED:[^\]]+\]")
CONTROLLED_MARKER_RE = re.compile(r"\[STABLE-CORE\]")

# review-diff 模式提示语（冻结层被 pre-commit 拦截后，自动启动 QA 审查的说明）。
REVIEW_HINT = (
    "已自动启动 QA 审查：AI 子代理将对冻结层改动做 diff 逐行审查 / 冻结理由核对 / "
    "单源实现风险（并发·租户隔离·数据完整性）/ 测试覆盖盘点 / 回归影响面评估；"
    "审查报告落盘 docs/方案/ 或 outputs/，作为老板批准依据。"
)

# classify() 返回值（分层名）
LAYER_FROZEN = "frozen"
LAYER_CONTROLLED = "controlled"
LAYER_ACTIVE = "active"
LAYER_VOLATILE = "volatile"

# stability.yaml 配置节
_SECTIONS = ("frozen", "controlled", "volatile_skip_dirs")


class StabilityConfigError(Exception):
    """stability.yaml 结构非法时抛出（fail-closed）。"""


def load_stability(raw: dict = None) -> dict:
    """读取 canon.d/stability.yaml，返回 {version, frozen, controlled, volatile_skip_dirs}。

    结构校验照 load_guards() 的 note 强制先例：
      - 每个 layer 必须含 note（说明分层理由）与 values（list[str]）。
      - 缺失 / 类型错误 → StabilityConfigError（fail-closed，绝不放行）。
    """
    if raw is None:
        if not os.path.exists(STABILITY_YAML):
            raise StabilityConfigError("找不到稳定性分层配置: %s" % STABILITY_YAML)
        raw = _load_yaml_with_includes(STABILITY_YAML)
    if not isinstance(raw, dict):
        raise StabilityConfigError("stability.yaml 顶层必须是映射")
    if "version" not in raw:
        raise StabilityConfigError("stability.yaml 缺 version（须显式声明清单版本）")
    for sec in _SECTIONS:
        node = raw.get(sec)
        if not isinstance(node, dict):
            raise StabilityConfigError("stability.yaml 缺 %s（须为 {note, values} 结构）" % sec)
        if not node.get("note"):
            raise StabilityConfigError("stability.yaml %s 缺 note（分层须说明理由，结构强制）" % sec)
        if not isinstance(node.get("values"), list) or not all(
            isinstance(v, str) and v.strip() for v in node["values"]
        ):
            raise StabilityConfigError("stability.yaml %s.values 必须是非空字符串 list" % sec)
    return raw


def _match(path: str, entry: str) -> bool:
    """单条清单匹配：目录前缀（以 / 结尾）/ glob（含 *?[ ）/ 精确路径。"""
    norm_path = path.replace("\\", "/")
    norm_entry = entry.replace("\\", "/")
    if norm_entry.endswith("/"):
        return norm_path.startswith(norm_entry)
    if any(ch in norm_entry for ch in "*?["):
        return fnmatch.fnmatch(norm_path, norm_entry)
    return norm_path == norm_entry


def classify(path: str, cfg: dict) -> str:
    """分层判定纯函数：frozen | controlled | active | volatile。

    优先级：volatile（豁免目录，先跳过）> frozen > controlled > active。
    volatile_skip_dirs 按「路径前缀」匹配（目录豁免语义，覆盖 tests/tmp-* 目录名前缀）。
    """
    norm = path.replace("\\", "/")
    for skip in cfg.get("volatile_skip_dirs", {}).get("values", []):
        norm_skip = skip.replace("\\", "/")
        if norm.startswith(norm_skip):
            return LAYER_VOLATILE
    for entry in cfg.get("frozen", {}).get("values", []):
        if _match(norm, entry):
            return LAYER_FROZEN
    for entry in cfg.get("controlled", {}).get("values", []):
        if _match(norm, entry):
            return LAYER_CONTROLLED
    return LAYER_ACTIVE


def staged_files() -> list:
    """staged 文件 (status, path) 列表（-c core.quotePath=false，中文路径兼容）。

    与 pytest_scope.staged_files() 同款；status A=新增/M=修改/D=删除/R=重命名。
    """
    r = subprocess.run(
        ["git", "-c", "core.quotePath=false", "diff", "--cached", "--name-status"],
        capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        return []
    out = []
    for line in r.stdout.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        status = parts[0][0] if parts else "M"
        path = parts[1] if len(parts) > 1 else parts[0]
        if len(parts) > 2:
            # R100\told\tnew → 新路径是重命名后的目标，按 M 语义处理
            path = parts[2]
            status = "M"
        out.append((status, path))
    return out


def diff_numstat(paths: list = None) -> dict:
    """staged diff 增删行统计 {path: {"additions": int, "deletions": int}}。

    解析 `git diff --cached --numstat`（与 staged_files() 同款 -c core.quotePath=false，
    中文/空格路径兼容）。二进制文件（-\\t-）按 0 计；非 git 仓库 / 命令失败 → {}。
    paths: 传入则只统计这些路径（review-diff 只关心冻结层命中文件）。
    """
    cmd = ["git", "-c", "core.quotePath=false", "diff", "--cached", "--numstat"]
    if paths:
        cmd += ["--"] + list(paths)
    r = subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        return {}
    out = {}
    for line in r.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        adds, dels, path = parts[0], parts[1], parts[2]
        out[path] = {
            "additions": int(adds) if adds.isdigit() else 0,
            "deletions": int(dels) if dels.isdigit() else 0,
        }
    return out


def review_diff(files: list, cfg: dict) -> dict:
    """冻结层命中清单 + diff 统计（--review-diff 模式消费；纯信息输出，不拦截）。

    files: (status, path) 元组或纯路径字符串的迭代（同 check()）。
    返回结构化 dict：
      frozen_files: [{"path", "status"}] 冻结层命中清单（status 取自 staged，M/A/D/R）
      diff_summary: {path: {"additions", "deletions"}} staged diff 增删行统计
      review_hint:  自动 QA 审查提示语
      ts:           输出时间戳（ISO 8601）
    冻结层无命中 → frozen_files 为空 list；本函数不抛错、不拦截
    （拦截仍由 precommit 模式负责；本模式只供审查消费，不受 commit-msg 标记影响）。
    """
    frozen = []
    for item in files:
        path = item[1] if isinstance(item, tuple) else item
        status = item[0] if isinstance(item, tuple) else "M"
        if classify(path, cfg) == LAYER_FROZEN:
            frozen.append({"path": path, "status": status})
    frozen_paths = [f["path"] for f in frozen]
    stats = diff_numstat(frozen_paths)
    diff_summary = {
        p: stats.get(p, {"additions": 0, "deletions": 0}) for p in frozen_paths
    }
    return {
        "frozen_files": frozen,
        "diff_summary": diff_summary,
        "review_hint": REVIEW_HINT,
        "ts": datetime.now().astimezone().isoformat(timespec="seconds"),
    }


def read_commit_message(msg_path: str) -> str:
    """读取 commit message 文件内容（commit-msg 钩子 $1 = .git/COMMIT_EDITMSG）。"""
    with open(msg_path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


def marker_hits(message: str) -> tuple:
    """commit message 中命中的标记 → (has_frozen, has_controlled)。"""
    return (
        bool(FROZEN_MARKER_RE.search(message or "")),
        bool(CONTROLLED_MARKER_RE.search(message or "")),
    )


def _hooks_disabled() -> bool:
    """门禁停用态探测（2026-11-04 老板裁定：commit 门禁停用，靠 agent 自觉回归）。

    两种实况都算停用，都要认：
      ① `.git/hooks-disabled/` 目录存在 —— 停用动作是把已装钩子搬进去；
      ② `.git/hooks/` 里**没有任何激活钩子**（只有 *.sample，或目录不存在）—— 干净克隆后
         从未安装过的树就是这个形态，没有可搬的钩子，但拦截方同样不存在。
    判据本质＝「本仓当前没有 pre-commit / commit-msg 在真正执行」，而不是某条搬移动作的痕迹。
    """
    git_dir = os.path.join(ROOT, ".git")
    if os.path.isfile(git_dir):
        try:
            with open(git_dir, "r", encoding="utf-8") as f:
                first = f.readline().strip()
            if first.startswith("gitdir:"):
                real = first.split(":", 1)[1].strip()
                if not os.path.isabs(real):
                    real = os.path.join(os.path.dirname(git_dir), real)
                git_dir = real
        except OSError:
            return False
    if os.path.isdir(os.path.join(git_dir, "hooks-disabled")):
        return True
    hooks_dir = os.path.join(git_dir, "hooks")
    if not os.path.isdir(hooks_dir):
        return True  # 连 hooks 目录都没有 ⇒ 必然无激活钩子
    for name in ("pre-commit", "commit-msg"):
        p = os.path.join(hooks_dir, name)
        if os.path.isfile(p) and os.path.getsize(p) > 0:
            return False  # 有激活钩子 ⇒ 不是停用态
    return True


def _commitmsg_hook_installed() -> bool:
    """defense-in-depth：检查 .git/hooks/commit-msg 是否存在且非空。

    precommit 放行冻结层后，实际拦截职责转移到 commit-msg（强制 [FROZEN-APPROVED] 标记）。
    若 commit-msg 钩子未安装（.git/hooks/ 不随 clone 同步），防线全失——此时 precommit
    必须继续 fail-closed 冻结层，避免裸 git commit 绕过全部守卫。
    """
    git_dir = os.path.join(ROOT, ".git")
    # worktree 或 bare 仓库：.git 可能是指向 gitdir 文件的文本；兼容两种形态
    hooks_dir = os.path.join(git_dir, "hooks")
    # 若 .git 是 worktree 指针文件（内容形如 "gitdir: /path/to/.git/worktrees/..."），
    # 解析后再找 hooks；否则直接用 hooks_dir
    if os.path.isfile(git_dir):
        try:
            with open(git_dir, "r", encoding="utf-8") as f:
                first = f.readline().strip()
            if first.startswith("gitdir:"):
                real_gitdir = first.split(":", 1)[1].strip()
                if not os.path.isabs(real_gitdir):
                    real_gitdir = os.path.join(os.path.dirname(git_dir), real_gitdir)
                hooks_dir = os.path.join(real_gitdir, "hooks")
        except OSError:
            return False
    hook_path = os.path.join(hooks_dir, "commit-msg")
    if os.path.isfile(hook_path) and os.path.getsize(hook_path) > 0:
        return True
    # worktree 场景补漏：私有 gitdir（.git/worktrees/<name>/）没有 hooks/ 子目录，
    # 钩子只装在公共 gitdir（主仓库 .git/hooks/）。上面指针解析只到私有 gitdir 一层，
    # 命中不了钩子 → 假「未安装」→ 冻结层 fail-closed 假红。回退 git-common-dir 再查一次。
    if os.path.isfile(git_dir):
        try:
            common = subprocess.run(
                ["git", "-C", ROOT, "rev-parse", "--git-common-dir"],
                capture_output=True, text=True, timeout=10, encoding="utf-8", errors="replace",
            )
            if common.returncode == 0:
                common_dir = common.stdout.strip()
                if common_dir and not os.path.isabs(common_dir):
                    common_dir = os.path.join(ROOT, common_dir)
                common_hook = os.path.join(common_dir, "hooks", "commit-msg")
                return os.path.isfile(common_hook) and os.path.getsize(common_hook) > 0
        except (OSError, subprocess.SubprocessError):
            return False
    return False


def _write_frozen_review_report(frozen_items: list, cfg: dict) -> str:
    """precommit 放行冻结层时自动落盘 QA 审查报告（--review-diff 输出格式化写入 outputs/）。

    文件名格式：outputs/stability/review-diff-YYYYMMDD-HHMMSS.json
    返回落盘路径（供 main() 输出提示）。
    """
    result = review_diff(frozen_items, cfg)
    ts = result.get("ts", "").replace(":", "")
    out_dir = os.path.join(ROOT, "outputs", "stability")
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, "review-diff-%s.json" % ts)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    return out_path


def check(files: list, cfg: dict, message: str = None) -> tuple:
    """分层守卫判定：返回 (ok, problems, warnings, frozen_prepass_info)。

    files: (status, path) 元组或纯路径字符串的迭代。
    message: None = precommit 模式（无 message 可读，冻结 warn + 自动 review-diff；
             若 commit-msg hook 缺失则冻结仍 fail-closed）；
             非 None = commitmsg 模式（标记强制，冻结/受控缺标记均 fail）。

    problems: 必须阻断的违规列表（exit 1，fail-closed）。
    warnings: 提示性信息（owner 审批指引，不阻断正常受控修改）。
    frozen_prepass_info: precommit 模式下冻结层放行时的审查报告路径列表（供 main() 打印）。
    """
    problems = []
    warnings = []
    frozen_prepass_info = []
    has_frozen_marker, has_controlled_marker = marker_hits(message)
    frozen_items = []  # precommit 放行时收集，结束后统一写审查报告

    for item in files:
        path = item[1] if isinstance(item, tuple) else item
        layer = classify(path, cfg)
        if layer == LAYER_FROZEN:
            if message is None:
                # precommit 模式（优化：放行 + 自动 QA 审查）
                if _hooks_disabled():
                    # 门禁停用态：钩子整组搬进 hooks-disabled/，
                    # 不存在「由 commit-msg 接棒」这条腿 ⇒ 继续 fail-closed 会把每一笔
                    # 冻结层提交都拦死，而拦截方根本没有接收人。按新口径放行并明写：
                    # 标记强制已降为人工纪律（AGENTS.md 摘要卡在册）。
                    warnings.append(
                        "[FROZEN-DISABLED] %s：冻结层改动，本仓门禁已停用（hooks-disabled 在位）⇒ "
                        "不再机器拦截。请**自觉**在 commit message 携带 [FROZEN-APPROVED:<理由>]"
                        "（人工纪律，AGENTS.md 摘要卡「提交与 Git」段）。" % path
                    )
                    frozen_items.append(item)
                elif not _commitmsg_hook_installed():
                    # defense-in-depth：commit-msg 钩子缺失 → precommit 必须 fail-closed
                    problems.append(
                        "[FROZEN] %s：冻结层改动，但 commit-msg 钩子未安装 —— "
                        "precommit 必须 fail-closed（防线不能裸奔）。"
                        "请执行 scripts/git-hooks/install-git-hooks.sh 重装钩子后重试。" % path
                    )
                else:
                    # 放行 → 警告提示 + 收集审查
                    warnings.append(
                        "[FROZEN-PREPASS] %s：冻结层改动已放行（自动触发 QA 审查）；"
                        "commit-msg 阶段将强制 [FROZEN-APPROVED:<理由>] 标记。" % path
                    )
                    frozen_items.append(item)
            elif not has_frozen_marker:
                problems.append(
                    "[FROZEN] %s：commit message 缺 [FROZEN-APPROVED:<理由>]，"
                    "冻结层改动标记强制。" % path
                )
        elif layer == LAYER_CONTROLLED:
            if message is None:
                warnings.append(
                    "[CONTROLLED] %s：受控层改动，需 owner 审批（业务语义=老板/架构师；"
                    "守卫/基建=架构师；线上运维=老板）+ CHANGE_CHECKLIST 联动 + 全量回归；"
                    "commit message 须带 [STABLE-CORE]（commit-msg 阶段强制）。" % path
                )
            elif not has_controlled_marker:
                problems.append(
                    "[CONTROLLED] %s：commit message 缺 [STABLE-CORE]，受控层改动标记强制。" % path
                )
            else:
                # commitmsg 阶段已带 [STABLE-CORE]：补合规提示
                warnings.append(
                    "[CONTROLLED] %s：受控层改动，标记 [STABLE-CORE] 已带，合规。" % path
                )
        # active / volatile：放行

    # precommit 放行冻结层 → 统一写审查报告
    if message is None and frozen_items:
        out_path = _write_frozen_review_report(frozen_items, cfg)
        frozen_prepass_info.append(out_path)

    return (len(problems) == 0, problems, warnings, frozen_prepass_info)


def main(argv: list = None) -> int:
    """CLI 入口（供 pre-commit 与 commit-msg 复用）。

    用法：
      python scripts/check_stability_change.py --mode=precommit
      python scripts/check_stability_change.py --mode=commitmsg <msg_file>
      python scripts/check_stability_change.py --mode=review-diff

    退出码：0 = 通过；1 = 违规（fail-closed）；2 = 用法错误。
    """
    argv = list(sys.argv[1:] if argv is None else argv)
    mode = "precommit"
    msg_file = None
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--mode":
            i += 1
            if i >= len(argv):
                print("[stability] ❌ --mode 缺参数（precommit|commitmsg|review-diff）", file=sys.stderr)
                return 2
            mode = argv[i]
        elif a.startswith("--mode="):
            mode = a.split("=", 1)[1]
        elif not a.startswith("-"):
            msg_file = a
        else:
            print("[stability] ❌ 未知参数: %s" % a, file=sys.stderr)
            return 2
        i += 1

    if mode not in ("precommit", "commitmsg", "review-diff"):
        print("[stability] ❌ 未知 mode: %s（precommit|commitmsg|review-diff）" % mode, file=sys.stderr)
        return 2
    if mode == "commitmsg":
        if not msg_file:
            print("[stability] ❌ commitmsg 模式须传入 commit message 文件路径", file=sys.stderr)
            return 2
        if not os.path.isfile(msg_file):
            print("[stability] ❌ commit message 文件不存在: %s" % msg_file, file=sys.stderr)
            return 2

    try:
        cfg = load_stability()
    except StabilityConfigError as e:
        print("[stability] ❌ %s" % e, file=sys.stderr)
        return 1

    files = staged_files()

    if mode == "review-diff":
        # 纯信息输出：冻结层命中清单 + diff 统计，不拦截（拦截由 precommit 模式负责），
        # 不读 commit message、不受 commit-msg 标记影响；无命中输出空 frozen_files + exit 0。
        result = review_diff(files, cfg)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    if not files:
        print("[stability] ✅ 无 staged 文件，跳过")
        return 0

    message = read_commit_message(msg_file) if mode == "commitmsg" else None
    ok, problems, warnings, frozen_prepass = check(files, cfg, message)

    for w in warnings:
        print("[stability] ⚠️  %s" % w)
    for p in problems:
        print("[stability] ❌ %s" % p)
    for rp in frozen_prepass:
        print("[stability] 📄 审查报告已落盘: %s" % rp)
        print("[stability]    %s" % REVIEW_HINT)
    if ok:
        if not problems and not warnings:
            print("[stability] ✅ 稳定性分层守卫通过（无冻结/受控层命中）")
        elif mode == "commitmsg":
            # commitmsg 阶段：受控层命中且已带 [STABLE-CORE]（check() 已核验）→ 合规文案
            print("[stability] ✅ 稳定性分层守卫通过（受控层命中：标记 [STABLE-CORE] 已带，合规）")
        else:
            # precommit 阶段：冻结/受控层命中均为提示，标记在 commit-msg 阶段强制
            frozen_hit = any("[FROZEN-PREPASS]" in w for w in warnings)
            controlled_hit = any("[CONTROLLED]" in w for w in warnings)
            if frozen_hit:
                print("[stability] ✅ 稳定性分层守卫通过（冻结层已放行，commit-msg 阶段将强制 [FROZEN-APPROVED:<理由>] 标记）")
            elif controlled_hit:
                print("[stability] ✅ 稳定性分层守卫通过（受控层命中仅提示，标记在 commit-msg 阶段强制）")
            else:
                print("[stability] ✅ 稳定性分层守卫通过")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
