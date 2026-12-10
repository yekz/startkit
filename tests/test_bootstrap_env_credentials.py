# -*- coding: utf-8 -*-
"""bootstrap dev 库口令链路守卫（待办 P2「.env.example 口令占位假值 vs 文档『已对齐』矛盾」，丙方案）。

钉死三段链路（全部用 fixture 假仓库 + 临时机密文件，禁触碰本机真 server/.env 与 canon.secrets.yaml）：
  1. scripts/lib/read_secret.py = canon.secrets.yaml 的 YAML 读取单一入口：
     文件缺失 / 键缺失 / 占位值 三种坏形必须非零退出并给可行动提示；
  2. bootstrap ② 段注入：占位口令的 server/.env + 就绪机密 → install 后 DB_PASSWORD 变真值；
     机密不可用时 .env 禁被猜测改写（坏形必抓）；已有真值不覆盖（幂等）；
  3. ②b 实连自证：--check 用 .env 凭据对回环 MySQL 只读实连一次——
     口令不符必须报「实连失败 + 口令不符」的可行动红；本机真凭据 fixture 必须报绿
     （真凭据运行时从任一工作树的 gitignored server/.env 读取，测试文件不落任何真值）。
"""
import os
import shutil
import subprocess
import sys
import tempfile

import pytest

from _arch_util import ROOT, clean_posix_path, posix_path, resolve_bash

_BOOTSTRAP = os.path.join(ROOT, "scripts", "bootstrap-dev.sh")
_READ_SECRET = os.path.join(ROOT, "scripts", "lib", "read_secret.py")
_PY = os.environ.get("PYTHON_BIN", None)

# 裸 "bash" 在 Windows 解析到 WSL 桩（不做 MSYS 路径换算，反斜杠路径被吞），被驱动件是 bash 脚本
# → 解释器与交进 shell 的路径口径一并钉住（见 _arch_util.resolve_bash）。
BASH = resolve_bash()


def _py_with_yaml():
    """现查一枚 `import yaml` 可用的解释器（posix 形），交给脚本自己的 PYTHON_BIN 注入口。

    为什么需要：Git Bash 的最小 PATH 里没有带 pyyaml 的 python3（托管环境不在其中），
    ② 段于是整段走「无带 pyyaml 的 python3 → 跳过注入」，测的从「注入链」漂成「本机缺件」，
    且红在值上（.env 仍是占位符），形似注入逻辑写错。非 Windows 下 which python3 即原口径。
    """
    for cand in (_PY, sys.executable, shutil.which("python3"), shutil.which("python")):
        if not cand:
            continue
        try:
            if subprocess.run([cand, "-c", "import yaml"], capture_output=True).returncode == 0:
                return posix_path(cand)
        except OSError:
            continue
    return ""


_PY_YAML = _py_with_yaml()

_SECRETS_READY = "dev:\n  dbPassword: \"fixture-dev-pw-42\"\n"
_ENV_TEMPLATE = (
    "NODE_ENV=development\n"
    "DB_HOST=127.0.0.1\n"
    "DB_PORT=3306\n"
    "DB_USER=app\n"
    "DB_PASSWORD=change_me_local_dev\n"
    "DB_DATABASE=app\n"
)


# --------------------------------------------------------------------------- fixtures
def _fixture_root(*, secrets_text=None, env_text=None, with_example=False):
    """bootstrap 最小假仓库：脚本按 BASH_SOURCE 反推 REPO_ROOT，拷贝即注入根路径。"""
    root = tempfile.mkdtemp(prefix="app-envcred-")
    for rel in ("scripts", "scripts/lib", "server"):
        os.makedirs(os.path.join(root, rel))
    shutil.copy(_BOOTSTRAP, os.path.join(root, "scripts", "bootstrap-dev.sh"))
    shutil.copy(_READ_SECRET, os.path.join(root, "scripts", "lib", "read_secret.py"))
    if with_example:
        shutil.copy(os.path.join(ROOT, "canon.secrets.example.yaml"),
                    os.path.join(root, "canon.secrets.example.yaml"))
        shutil.copy(os.path.join(ROOT, "server", ".env.example"),
                    os.path.join(root, "server", ".env.example"))
    if secrets_text is not None:
        with open(os.path.join(root, "canon.secrets.yaml"), "w", encoding="utf-8") as f:
            f.write(secrets_text)
    if env_text is not None:
        with open(os.path.join(root, "server", ".env"), "w", encoding="utf-8") as f:
            f.write(env_text)
    return root


def _read_env_value(root, key):
    path = os.path.join(root, "server", ".env")
    if not os.path.isfile(path):
        return None
    val = None
    with open(path, encoding="utf-8") as f:
        for line in f:
            k, sep, v = line.strip().partition("=")
            if sep and k == key:
                val = v
    return val


