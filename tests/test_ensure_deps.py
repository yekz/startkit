"""ensure-deps.sh 共享包「副本内容陈旧」守卫测试（2026-09-30 待办 P3「副本落后于源包」行闭环）。

背景（三次实测事故，均伪装成代码故障）：
  1. 2026-09-23/25：`@app/common` 以 file: 依赖被三端引用且 `--install-links` 落为**实体拷贝**，
     npm 对 file: 依赖按自身备忘判「up to date」→ 源包改后副本停在旧快照，admin-web 类型闸
     报 `NEVER_EXPIRE_DATE` 等 TS2339/TS2305「导出不存在」；
  2. 2026-09-28：同一根因在小程序侧表现为**运行期静默 undefined**（page-driven-ai B6 四例
     值断言红），无类型错误、隔离单跑同红，既不合争用族也不合 schema 分叉族。

判据＝**两路并列的内容级比对**（script 第 ③ 步 `_app_common_report`，2026-10-03 老板裁
「甲·副本新鲜改比 .d.ts 内容指纹」）：路 A 源包 vs 副本的导出符号名集合、路 B 六个发布文件
逐个 sha256 字节指纹。任一路不等即 stale，出口串
`副本与源包等形（新鲜：…两路均等）` / `副本与源包不一致（stale）→ 缺[…] 多[…]；字节不等[…]`。
只走路 A 的假绿是本判据要堵的那一半：契约产物的常见变更是接口**体内**的键形状
（新增一条 action 腿、把 `string` 改可空），导出的类型名一个不加，符号集合恒等仍判新鲜，
而 vue-tsc 读的是文件内容（实测三端副本 `action-contract.d.ts` 与源包差 411 行、
符号集合完全相等，两档并行会话因此在 admin-web 类型闸连红两轮）。

**陈旧处置语义（现行）**：--check 与默认安装模式对 stale 一律**只记红 + 打印可照抄的修复命令**，
不 rm 副本、不调 npm——删除窗口会连坐同机其它会话正持有该目录的 node 进程
（`Cannot find module '@app/common'` 红在被踢方），修复动作交人。**pre-commit 用的就是这个默认口径**。
唯一例外＝显式 `--fix-stale`（2026-10-03 加）：调用方＝一次性备环境入口
`scripts/bootstrap-dev.sh`，由它承担「此刻无并行会话持有副本」的责任，门禁绝不传该位。
「缺链接 / 缺声明」的通用 npm install 自愈不受此限（不删 @app/common 副本）。

本测试建**最小假仓库**（真脚本拷进 fixture 的 scripts/ 下，脚本按 BASH_SOURCE 反推 REPO_ROOT；
仅 miniprogram 端参与比对，server/admin-web 无 package.json 则 ① ② 跳过、③ 报 skip），
PATH 前置一个**记账 npm 桩**（被调用即落标记文件），据此断言：
  · --check：副本缺/多导出必点名（含 `缺[thumbUrl] 多[]`）、rc≠0、npm 零调用、副本完好；
  · 字节漂移但符号集合相等（真事故形态）：路 A 无差异（输出不含 `缺[`）而路 B 点名
    `字节不等[文件]`、rc≠0（e10）——只比符号名的判据会在这里假绿；
  · 安装模式 + stale：哨兵文件与副本 index.js 原样存活（**不删任何东西**的坏形自证）、
    rc≠0、npm 零调用、输出含带 `--install-links=true` 的完整修复命令行，**且该行同行带
    `--no-save`**（锁形单一口径＝link 形，见 tests/test_package_lock_shape.py；
    漏该位 npm 会把三端锁的 @app/common 翻成 copy 形）；
  · 新鲜副本不误报（rc=0 + 正面判据 + 汇总行）；
  · 安装模式 + 缺链接：通用自愈仍在（npm 桩被调用）——防「陈旧不修」被过度推广成全禁；
  · --fix-stale + 陈旧：哨兵必消失（真动过删）、npm 以 --install-links=true 被调、装完**复比**
    转绿才打「副本已刷新」并 rc=0（e6）；换成只记账的桩（模拟 npm 按备忘判 up to date、
    什么都没落）时复比必须仍记红且 rc≠0（e7）——刷新成功只由两路内容复比认定；
    符号集合相等而字节漂移的样本同样能被刷新修好（e11，证明成功判定没退回只比符号名）；
  · --check 与 --fix-stale 互斥 → exit 2（e8）：只读语义不与动手刷新同时声称。

**④ 跨树解析探测（2026-10-14 老板裁「甲 本窗做」＝批次 C 根修）**——软链会让 ③ 比错对象：
  · 源包穿出基准（`packages/common` 是指向外树的软链，③ 于是拿外树源包比外树副本、照打
    「副本与源包等形（新鲜）」）＝**真假绿**，必须记红且明说本轮新鲜读数不作数（e12）；
  · 副本穿出基准（worktree 把整棵 node_modules 软链回主树＝在册正常形态）＝只警示并点名外部落点，
    **不记红**（记红会连坐按纪律建取证树的人的门禁）（e13/e14）；
  · 警示形态下禁两件事：① 不给「在本端 `rm -rf node_modules/@app/common`」的照抄命令（那条删的是
    外树目录，e14）；② `--fix-stale` 对该端拒绝对手、连 npm 都不调（e15）；
  · 副本是指向**本树**源包的软链（npm 默认装成的形态）＝③ 恒等形、不具判别力，点出来但仍放行（e16）。
"""
import os
import re
import shutil
import subprocess
import tempfile

