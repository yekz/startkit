#!/usr/bin/env python3
# scripts/git-hooks/log_test_run.py
#
# 给 test_run_registry.test_runs 回填 exit_code / log_path / errors。
# 由 pre-commit 后台测试子 shell 在 npm run test:japa / pytest 跑完后调用。
#
# 用法：
#   python scripts/git-hooks/log_test_run.py \
#     --suite japa --pid 12345 --exit-code 0 --log-file scripts/tmp/pre-commit-logs/japa_parallel.log
#
# 幂等：pid + suite 唯一键，ON DUPLICATE KEY UPDATE 覆盖。
# 连接参数来自 .env（HOST/PORT/USER/PASSWORD/DATABASE 读 mysql.test_runs 用的是固定库 test_run_registry，
# 只需 HOST/PORT/USER/PASSWORD）。

import argparse
import os
import re
import sys

# 注意：pymysql 不在顶层 import —— 该脚本由 pre-commit 在每次测试后调用，
# 若 pymysql 未安装（如新建环境/离线），应优雅降级（打印警告 + exit 0），
# 而非顶层崩溃打 traceback（pre-commit 虽有 `|| true` 兜底，但会留噪音且 test_runs 永不回填）。
#  修复：原顶层 `import pymysql` 缺包即崩，改为 try 内导入。


def _parse_errors_from_log(log_text: str, suite: str, exit_code: int) -> str:
    """从 stdout 日志里提取关键错误摘要（最多 2000 字符，失败才提取）。"""
    if exit_code == 0:
        return ""
    if not log_text:
        return f"exit_code={exit_code}"

    lines = log_text.splitlines()
    errors = []
    if suite == "japa":
        # Japa runner 失败：找 FAILED / Error / expected / AssertionError
        pat = re.compile(r"(FAILED|Error|AssertionError|expected|❌|not ok)", re.I)
    elif suite == "pytest":
        pat = re.compile(r"(FAILED|ERROR|short test summary info|E\s+|assert)", re.I)
    else:
        pat = re.compile(r"(FAILED|Error|❌)", re.I)

    for i, line in enumerate(lines):
        if pat.search(line):
            # 带上下一行（通常是细节）
            ctx = [line.strip()]
            if i + 1 < len(lines):
                ctx.append(lines[i + 1].strip())
            errors.append(" | ".join(ctx))
            if len(errors) >= 15:
                break

    result = "\n".join(errors)[:2000] or f"exit_code={exit_code}（无匹配关键词）"
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--suite", required=True, choices=["japa", "pytest", "miniprogram", "vitest", "package"])
    ap.add_argument("--pid", type=int, required=True, help="测试进程 pid（Japa 是 runner 进程 pid；pytest 是 bash 子 shell pid）")
    ap.add_argument("--exit-code", type=int, required=True)
    ap.add_argument("--log-file", required=True, help="stdout+stderr 完整日志文件路径")
    ap.add_argument("--log-path-team", help="存到 DB 的路径（默认 = log-file 绝对路径）")
    args = ap.parse_args()

    log_text = ""
    if os.path.isfile(args.log_file):
        try:
            with open(args.log_file, encoding="utf-8", errors="replace") as f:
                log_text = f.read()
        except Exception:
            log_text = ""

    # 从 .env 或环境变量读连接参数（bootstrap.ts 同一套）
    def _env(name, default=""):
        v = os.environ.get(name, default)
        return v or default

    host = _env("DB_HOST", "127.0.0.1")
    port = int(_env("DB_PORT", "3306"))
    user = _env("DB_USER", "root")
    password = _env("DB_PASSWORD", "")

    # 优先读根目录 .env（和 bootstrap.ts 一致的 .env 加载）
    _env_files = [os.path.join(os.getcwd(), ".env"), os.path.join(os.getcwd(), "server", ".env")]
    for ef in _env_files:
        if os.path.isfile(ef):
            try:
                with open(ef, encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line or line.startswith("#") or "=" not in line:
                            continue
                        k, v = line.split("=", 1)
                        k = k.strip()
                        v = v.strip().strip('"').strip("'")
                        if k in ("DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD") and not os.environ.get(k):
                            os.environ[k] = v
            except Exception:
                pass

    host = os.environ.get("DB_HOST", host)
    port = int(os.environ.get("DB_PORT", port))
    user = os.environ.get("DB_USER", user)
    password = os.environ.get("DB_PASSWORD", password)

    log_path_team = args.log_path_team or os.path.abspath(args.log_file)
    errors_summary = _parse_errors_from_log(log_text, args.suite, args.exit_code)

    try:
        import pymysql  # 延迟导入：缺包时优雅降级（见文件头注释）

        conn = pymysql.connect(host=host, port=port, user=user, password=password, database="test_run_registry", charset="utf8mb4")
        with conn.cursor() as cur:
            cur.execute(
                f"""UPDATE test_runs
                    SET exit_code = %s, log_path = %s, errors = %s
                    WHERE pid = %s AND suite = %s""",
                (args.exit_code, log_path_team, errors_summary, args.pid, args.suite),
            )
            if cur.rowcount == 0:
                # 没找到（bootstrap.ts 可能还没 INSERT 或进程已退）→ 补一条
                cur.execute(
                    f"""INSERT INTO test_runs (pid, suite, env, start_at, exit_code, log_path, errors)
                        VALUES (%s, %s, %s, %s, %s, %s, %s)
                        ON DUPLICATE KEY UPDATE exit_code=VALUES(exit_code), log_path=VALUES(log_path), errors=VALUES(errors)""",
                    (args.pid, args.suite,
                     os.environ.get("_REG_ENV", "windows"),
                     int(os.environ.get("_REG_START_AT", "0")),
                     args.exit_code, log_path_team, errors_summary),
                )
        conn.commit()
        conn.close()
    except Exception as e:
        # 注册表写失败不影响测试退出码——只是日志落库失败
        print(f"[log_test_run] 警告：注册表写入失败 ({e})", file=sys.stderr)
        sys.exit(0)


if __name__ == "__main__":
    main()
