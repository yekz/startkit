# -*- coding: utf-8 -*-
"""架构守卫共用扫描器（Phase C 设计 1 · 批次 0）。

为什么单独抽这个模块：
    tests/test_architecture.py（架构守卫）与 tests/test_components.py（组件守卫）
    需要**完全一致**的 ROOT / 读取口径（EXCLUDE_DIRS 经多轮审计打磨，正确排除
    node_modules/.venv/scripts/tmp/outputs/dist 等）。若各写一份，就是在修复「同一职责多实现」
    （根因 M3）的同时制造一个新的 M3。故抽公共模块，多处共用。

口径约定（改动须同步 docs/architecture/系统架构.md）：
    - 只扫 .py；
    - 路径任一层命中 EXCLUDE_DIRS 或 __pycache__ 即整目录跳过；
    - "tests" 在排除列表内 —— 守卫自身不进基线，避免规则正则匹配到规则定义本身。
"""
import hashlib
import os
import re
import shutil
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 口径唯一来源：所有守卫统一取这里的扫描/读取口径，禁止各测试文件另写一份。
EXCLUDE_DIRS = {
    "archive", "logs", "backups", "node_modules", ".venv", "data", "outputs",
    "deliverables", ".git", ".workbuddy", ".qoder", "migrations", "scripts", "reports", "tests",
    # tools/tmp = .gitignore 约定的一次性诊断脚本目录，探针不入基线
    "tmp",
    # 构建产物/vendored 第三方：dist（admin-web 构建输出）、miniprogram_npm
    "dist", "miniprogram_npm", ".pytest_cache",
    "_docsify",
}

# 组件目录移交：架构守卫 ABSPATH 的全仓扫描面（含 .ts/json/wxml/wxss）
# 把 miniprogram/components 下的文件一起扫了（最重的 8.8s），而组件范畴归
# tests/test_components.py 专职守卫（0.16s，只扫 s-*）。为避免两个守卫重复扫同一目录
# （反模式，见 test_architecture.py 注释），全仓扫描将「miniprogram/components」整棵
# 树豁免，改由 test_components.py 的 ABSPATH 守卫（组件口径：只见于 s-* 四件套，正好该树）。
# 单一来源：预提交裁剪（scripts/git-hooks/pytest_scope.py）判定「仅改组件 → 只跑
# test_components.py」依赖本豁免成立。
COMPONENTS_RELPATH = "miniprogram/components"


def prod_py(root=None, exts=(".py",), exclude_subpaths=()):
    """迭代生产代码文件的绝对路径。root 可注入（供守卫的守卫用 tmp_path 测试）。

    exts：文件扩展名元组（默认仅 .py，与原通达信实现行为完全一致；
    app 需要守卫 HTML/JS 原型时传入 (".html", ".js") 等）。

    exclude_subpaths：追加的相对根路径子树豁免（posix 风格，如 COMPONENTS_RELPATH）。
    """
    base = root or ROOT
    for dp, dirs, fns in os.walk(base, topdown=True):
        # 原地剪枝：排除 EXCLUDE_DIRS 和 __pycache__（避免进入 admin-web/node_modules 等 36k 文件目录）
        dirs[:] = [d for d in dirs if d not in EXCLUDE_DIRS and d != "__pycache__"]
        
        rel_dir = os.path.relpath(dp, base)
        rel_posix = rel_dir.replace(os.sep, "/")
        if any(rel_posix == s or rel_posix.startswith(s + "/") for s in exclude_subpaths):
            dirs[:] = []  # 剪枝整棵子树
            continue
        for fn in fns:
            if fn.endswith(exts):
                yield os.path.join(dp, fn)


def relpath(p, root=None):
    """绝对路径 -> 相对 ROOT 的 posix 风格路径（跨平台稳定，供豁免名单比对）。

    Windows 上 pytest tmp_path 在 C:、本仓在 E:，`os.path.relpath` 跨盘直接抛
    ValueError；此处仅用于「候选文件」的展示与豁免键，跨盘退回 POSIX 绝对路径，
    探针不会命中仓库内豁免表，判据不变（先例 gen_db_schema.py::_disp_path）。
    """
    try:
        return os.path.relpath(p, root or ROOT).replace(os.sep, "/")
    except ValueError:
        return os.path.abspath(p).replace(os.sep, "/")


def read_text(p):
    """读源码；读不出返回空串（无法读的文件不应让整个守卫崩溃）。"""
    try:
        with open(p, encoding="utf-8") as f:
            return f.read()
    except (OSError, UnicodeDecodeError):
        return ""


