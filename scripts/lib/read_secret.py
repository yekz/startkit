#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""read_secret.py — canon.secrets.yaml 的 YAML 读取单一入口（bootstrap 注入场景专用）。

脚本侧禁自行解析 YAML（shell 解析 YAML 脆，且会漂出第二份口径）；
第三方密钥导出走 scripts/load-secrets.py，本工具只服务「读单键 + 注入 env 文件」。

子命令：
  get --key dev.dbPassword [--secrets PATH]
      stdout 打印值；文件缺失 / 键缺失 / 仍是模板占位值 → 非零退出 + stderr 可行动提示。
  inject-env --secret-key dev.dbPassword --env-key DB_PASSWORD --env-file PATH [--secrets PATH]
      把机密写入 env 文件的 NAME 行（有则原位替换最后一处赋值，无则追加）；不回显值。

退出码：2=用法/解析异常 3=文件缺失 4=键缺失 5=占位值未填
安全：值只进 stdout / 目标文件，绝不打印进日志；提示文案不含值。
"""
import argparse
import os
import re
import sys

# 占位标记与 load-secrets.py / secret_scan.py 同口径（命中 = 视为未填真值）
PLACEHOLDER_PREFIXES = ("REPLACE_WITH", "TODO", "change_me")

EXIT_USAGE = 2
EXIT_NO_FILE = 3
EXIT_NO_KEY = 4
EXIT_PLACEHOLDER = 5


def _load_secrets(path):
    try:
        import yaml
    except ImportError:
        sys.stderr.write("需要 pyyaml：请用带 pyyaml 的 python3 调用（bootstrap 的 find_python 已内置探测）\n")
        sys.exit(EXIT_USAGE)
    if not os.path.isfile(path):
        sys.stderr.write(
            "找不到机密文件 %s（须 cp canon.secrets.example.yaml 为该文件并填真值；此文件已 gitignore）\n" % path
        )
        sys.exit(EXIT_NO_FILE)
    try:
        with open(path, encoding="utf-8") as f:
            data = yaml.safe_load(f)
    except Exception:
        # 不回显异常详情：解析错误行可能含真值
        sys.stderr.write("机密文件 %s 解析失败（YAML 语法？）\n" % path)
        sys.exit(EXIT_USAGE)
    if not isinstance(data, dict):
        sys.stderr.write("机密文件 %s 内容为空或不是映射结构\n" % path)
        sys.exit(EXIT_USAGE)
    return data


def _dig(data, key):
    cur = data
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            sys.stderr.write("机密文件缺少键 %s，请在本地 gitignored 的机密文件中填入真值\n" % key)
            sys.exit(EXIT_NO_KEY)
        cur = cur[part]
    if not isinstance(cur, str) or not cur.strip():
        sys.stderr.write("机密键 %s 的值不是可用字符串（空/非文本）\n" % key)
        sys.exit(EXIT_NO_KEY)
    value = cur.strip()
    if value.startswith(PLACEHOLDER_PREFIXES):
        sys.stderr.write("机密键 %s 仍是模板占位值，请在本地机密文件中改成本机真值\n" % key)
        sys.exit(EXIT_PLACEHOLDER)
    if "\n" in value or "\r" in value:
        sys.stderr.write("机密键 %s 的值含换行，无法注入 env 文件\n" % key)
        sys.exit(EXIT_USAGE)
    return value


def cmd_get(args):
    value = _dig(_load_secrets(args.secrets), args.key)
    sys.stdout.write(value)
    return 0


def cmd_inject_env(args):
    value = _dig(_load_secrets(args.secrets), args.secret_key)
    path = args.env_file
    lines = []
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            lines = f.read().splitlines()
    # 与 dotenv 同口径：同名多行时生效的是最后一处赋值 → 替换最后一处，其余保持原样
    assign_re = re.compile(r"^[ \t]*" + re.escape(args.env_key) + r"[ \t]*=")
    last_idx = None
    for i, line in enumerate(lines):
        if assign_re.match(line):
            last_idx = i
    if last_idx is None:
        if lines and lines[-1] != "":
            lines.append("")
        lines.append("%s=%s" % (args.env_key, value))
    else:
        lines[last_idx] = "%s=%s" % (args.env_key, value)
    tmp = path + ".tmp-secret-inject"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    os.replace(tmp, path)
    # 不回显值；成败由退出码表达
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("get", help="按点号键打印机密值到 stdout")
    g.add_argument("--key", required=True)
    g.add_argument("--secrets", default=os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
        "canon.secrets.yaml"))
    g.set_defaults(fn=cmd_get)

    i = sub.add_parser("inject-env", help="把机密值注入 env 文件的指定键行（不回显）")
    i.add_argument("--secret-key", required=True)
    i.add_argument("--env-key", required=True)
    i.add_argument("--env-file", required=True)
    i.add_argument("--secrets", default=os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
        "canon.secrets.yaml"))
    i.set_defaults(fn=cmd_inject_env)

    args = ap.parse_args()
    sys.exit(args.fn(args))


if __name__ == "__main__":
    main()