def _run_bootstrap(root, mode):
    """干净环境跑 bootstrap（脚本现面无写库播种步骤，install 模式只装依赖与补生成物）。

    环境在 Python 侧构造而非 `env -i`：两者等价（子进程只拿 HOME＋PATH＋这一两枚注入口），
    但 `env.exe` 在 Windows 上会把「值里带换行」的实参按行拆开、第二行起当命令名，且它随后
    自行解析 PATH 上的 bash（WSL 桩风险）。解释器钉 BASH、路径统一 posix 形、PATH 按 which
    补 git／node 所在目录——不补则脚本侧 `command -v` 全 MISS，判据整段落「SKIP 前置不足」。
    """
    env = {"HOME": os.path.expanduser("~"), "PATH": clean_posix_path()}
    if _PY_YAML:
        env["PYTHON_BIN"] = _PY_YAML
    cmd = [BASH, posix_path(os.path.join(root, "scripts", "bootstrap-dev.sh"))]
    if mode == "check":
        cmd.append("--check")
    # errors="replace"：脚本本身吐 UTF-8，但它调用的原生件（python.exe／where.exe／node.exe）
    # 在中文 Windows 上按 GBK 写 stderr，严格 utf-8 读会在 reader 线程抛 UnicodeDecodeError，
    # 症状形似「测试基座坏了」而不是「脚本判据红」。判据押的是脚本自己的中文行，替换码不影响。
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=180, cwd=root, env=env)
    return r.returncode, (r.stdout + r.stderr)


def _run_py(args):
    """read_secret.py 单元调用（须 pyyaml 解释器；pytest 本体即候选，兜底托管 venv）。"""
    py = _PY
    cands = [py] if py else []
    cands += ["python3", os.path.expanduser("~/.workbuddy/binaries/python/envs/default/bin/python3")]
    for c in cands:
        if not c:
            continue
        try:
            chk = subprocess.run([c, "-c", "import yaml"], capture_output=True)
        except OSError:
            continue
        if chk.returncode == 0:
            return subprocess.run([c, _READ_SECRET] + args, capture_output=True, text=True, timeout=60)
    pytest.skip("无带 pyyaml 的 python3，无法调用 read_secret.py")


# --------------------------------------------------------------- read_secret 坏形必抓
def test_r1_机密文件缺失必须非零退出并点名文件():
    r = _run_py(["get", "--key", "dev.dbPassword", "--secrets", "/nonexistent-dir/none.yaml"])
    assert r.returncode != 0
    assert "canon.secrets" in (r.stderr + r.stdout), "缺失提示须指向机密文件本身\n%s" % r.stderr


def test_r2_缺dev键与占位值均须非零退出且不回显值():
    root = tempfile.mkdtemp(prefix="app-readsecret-")
    try:
        no_key = os.path.join(root, "no_key.yaml")
        with open(no_key, "w", encoding="utf-8") as f:
            f.write("secrets:\n  qwen:\n    apiKey: \"x\"\n")
        r = _run_py(["get", "--key", "dev.dbPassword", "--secrets", no_key])
        assert r.returncode != 0 and "dev.dbPassword" in r.stderr, "缺键须点名 dev.dbPassword\n%s" % r.stderr

        ph = os.path.join(root, "placeholder.yaml")
        with open(ph, "w", encoding="utf-8") as f:
            f.write("dev:\n  dbPassword: \"REPLACE_WITH_LOCAL_DEV_DB_PASSWORD\"\n")
        r = _run_py(["get", "--key", "dev.dbPassword", "--secrets", ph])
        assert r.returncode != 0, "占位值必须视为未填（否则注入的是假值，回到原坑）"
        assert "REPLACE_WITH_LOCAL_DEV_DB_PASSWORD" not in (r.stdout + r.stderr), "提示禁回显值"

        ok = os.path.join(root, "ok.yaml")
        with open(ok, "w", encoding="utf-8") as f:
            f.write(_SECRETS_READY)
        r = _run_py(["get", "--key", "dev.dbPassword", "--secrets", ok])
        assert r.returncode == 0 and r.stdout == "fixture-dev-pw-42"
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_r3_inject_env_替换最后一处赋值且不动其它行():
    root = tempfile.mkdtemp(prefix="app-inject-")
    try:
        secrets = os.path.join(root, "s.yaml")
        with open(secrets, "w", encoding="utf-8") as f:
            f.write(_SECRETS_READY)
        envf = os.path.join(root, ".env")
        with open(envf, "w", encoding="utf-8") as f:
            f.write("DB_PASSWORD=first\nNODE_ENV=development\n# 注释 DB_PASSWORD=旧\n")
        r = _run_py(["inject-env", "--secret-key", "dev.dbPassword",
                     "--env-key", "DB_PASSWORD", "--env-file", envf, "--secrets", secrets])
        assert r.returncode == 0, r.stderr
        assert "fixture-dev-pw-42" not in r.stdout, "注入不得回显值"
        body = open(envf, encoding="utf-8").read()
        lines = body.splitlines()
        assert lines[0] == "DB_PASSWORD=fixture-dev-pw-42", body
        assert "NODE_ENV=development" in body and "# 注释 DB_PASSWORD=旧" in body, "非赋值行必须原样保留"
        # 键不存在 → 追加
        with open(envf, "w", encoding="utf-8") as f:
            f.write("NODE_ENV=development\n")
        r = _run_py(["inject-env", "--secret-key", "dev.dbPassword",
                     "--env-key", "DB_PASSWORD", "--env-file", envf, "--secrets", secrets])
        assert r.returncode == 0 and "DB_PASSWORD=fixture-dev-pw-42" in open(envf, encoding="utf-8").read()
    finally:
        shutil.rmtree(root, ignore_errors=True)