# ======================================================================
# 生成物新鲜度守卫的缓存三件套（tests/test_us_list_fresh.py 与
# tests/test_rbac_matrix_fresh.py 共用口径）
# ======================================================================
# 为什么抽这里：各守卫曾各自复制一份取键函数，且复制件都漏了「事实源」这一维
# —— 键只覆盖「生成器源 + 产物」时，改 canon 忘跑生成器 → 键不变 → 命中缓存
# 直接 return → 守卫恒绿（实证：US canon 造 3 行真漂移，热缓存 0.02s 判绿、
# 清缓存重跑即红）。单源后依赖集由调用方声明，键必然随任一输入变更而换。

FRESH_CACHE_DIR = os.path.join(ROOT, "tests", ".pytest_cache")


def fresh_cache_key(dep_paths):
    """缓存键 = 声明依赖集（生成器源 + 事实源 + 产物）的内容指纹。

    路径本身进哈希：依赖集增删（哪怕内容未变）也换键，防止「把事实源从清单里摘掉」
    悄悄退化成假守卫。缺文件按空串参与（调用方随后自会 fail-loud）。
    """
    h = hashlib.sha256()
    for p in dep_paths:
        h.update(p.encode("utf-8"))
        h.update(b"\0")
        content = read_text(p)
        h.update(content.encode("utf-8"))
        h.update(b"\0")
    return h.hexdigest()


def fresh_cache_hit(name, key):
    cache = os.path.join(FRESH_CACHE_DIR, "fresh_" + name)
    if os.path.isfile(cache):
        try:
            if read_text(cache).strip() == key:
                return True
        except Exception:
            pass
    return False


def fresh_cache_write(name, key):
    cache = os.path.join(FRESH_CACHE_DIR, "fresh_" + name)
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    tmp = cache + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(key)
    os.replace(tmp, cache)  # 原子替换，避免并发截断


def count_matches(pattern, exempt=frozenset(), root=None, exts=(".py",), exclude_subpaths=()):
    """统计 pattern 在生产代码中的命中总数。

    Args:
        pattern: 正则字符串或已编译对象。
        exempt:  豁免文件的相对 posix 路径集合（set/frozenset 皆可，如 {"core/db.py"}）。
        root:    扫描根，默认项目 ROOT；测试注入用。
        exts:    文件扩展名元组（默认仅 .py；守卫 HTML/JS 原型时传 (".html",".css",".js")）。
        exclude_subpaths: 追加的相对根路径子树豁免（posix 风格，见 prod_py）。

    Returns:
        (total, offenders) —— offenders 为 {相对路径: 命中数}，按命中数降序。
    """
    # 豁免集合统一为 frozenset（pyright 对函数签名 f-name 参数为 frozenset 的契约）
    exempt = frozenset(exempt)
    rx = pattern if hasattr(pattern, "findall") else re.compile(pattern)
    total = 0
    offenders = {}
    for p in prod_py(root, exts, exclude_subpaths):
        rp = relpath(p, root)
        if rp in exempt:
            continue
        n = len(rx.findall(read_text(p)))
        if n:
            total += n
            offenders[rp] = n
    ranked = dict(sorted(offenders.items(), key=lambda kv: -kv[1]))
    return total, ranked


# ---------- bash 解释器与路径口径（跨平台守卫共用）----------
#
# 为什么需要：Windows 上无 shell 的 subprocess 会把裸 "bash" 解析到 WSL 桩
# （WINDIR\System32\bash.exe）。它不做 MSYS 的 argv 路径换算——`C:\a\b.sh` 进去、
# `C:ab.sh` 出来（反斜杠被当转义符吃掉），报 `No such file or directory`；
# 于是所有「抽真实脚本离线跑」的守卫在本机恒定假红，且错栈形似被测脚本有语法错。
# 判据用 bash 自报内核（Git Bash＝MINGW64_NT/MSYS_NT/CYGWIN_NT，WSL＝Linux），
# 不依赖盘符与安装位置，故候选一律由环境变量与 PATH 反推，禁硬编码绝对路径。

_BASH_CACHE = {}


def _bash_kernel(exe):
    """取该 bash 自报的内核名；起不来或超时返回空串。"""
    try:
        r = subprocess.run([exe, "-c", "uname -s"], capture_output=True, text=True, timeout=20)
    except Exception:
        return ""
    return r.stdout.strip() if r.returncode == 0 else ""


def _win_bash_candidates():
    """Windows 侧 bash 候选（按可信度排序，重复剔除）。"""
    cands = []

    def add(p):
        if p and p.lower() not in [c.lower() for c in cands]:
            cands.append(p)

    add(os.environ.get("BASH_BIN"))
    # Git Bash 启动时注入 EXEPATH = <Git 安装根>\bin
    if os.environ.get("EXEPATH"):
        add(os.path.join(os.environ["EXEPATH"], "bash.exe"))
    # 由 git 可执行文件反推安装根（cmd\git.exe 或 bin\git.exe → 上两级）
    git = shutil.which("git")
    if git:
        for up in (2, 1):
            root = git
            for _ in range(up):
                root = os.path.dirname(root)
            add(os.path.join(root, "bin", "bash.exe"))
    # PATH 上其余 bash.exe（其中 WSL 桩会被内核判据筛掉）
    try:
        listed = subprocess.run(["where.exe", "bash"], capture_output=True, text=True,
                                 timeout=20).stdout
    except Exception:
        listed = ""
    for line in listed.splitlines():
        add(line.strip())
    return cands


