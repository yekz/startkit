# -*- coding: utf-8 -*-
"""nginx 模板 ↔ 现网对账闸守卫（待办条 24 甲，2026-09-30）。

判据四条：
- 一致 → exit 0；内容漂移 / 现网缺件 → **fail-closed** 非零退出并打差异摘要；
- 显式授权位 `NGINX_AUDIT_SKIP=1` 才降级为 WARN 放行；
- 对账必须挂在发布链里（`cmd_deploy` 内调用），否则闸形同虚设；
- 片段的「仓库源件名 ≠ ECS 落点名」是现网既有事实，pairs 必须写死这层映射。

夹具的件集合**由 `nginx_drift_pairs()` 本身推导**（不在测试里抄第二份名册）：pairs 加一对（2026-10-15 的
`ip-proxy.conf` 就是这一档），本守卫自动多对账一份而不会假红；反过来，pairs 里点了仓库侧不存在的源件也会红。

全程只跑 fixture 临时目录，绝不碰 `/etc/nginx`。
"""
import os
import re
import shutil
import subprocess

import pytest

from _arch_util import ROOT, posix_path, resolve_bash

DEPLOY_ECS = os.path.join(ROOT, "scripts", "deploy-ecs.sh")
TEMPLATE_MAIN = os.path.join(ROOT, "scripts", "ssl-app.conf")
TEMPLATE_SNIPPET = os.path.join(ROOT, "scripts", "nginx-security-headers.conf")

# 裸 "bash" 在 Windows 解析到 WSL 桩（不做 MSYS 换算，反斜杠路径被吞成 `C:Users...`），
# 对账闸本体是 bash 件 → 解释器与路径口径一并钉住（见 _arch_util.resolve_bash）。
BASH = resolve_bash()

_SHA = shutil.which("sha256sum")


def _pairs():
    """从 `nginx_drift_pairs()` 函数体里读出 (仓库源件, 现网件名) 名册——单源在脚本，测试只消费。

    切片必须止于函数体的 `}`：函数与 `cmd_nginx_audit()` 之间还有别的 shell 件，
    那里的 `"…|…"`（管道两侧带空格）不是成对登记，按整段正文抓会捞出假名册。
    """
    src = open(DEPLOY_ECS, encoding="utf-8").read()
    start = src.index("nginx_drift_pairs() {")
    body = src[start:src.index("\n}", start)]
    out = [m.groups() for m in re.finditer(r'^\s*"([^"|]+)\|([^"|]+)"', body, re.M)]
    assert out, "nginx_drift_pairs 解析不到任何成对登记（闸在空转）"
    return out


def _fixture(tmp_path, mutate=None):
    """搭出 APP_ROOT/.git-deploy/scripts/ + 独立 NGINX_CONF_DIR，逐对初始内容一致。"""
    git_scripts = tmp_path / "app" / ".git-deploy" / "scripts"
    git_scripts.mkdir(parents=True)
    conf = tmp_path / "conf"
    conf.mkdir()
    for repo_name, live_name in _pairs():
        repo_file = os.path.join(ROOT, repo_name)
        assert os.path.isfile(repo_file), f"pairs 点了仓库侧不存在的源件：{repo_name}"
        text = open(repo_file, encoding="utf-8").read()
        (git_scripts / os.path.basename(repo_name)).write_text(text, encoding="utf-8")
        (conf / live_name).write_text(text, encoding="utf-8")
    if mutate:
        mutate(git_scripts, conf)
    return str(tmp_path / "app"), str(conf)


