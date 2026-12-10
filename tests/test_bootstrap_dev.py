"""bootstrap-dev.sh 环境自检守卫测试（2026-09-20 待办 P2「占位符 .env 静默错值」+ P3「漏补两件生成物」）。

背景（两次实测踩坑，均伪装成代码故障）：
  1. `server/.env` 缺失时脚本直接 `cp .env.example`，而模板里的 DB 口令是占位符 →
     文件「存在但值错」，`tools/check_wxml_handlers.py` 报 `Access denied for user 'app'@'localhost
     (using password: YES)`，用户名与口令看起来都对，极易往被测代码上归因；
  2. ⑤ 步只补 `覆盖矩阵报告.md`，漏补同为 gitignored 生成物的 `docs/testing/SSOT-完备性报告.md`
     与 `docs_dist/` → 干净 worktree 跑「一键备环境」后 `tests/test_build_docs_engine.py`
     仍有 2 例恒红、docs_lint 批量误判死链；
  3. 报告段只探 pyyaml（`PY_BIN` 判据），而根 pytest 门禁要的是「能跑 pytest」→ `--check`
     全绿后 `python3 -m pytest` 起手即 `ModuleNotFoundError`（2026-10-01 实测）。

本测试建**最小假仓库**（把真脚本拷进 fixture 的 scripts/ 下，脚本按 BASH_SOURCE 反推 REPO_ROOT），
用 `--check` 模式（只登记不补齐，零 npm / 零生成）断言各判据，每组含一条反向对照防「恒报警」空壳。

用 `--check` 模式（只登记不补齐，零 npm / 零生成）断言三条判据，含一条反向对照防「恒报警」空壳。

追加（2026-10-01）：b4–b10 覆盖脚本 ⑩ 段「全量/合跑假红四判据只读体检」——待办 P3 行的四条判据
从人肉四步做成自动。该段全程只读（只 SELECT / 只读文件 / pgrep / `kill -0`），故测试经脚本自带的
离线注入口（APP_DIAG_SCHEMA_NAMES / APP_DIAG_PROCS / APP_DIAG_GIT_REF）喂数据，不碰真 MySQL、
不依赖网络；b10 另做静态守卫，钉死「⑩ 段不调 _do、探针只有 SELECT、无 DDL/DML、无 git fetch/pull」。
"""
import os
import shutil
import subprocess
import sys
import tempfile

from _arch_util import ROOT, clean_posix_path, msys_pwd, posix_path, resolve_bash

_SCRIPT = os.path.join(ROOT, "scripts", "bootstrap-dev.sh")
# 裸 "bash" 在 Windows 解析到 WSL 桩（无 MSYS 路径换算）；被驱动件是 bash 脚本，解释器必须钉住。
BASH = resolve_bash()

_PLACEHOLDER_ENV = (
    "NODE_ENV=development\n"
    "DB_HOST=127.0.0.1\n"
    "DB_USER=app\n"
    "# ⚠️ 占位符，勿填真实口令（本地开发按需自行改 server/.env，该文件不入库）\n"
    "DB_PASSWORD=change_me_local_dev\n"
)
_REAL_ENV = _PLACEHOLDER_ENV.replace("change_me_local_dev", "a_real_dev_password")


def _fixture(env_text, *, reports="all", migrations=(), legacy_migrations=()):
    """造一个只含 bootstrap 所需骨架的假仓库，返回其根路径。

    reports: "all" = 三件生成物齐备；"coverage_only" = 只有覆盖矩阵报告（用于验证逐项探测）。
    migrations: ⑩ 判据①② 的文件侧——`server/database/migrations/<NNN>_<name>.ts` 清单。
    legacy_migrations: 已归档出链的那一支（OD-05-C）——落 `LEGACY_MIGRATIONS_DIR` 对应的目录。
    """
    root = tempfile.mkdtemp(prefix="app-bootstrap-")
    os.makedirs(os.path.join(root, "scripts"))
    shutil.copy(_SCRIPT, os.path.join(root, "scripts", "bootstrap-dev.sh"))
    os.makedirs(os.path.join(root, "server"))
    with open(os.path.join(root, "server", ".env"), "w", encoding="utf-8") as f:
        f.write(env_text)
    if migrations:
        mig = os.path.join(root, "server", "database", "migrations")
        os.makedirs(mig, exist_ok=True)
        for name in migrations:
            open(os.path.join(mig, name + ".ts"), "w", encoding="utf-8").close()
    if legacy_migrations:
        leg = os.path.join(root, "server", "database", "archive", "migrations-legacy-sqlite")
        os.makedirs(leg, exist_ok=True)
        for name in legacy_migrations:
            open(os.path.join(leg, name + ".ts"), "w", encoding="utf-8").close()
    if reports in ("all", "coverage_only"):
        path = os.path.join(root, "docs", "testing", "覆盖矩阵报告.md")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "w", encoding="utf-8").close()
    if reports == "all":
        path = os.path.join(root, "docs", "testing", "SSOT-完备性报告.md")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "w", encoding="utf-8").close()
        os.makedirs(os.path.join(root, "docs_dist"))
    return root


