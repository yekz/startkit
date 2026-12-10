#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
secret_scan.py —— 密钥/凭证扫描闸门（G-1 · OPS-01 / 主线②）

设计目的：
    把「人工偶尔记得去掏密钥」升级为「机器在提交/CI 时拦下」。非零退出码 = 发现疑似密钥，
    可直接接 pre-commit / CI（fail-closed）。

为什么需要它：
    OPS-01 的根因是明文 QWEN_API_KEY 被硬编码进配置文件并入库（git 历史仍含）。
    即便已改用 ${QWEN_API_KEY} 占位引用，下次若有人再把明文写回，必须被机器即时拦下，
    而非等下次深度审计才发现。这是「声称守护 ≠ 真实守护（主线①）」在密钥维度的具体闸门。

检测策略（保守、低误报）：
    1. 键名敏感 + 值像密钥：JSON `"key": "value"`（同线、双引号）或 .env `KEY=value`
       （同线）中键名命中 (api_key|secret|token|password|private_key|access_key|credential)
       且值非空、非占位（${...}/<...>/TODO/空）、长度 ≥ 8。
    2. 已知前缀明文：源码/.env 中出现 sk-*/AKIA*/-----BEGIN * PRIVATE KEY/Bearer <token>/
       ghp_/wx 等强信号字面（tests/ 与 node_modules 豁免，避免假阳性）。

安全：
    - 仅读取仓库内文件，不回显密钥值（打印时脱敏为 <len=N>）。
    - 跳过 git ignored 文件（如 canon.secrets.yaml，本地机密、本就不入库）与 *.example.* 模板。
    - 不修改任何文件。