# ------------------------------------------------------------------ bootstrap ② 注入链
def test_b1_install_占位口令加就绪机密_必须注入真值且幂等():
    if not _PY_YAML:
        pytest.skip("本机无带 pyyaml 的解释器：② 段注入链的前置（read_secret.py 可用）不成立")
    root = _fixture_root(secrets_text=_SECRETS_READY, env_text=_ENV_TEMPLATE, with_example=True)
    try:
        _, out = _run_bootstrap(root, "install")
        assert _read_env_value(root, "DB_PASSWORD") == "fixture-dev-pw-42", \
            "install 须把机密真值注入 .env（占位假值即「存在但值错」的原坑）\n%s" % out
        assert "已注入" in out
        # 幂等：机密改值后重跑，已有真值不覆盖
        with open(os.path.join(root, "canon.secrets.yaml"), "w", encoding="utf-8") as f:
            f.write("dev:\n  dbPassword: \"fixture-dev-pw-99\"\n")
        _run_bootstrap(root, "install")
        assert _read_env_value(root, "DB_PASSWORD") == "fixture-dev-pw-42", "已有非占位口令时禁覆盖"
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_b2_check_占位口令且无机密源_必须红且点名注入源():
    root = _fixture_root(env_text=_ENV_TEMPLATE, with_example=True)
    try:
        rc, out = _run_bootstrap(root, "check")
        assert rc != 0, "占位口令 + 机密不可用 = 未就绪，--check 必须非零（假绿变可行动的红）"
        assert "占位符" in out, "须点名 .env 口令仍是占位符\n%s" % out
        assert "dev.dbPassword" in out, "须点名唯一注入源 canon.secrets.yaml 的键\n%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_b3_无机密源时_install_禁猜口令改写完形文件():
    root = _fixture_root(env_text=_ENV_TEMPLATE)  # 无 canon.secrets.yaml（连 example 都不给）
    try:
        rc, out = _run_bootstrap(root, "install")
        assert rc != 0
        assert _read_env_value(root, "DB_PASSWORD") == "change_me_local_dev", \
            "机密源不可用 → .env 保持占位并红着提示，禁从任何别处猜值写入\n%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


# ------------------------------------------------- 占位符探测的射程（只看 DB_PASSWORD 那一枚键）
# 哨兵串在 .env 里不是独占的：`.env.example` 把多枚键都预置成同一假值，注释行也带着它
# （本仓实测＝server/.env 第 32 行的 `# UPLOADS_SIGN_SECRET=change_me_local_dev`）。
# 早先四处探测走「整文件 grep 该串」，于是口令已就绪的机器被判成占位符：② 段报一条
# 不存在的缺失（--check 恒非零）、②b 实连自证／⑩ 判据①② 两段整段 SKIP、
# install 还会拿机密文件的值覆盖掉 .env 里本来正确的口令。判据＝探测只看 DB_PASSWORD 的**值**。
_ENV_REAL_PW_WITH_DECOY = (
    "NODE_ENV=development\n"
    "DB_HOST=127.0.0.1\n"
    "DB_PORT=3306\n"
    "DB_USER=app\n"
    "DB_PASSWORD=fixture-real-pw\n"
    "DB_DATABASE=app\n"
    "# UPLOADS_SIGN_SECRET=change_me_local_dev\n"
)