def _clean_env(extra_env=()):
    """子进程干净环境＝只有 HOME 与 PATH（与 `env -i` 同效，POSIX 下逐项等价）。

    为什么不再走 `env -i`：Windows 上 `env.exe` 把「值里带换行」的参数按行拆成多条赋值，
    第二行起被当成要执行的命令名（实测 `env: ‘database/migrations/002_beta’: No such file
    or directory`），⑩ 段注入的多行名字集恒送不进去。Python 侧 env 字典没有这层解析，
    两平台同一份口径。PATH 在 Windows 上按 which 现查补 git／node 所在目录（见
    `_arch_util.clean_posix_path`——不补则脚本侧 `command -v git` 判不到，判据整段落
    「SKIP 前置不足」，测的就不再是脚本逻辑）。
    """
    env = {"HOME": os.path.expanduser("~"), "PATH": clean_posix_path()}
    for kv in extra_env:
        k, _, v = kv.partition("=")
        env[k] = v
    return env


def _run(root, extra_env=()):
    """--check 模式跑脚本。干净环境：沙箱 safe-bin shim 会污染内置 echo 的 UTF-8 输出。"""
    r = subprocess.run(
        [BASH, posix_path(os.path.join(root, "scripts", "bootstrap-dev.sh")), "--check"],
        capture_output=True, text=True, timeout=120, cwd=root, env=_clean_env(extra_env),
    )
    return r.returncode, (r.stdout + r.stderr)


def test_b1_占位符_env_必须被点名提示():
    root = _fixture(_PLACEHOLDER_ENV)
    try:
        rc, out = _run(root)
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "占位符" in out, "server/.env 是模板占位口令时，脚本必须显式提示（否则静默错值伪装成代码故障）\n输出：%s" % out
    assert "手工" in out or "主工作树" in out, "提示须给出可执行动作（手工填 / 从主工作树拷，禁自动拷密钥）\n输出：%s" % out
    assert rc != 0, "占位符 .env 属未就绪项，--check 必须 fail-closed（非零退出）"


def test_b2_真实口令_env_不得误报():
    root = _fixture(_REAL_ENV)
    try:
        _, out = _run(root)
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "占位符" not in out, "口令非占位符时仍报警 = 恒真判据（防空壳自证，见 test_guard_liveness 同族口径）\n输出：%s" % out


def test_b3_缺_ssot_报告与_docs_dist_必须登记为缺失():
    root = _fixture(_REAL_ENV, reports="coverage_only")
    try:
        rc, out = _run(root)
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "SSOT-完备性报告" in out, "漏补 SSOT 完备性报告会让 test_build_docs_engine 2 例恒红，须登记缺失\n输出：%s" % out
    assert "docs_dist" in out, "缺 docs_dist/ 会让 docs_lint 批量误判死链，须登记缺失\n输出：%s" % out
    assert "覆盖矩阵报告存在" in out, "生成物须逐项探测：覆盖矩阵报告在 fixture 中已存在，不应被连带登记\n输出：%s" % out
    assert rc != 0, "生成物缺失属未就绪项，--check 必须非零退出"