"""
import os
import re
import sys
import subprocess

# Windows 控制台默认 gbk，print emoji/中文会 UnicodeEncodeError 崩掉（误判门禁失败）；
# 统一走 UTF-8 输出，无法编码的字符替换为 ?（只影响显示，不影响扫描逻辑）。
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 豁免目录（与 _arch_util.EXCLUDE_DIRS 口径一致，避免扫 vendored/构建产物/测试夹具）
EXCLUDE_DIRS = {
    "node_modules", ".venv", "dist", "miniprogram_npm",

    ".git", ".workbuddy", "outputs", "deliverables", "reports", "logs", "backups",
    "archive", "tests",  # tests/ 允许含伪造密钥夹具，不扫
}

# 仅扫这些文件类型（密钥通常落在配置/环境/源码字面）
# （DEBT-E12）修正：`server/.env.example` **四个条件全不匹配** →
#   ① 不以 .env 结尾（`.env.example`.endswith('.env') == False）
#   ② SCAN_EXTS 无 .example/.env.example；
#   ③ `_ignored_rels` 曾对含 example 的文件整体跳过（本次已改为「扫但套白名单」）；
#   ④ `ENV_KV_RE` 分支只对 `path.endswith('.env')` 生效。
#   → 即 example 模板**从未被真正扫描过**（「跳过」是表象，扩展名不匹配才是真因）。
# 现补齐：明确把 .example 家族纳入扩展名与分支判定（尤其 .env.example 最该扫——它进 git）。
SCAN_EXTS = (".json", ".env", ".yaml", ".yml", ".js", ".ts", ".py", ".sh", ".toml",
             ".example", ".sample", ".template")


def _is_env_like(path):
    """是否按 .env 键值语法解析（含 .env.example / .env.sample 等模板变体）。"""
    return path.endswith(".env") or ".env." in path or path.endswith((".example", ".sample"))

# 键名敏感词（命中即视为「可能是密钥容器」）；非捕获组，避免嵌入时挤移 group 索引。
# 裸模式串供嵌入其他正则复用（不带内联 flag）。
SENSITIVE_KEY_PATTERN = r"(?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key|credential|auth[_-]?key)"
SENSITIVE_KEY_RE = re.compile(SENSITIVE_KEY_PATTERN, re.I)

# 强信号明文密钥前缀（无论键名如何，出现即报）
# sk- 加负向左断言：真密钥是独立 token（引号/空白/行首前缀），
# 词中子串（ask-schedule / task-management 等长连字符词）不算密钥
STRONG_SECRET_RES = [
    ("sk- 前缀（OpenAI/通义类）", re.compile(r"(?<![A-Za-z0-9])sk-[A-Za-z0-9_\-]{16,}")),
    ("AKIA AWS 访问密钥", re.compile(r"AKIA[0-9A-Z]{16}")),
    ("PEM 私钥头", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----")),
    ("Bearer 令牌", re.compile(r"Bearer\s+[A-Za-z0-9_\-\.=]{16,}")),
    ("ghp_/github 令牌", re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}")),
    ("wx 微信密钥", re.compile(r"wx[0-9a-f]{16,}[A-Za-z0-9]{8,}")),
]

# 占位/非密钥值（命中则放行）
PLACEHOLDER_RE = re.compile(
    r"^\$\{[^}]+\}$|^<[^>]+>$|^TODO$|^REPLACE_WITH|^your[-_]|^\{\{|expr:|process\.env\.|getenv\(|\$\(|^\[",
    re.IGNORECASE,
)

# JSON 双引号键值：键名含敏感词子串即可（如 "QWEN_API_KEY"），必须同线、值被双引号包裹
JSON_KV_RE = re.compile(r'"([^"]*?' + SENSITIVE_KEY_PATTERN + r'[^"]*?)"\s*:\s*"([^"]+)"', re.I)
# .env 键值：KEY=value 同行、无引号（键名含敏感词子串即可）
# （DEBT-E12）修正：原 `\s*=\s*(\S+)\s*$` 中 `\S` **可跨行**（\s 含 \n），
#   且 `$` 在 re.M 下是「每行尾」—— 于是 `KEY=` 空值行会被拼上**下一行**当值：
#   实测 `QWEN_API_KEY=\nQWEN_TURBO_MODEL=qwen-turbo` 被当成
#   `QWEN_API_KEY=QWEN_TURBO_MODEL=qwen-turbo`（假阳性）。
#   修法：值用 `[^\s]+`（排除换行）+ 显式 `[ \t]` 限定水平空白，杜绝跨行拼接。
ENV_KV_RE = re.compile(
    r"^[ \t]*([A-Za-z0-9_]*?" + SENSITIVE_KEY_PATTERN + r"[A-Za-z0-9_]*?)[ \t]*=[ \t]*([^\s]+)[ \t]*$",
    re.M | re.I,
)


def _is_example(rel):
    """*.example.* 模板文件（如 server/.env.example）——
    仍须扫描，但按更宽口径（占位符放行、非占位值即拦）。

    2026-09-16（DEBT-E12）修正：原实现对 example 文件**整体跳过**，导致
    `server/.env.example` 里的真实口令 `DB_PASSWORD=dev123456`（与 server/.env 逐字一致）
    长期漏检 —— 「守卫的输入集合 ≠ 真实攻击面」的典型。example 恰恰是最该拦的文件
    （它进 git，而真实 .env 不进）。
    """
    return "example" in rel.split("/")[-1]


def _ignored_rels(rels):
    """一次性问 git 哪些 rel 被 ignore（`check-ignore --stdin` 批量），返回被忽略的集合。

    原实现对每个文件起一次 `git check-ignore -q`：全仓模式实测 6934 次子进程、
    约 65s 卡在 waitpid（fork+exec+等子进程），而扫描本身不到 1s。
    批量后全仓只剩一次 git 调用。
    """
    if not rels:
        return set()
    try:
        r = subprocess.run(
            ["git", "-C", REPO, "check-ignore", "--stdin"],
            input="\n".join(rels), capture_output=True, text=True,
            encoding="utf-8", errors="replace",
        )
    except OSError:
        return set()
    return {ln.strip() for ln in r.stdout.splitlines() if ln.strip()}


def _iter_targets(only_files=None):
    """遍历扫描目标。

    only_files=None  → 全仓模式（os.walk，供 CI / 定时审计）：
        遍历 REPO 下所有命中 SCAN_EXTS 且非 EXCLUDE/git-ignored 的文件。
    only_files=列表  → --staged 增量模式（pre-commit 调用）：
        仅对本次 staged 的文件扫描，跳过 EXCLUDE/git-ignored/非目标扩展名。
        密钥是「本次提交引入」才需拦，历史文件已由 git 历史守卫，无需每次全仓重复扫。

    两种模式都**先收集候选、再批量查一次 git-ignore**（见 _ignored_rels）。
    """
    if only_files is not None:
        # --staged 增量模式：文件是用户主动 staged、明确要进提交的，不套用目录级 EXCLUDE
        # （全仓模式的 tests/ 目录豁免在此不生效——用户显式 stage 的测试代码同样可能含密钥，
        #  漏扫会破坏 fail-closed）。仅保留扩展名过滤 + git-ignored 过滤（本地机密不入库）。
        cands = [rel for rel in only_files if rel.endswith(SCAN_EXTS)]
        ignored = _ignored_rels(cands)
        for rel in cands:
            if rel in ignored:
                continue
            full = os.path.join(REPO, rel)
            if os.path.isfile(full):
                yield full, rel
        return
    pairs = []
    for dp, _dns, fns in os.walk(REPO):
        parts = dp.split(os.sep)
        if any(p in EXCLUDE_DIRS for p in parts):
            continue
        for fn in fns:
            if not fn.endswith(SCAN_EXTS):
                continue
            full = os.path.join(dp, fn)
            pairs.append((full, os.path.relpath(full, REPO).replace(os.sep, "/")))
    ignored = _ignored_rels([rel for _full, rel in pairs])
    for full, rel in pairs:
        if rel in ignored:
            continue
        yield full, rel


def _staged_targets():
    """从 git diff --cached 取本次 staged 的目标文件（相对仓库根）。"""
    try:
        r = subprocess.run(
            ["git", "-C", REPO, "diff", "--cached", "--name-only", "-z"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
    except OSError:
        return []
    if r.returncode != 0:
        return []
    return [f for f in r.stdout.decode("utf-8", "ignore").split("\0") if f]


def _mask(val):
    s = str(val)
    if len(s) > 8:
        return s[:4] + "…" + "<len=%d>" % len(s)
    return "<len=%d>" % len(s)


def scan(only_files=None):
    findings = []
    for path, rel in _iter_targets(only_files):
        try:
            with open(path, encoding="utf-8", errors="ignore") as fh:
                text = fh.read()
        except OSError:
            continue

        # example 模板放行集：这些值是「有意让读者填的」占位形态，不算泄漏。
        # （保守白名单：只放行明显占位词，宁可误报也不漏真口令）
        is_example = _is_example(rel)
        _EXAMPLE_OK = re.compile(
            r"^(?:change_me.*|replace_with.*|your[-_].*|todo|xxx+|<.*>|\$\{.*\}|"
            r"placeholder.*|example.*|test|fake|dummy|app|root|localhost)$",
            re.IGNORECASE,
        )

        def _example_placeholder_ok(snippet):
            """example 文件里，值**整体就是占位词**即放行。

            例：形如 `sk-` + `REPLACE_WITH_REAL_...` 的写法 —— 强信号前缀命中，但值本身
            是「REPLACE_WITH_」占位形态（2026-09-16 实测假阳性，故对强信号分支同样套白名单）。
            判据：剥掉已知密钥前缀后，剩余部分命中占位词。
            （注：本 docstring 刻意不写完整字面量 —— 否则扫描器会扫到自身源码而自报。）
            """
            if not is_example:
                return False
            body = re.sub(r"^(?:sk-|gh[pousr]_|wx|AKIA)", "", snippet.strip())
            return bool(_EXAMPLE_OK.match(body))

        # 2) 强信号明文（扫全部目标文件）
        for name, rx in STRONG_SECRET_RES:
            for m in rx.finditer(text):
                snippet = m.group(0)
                if PLACEHOLDER_RE.match(snippet.strip()):
                    continue
                if _example_placeholder_ok(snippet):
                    continue
                findings.append("[%s] %s :: %s" % (name, rel, _mask(snippet)))

        # 1) 键名敏感 + 值像密钥（仅 JSON 双引号 / .env 同线）
        if path.endswith(".json"):
            for m in JSON_KV_RE.finditer(text):
                key, val = m.group(1), m.group(2)
                if not val or PLACEHOLDER_RE.match(val) or len(val) < 8:
                    continue
                if val.lower() in ("true", "false", "null", "none"):
                    continue
                if is_example and _EXAMPLE_OK.match(val):
                    continue
                findings.append("[键名敏感·值疑似密钥] %s :: %s = %s" % (rel, key, _mask(val)))
        elif _is_env_like(path):
            for m in ENV_KV_RE.finditer(text):
                key, val = m.group(1), m.group(2)
                if not val or PLACEHOLDER_RE.match(val) or len(val) < 8:
                    continue
                if is_example and _EXAMPLE_OK.match(val):
                    continue
                findings.append("[键名敏感·值疑似密钥] %s :: %s = %s" % (rel, key, _mask(val)))
    return findings


def main(argv=None):
    argv = argv if argv is not None else sys.argv[1:]
    staged_mode = "--staged" in argv
    if staged_mode:
        only_files = _staged_targets()
        if not only_files:
            # 本次提交无目标文件（纯文档 / 删除 / 非扫描扩展名）→ 直接放行，不扫全仓
            print("=" * 60)
            print("密钥/凭证扫描闸门 (scripts/secret_scan.py --staged) · 仅扫本次 staged 目标文件")
            print("=" * 60)
            print("\n✅ 本次提交无密钥扫描目标文件，跳过全仓扫描。")
            return 0
        findings = scan(only_files)
        scope_desc = "本次 staged 目标文件（%d 个）" % len(only_files)
    else:
        findings = scan()
        scope_desc = "全仓 *.json/.env/.yaml/.js/.ts/.py（CI / 定时审计用）"
    print("=" * 60)
    print("密钥/凭证扫描闸门 (scripts/secret_scan.py) · %s" % scope_desc)
    print("=" * 60)
    if not findings:
        print("\n✅ 未发现疑似硬编码密钥。")
        return 0
    print("\n❌ 发现 %d 处疑似硬编码密钥（须改为环境变量引用 ${VAR}）：" % len(findings))
    for f in findings:
        print("   " + f)
    print("\n处理方式：将明文值替换为 ${VAR} 占位引用，真实值经 ECS 侧 shared/.env（生产）或 "
          "server/.env（本地）注入，源在 gitignored 的 canon.secrets.yaml；历史密钥须轮换 + git filter-repo 清理。")
    return 1


if __name__ == "__main__":
    sys.exit(main())