def _run(app_root, conf_dir, extra_env=None):
    env = dict(os.environ)
    # 交进 shell 的一侧统一走 MSYS 形（Windows 反斜杠在 bash 里是转义符，POSIX 下原样返回）
    env["APP_ROOT"] = posix_path(app_root)
    env["NGINX_CONF_DIR"] = posix_path(conf_dir)
    env.pop("NGINX_AUDIT_SKIP", None)
    if extra_env:
        env.update(extra_env)
    p = subprocess.run(
        [BASH, posix_path(DEPLOY_ECS), "nginx-audit"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        env=env, cwd=ROOT, timeout=120,
    )
    # log_error/log_warn 走 stderr、log_info 走 stdout；断言按「本次报告的全文」看
    p.all_out = (p.stdout or "") + (p.stderr or "")
    return p


@pytest.mark.skipif(not _SHA, reason="本机无 sha256sum（coreutils），对账闸依赖其存在")
def test_模板与现网一致时_exit_0(tmp_path):
    app, conf = _fixture(tmp_path)
    p = _run(app, conf)
    assert p.returncode == 0, p.stdout + p.stderr
    assert "nginx 对账通过" in p.stdout


def test_主conf漂移必拦并打差异摘要(tmp_path):
    def mutate(git_scripts, conf):
        (conf / "ssl-app.conf").write_text("# 现网老版本，缺硬化\n", encoding="utf-8")
    app, conf = _fixture(tmp_path, mutate)
    p = _run(app, conf)
    assert p.returncode != 0, "现网主 conf 与模板不一致必须 fail-closed"
    assert "ssl-app.conf 与模板不一致" in p.all_out
    assert "差异行数" in p.all_out, "漂移须给可行动摘要，不能只喊不一致"
    assert "---" in p.all_out and "+++" in p.all_out, "摘要须是 unified diff，便于定位漂移项"


def test_现网缺片段件必拦(tmp_path):
    def mutate(git_scripts, conf):
        os.remove(conf / "security-headers.conf")
    app, conf = _fixture(tmp_path, mutate)
    p = _run(app, conf)
    assert p.returncode != 0
    assert "security-headers.conf" in p.all_out


def test_授权位放行但保留告警(tmp_path):
    def mutate(git_scripts, conf):
        (conf / "security-headers.conf").write_text("drift\n", encoding="utf-8")
    app, conf = _fixture(tmp_path, mutate)
    p = _run(app, conf, {"NGINX_AUDIT_SKIP": "1"})
    assert p.returncode == 0, "显式授权位应放行（＝老板批准本批不带 nginx 变更）"
    assert "NGINX_AUDIT_SKIP=1 放行" in p.all_out


def test_发布链必须挂对账闸():
    """闸只挂在子命令上＝没人跑就等于没闸；必须嵌在 deploy 主流程内。"""
    src = open(DEPLOY_ECS, encoding="utf-8").read()
    deploy_body = src[src.index("cmd_deploy() {"):]
    deploy_body = deploy_body[:deploy_body.index("\ncmd_rollback")]
    assert "cmd_nginx_audit" in deploy_body, "cmd_deploy 未调用 nginx 对账闸"


def test_片段落点名映射写死且禁自动推送():
    src = open(DEPLOY_ECS, encoding="utf-8").read()
    body = src[src.index("nginx_drift_pairs()"):src.index("cmd_nginx_audit()")]
    assert "scripts/nginx-security-headers.conf|security-headers.conf" in body, (
        "片段的仓库源件名与 ECS 落点名不同源，pairs 必须显式映射")
    # 零生产写：对账函数内不得有真正执行的 cp / reload / 服务重启语句
    #   （提示文案里出现「sudo cp …」字符串是给人看的动作指引，不算执行）
    audit = src[src.index("cmd_nginx_audit()"):src.index("# ---------- main ----------")]
    for raw in audit.splitlines():
        stmt = raw.strip()
        if not stmt or stmt.startswith("#"):
            continue
        assert not stmt.split(None, 1)[0] in ("cp", "sudo", "nginx", "systemctl", "tee", "mv"), (
            f"对账闸内出现生产写语句：{stmt[:80]}")


def _uploads_block_bodies(text):
    """取每个 `location /uploads/ {` 的完整块体（含嵌套 location），逐字返回。"""
    bodies = []
    key = "location /uploads/ {"
    i = 0
    while True:
        j = text.find(key, i)
        if j < 0:
            return bodies
        depth, k = 0, j + len(key) - 1
        while k < len(text):
            if text[k] == "{":
                depth += 1
            elif text[k] == "}":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        bodies.append(text[j + len(key):k])
        i = k + 1


def test_三处_uploads_块体逐字一致():
    """模板头注的维护约束：硬化项漏配一处＝那个域裸奔。闸在仓库侧（现网推送须老板授权）。"""
    text = open(TEMPLATE_MAIN, encoding="utf-8").read()
    bodies = _uploads_block_bodies(text)
    assert len(bodies) == 3, f"应有 3 处 /uploads/ location（三个对外域各一），实测 {len(bodies)}"
    norm = [b.strip() for b in bodies]
    assert len(set(norm)) == 1, (
        "三处 /uploads/ 块体不一致 → 硬化指令漏配到某个域。差异域下标："
        + str([i for i, b in enumerate(norm) if b != norm[0]])
    )
    # 硬化四面必须在每份块体里都齐（不只「彼此一致」）
    for token in ("autoindex off", "default_type application/octet-stream",
                  "return 404", "include /etc/nginx/conf.d/security-headers.conf"):
        assert token in norm[0], f"/uploads/ 块体缺硬化项: {token}"