# ═══════════════════════════════════════════════════════════════════════════
# ⑩ 全量/合跑「假红」四判据只读体检（待办 P3 行收口：人肉四步 → 自动）
#
# 判据单源 = docs/system/待办.md P3 行四条（顺序不可反）：
#   ① 账实对账：`git rev-list --count HEAD..origin/main` ＋ adonis_schema 尾部迁移号 vs 本树文件名最大值
#   ② rev-list 已 0 却有 corrupt（库有、本树与 main 都没有）⇒ 对端未合并分支改写共享库
#      ⇒ 唯一正道「等对端合 main，本树再 merge」，**禁为让本树跑绿重建共享库**
#   ③ 值断言恒 undefined（跨端共享常量）⇒ 副本陈旧；ensure-deps.sh 已含导出比对，本段**只导流不实现**
#   ④ 偶发单例红 + 隔离复跑即绿 ⇒ 同机并发争用（pgrep 三族 + test_runs 未收尾行）
#
# 名字形态现查实据（本机 app 库 149 行，非推测）：`adonis_schema.name` =
#   `database/migrations/<NNN>_<snake>`、本树文件 = `<NNN>_<snake>.ts`、id 自增号 ≠ 序号前缀
#   （实测 id 156 ↔ name 124_*）。故比对一律用「去目录前缀 + 去扩展名」后的名字集，序号按十进制读。
#
# ⑩ 段全程只读，且**不参与退出码**（假红定性属「环境可疑」不属「环境缺件」，
#   写进 MISSING 会让 --check 因别人正在跑的分支而红 → 门禁被他人现场连坐，同 ②c 裁定）。
# 测试经脚本自带的离线注入口喂数据（APP_DIAG_SCHEMA_NAMES / APP_DIAG_PROCS / APP_DIAG_GIT_REF），
#   不碰真 MySQL、不依赖网络。
# ═══════════════════════════════════════════════════════════════════════════

# fixture 的两支迁移文件名（注入的名字集与文件集据此配对）
_MIGS = ("001_alpha", "002_beta")
_SCHEMA_OK = "\n".join("database/migrations/" + m for m in _MIGS)
# 假对端进程行：判据④ 的归属只按「命令行里有没有本树路径字面量」分，
#   所以这两行只要**不含** fixture 的 REPO_ROOT 就必然落对端侧（与平台路径形态无关）。
_PEER_DEV_LINE = "4242 node <peer-tree>/server tsx --watch bin/server.ts"
_PEER_MP_LINE = "777 node <peer-tree>/other --test tests/miniprogram/page-x.test.js"


# 夹具的 git 必须与外层仓库环境断开：本文件会在 pre-commit 派生的 pytest 进程里跑，那时
# os.environ 带着 git 注入钩子的 GIT_DIR／GIT_INDEX_FILE——命中后 `git init` 变成对外层仓库
# re-init、`git add -A` 直接把夹具的文件写进那个仓库的 index，`git commit` 又因 MERGE_HEAD
# 存在必红。剔除口径同 tests/test_git_lock.py 的 _env()（那两档早就这么防，本档漏了）。
_DROP_ENV_EXACT = {
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX",
    "GIT_STASH", "GIT_REDIRECTED_WORKING_DIR", "GIT_CONFIG_PARAMETERS",
    "GIT_EDITOR", "GIT_SEQUENCE_EDITOR", "_INTERCEPT_FILE", "GIT_INDEX_VERSION",
}
_DROP_ENV_PREFIX = ("BASH_FUNC_", "GIT_LOCK_")


def _clean_git_env():
    env = {k: v for k, v in os.environ.items()
           if k not in _DROP_ENV_EXACT and not k.startswith(_DROP_ENV_PREFIX)}
    env["GIT_CONFIG_GLOBAL"] = "/dev/null"
    env["GIT_CONFIG_SYSTEM"] = "/dev/null"
    return env


def _git_init_repo(root):
    """把 fixture 变成「本树与基准引用同轨」的最小仓库（HEAD == main），
    让判据① 代码侧走 rev-list=0 的正道、判据② 的 ls-tree 核对有引用可查。"""
    env = _clean_git_env()
    for argv in (
        ["-c", "init.defaultBranch=main", "init", "-q"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"],
    ):
        subprocess.run(["git"] + argv, cwd=root, env=env, check=True,
                       capture_output=True, text=True)


def _b_run(root, extra_env=None):
    """带 ⑩ 注入口的 --check 跑法（与 _run 同款干净环境，只多拼 APP_DIAG_*）。"""
    extra = ["%s=%s" % (k, v) for k, v in (extra_env or {}).items()]
    cmd = [BASH, posix_path(os.path.join(root, "scripts", "bootstrap-dev.sh")), "--check"]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=180, cwd=root,
                       env=_clean_env(extra))
    return r.returncode, (r.stdout + r.stderr)


