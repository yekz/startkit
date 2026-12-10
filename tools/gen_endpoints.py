#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gen_endpoints.py — 由 canon.d/env.yaml 生成「生产端点/主机名」代码常量（两端各一份）。

生成目标与消费方
  · server/app/services/lib/canon-endpoints.generated.ts
      → server/config/cors.ts（生产 CORS origin 白名单）
      → server/tests/cors.spec.ts（预检用例的 Origin 样本，须是白名单内的域）
  · miniprogram/utils/canon-endpoints.generated.ts
      → miniprogram/config.ts（trial/release 环境的 apiBase 生产分支）

单一权威源：canon.d/env.yaml
  手写源 = backend.productionBaseUrl / admin.productionBaseUrl（两条完整 URL）
            + hosts.apex / hosts.www / hosts.app（URL 承载不了的三枚裸主机名）+ certDirPrefix。
  本脚本派生 = api/admin 两枚裸主机名（从 URL 剥协议）、scheme（从 URL 取协议段）、
            app/apex 的 origin（scheme + "://" + host）、证书目录（certDirPrefix + "/" + apex）、
            生产 CORS origin 白名单、nginx 301 目标。canon 内不出现第二份 api/admin 域名真相。
  改域名 → 只改 canon.d/env.yaml → 跑 `python tools/canon_orchestrator.py --all`（本脚本已接进归口）。

无法 import 生成物的模板类消费方（nginx conf、admin-web/index.html 的 CSP meta、
scripts/*.sh 与 deploy-ecs.sh）走**比对守卫**而非生成物：tests/test_endpoint_ssot.py
逐处断言「出现的 host 已登记 + URL 等于 canon 派生值 + 生成物与 render 逐字节相同」。

生成物禁手改（下次重编整份覆盖）。渲染为纯函数：无副作用、无时间戳，保证可比对幂等。

用法：python tools/gen_endpoints.py            # 写盘（内容未变则跳过）
      python tools/gen_endpoints.py --stdout   # 只打印两份产物到标准输出（人工核对用，不落盘）
"""
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_SERVER = os.path.join(
    REPO_ROOT, "server", "app", "services", "lib", "canon-endpoints.generated.ts")
OUT_MP = os.path.join(
    REPO_ROOT, "miniprogram", "utils", "canon-endpoints.generated.ts")


# ── 派生（唯一实现，守卫与生成器共用，禁在别处再算一遍）────────────────────────
def host_of(url: str) -> str:
    """完整 URL → 裸主机名（剥协议、剥路径）。"""
    if "://" not in url:
        raise ValueError(f"URL 缺协议段，无法派生主机名：{url!r}")
    return url.split("://", 1)[1].split("/", 1)[0].strip("[]")


def scheme_of(url: str) -> str:
    """完整 URL → 协议段（生产两条 URL 必须同协议，见 facts() 的 fail-closed 断言）。"""
    if "://" not in url:
        raise ValueError(f"URL 缺协议段，无法派生 scheme：{url!r}")
    return url.split("://", 1)[0]


def facts() -> dict:
    """canon.d/env.yaml → 生产端点派生字典（域名轮换时唯一需要改的是 canon）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    env = load_canon().env
    api_url = env.backend.productionBaseUrl
    admin_url = env.admin.productionBaseUrl
    scheme = scheme_of(api_url)
    if scheme_of(admin_url) != scheme:
        raise ValueError(f"两条 productionBaseUrl 协议不一致（{scheme!r} vs {scheme_of(admin_url)!r}）")
    hosts = {
        "api": host_of(api_url),
        "admin": host_of(admin_url),
        "apex": env.hosts.apex,
        "www": env.hosts.www,
        "app": env.hosts.app,
    }
    origins = {
        "api": api_url,
        "admin": admin_url,
        "app": f"{scheme}://{hosts['app']}",
        "apex": f"{scheme}://{hosts['apex']}",
    }
    return {
        "scheme": scheme,
        "hosts": hosts,
        "origins": origins,
        # 生产 CORS origin 白名单（顺序 = server/config/cors.ts 现盘顺序，便于逐条比对）
        "cors_origins": [origins["api"], origins["app"], origins["admin"]],
        # 证书目录 = certDirPrefix + "/" + apex（nginx ssl_certificate 与运维脚本 CERT_DIR 同源）
        "cert_dir": env.certDirPrefix.rstrip("/") + "/" + hosts["apex"],
    }


# ── 渲染 ────────────────────────────────────────────────────────────────────
def render_server_ts() -> str:
    """server 端生成物（ESM TS）：CORS 白名单 + 三枚 origin 具名常量。"""
    f = facts()
    lines = [
        "// canon-endpoints.generated.ts — 自动生成，勿手改（下次重编整份覆盖）",
        "// 单一权威源：canon.d/env.yaml（hosts 与两条 productionBaseUrl）",
        "// 生成器：tools/gen_endpoints.py   消费方：server/config/cors.ts、server/tests/cors.spec.ts",
        "// 域名轮换：改 canon.d/env.yaml → python tools/canon_orchestrator.py --all",
        "",
        "/** 生产 API 入口 origin（= canon env.backend.productionBaseUrl） */",
        f"export const API_ORIGIN = {q(f['origins']['api'])}",
        "/** 生产后台站点 origin（= canon env.admin.productionBaseUrl） */",
        f"export const ADMIN_ORIGIN = {q(f['origins']['admin'])}",
        "/** 项目主域 origin（canon 只登记裸主机名，协议由本生成器取 productionBaseUrl 的协议段） */",
        f"export const APP_ORIGIN = {q(f['origins']['app'])}",
        "",
        "/**",
        " * 生产 CORS origin 白名单（严格域名白名单，防任意网站跨域调用后端）。",
        " * 顺序即 canon 登记顺序：api / app / admin。",
        " */",
        "export const PROD_CORS_ORIGINS: string[] = [API_ORIGIN, APP_ORIGIN, ADMIN_ORIGIN]",
        "",
    ]
    return "\n".join(lines) + "\n"