def resolve_bash():
    """返回可用的 bash 可执行文件路径。非 Windows 恒为 "bash"（语义逐字不变）。"""
    if os.name != "nt":
        return "bash"
    if _BASH_CACHE.get("exe"):
        return _BASH_CACHE["exe"]
    for cand in _win_bash_candidates():
        if not os.path.isfile(cand):
            continue
        kernel = _bash_kernel(cand)
        if kernel and not kernel.startswith("Linux"):
            _BASH_CACHE["exe"] = cand
            return cand
    raise RuntimeError(
        "Windows 下未找到 MSYS/Git Bash（候选全为 WSL 桩或起不来）。"
        "装 Git for Windows，或设环境变量 BASH_BIN 指向 <Git 安装根>\\bin\\bash.exe 后重跑。")


def posix_path(p):
    """Windows 绝对路径 → MSYS 形 `/c/x`；非 Windows 原样返回。

    用于必须把路径塞进 `bash -c` 脚本串的场景——引号内的反斜杠由 bash 自己解释，
    MSYS 的 argv 换算帮不上。
    """
    if os.name != "nt":
        return p
    pp = str(p).replace(os.sep, "/").replace("\\", "/")
    m = re.match(r"^([A-Za-z]):/(.*)$", pp)
    if not m:
        return pp
    return "/%s/%s" % (m.group(1).lower(), m.group(2))


def msys_pwd(path):
    """现查 bash 对某目录的规范 posix 读数；非 Windows 或目录不存在返回空串。

    为什么需要：脚本按 `SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"` 反推
    仓库根，而 Git Bash 把 `%TEMP%` 挂在 `/tmp`——同一目录在 Python 侧是
    `C:\\Users\\<user>\\AppData\\Local\\Temp\\x`、在脚本侧是 `/tmp/x`，两者字面永不相等。
    断言「脚本打出的路径＝夹具目录」的守卫必须按脚本自己的口径换算一次，
    且挂载点由 bash 现查（禁写死 `/tmp`，换机与 WSL 下即失效）。
    """
    if os.name != "nt" or not os.path.isdir(path):
        return ""
    try:
        r = subprocess.run([resolve_bash(), "-c", 'cd "%s" && pwd' % posix_path(path)],
                           capture_output=True, text=True, timeout=30)
    except Exception:
        return ""
    return r.stdout.strip() if r.returncode == 0 else ""


def win_extra_path_dirs():
    """Windows 下 git／node 所在目录的 MSYS posix 形；非 Windows 返回空表。

    为什么需要：守卫给子进程的是「干净最小 PATH」`/usr/bin:/bin:/usr/local/bin`——macOS 上
    git 与 node 就在其中，Git Bash 上两者分别住在 `<Git 根>\\mingw64\\bin` 与 nvm 目录。
    不补位则脚本侧 `command -v git` 判不到，被测逻辑整段走「SKIP（前置不足）」分支，
    判据从「测脚本判定」漂成「测本机缺件」，且红得毫无信息量。按 which 现查，禁写死安装根。
    """
    if os.name != "nt":
        return []
    out = []
    for exe in (shutil.which("git"), shutil.which("node")):
        if not exe:
            continue
        d = posix_path(os.path.dirname(exe))
        if d not in out:
            out.append(d)
    return out


def clean_posix_path(base=("/usr/bin", "/bin", "/usr/local/bin")):
    """干净 PATH 串（posix 分隔），Windows 上自动补 git／node 所在目录。"""
    return ":".join(list(base) + win_extra_path_dirs())


def win_required_env():
    """Windows 上子进程必需、POSIX 上为空表的环境块补丁（值一律现查 ambient，禁写死安装根）。

    为什么需要：守卫给子进程「干净最小环境块」以自证不依赖 ambient，但 Windows 的 node
    连 SystemRoot 都读——缺它不是「找不到模块」这类可读错，而是 isolate 起不来后
    std::terminate → SIGABRT（rc=134，栈顶 node::MultiIsolatePlatform::DisposeIsolate），
    错栈形似 node 自身崩溃，极易误判成被测代码有 bug。2026-10-06 本机实测：同一探针
    裸 PATH 环境块 rc=134，只补 SystemRoot 一枚即 rc=0。
    """
    if os.name != "nt":
        return {}
    val = os.environ.get("SystemRoot")
    return {"SystemRoot": val} if val else {}