def test_b4_corrupt_孤儿必须报_等对端合_main_且禁重建共享库():
    """判据②：库里有、本树与基准引用都没有 ⇒ 对端未合并分支改写共享库。

    措辞是老板 2026-09-28 的裁定文本，缺一条都算验收不过：① 点名「等对端合 main」
    ② 明写「禁为让本树跑绿而重建共享库」（migration:fresh / db:wipe 一律禁止）。
    """
    root = _fixture(_REAL_ENV, migrations=_MIGS)
    _git_init_repo(root)
    shutil.copy(os.path.join(ROOT, "scripts", "ensure-deps.sh"),
                os.path.join(root, "scripts", "ensure-deps.sh"))
    seam = {
        "APP_DIAG_SCHEMA_NAMES": _SCHEMA_OK + "\ndatabase/migrations/777_retired_batch_columns",
        "APP_DIAG_GIT_REF": "main",
        "APP_DIAG_PROCS": _PEER_DEV_LINE,
    }
    try:
        rc, out = _b_run(root, seam)
        # 同一 fixture、同一份缺件，只把 ⑩ 从「报 WARN」换成「探不到 → SKIP」：退出码必须一致
        rc_skip, out_skip = _b_run(root, {"APP_DIAG_PROCS": seam["APP_DIAG_PROCS"]})
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "WARN 判据②" in out, "corrupt（库有树无）必须报 WARN，不能只当「待跑迁移」\n输出：%s" % out
    assert "777_retired_batch_columns" in out, "WARN 必须点名是哪几支迁移孤儿（人去查对端分支要用名字）\n输出：%s" % out
    assert "等对端合" in out, "判据② 的处置必须写「等对端合 main」，禁给出别的捷径\n输出：%s" % out
    assert "禁为让本树跑绿而重建共享库" in out, "必须明写禁重建共享库（待办 P3 判据② 的裁定原文）\n输出：%s" % out
    assert "migration:fresh" in out and "db:wipe" in out, "禁止清单要点名两个具体命令，否则等于没拦\n输出：%s" % out
    assert "WARN 判据①（账实对账·库侧）" in out, "库尾号 777 > 本树最大值 → 判据① 库侧应同时报「库超前、代码落后」\n输出：%s" % out
    tail = out.split("仍缺失", 1)[1] if "仍缺失" in out else ""
    assert "判据" not in tail, "⑩ 的 WARN 禁进「仍缺失」清单（不改退出码 = 不被他人现场连坐）\n清单：%s" % tail
    assert rc == rc_skip, "⑩ 报 WARN 与报 SKIP 必须同退出码（WARN ≠ 环境缺件，同 ②c「只报不修」裁定）\n%s\n---\n%s" % (out, out_skip)


def test_b5_名字全命中时不得恒报警():
    """反向对照（防空壳自证）：库侧名字与本树文件集全等时，判据①② 必须双双 PASS。"""
    root = _fixture(_REAL_ENV, migrations=_MIGS)
    _git_init_repo(root)
    try:
        _, out = _b_run(root, {
            "APP_DIAG_SCHEMA_NAMES": _SCHEMA_OK,
            "APP_DIAG_GIT_REF": "main",
            "APP_DIAG_PROCS": _PEER_DEV_LINE,
        })
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "PASS 判据②" in out, "库有树无集合为空时必须判 PASS（恒报警 = 假红判据自身失效）\n输出：%s" % out
    assert "corrupt 实锤" not in out, "无孤儿时不得出现 corrupt 措辞\n输出：%s" % out
    assert "PASS 判据①（账实对账·代码侧）" in out, "本树与基准引用同轨（rev-list=0）时代码侧应判 PASS\n输出：%s" % out


def test_b6_不带序号前缀的名字不参与_corrupt_判定():
    """形态护栏：name 列哪天落成类名（无 NNN_ 前缀）时必须走「核不动」措辞，
    绝不能被当成 corrupt 实锤——否则一次形态变更就伪装成「149 条全孤儿」的恐怖假红。"""
    root = _fixture(_REAL_ENV, migrations=_MIGS)
    _git_init_repo(root)
    try:
        _, out = _b_run(root, {
            "APP_DIAG_SCHEMA_NAMES": _SCHEMA_OK + "\ndatabase/migrations/LegacyClassStyleName",
            "APP_DIAG_GIT_REF": "main",
            "APP_DIAG_PROCS": _PEER_DEV_LINE,
        })
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "LegacyClassStyleName" in out, "形态未知的名字要点名给人看（现查 name 列用）\n输出：%s" % out
    assert "别直接当 corrupt" in out, "无序号前缀的名字必须落「归类不下」分支，禁当 corrupt 处理\n输出：%s" % out
    assert "corrupt 实锤" not in out, "本批只有形态未知项时禁打「corrupt 实锤」\n输出：%s" % out