def render_miniprogram_ts() -> str:
    """小程序端生成物（CJS TS）：trial/release 环境的 API 基址。"""
    f = facts()
    lines = [
        "// 由 tools/gen_endpoints.py 生成（canon.d/env.yaml 单一事实源），禁止手改",
        "// 消费方：miniprogram/config.ts —— ENV === 'dev' 之外的分支取本常量作 apiBase",
        "module.exports = {",
        "  // 生产 API 基址（= canon env.backend.productionBaseUrl；小程序 request 合法域名同此域）",
        f"  PROD_API_BASE: {q(f['origins']['api'])},",
        "};",
        "",
    ]
    return "\n".join(lines) + "\n"


def q(s: str) -> str:
    """JS 字符串字面量（单引号，与三端现有生成物同风格；反斜杠/单引号转义）。"""
    return "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'"


# ── 写盘 ────────────────────────────────────────────────────────────────────
def _write_if_changed(path: str, content: str) -> None:
    try:
        with open(path, encoding="utf-8") as fh:
            if fh.read() == content:
                print(f"[gen_endpoints] 内容未变化，跳过写盘 {os.path.relpath(path, REPO_ROOT)}")
                return
    except FileNotFoundError:
        pass
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(content)
    print(f"[gen_endpoints] 生成 {os.path.relpath(path, REPO_ROOT)}")


def main() -> int:
    server_ts = render_server_ts()
    mp_ts = render_miniprogram_ts()
    if "--stdout" in sys.argv:
        sys.stdout.write(server_ts + "\n// ─── miniprogram ───\n" + mp_ts)
        return 0
    _write_if_changed(OUT_SERVER, server_ts)
    _write_if_changed(OUT_MP, mp_ts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