def test_b4_别处出现哨兵串不得判成口令占位_检查模式():
    root = _fixture_root(secrets_text=_SECRETS_READY, env_text=_ENV_REAL_PW_WITH_DECOY,
                         with_example=True)
    try:
        _, out = _run_bootstrap(root, "check")
        assert "DB 口令仍是模板占位符" not in out, \
            "DB_PASSWORD 已是真值，仅因注释行带哨兵串就报「占位符」＝假红\n%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_b5_别处出现哨兵串不得覆盖_env_里已就绪的口令():
    if not _PY_YAML:
        pytest.skip("本机无带 pyyaml 的解释器：② 段注入链的前置（read_secret.py 可用）不成立")
    root = _fixture_root(
        secrets_text="dev:\n  dbPassword: \"should-not-be-written\"\n",
        env_text=_ENV_REAL_PW_WITH_DECOY)
    try:
        _run_bootstrap(root, "install")
        assert _read_env_value(root, "DB_PASSWORD") == "fixture-real-pw", \
            "口令非占位 ⇒ install 一律不写 .env（误判会把机密文件里的值当补丁盖上去）\n"
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_b6_DB_PASSWORD_确为哨兵串时仍须判成占位_反向对照():
    root = _fixture_root(env_text=_ENV_TEMPLATE, with_example=True)  # 无机密源＝值也不动
    try:
        _, out = _run_bootstrap(root, "check")
        assert "DB 口令仍是模板占位符" in out, \
            "把误判修成漏判同样不可接受：DB_PASSWORD 真值是哨兵串时必须点名\n%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


# ---------------------------------------------------------------- ②b 实连 fail-loud
def _real_env_creds():
    """从任一工作树的 gitignored server/.env 读非占位 dev 凭据（真值只进临时 fixture，不落测试文本）。"""
    roots = [ROOT]
    try:
        r = subprocess.run(["git", "-C", ROOT, "worktree", "list", "--porcelain"],
                           capture_output=True, text=True, timeout=30)
        roots += [ln[len("worktree "):].strip() for ln in r.stdout.splitlines()
                  if ln.startswith("worktree ")]
    except OSError:
        pass
    for wr in roots:
        p = os.path.join(wr, "server", ".env")
        if not os.path.isfile(p):
            continue
        creds = {}
        with open(p, encoding="utf-8") as f:
            for line in f:
                k, sep, v = line.strip().partition("=")
                if sep and k in ("DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_DATABASE"):
                    creds[k] = v
        if creds.get("DB_PASSWORD") and creds["DB_PASSWORD"] != "change_me_local_dev":
            return wr, creds
    return None, None


_REAL_WR, _REAL_CREDS = _real_env_creds()
_HAS_MYSQL2 = bool(_REAL_WR) and os.path.isdir(os.path.join(_REAL_WR, "server", "node_modules", "mysql2"))
_local_host = _REAL_CREDS.get("DB_HOST", "") if _REAL_CREDS else ""
needs_live = pytest.mark.skipif(
    not (_HAS_MYSQL2 and _local_host in ("", "127.0.0.1", "localhost")),
    reason="需本机 dev MySQL + 任一工作树 server/node_modules/mysql2 + 非占位 server/.env",
)


def _probe_fixture(password):
    """fixture .env 用真库参数（host/端口/用户/库），口令按传入；node_modules 软链仅供只读探针。"""
    root = _fixture_root(
        secrets_text="dev:\n  dbPassword: \"%s\"\n" % password,
        env_text=_ENV_TEMPLATE.replace(
            "change_me_local_dev", password, 1
        ).replace("DB_USER=app", "DB_USER=%s" % _REAL_CREDS["DB_USER"])
          .replace("DB_DATABASE=app", "DB_DATABASE=%s" % _REAL_CREDS["DB_DATABASE"]),
    )
    try:
        os.symlink(os.path.join(_REAL_WR, "server", "node_modules"),
                   os.path.join(root, "server", "node_modules"))
    except (OSError, NotImplementedError) as exc:
        # Windows 无软链权限（WinError 1314）＝假骨架软链无从构造；
        # 同形态先例＝tests/test_ensure_deps.py::_symlink（禁让守卫在受限平台假红）。
        pytest.skip("本平台不允许创建符号链接（%s）——软链回主树 node_modules 的假骨架无从构造" % exc)
    return root


@needs_live
def test_p1_check_口令不符必须报可行动的红():
    root = _probe_fixture("definitely_wrong_pw_zz")
    try:
        rc, out = _run_bootstrap(root, "check")
        assert rc != 0
        assert "MySQL 实连失败" in out, "非占位但错误的口令必须被实连探针拦下\n%s" % out
        assert "口令不符" in out or "库不可达" in out, "须点名成因（口令不符 / 库不可达）\n%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


@needs_live
def test_p2_check_真凭据必须实连自证通过():
    root = _probe_fixture(_REAL_CREDS["DB_PASSWORD"])
    try:
        _, out = _run_bootstrap(root, "check")
        assert "实连本机 MySQL 通过" in out, \
            "本机凭据可用时探针须给绿（反向对照：防恒红空壳）\n%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)