def test_b6b_归档出链的迁移名不得判成_corrupt():
    """OD-05-C 的连带面：001–099 移出运行链后，活库台账里那 61 行仍按简名对得上文件。

    文件侧集合若只认 `database/migrations/`，归档当场就会造出一整批
    「corrupt 实锤＝对端未合并分支改写共享库」的假红，并把唯一正道指成「等对端 merge」——
    一个永远等不到的动作。
    """
    root = _fixture(_REAL_ENV, migrations=_MIGS, legacy_migrations=("060_rebuild_identity_columns",))
    _git_init_repo(root)
    try:
        _, out = _b_run(root, {
            "APP_DIAG_SCHEMA_NAMES": _SCHEMA_OK + "\ndatabase/archive/migrations-legacy-sqlite/060_rebuild_identity_columns",
            "APP_DIAG_GIT_REF": "main",
            "APP_DIAG_PROCS": _PEER_DEV_LINE,
        })
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "PASS 判据②" in out, "归档件必须算文件侧集合（否则判成 corrupt）\n输出：%s" % out
    warns = [l for l in out.splitlines() if "WARN 判据①" in l or "WARN 判据②" in l]
    assert not any("060_rebuild_identity_columns" in l for l in warns), \
        "归档迁移出现在账本对账的 WARN 点名里＝假红（应完全静默）\nWARN：%s" % warns


def test_b7_判据四_对端进程与自树进程必须分流():
    """判据④：命中进程按路径归属分流——对端 ⇒ WARN（偶发红判争用不判回归）；
    全是本树 ⇒ 不得报对端 WARN（否则自己吓自己，把「隔离复跑」劝退变成假警报）。"""
    peer_line = _PEER_DEV_LINE
    root = _fixture(_REAL_ENV, migrations=_MIGS)
    _git_init_repo(root)
    try:
        # 本树行的路径必须按「脚本侧看到的形状」构造：判据④ 的归属判据是命令行里出现
        #   `$REPO_ROOT` 字面量，而 REPO_ROOT 由 `cd + pwd` 反推（Git Bash 把 %TEMP% 挂成 /tmp，
        #   交出的既不是 Windows 形也不是 Python 的 realpath）。写 Windows 形会命中失败 ⇒
        #   自树进程被算进对端，「自己吓自己」那条反向对照当场失效（POSIX 下沿用原口径）。
        self_dir = os.path.join(root, "server")
        if os.name == "nt":
            mroot = msys_pwd(root)
            assert mroot, "夹具目录在 bash 侧取不到规范读数，本树行无从构造（夹具被提前删？）"
            self_dir = "%s/server" % mroot
        _, out_peer = _b_run(root, {
            "APP_DIAG_SCHEMA_NAMES": _SCHEMA_OK,
            "APP_DIAG_GIT_REF": "main",
            "APP_DIAG_PROCS": peer_line + "\n" + _PEER_MP_LINE,
        })
        _, out_self = _b_run(root, {
            "APP_DIAG_SCHEMA_NAMES": _SCHEMA_OK,
            "APP_DIAG_GIT_REF": "main",
            "APP_DIAG_PROCS": "4242 node " + self_dir + " tsx --watch bin/server.ts",
        })
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "WARN 判据④（同机并发争用）" in out_peer, "对端进程命中（dev 实例 + 小程序套件两族）必须 WARN\n输出：%s" % out_peer
    assert "隔离复跑" in out_peer, "判据④ 的处置必须写「隔离复跑该文件后再定性」\n输出：%s" % out_peer
    assert "dev 实例" in out_peer and "小程序套件" in out_peer, "命中族要逐族报数（判「哪一类对端」用得上）\n输出：%s" % out_peer
    assert "WARN 判据④（同机并发争用）" not in out_self, "命中的全是本树进程时报对端 WARN = 自己吓自己\n输出：%s" % out_self