import pytest

from _arch_util import ROOT, posix_path, resolve_bash

# 裸 `bash` 在本 PATH 里会命中 WSL 桩（内核 Linux、只认 /mnt/e 不认 posix_path 的 /e 形）；
# 按在册范式（test_deploy_concurrency_lock 等）现查真 MSYS。非 Windows 下恒为 "bash"，语义逐字不变。
BASH = resolve_bash()

_SCRIPT = os.path.join(ROOT, "scripts", "ensure-deps.sh")

_PKG_JSON = '{"name": "@app/common", "version": "0.0.1"}\n'
_NEW_INDEX_JS = "module.exports = { NEVER_EXPIRE_DATE: '2999-12-31', thumbUrl: (u) => u }\n"
_OLD_INDEX_JS = "module.exports = { NEVER_EXPIRE_DATE: '2999-12-31' }\n"
_EXTRA_INDEX_JS = "module.exports = { NEVER_EXPIRE_DATE: '2999-12-31', thumbUrl: (u) => u, LEGACY_THING: 1 }\n"
_INDEX_MJS = "export const NEVER_EXPIRE_DATE = '2999-12-31'\n"
_INDEX_D_TS = "export declare const NEVER_EXPIRE_DATE: string\n"
# 契约产物两形：导出的类型名完全相同，只差接口**体内**的键形状——正是真事故的形态（符号集合判新鲜）。
_CONTRACT_DTS = (
    "export interface ActionContract {\n"
    "  'alpha.one': ActionContractEntry & { out: { id: string } }\n"
    "}\n"
)
_CONTRACT_DTS_DRIFT = (
    "export interface ActionContract {\n"
    "  'alpha.one': ActionContractEntry & { out: { id: string, name: string } }\n"
    "}\n"
)

# npm 桩：任何调用先记账再退 0——「脚本是否碰过 npm」变成可断言的文件证据
_NPM_STUB = '#!/usr/bin/env bash\necho "$*" >> "${NPM_CALLS:?}"\nexit 0\n'

# npm 桩的第二形（--fix-stale 正面路径专用）：记账 **＋** 真的把源包落成实体拷贝，
# 模拟 npm 对 file: 依赖的拷贝语义（只落共享包，其余依赖与本判据无关）。
# 没有这一形就只能断言「调过 npm」，断不了「装完复比转绿」——而后者才是刷新成功的正面判据。
_NPM_STUB_COPY = (
    '#!/usr/bin/env bash\n'
    'echo "$*" >> "${NPM_CALLS:?}"\n'
    'base="$(cd "$(dirname "$0")/.." && pwd)"\n'
    'dst="node_modules/@app/common"\n'
    'mkdir -p "$dst" && cp "$base"/packages/common/* "$dst"/\n'
    'exit 0\n'
)


