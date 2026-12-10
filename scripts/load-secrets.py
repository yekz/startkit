#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
load-secrets.py — 从 canon.secrets.yaml 读密钥、从 canon.yaml 读公开配置，导出为 server 运行环境变量。

导出的变量名与 server 侧读取的 env 键同名（多数已在 server/.env.example 登记，如
FEISHU_APP_ID / FEISHU_APP_SECRET 由 ConfigService 直读环境变量、未进模板），供 ECS
侧 server 进程 / 运维脚本取用：
  - secrets.qwen.apiKey               -> QWEN_API_KEY
  - secrets.feishu.webhookUrl         -> FEISHU_WEBHOOK
  - secrets.feishu.appId/appSecret    -> FEISHU_APP_ID / FEISHU_APP_SECRET（读飞书数据统一凭证）
  - secrets.wechat.appId/appSecret    -> WECHAT_APPID / WECHAT_SECRET（小程序登录 code2session）
  - secrets.uploads.signSecret        -> UPLOADS_SIGN_SECRET（凭证上传 URL 签名密钥；缺值 = 拒签，
                                         凭证上传 500 / 凭证读取 403，绝不回落公开 URL）
  - secrets.financeApproverOpenid     -> FINANCE_APPROVER_OPENID
  - ai.vlModel/turboModel/host        -> QWEN_VL_MODEL / QWEN_TURBO_MODEL / QWEN_HOST
ai 配置非机密，但此前漂成各环境手抄值，单源治理后由本脚本统一注入，杜绝漂移。

用法：
  python3 scripts/load-secrets.py                 # 仅打印 export 语句（供 eval 到当前 shell）
  python3 scripts/load-secrets.py <命令...>        # 注入环境变量后执行命令
  （通常由 scripts/load-secrets.sh 调用，自动选用带 pyyaml 的 python）

安全：真实值来自 gitignored 的 canon.secrets.yaml，绝不进 git / 文档；本脚本只把值放进
当前进程/子进程的环境变量，不在 stdout 回显值（仅 stderr 打印「已注入」且不显示值）。
"""
import os
import shlex
import sys
import subprocess

try:
    import yaml
except ImportError:
    sys.stderr.write("错误：需要 pyyaml。请先安装：pip install pyyaml\n")
    sys.exit(2)

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SECRETS_PATH = os.path.join(REPO_ROOT, "canon.secrets.yaml")
CANON_PATH = os.path.join(REPO_ROOT, "canon.yaml")

# canon 装配壳（canon.d/*.yaml）需经 canon_schema 的 !include 加载器解析；
# tools/ 不在本脚本默认 path，故显式注入。
sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))

# 机密键 -> 目标环境变量名（仅这些会被导出）；financeApproverOpenid 为顶层 secrets 字段，单独处理
EXPORT_MAP = [
    ("qwen", "apiKey", "QWEN_API_KEY"),
    ("feishu", "webhookUrl", "FEISHU_WEBHOOK"),
    # 飞书应用凭证：读飞书数据（wiki/doc/审批/任务等）统一走此应用取 tenant_access_token
    #（server 端 FEISHU_APP_ID / FEISHU_APP_SECRET，统一收口）
    ("feishu", "appId", "FEISHU_APP_ID"),
    ("feishu", "appSecret", "FEISHU_APP_SECRET"),
    # 微信小程序登录 code2session 必备（server 端 WECHAT_APPID/WECHAT_SECRET）
    ("wechat", "appId", "WECHAT_APPID"),
    ("wechat", "appSecret", "WECHAT_SECRET"),
    # 凭证上传签名密钥（收口批）：缺值 = server 拒签（上传 500 / 读取 403），
    # 禁回落公开 URL，故它属于「必需却没登记就跑不起来」的一类——见 canon_schema.Uploads
    ("uploads", "signSecret", "UPLOADS_SIGN_SECRET"),
]

# 千问模型配置：来自**公开** canon.yaml（ai.*），非机密，单源治理后注入 server 环境变量
AI_MAP = [
    ("vlModel", "QWEN_VL_MODEL"),
    ("turboModel", "QWEN_TURBO_MODEL"),
    ("host", "QWEN_HOST"),
]
# 占位/未填标记：命中则告警（非致命）
PLACEHOLDER_TOKENS = ("REPLACE_WITH", "TODO")


def collect_exports():
    exports = {}

    # 1) 第三方密钥（来自 gitignored canon.secrets.yaml）
    if not os.path.exists(SECRETS_PATH):
        sys.stderr.write(
            f"错误：找不到机密文件 {SECRETS_PATH}\n"
            f"请从 canon.secrets.example.yaml 复制为 canon.secrets.yaml 并填值"
            f"（该文件已被 .gitignore 忽略，不会提交）。\n"
        )
        sys.exit(1)
    with open(SECRETS_PATH, "r", encoding="utf-8") as f:
        d = yaml.safe_load(f) or {}
    sec = (d.get("secrets") or {}) if isinstance(d, dict) else {}
    for section, key, env_name in EXPORT_MAP:
        sub = sec.get(section) or {}
        val = sub.get(key) if isinstance(sub, dict) else None
        if val:  # 仅导出非空值
            exports[env_name] = str(val)
    # 财务审批人 openid 为 secrets 顶层字段（真隐私）
    fao = sec.get("financeApproverOpenid") if isinstance(sec, dict) else None
    if fao:
        exports["FINANCE_APPROVER_OPENID"] = str(fao)

    # 2) 千问模型配置（来自**公开** canon.yaml 装配壳，非机密，但需与密钥同管线注入）
    if os.path.exists(CANON_PATH):
        from canon_schema import load_canon_dict
        cd = load_canon_dict()
        ai_cfg = (cd.get("ai") or {}) if isinstance(cd, dict) else {}
        for key, env_name in AI_MAP:
            val = ai_cfg.get(key) if isinstance(ai_cfg, dict) else None
            if val:
                exports[env_name] = str(val)

    return exports


def main():
    exports = collect_exports()

    placeholder_hits = [
        k for k, v in exports.items()
        if any(tok in v for tok in PLACEHOLDER_TOKENS)
    ]
    if placeholder_hits:
        sys.stderr.write(
            f"[secrets][WARN] 以下变量仍为占位值，注入后 server 将读到占位（非致命）："
            f"{', '.join(placeholder_hits)}\n"
        )

    if len(sys.argv) <= 1:
        # 仅打印 export 语句（供 `eval "$(python3 scripts/load-secrets.py)"`），不回显值
        # shlex.quote 不可省：口令/模板 ID 含空格或 &、#、$ 等元字符时，未加引号的值
        # 会被 eval 截断并把后半截当命令执行（守卫 tests/test_load_secrets_export.py）。
        for k, v in exports.items():
            print(f"export {k}={shlex.quote(v)}")
        return 0

    cmd = sys.argv[1:]

    # 有命令：注入环境变量后执行（真值只进子进程环境，绝不涂改任何 tracked 文件）
    env = dict(os.environ)
    env.update(exports)
    hidden = ", ".join(f"{k}=<hidden>" for k in exports) or "(无)"
    sys.stderr.write(f"[secrets] 已注入环境变量（含密钥+模型配置）：{hidden}\n")
    rc = 127
    try:
        r = subprocess.run(cmd, env=env)
        rc = r.returncode
    except FileNotFoundError:
        sys.stderr.write(f"[secrets] 命令未找到：{cmd[0]}\n")
    return rc


if __name__ == "__main__":
    sys.exit(main())