def test_b8_判据三只导流不重复实现():
    """判据③：比对已由 scripts/ensure-deps.sh --check 覆盖（2026-09-30 起含导出符号比对），
    本段必须把用户导去那条命令，且自己**不再实现一遍** grep 副本。"""
    root = _fixture(_REAL_ENV, migrations=_MIGS)
    _git_init_repo(root)
    shutil.copy(os.path.join(ROOT, "scripts", "ensure-deps.sh"),
                os.path.join(root, "scripts", "ensure-deps.sh"))
    try:
        _, out = _b_run(root, {
            "APP_DIAG_SCHEMA_NAMES": _SCHEMA_OK,
            "APP_DIAG_GIT_REF": "main",
            "APP_DIAG_PROCS": _PEER_DEV_LINE,
        })
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "判据③" in out, "四条判据必须逐项打印，③ 不许缺席\n输出：%s" % out
    assert "ensure-deps.sh --check" in out, "③ 必须点名 bash scripts/ensure-deps.sh --check 这条既有命令\n输出：%s" % out
    assert "不重复实现" in out or "只报不修" in out, "③ 要说清「比对在 ensure-deps.sh 里、判到陈旧只报不修」\n输出：%s" % out


def test_b9_拿不到库时逐条降级为_skip_不整段崩():
    """独立失效：fixture 无 server/node_modules/mysql2 → 判据①② 必须 SKIP 并点名原因，
    其余条目照打，脚本照跑完（禁整段崩或把「探不到」写成红）。"""
    root = _fixture(_REAL_ENV, migrations=_MIGS)
    _git_init_repo(root)
    try:
        _, out = _b_run(root, {
            "APP_DIAG_PROCS": _PEER_DEV_LINE,
        })
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "SKIP 判据①②" in out, "无 mysql2／无凭据时 ①② 必须降级为 SKIP\n输出：%s" % out
    assert "node_modules/mysql2" in out, "SKIP 必须点名是哪个前置缺失（否则人不知道去补什么）\n输出：%s" % out
    for label in ("判据③", "判据④"):
        assert label in out, "%s 不得因 ①② 探不到而缺席\n输出：%s" % (label, out)
    assert "corrupt 实锤" not in out, "探不到库时禁输出「corrupt 实锤」——把探不到写成红会让人去修一个不存在的失败\n输出：%s" % out
    assert ("仍缺失" in out) or ("环境齐备" in out) or ("环境已自愈" in out), \
        "⑩ 降级后脚本必须跑到汇总段（整段崩 = 一条判据拖垮全部）\n输出：%s" % out


def test_b10_四条判据逐项打印且不落破坏性动作():
    """静态守卫（只读自证）：⑩ 段不调 _do（本脚本唯一的写文件入口）、探针只有 SELECT、
    没有 DDL/DML、没有 git fetch/pull/reset、没有 npm run migration:fresh／db:wipe，
    且四条判据各有一条判定行。"""
    with open(_SCRIPT, encoding="utf-8") as f:
        text = f.read()
    start = text.index("# ⑩ 全量/合跑")
    end = text.index("_diag_false_red\n", start)
    body = text[start:end]
    # 判定行齐备（每条判据都打印，顺序即待办 P3 的行序）
    for label in ("判据①（账实对账·代码侧）", "判据①（账实对账·库侧）", "判据②（",
                  "判据③（", "判据④（同机并发争用）"):
        assert label in body, "判据 %s 必须有自己的判定行" % label
    # 可执行行（去掉注释与纯文案行）里禁出现破坏性动作
    forbidden = ("_do ", "DROP ", "ALTER ", "TRUNCATE ", "DELETE FROM", "UPDATE ", "INSERT ",
                 "run migration:fresh", "run db:wipe", "reset-db", "rm -rf", "rm -f",
                 "git fetch", "git pull", "git reset", "node_modules/@app/common/index.js")
    bad = []
    for raw in body.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("echo ") or line.startswith("printf ") or line.startswith('_diag_out'):
            continue   # 文案行：命令名以「禁 xxx」形式出现在提示里是需要的
        for tok in forbidden:
            if tok in line:
                bad.append((tok, line[:120]))
    assert not bad, "⑩ 段出现破坏性/写文件动作：%s" % bad
    # 探针常量只允许 SELECT（两个探针都算：②b 实连 + ⑩ 体检）
    for name in ("DIAG_DB_PROBE_JS", "DB_CONNECT_PROBE_JS"):
        const = [l for l in text.splitlines() if l.startswith(name + "=")][0]
        stmts = [s.upper() for s in ("DROP", "ALTER", "TRUNCATE", "DELETE", "UPDATE", "INSERT", "CREATE")]
        hits = [s for s in stmts if ("\"%s " % s) in const or ("`%s " % s) in const]
        assert not hits, "%s 里出现非 SELECT 语句：%s" % (name, hits)
        assert "SELECT" in const, "%s 应只读" % name