# bash 把导出函数序列化进环境时的键前缀（形如 `BASH_FUNC_git%%`）。
_SHELL_FUNC_PREFIX = "BASH_FUNC_"


def env_without_shell_functions(base=None):
    """子进程环境块，剔除继承来的 bash 导出函数（`BASH_FUNC_*` 前缀键）。

    为什么需要：bash 解析命令时**函数优先于 PATH**。`scripts/git-lock` 的 safe-commit 为了
    拦截 pre-commit 内部的 `git add`，在包装层里 `export -f git`；该导出函数随环境进 pytest
    子进程，于是「在 PATH 上垫假 `git` 喂指定形状」的守卫在门禁内拿到的全是真身。实测形状＝
    `tests/test_hook_worktree_paths.py` 的块①：垫片被函数抢位后 `pre-merge-commit` 解析到
    真实主仓的安装态 `pre-commit`，守卫在 pytest 里替主仓再跑 1 次全量门禁，红在被拦的用例、
    红因在 safe-commit 包装层——特征＝直调 `git commit` 绿、走 `safe-commit` 红。

    处置只影响**传给子进程的环境块**，不动 ambient shell 里的函数定义，也不动包装层的
    add 拦截（它是孤儿锁防线的一部分）。`base=None` 时以 `os.environ` 为源。
    """
    src = os.environ if base is None else base
    return {k: v for k, v in src.items() if not k.startswith(_SHELL_FUNC_PREFIX)}


# ---------- 样本树挂载（守卫搭 tmp 样本树用；跨平台免特权）----------
#
# 为什么需要：多枚守卫的「守卫的守卫」要把真树子目录接进临时 root（工具的 typescript
# 依赖、server／packages 源码地基），历史写法只有 os.symlink 一条路。Windows 上建符号
# 链接要 SeCreateSymbolicLinkPrivilege（开发者模式／管理员），普通账户必报
# `OSError: [WinError 1314] 客户端没有所需的特权` ⇒ 这些反证在本机恒红，与被测逻辑无关。
#
# 禁把兜底写成 `cmd /c mklink /J`（目录联接）：联接不是符号链接，os.path.islink() 判
# False，shutil.rmtree 会当普通目录**递归进目标**—— 本机实测：对
# `base/outer/link → base/target` 跑 `rmtree(base)` 把 target 连同其内容一并删空。
# 换到守卫场景就是 pytest 清 basetemp 时顺着联接删进真 server/，故联接形态一律禁用。
# 兜底走「镜像」：目录重建 + 文件硬链接（同卷零拷贝），跨卷或建链失败逐文件复制。
# 镜像面不含任何重解析点，删掉的都是链接本体，源树字节不动。

def link_or_mirror(src, dst, only=(), ignore=("node_modules",)):
    """把真树目录 src 接到样本树 dst，返回实际形态（"symlink"／"mirror"）。

    POSIX 与「有符号链接权限的 Windows」＝符号链接，语义与旧写法逐字相同；无权限的
    Windows＝镜像。only 非空时只镜像 src 的这几枚直接子项（整棵太大、只需要其中一包
    的场景，如 node_modules）；ignore 是递归途中跳过的目录名。

    返回 "mirror" 时调用方须自行补齐「符号链接下本会白拿」的内容——镜像面按 ignore
    刨掉了 node_modules，工具 require 到的包得单独接一枚。
    """
    src = os.path.abspath(str(src))
    dst = os.path.abspath(str(dst))
    if not os.path.isdir(src):
        raise RuntimeError(f"样本树挂载源缺失或不是目录：{src}")
    # 先补 dst 的父目录：Windows 的 os.symlink 在父目录缺失时报 WinError 3（不是 1314），
    # 会绕过权限兜底直接炸——而「父目录还不存在」正是镜像形态的常态（镜像面按 ignore
    # 刨掉了整棵 node_modules，子包挂载点得自己长出来）。
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    try:
        os.symlink(src, dst, target_is_directory=True)
        return "symlink"
    except OSError as exc:
        if os.name != "nt" or getattr(exc, "winerror", None) != 1314:
            raise
    _mirror_tree(src, dst, frozenset(only), frozenset(ignore))
    return "mirror"


def _mirror_tree(src, dst, only, ignore):
    names = sorted(os.listdir(src))
    if only:
        names = [n for n in names if n in only]
    os.makedirs(dst, exist_ok=True)
    for name in names:
        sp = os.path.join(src, name)
        dp = os.path.join(dst, name)
        if os.path.isdir(sp) and not os.path.islink(sp):
            if name in ignore:
                continue
            _mirror_tree(sp, dp, frozenset(), ignore)
        else:
            try:
                os.link(sp, dp)  # 同卷零拷贝；文件硬链接删不断源内容
            except OSError:
                shutil.copy2(sp, dp)  # 跨卷／无硬链接权限：退化为复制