def _write(path, text, mode=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    if mode is not None:
        os.chmod(path, mode)


def _release_set(dir_, index_js, contract):
    """按发布文件面写一份 @app/common（源包与副本共用；本包无构建步骤，入口即发布文件）。"""
    _write(os.path.join(dir_, "package.json"), _PKG_JSON)
    _write(os.path.join(dir_, "index.js"), index_js)
    _write(os.path.join(dir_, "index.mjs"), _INDEX_MJS)
    _write(os.path.join(dir_, "index.d.ts"), _INDEX_D_TS)
    _write(os.path.join(dir_, "action-contract.d.ts"), contract)


def _symlink(target, link_path):
    """建目录软链；本平台不允许建软链时跳过（Windows 需开发者模式，禁让守卫在 CI 上假红）。"""
    os.makedirs(os.path.dirname(link_path), exist_ok=True)
    try:
        os.symlink(target, link_path)
    except (OSError, NotImplementedError) as exc:
        shutil.rmtree(os.path.dirname(link_path), ignore_errors=True)
        raise pytest.skip("本平台不允许创建符号链接（%s）——④ 跨树探测样本无从构造" % exc)


def _fixture(mode, sentinel=False, npm_stub=False, escape=None):
    """造最小假仓库；mode ∈ {"fresh", "missing", "extra", "byte-drift", "missing-link"}。

    missing-link：副本目录整体缺席——① 判缺链接、③ 报 skip，走通用安装分支（区别于 stale 分支）。
    byte-drift：index.js 逐字节与源包等、副本 action-contract.d.ts 只改接口体内的键形状
      （导出的类型名一个不加）——符号集合两路相等，只有字节指纹路能抓到。
    sentinel=True 时在副本目录放哨兵文件，供「跑全文无损」断言。
    npm_stub=True 时装「会真拷贝」的 npm 桩（--fix-stale 正面路径），默认装只记账的桩。
    escape ∈ {None, "src", "copy", "copy_to_src"}——④ 跨树解析探测的三种样本（外树落点
      恒为 `root + "-outer"`，由调用方在 finally 里一并删除）：
      · "src"＝整棵可比对的树（源包＋副本，两路均等）都在夹具根之外，夹具根的
        `packages/common` 只是指向外树的软链 ⇒ ③ 拿外树源包比外树副本、照打「新鲜」，
        这就是要堵的**真假绿**形态（e12）；夹具根内的实体副本仍存在，用于证明 ④-b 只在
        真穿出基准时才出声（不误伤在树内的那一份）。
      · "copy"＝源包在树内、`miniprogram/node_modules/@app/common` 软链到外树目录
        （worktree 把整棵 node_modules 软链回主树的等价形态）⇒ ④-b 只警示不记红（e13/e14），
        且该端 --fix-stale 拒绝对手（e15）。
      · "copy_to_src"＝副本是指向**本树**源包的软链（npm 默认装成的软链形）⇒ ③ 恒等形，
        脚本点出「不具判别力＋打包不认」但仍放行（e16）。
    """
    root = tempfile.mkdtemp(prefix="app-ensure-deps-")
    outer = root + "-outer"
    try:
        os.makedirs(os.path.join(root, "scripts"))
        shutil.copy(_SCRIPT, os.path.join(root, "scripts", "ensure-deps.sh"))
        _write(os.path.join(root, "bin", "npm"),
               _NPM_STUB_COPY if npm_stub else _NPM_STUB, mode=0o755)

        src = os.path.join(root, "packages", "common")
        _release_set(src, _NEW_INDEX_JS, _CONTRACT_DTS)

        end = os.path.join(root, "miniprogram")
        _write(os.path.join(end, "package.json"),
               '{"dependencies": {"@app/common": "file:../packages/common"}}\n')
        dst = os.path.join(end, "node_modules", "@app", "common")
        if mode == "missing-link":
            pass  # 副本目录整体不建：① 判缺链接、② 判声明缺失、③ 报 skip → 走通用安装分支
        elif escape == "src":
            outer_src = os.path.join(outer, "packages", "common")
            outer_copy = os.path.join(outer, "miniprogram", "node_modules", "@app", "common")
            _release_set(outer_src, _NEW_INDEX_JS, _CONTRACT_DTS)
            _release_set(outer_copy, _NEW_INDEX_JS, _CONTRACT_DTS)
            _write(os.path.join(outer, "miniprogram", "package.json"),
                   '{"dependencies": {"@app/common": "file:../packages/common"}}\n')
            shutil.rmtree(src)
            _symlink(outer_src, src)
            # 夹具根内的实体副本照旧新鲜：④-b 不该对它出声（只点真穿出基准的那一端）
            _release_set(dst, _NEW_INDEX_JS, _CONTRACT_DTS)
        elif escape == "copy":
            outer_copy = os.path.join(outer, "miniprogram", "node_modules", "@app", "common")
            _release_set(outer_copy, _OLD_INDEX_JS if mode == "missing" else _NEW_INDEX_JS,
                         _CONTRACT_DTS)
            if sentinel:
                _write(os.path.join(outer_copy, "SENTINEL.txt"), "x")
            _symlink(outer_copy, dst)
        elif escape == "copy_to_src":
            _symlink(src, dst)
        else:
            _write(os.path.join(dst, "package.json"), _PKG_JSON)
            copy_js = {"fresh": _NEW_INDEX_JS, "missing": _OLD_INDEX_JS,
                       "extra": _EXTRA_INDEX_JS, "byte-drift": _NEW_INDEX_JS}[mode]
            _write(os.path.join(dst, "index.js"), copy_js)
            _write(os.path.join(dst, "index.mjs"), _INDEX_MJS)
            _write(os.path.join(dst, "index.d.ts"), _INDEX_D_TS)
            _write(os.path.join(dst, "action-contract.d.ts"),
                   _CONTRACT_DTS_DRIFT if mode == "byte-drift" else _CONTRACT_DTS)
            if sentinel:
                _write(os.path.join(dst, "SENTINEL.txt"), "x")
    except BaseException:
        # skip（Windows 无软链权限）或任何中途异常：调用方的 try/finally 此时尚未挂上
        # （root 在 _fixture 内创建、异常穿出即无人记账）——不在此自清，夹具根与外树就
        # 永久泄漏进 scripts/tmp/pytest-tmp（Windows 原生首跑实测 30 枚残留）。
        _teardown(root, outer)
        raise
    return root, dst


def _run(root, check=True, flags=()):
    """跑脚本。env -i 干净环境；PATH 前置 npm 桩目录、补 node 所在目录（比对用 node，见脚本注释）。

    flags = 追加的参数元组（如 ("--fix-stale",)）。
    返回 (rc, 输出合并, npm调用记录路径)。
    """
    calls = os.path.join(root, "npm-calls.log")
    node_dir = os.path.dirname(shutil.which("node") or "")
    # 进 MSYS bash 的 PATH 一律 posix 形：Windows 反斜杠段（`C:\Program Files\nodejs`、
    # `E:\...\bin`）在 bash 里永不可解析——实测症状＝npm 桩不可达＋「node 不可用，
    # 跳过共享包副本陈旧校验」⇒ e1–e11 成片 stale 断言假红（Windows 原生跑）。
    path = (posix_path(os.path.join(root, "bin")) + ":/usr/bin:/bin:/usr/local/bin"
            + (":" + posix_path(node_dir) if node_dir else ""))
    # 交进 shell 的路径统一走 posix 形：脚本内 `cd "$(dirname "$BASH_SOURCE")" && pwd` 反推的
    # REPO_ROOT 随入参形态而变（Windows 下 Git Bash 把 `%TEMP%` 那层挂成 `/tmp`，脚本交出
    # `/tmp/<叶名>`；macOS 交出 `/private/var/…/<叶名>`）。断言侧因此不押前缀、只押夹具叶名
    # （见 _cd_landing）。
    argv = [BASH, posix_path(os.path.join(root, "scripts", "ensure-deps.sh"))]
    if check:
        argv.append("--check")
    argv.extend(flags)
    r = subprocess.run(
        ["env", "-i", "HOME=" + os.path.expanduser("~"), "PATH=" + path,
         "NPM_CALLS=" + calls] + argv,
        capture_output=True, text=True, encoding="utf-8", timeout=120, cwd=root,
    )
    return r.returncode, (r.stdout + r.stderr), calls


def _teardown(*dirs):
    """夹具根与外树一并删；rmtree 对软链只删链本身，不会顺链删进外树。"""
    for d in dirs:
        shutil.rmtree(d, ignore_errors=True)


def _assert_npm_untouched(calls, out):
    assert not os.path.exists(calls), \
        "陈旧处置只报不修：不得调用 npm（安装动作属通用自愈分支）\n调用记录：%s\n输出：%s" % (
            open(calls, encoding="utf-8").read() if os.path.exists(calls) else "", out)


def _cd_landing(out, leaf):
    """判据本体：脚本打出的 `cd "<目录>"` 里落在本夹具 miniprogram 那端的那些。

    只押尾段 `/<夹具叶名>/miniprogram`（叶名由 `tempfile.mkdtemp` 随机给出）＝同一目录在各平台
    bash 里的绝对形互不相等，前缀一写死就只有一形能过。
    """
    tail = "/%s/miniprogram" % leaf
    return [p for p in re.findall(r'cd "([^"]*)"', out) if p.endswith(tail)]


def _assert_repair_command(out, root):
    assert "--install-links=true" in out, \
        "陈旧时必须打印含 --install-links=true 的可照抄修复命令\n输出：%s" % out
    # 锁形单一口径（批 Q2 乙）：照抄行必须带 --no-save，否则人执行完会把
    # package-lock 的 @app/common 从 link 形翻成 copy 形（npm 真跑三档探针对照见脚本注释）。
    # 判据取「同一行里同时含两枚旗标」，防只在全屏输出里飘过一枚 --no-save 也算过。
    _assert_install_links_with_no_save(out)
    # 「落到真实端目录」押夹具的**随机叶名**（`tempfile.mkdtemp` 给的 `app-ensure-deps-<8 位>`），
    # 不押路径前缀：同一目录进 bash 后由各平台自己的挂载口径交出绝对形——Git Bash 把 `%TEMP%`
    # 挂在 `/tmp`（⇒ `/tmp/<叶>`）、macOS 的 `pwd` 把 `/var` 物理化成 `/private/var/…/<叶>`、
    # 纯 POSIX 又停在 `$TMPDIR/<叶>`。三形前缀互不相等，写死任一枚即另两形恒红（
    # Windows 原生首跑实测 e1/e4/e10 三枚连红）；叶名随机唯一，押它就等于押住「本夹具那一端」。
    # 三形同判由 `test_e17` 用合成样本自证（本机只能实跑 Windows 那一形）。
    leaf = os.path.basename(os.path.normpath(root))
    assert _cd_landing(out, leaf), (
        "修复命令须 cd 进本夹具的端目录（照抄即用，不让人自己拼路径）"
        "\n期望尾段：/%s/miniprogram\ncd 读数：%s\n输出：%s" % (leaf, re.findall(r'cd "([^"]*)"', out), out))
    assert 'rm -rf "node_modules/@app/common"' in out, \
        "修复命令须含删副本步骤（npm 对 file: 依赖备忘判 up to date，不删重装不刷新）\n输出：%s" % out


def _assert_install_links_with_no_save(text):
    """`--install-links=true` 出现的每一行都必须同行带 `--no-save`（缺则锁形会被翻面）。"""
    hit = [ln for ln in text.splitlines() if "--install-links=true" in ln]
    assert hit, "应至少有一行含 --install-links=true\n文本：%s" % text
    for ln in hit:
        assert "--no-save" in ln, \
            "--install-links=true 必须同行带 --no-save（否则 npm 会把三端锁的 @app/common 写成 copy 形）\n该行：%s" % ln


def test_e1_副本缺导出必点名且只读():
    root, dst = _fixture("missing")
    try:
        rc, out, calls = _run(root)
        assert "副本与源包不一致（stale）" in out, \
            "副本缺源包导出符号时必须点名（否则类型闸/值断言假红指回被测代码）\n输出：%s" % out
        assert "缺[thumbUrl] 多[]" in out, \
            "缺的导出必须逐个点名（差异清单不是黑盒）\n输出：%s" % out
        assert os.path.isfile(os.path.join(dst, "index.js")), \
            "--check 必须纯只读：不得删除副本\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        _assert_repair_command(out, root)
        assert rc != 0, "副本缺导出属未就绪项，--check 必须 fail-closed（非零退出）"
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e2_新鲜副本不得误报():
    root, _ = _fixture("fresh")
    try:
        rc, out, calls = _run(root)
        assert "不一致" not in out, \
            "副本与源包符号集合、文件字节两路皆等时仍报警 = 恒真判据（防空壳自证）\n输出：%s" % out
        assert "副本与源包等形（新鲜" in out, "新鲜态须给出正面判据\n输出：%s" % out
        assert "共享包副本与源包等形" in out, "check 模式汇总行须含陈旧校验成果\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        assert rc == 0, "新鲜副本不应阻断 --check\n输出：%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e3_副本多出导出同样判不一致():
    root, _ = _fixture("extra")
    try:
        rc, out, calls = _run(root)
        assert "副本与源包不一致（stale）" in out, \
            "副本多出源包没有的导出 = 漂移，同样须报警\n输出：%s" % out
        assert "多[LEGACY_THING]" in out, "多出的导出必须被点名\n输出：%s" % out
        assert "缺[]" in out, "缺项为空时同样显式列出（判据两向可读）\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        assert rc != 0, "副本漂移属未就绪项，--check 必须非零退出"
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e4_安装模式遇陈旧不删任何东西只打印修复命令():
    """坏形自证：哨兵文件探针——陈旧副本目录跑完安装模式后必须全文无损。

    若语义回退成「rm -rf + 重装」，哨兵与旧 index.js 必被删除重建、npm 桩必留调用记录。
    """
    root, dst = _fixture("missing", sentinel=True)
    try:
        sentinel = os.path.join(dst, "SENTINEL.txt")
        copy_js = os.path.join(dst, "index.js")
        rc, out, calls = _run(root, check=False)
        assert os.path.isfile(sentinel), \
            "安装模式对陈旧副本必须零删除（哨兵消失 = 回退成 rm 自愈，会连坐并行会话）\n输出：%s" % out
        assert open(copy_js, encoding="utf-8").read() == _OLD_INDEX_JS, \
            "陈旧副本内容不得被改写（修复动作交人照抄命令执行）\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        _assert_repair_command(out, root)
        assert "副本已刷新" not in out and "重装" not in out, \
            "不得再叙述自愈成功语义（当前语义 = 只报不修）\n输出：%s" % out
        assert rc != 0, "陈旧未修属未就绪项，安装模式同样 fail-closed"
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e5_缺链接仍走通用npm自愈():
    """防过度降级：陈旧「只报不修」不得蔓延到缺链接分支——后者不删副本、无连坐面。"""
    root, _ = _fixture("missing-link")
    try:
        rc, out, calls = _run(root, check=False)
        assert "链接缺失" in out, "缺链接须点名\n输出：%s" % out
        assert "执行 npm install（修复缺失依赖）" in out, \
            "缺链接分支保留自动安装语义\n输出：%s" % out
        assert os.path.exists(calls), "npm 桩应被调用（通用自愈仍在）\n输出：%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e6_fix_stale_刷新陈旧副本并以复比认定成功():
    """--fix-stale 正面路径：删副本 → --install-links=true 重装 → **复比**转绿才算修好。

    三条证据各自挡一种坏形：
      · 哨兵消失 = 真删过（没删却宣布刷新成功 = 假成功）；
      · npm 调用记录含 --install-links=true = 落回实体拷贝（漏该位会装成软链，小程序打包不认）；
      · rc=0 且打「副本已刷新」 = 成功判定来自导出复比，不是来自「命令退出码为 0」。
    """
    root, dst = _fixture("missing", sentinel=True, npm_stub=True)
    try:
        rc, out, calls = _run(root, check=False, flags=("--fix-stale",))
        assert not os.path.exists(os.path.join(dst, "SENTINEL.txt")), \
            "--fix-stale 必须真删旧副本再装（哨兵仍在 = 只打了命令没动手）\n输出：%s" % out
        assert os.path.isfile(os.path.join(dst, "index.js")), \
            "刷新后副本目录应重新落地（新 index.js 缺失 = 装的动作没跑）\n输出：%s" % out
        log = open(calls, encoding="utf-8").read()
        assert "--install-links=true" in log, \
            "刷新须走 --install-links=true（实体拷贝，软链形态打包不认）\n调用记录：%s" % log
        # 动手那一路也不能漏 --no-save：e1/e4 只钉住「打印给人照抄的那行」，
        # 脚本自己跑的那条命令若漏该位，锁形照样被翻，而人看不见。
        _assert_install_links_with_no_save(log)
        assert "副本已刷新" in out, "刷新成功须给正面判据\n输出：%s" % out
        assert rc == 0, "刷新成功且无其它未就绪项时 --fix-stale 应放行\n输出：%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e7_fix_stale_装完复比不过必须仍记红():
    """防空壳成功：npm 桩只记账不真落件（模拟 npm 按备忘判 up to date 的真实失效形）。

    此时删了、也「install 成功」了，但复比仍不一致 → 必须 rc≠0 并点名复比结果，
    否则 --fix-stale 就成了「跑过一条命令 = 修好了」的假绿发生器。
    """
    root, dst = _fixture("missing", sentinel=True)
    try:
        rc, out, calls = _run(root, check=False, flags=("--fix-stale",))
        assert not os.path.exists(os.path.join(dst, "SENTINEL.txt")), \
            "该分支应先删副本（哨兵仍在 = 刷新步骤没跑）\n输出：%s" % out
        assert os.path.exists(calls), "npm 桩应被调用\n输出：%s" % out
        assert "装完复比仍不一致" in out, \
            "复比不过必须点名（只说「已刷新」= 把没修好写成修好）\n输出：%s" % out
        assert "副本已刷新" not in out, "复比不过时不得打成功判据\n输出：%s" % out
        assert rc != 0, "复比不过属未就绪项，必须 fail-closed\n输出：%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e8_check_与_fix_stale_互斥():
    """--check 声称只读、--fix-stale 声称动手：同传必有一方语义落空 → exit 2 fail-loud。"""
    root, dst = _fixture("missing", sentinel=True, npm_stub=True)
    try:
        rc, out, calls = _run(root, check=True, flags=("--fix-stale",))
        assert rc == 2, "互斥参数须以退出码 2 拒绝（实得 %s）\n输出：%s" % (rc, out)
        assert "互斥" in out, "报错要点名互斥原因\n输出：%s" % out
        assert os.path.isfile(os.path.join(dst, "SENTINEL.txt")), \
            "参数被拒后不得有任何写动作\n输出：%s" % out
        assert not os.path.exists(calls), "参数被拒后不得调 npm\n输出：%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e9_未知参数拒绝():
    """拼错参数（如 --fix-stal）不得被静默忽略——静默忽略＝调用方以为传了位其实没传。"""
    root, _ = _fixture("fresh")
    try:
        rc, out, _calls = _run(root, check=False, flags=("--fix-stal",))
        assert rc == 2, "未知参数须 exit 2（实得 %s）\n输出：%s" % (rc, out)
        assert "未知参数" in out, "报错须点名那枚参数\n输出：%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e10_符号集合相等但字节漂移必须靠指纹路抓到():
    """堵路 A 的假绿面（2026-10-03 老板裁「甲·副本新鲜改比 .d.ts 内容指纹」的现证）。

    样本形态＝真事故：副本 action-contract.d.ts 只改了接口体内的键形状（多一个 `name: string`），
    导出的类型名一个不加 ⇒ 符号集合两路完全相等。若判据仍是「只比符号名」，此处必判新鲜、
    消费端 vue-tsc 随后报 TS18046 把红推给业务代码（本机两档并行会话各撞一次、连红两轮）。
    """
    root, dst = _fixture("byte-drift")
    try:
        rc, out, calls = _run(root)
        assert "缺[" not in out and "多[" not in out, \
            "本例符号集合两路相等：出现符号差异清单＝样本没造对（判据无从自证）\n输出：%s" % out
        assert "字节不等[action-contract.d.ts]" in out, \
            "符号名未变而内容变了＝只有内容指纹能抓到，须点名漂移的文件\n输出：%s" % out
        assert "副本与源包不一致（stale）" in out, \
            "字节漂移属陈旧的一种，须走同一 stale 记红出口\n输出：%s" % out
        assert os.path.isfile(os.path.join(dst, "action-contract.d.ts")), \
            "--check 必须纯只读：不得改写漂移副本\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        _assert_repair_command(out, root)
        assert rc != 0, "字节漂移属未就绪项，--check 必须 fail-closed（非零退出）"
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_e11_符号等形时刷新复比也须按字节认定():
    """--fix-stale 的成功判定同样要走两路：只比符号名会把「装了但内容仍旧」写成修好。"""
    root, dst = _fixture("byte-drift", npm_stub=True)
    try:
        rc, out, calls = _run(root, check=False, flags=("--fix-stale",))
        assert open(os.path.join(dst, "action-contract.d.ts"),
                    encoding="utf-8").read() == _CONTRACT_DTS, \
            "刷新后副本内容应等于源包（仍是旧体内键形状 = 没真刷新）\n输出：%s" % out
        assert "副本已刷新" in out, "两路均等须给正面判据\n输出：%s" % out
        assert rc == 0, "刷新成功且无其它未就绪项时 --fix-stale 应放行\n输出：%s" % rc
    finally:
        shutil.rmtree(root, ignore_errors=True)


# ── ④ 跨树解析探测（批次 C 根修，「甲 本窗做」）──────────────────

def test_e12_源包软链到外树时新鲜读数必记红():
    """真假绿自证：③ 照打「副本与源包等形（新鲜）」，但那新鲜属于**外树**，本笔改动没进比对。

    样本里夹具根的 `packages/common` 是指向外树的软链，外树源包与外树副本两路均等 ⇒
    ③ 无从分辨（它按 node 的 process.cwd() 反推基准根，跟着软链解到外树去了）。
    断言两侧同时钉：① 新鲜行仍在（证明样本造对、判据不是靠「③ 恰好报错」蒙过的）；
    ② ④-a 记红且明说该读数不作数；③ 只读、不调 npm、rc≠0；
    ④ 在树内的那份实体副本不被点名（探测不是「见软链就红」的大锤）。
    """
    root, dst = _fixture("fresh", escape="src")
    try:
        rc, out, calls = _run(root)
        assert "副本与源包等形（新鲜" in out, \
            "样本须让 ③ 真的打出现场那条假绿行，否则本例只测了个空壳\n输出：%s" % out
        assert "共享包源包解析到基准树之外" in out, \
            "源包软链穿出基准＝比对本体不在本树，必须点名并记红\n输出：%s" % out
        assert "新鲜」读数不作数" in out, \
            "要说清「本轮 ③ 的新鲜不代表本树齐备」，禁让人把假绿读成绿灯\n输出：%s" % out
        assert "副本解析到基准树之外" not in out, \
            "本树内那份实体副本没穿出基准，④-b 不该对它出声\n输出：%s" % out
        assert os.path.isfile(os.path.join(dst, "index.js")), \
            "--check 必须纯只读：不得删改本树副本\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        assert rc != 0, "源包穿出基准属未就绪项，--check 必须 fail-closed（非零退出）"
    finally:
        _teardown(root, root + "-outer")


def test_e13_副本软链到外树只警示不记红():
    """worktree 在册姿势（整棵 node_modules 软链回主树）不得被判红——红会连坐建取证树的人。"""
    root, _dst = _fixture("fresh", escape="copy")
    try:
        rc, out, calls = _run(root)
        assert "副本解析到基准树之外" in out, \
            "副本穿出基准须点名（否则人以为比的是本树字节）\n输出：%s" % out
        assert "-outer" in out, "外部落点要写进提示，让人看得见比的是谁\n输出：%s" % out
        assert "新鲜」读数不作数" not in out, \
            "源包在树内时不走记红那一路（只有 ④-a 才说「不作数」）\n输出：%s" % out
        assert "全部端依赖齐备" in out, "警示形态仍放行：--check 汇总行须在\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        assert rc == 0, "副本在树外属在册形态，记红会把纪律内的取证树也拦死\n输出：%s" % out
    finally:
        _teardown(root, root + "-outer")


def test_e14_跨树副本陈旧时不给删本端副本的照抄命令():
    """照抄即用判据的反面：`rm -rf node_modules/@app/common` 在软链形态下删的是**外树**目录。

    同一份陈旧样本（缺 thumbUrl）在树内会被 e1/e4 要求给出那条整行可照抄的命令；
    这里必须换成「到副本真正所属的那棵树里刷新」，且通用那条 rm 命令行不得出现。
    外树副本内容原样＝脚本零改写（陈旧仍只报不修，且报的是「别在本地删」）。
    """
    root, _dst = _fixture("missing", escape="copy")
    try:
        rc, out, calls = _run(root)
        assert "副本与源包不一致（stale）" in out, "陈旧照样要点名\n输出：%s" % out
        assert "副本解析到基准树之外" in out, "同时须给出跨树警示\n输出：%s" % out
        assert 'rm -rf "node_modules/@app/common"' not in out, \
            "跨树形态下那条命令删的是外树副本，禁作为照抄修复行给出\n输出：%s" % out
        assert "副本真正所属的那棵树" in out, "须给出跨树形态下真正可行的出路\n输出：%s" % out
        assert "该端已禁用 --fix-stale" in out, \
            "别让人转到 --fix-stale 上——那条路同样被闸门拦着\n输出：%s" % out
        outer_copy = os.path.join(root + "-outer", "miniprogram", "node_modules", "@app", "common")
        assert open(os.path.join(outer_copy, "index.js"), encoding="utf-8").read() == _OLD_INDEX_JS, \
            "--check 不得改写外树副本字节\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        assert rc != 0, "陈旧本身仍属未就绪项（跨树只改变处置文案，不改放行）\n输出：%s" % out
    finally:
        _teardown(root, root + "-outer")


def test_e15_fix_stale_拒绝对跨树副本动手():
    """动手闸门＝哨兵在外树：它一旦消失，就是脚本把**别人树上**的副本删了（2026-09-30 连坐形态）。"""
    root, dst = _fixture("missing", escape="copy", sentinel=True, npm_stub=True)
    try:
        outer_copy = os.path.join(root + "-outer", "miniprogram", "node_modules", "@app", "common")
        rc, out, calls = _run(root, check=False, flags=("--fix-stale",))
        assert os.path.isfile(os.path.join(outer_copy, "SENTINEL.txt")), \
            "外树哨兵消失＝--fix-stale 顺软链删了外树目录（跨树副本必须先拒再删）\n输出：%s" % out
        assert os.path.islink(dst), "本端软链本身也不该被动掉\n输出：%s" % out
        assert "拒绝对该端动手" in out, "拒绝须点名原因，禁只留一句刷新失败\n输出：%s" % out
        assert "副本已刷新" not in out, "被拒的端不得叙述刷新成功\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        assert rc != 0, "被拒即未修好，属未就绪项，必须 fail-closed\n输出：%s" % out
    finally:
        _teardown(root, root + "-outer")


def test_e16_副本是指向本树源包的软链时点出恒等形但仍放行():
    """npm 默认装成的软链形（没带 --install-links=true）：③ 逐字节必然等形＝判据失去判别力。

    内容确实同源，所以不是真假绿、不记红；但必须说清「③ 这轮的绿是恒等形」并给出落成实体
    拷贝的命令行（小程序打包不认软链）。命令行同样受锁形单一口径约束＝同行带 --no-save。
    """
    root, dst = _fixture("fresh", escape="copy_to_src")
    try:
        rc, out, calls = _run(root)
        assert "指向本树源包的软链" in out, "软链形须点名（否则 ③ 的绿灯被当成实体拷贝齐备）\n输出：%s" % out
        assert "副本解析到基准树之外" not in out, "指向本树源包没穿出基准，不走跨树那一路\n输出：%s" % out
        _assert_install_links_with_no_save(out)
        assert os.path.islink(dst), "--check 必须纯只读：不得顺手把软链换成实体拷贝\n输出：%s" % out
        _assert_npm_untouched(calls, out)
        assert rc == 0, "软链形属提示项，不拦门禁\n输出：%s" % out
    finally:
        _teardown(root, root + "-outer")


# ── 端目录判据的双平台形自证（合成样本，本机实跑只覆盖 Windows 那一形）──────────

def test_e17_端目录判据对四种平台形同判():
    """`_cd_landing` 只押夹具叶名 ⇒ Git Bash / MSYS 盘符 / macOS / 纯 POSIX 四形同判，换叶名必拒。

    为什么单独立案：e1/e4/e10 的真跑只交出**本机那一形**（Git Bash 把 `%TEMP%` 挂 `/tmp`），
    判据一旦被改回「写死前缀」在本机照样绿、到 macOS 与纯 POSIX 机器上就恒红
    （2026-11-04 Windows 原生首跑的三枚连红就是这个形状的反向演出）。四形样本在这里逐条过，
    判据本体（`_cd_landing`）与真跑共用同一条式子。
    """
    leaf = "app-ensure-deps-abcd1234"
    line = ' && rm -rf "node_modules/@app/common" && npm install --install-links=true --no-save'
    shapes = {
        "git-bash（%TEMP% 挂 /tmp）": "cd \"/tmp/%s/miniprogram\"%s" % (leaf, line),
        "msys 盘符形": "cd \"/c/Users/x/AppData/Local/Temp/%s/miniprogram\"%s" % (leaf, line),
        "macOS 物理化形": "cd \"/private/var/folders/p1/T/%s/miniprogram\"%s" % (leaf, line),
        "POSIX TMPDIR 形": "cd \"/var/folders/p1/T/%s/miniprogram\"%s" % (leaf, line),
    }
    for name, out in shapes.items():
        assert _cd_landing(out, leaf), "%s 落点未被认出＝判据在该平台恒红：%s" % (name, out)
    assert not _cd_landing(shapes["macOS 物理化形"], "app-ensure-deps-00000000"), (
        "换了夹具仍判通过＝叶名没押住本夹具，判据退化成「有个 cd 就算落对」"
    )
    assert not _cd_landing("cd \"/tmp/%s/server\"%s" % (leaf, line), leaf), (
        "端目录不是 miniprogram 也判通过＝押错了端"
    )
    # 收口：本机真跑那一形与合成样本走同一判据（禁「合成绿、真跑没验」）
    root, _dst = _fixture("missing")
    try:
        _rc, out, _calls = _run(root)
        assert _cd_landing(out, os.path.basename(os.path.normpath(root))), \
            "真跑输出的落点与合成样本不同判\n输出：%s" % out
    finally:
        shutil.rmtree(root, ignore_errors=True)