# 报告段的 pytest 缺口两例（编号接在 ⑩ 段 b4–b10 之后，两族判据互不相干）
# 假 python 解释器：`-c "import yaml"` 判成功、`-m pytest` 判失败——复刻「PATH 首位的
#   python3 有 pyyaml 无 pytest」这台机器的真实形态（实测：--check 全绿后
#   `python3 -m pytest` 起手即 ModuleNotFoundError）。
_FAKE_PY = """#!/bin/sh
if [ "$1" = "-c" ]; then
  case "$2" in
    *yaml*) exit 0 ;;
  esac
  exit 1
fi
if [ "$1" = "-m" ] && [ "$2" = "pytest" ]; then
  echo "No module named pytest" >&2
  exit 1
fi
exit 1
"""


def _fake_python(root):
    path = os.path.join(root, "fake-python3")
    with open(path, "w", encoding="utf-8") as f:
        f.write(_FAKE_PY)
    os.chmod(path, 0o755)
    return path


def test_b11_有pyyaml无pytest_必须点名根pytest缺口并给出可用解释器():
    root = _fixture(_REAL_ENV)
    try:
        fake = _fake_python(root)
        _, out = _run(root, extra_env=("PYTHON_BIN=" + fake,))
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "python3 含 pyyaml" in out, "假解释器满足 pyyaml 判据，pyyaml 那行不应连带变红\n输出：%s" % out
    assert "根 pytest：" in out, "PY_BIN 有 pyyaml ≠ 能跑根 pytest，缺 pytest 必须单独点名\n输出：%s" % out
    assert "含 pytest" not in out.replace("根 pytest：", ""), "解释器无 pytest 时不得同时打「含 pytest」\n输出：%s" % out


def test_b12_解释器含pytest_不得误报根pytest缺口():
    """反向对照（防空壳自证）：真解释器（跑本守卫的这一个，带 pytest）须走 _note_ok 分支。"""
    root = _fixture(_REAL_ENV)
    try:
        _, out = _run(root, extra_env=("PYTHON_BIN=" + sys.executable,))
    finally:
        shutil.rmtree(root, ignore_errors=True)
    assert "根 pytest：" not in out, "解释器本身能跑 pytest 却报缺口 = 恒真判据\n输出：%s" % out
    assert "python3 含 pytest" in out, "能跑 pytest 时应正面登记，而非静默跳过\n输出：%s" % out


# ④ 运行期临时目录四件套（这类 gitignored 目录要么入库、要么脚本每次
# 自建；scripts/tmp 入库被 tests/test_scratch_pointer_gate.py（零跟踪件）与
# tests/test_mp_shard_mode.py（gitignore 整目录形态）双守卫禁死 ⇒ 唯一姿势＝自建）。
# 缺失实证＝新 worktree 里 `git worktree add scripts/tmp/<name>` 与铁律 3.3 的临时产物
# 落点直接失败，症状伪装成脚本故障。
_RUNTIME_TMP_DIRS = ("server/tmp", "scripts/tmp", "tools/tmp", "server/scripts/tmp")


def test_b13_运行期临时目录缺失必须逐项登记为未就绪():
    root = _fixture(_REAL_ENV)
    try:
        rc, out = _run(root)
        for d in _RUNTIME_TMP_DIRS:
            assert "%s 缺失" % d in out, "④ 段必须逐项点名 %s 缺失（fixture 里它天然不存在）\n输出：%s" % (d, out)
        assert rc != 0, "运行期临时目录缺失属未就绪项，--check 必须 fail-closed"
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_b13b_运行期临时目录齐备时不得误报():
    """反向对照（防空壳自证）：四件套齐的 fixture 不得再登记该族缺失（恒报警=假红判据自身失效）。"""
    root = _fixture(_REAL_ENV)
    try:
        for d in _RUNTIME_TMP_DIRS:
            os.makedirs(os.path.join(root, *d.split("/")), exist_ok=True)
        _, out = _run(root)
        assert "运行期临时目录" not in out, "四件套齐备仍报缺失 = 恒真判据\n输出：%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)
