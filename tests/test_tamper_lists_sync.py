# -*- coding: utf-8 -*-
"""篡改型测试「登记完整性」守卫（2026-09-15，Q2 后续）。

两份清单必须描述同一集合，且**任一漏登都是静默失效**（无任何报错，只有偶发假红/flaky）：

- `tests/conftest.py::TAMPERING_TEST_FILES` —— 决定哪些用例享受「快照还原兜底」。
  漏登 = 该用例崩溃/被中断后的残留无人兜（Q2 正是此类：`TAMPERING_TARGETS` 漏登 8 条，
  已见 `docs/CHANGE_CHECKLIST-PITFALLS.md` §7.7）。
- `scripts/git-hooks/pytest_serial_files.txt` —— 决定哪些文件在 xdist 两阶段里进「串行组」。
  漏登 = 该文件被丢进并行组，篡改窗口期其它 worker 读到脏 canon → 跨 worker 竞态 flaky。

两文件的 docstring 都把自身定义为「篡改型测试文件清单」，故不变式是**集合相等**。
本守卫**只读**（不写任何仓库文件），故自身不在 TAMPERING_TEST_FILES 内、也不进串行组。

若未来确需「只串行、不兜底」（或反之）的文件，应先改两处 docstring 的定义再放开本断言
—— 即把「需要不一致」变成**显式决定**，而不是静默漂移。

F6（2026-09-20 · 审计档 §四）追加第三面互查：串行清单 × 稳定性分层
（`canon.d/stability.yaml` controlled）——路径死引用 fail-loud +
「serial 全部须入受控层」硬不变式（老板裁 A17① 把存量 8 文件整体升格后的收紧形态）。

L65（2026-09-29 · docs/system/待办.md）追加第四面机器闸：TAMPERING_TARGETS 登记完整性
——静态解析篡改型用例实际写/删的仓库路径，逐条要求已登记进 conftest 快照清单
（见本文件末尾「_WriteSiteAnalyzer」段），把 conftest docstring「登记判据（Q2）」
从注释自觉钉成机器断言。
"""
import ast
import itertools
import os
import sys

from _arch_util import ROOT

sys.path.insert(0, os.path.join(ROOT, "scripts"))
from lib import stability_common as sc  # noqa: E402

_SERIAL_LIST = os.path.join(ROOT, "scripts", "git-hooks", "pytest_serial_files.txt")
_CONFTEST = os.path.join(ROOT, "tests", "conftest.py")


def _serial_list_files():
    """读串行清单（跳过注释与空行）→ 仓库根相对路径集合。"""
    with open(_SERIAL_LIST, encoding="utf-8") as f:
        return {
            line.strip()
            for line in f
            if line.strip() and not line.lstrip().startswith("#")
        }


def _conftest_tampering_files():
    """AST 解析 conftest 的 `TAMPERING_TEST_FILES` 字面量 → 文件名集合。

    用 AST 而非 `import conftest`：避免与 pytest 自身的 conftest 插件加载耦合
    （tests/ 无 `__init__.py`，且仓内无 `import conftest` 先例）。
    """
    with open(_CONFTEST, encoding="utf-8") as f:
        tree = ast.parse(f.read(), filename=_CONFTEST)
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            getattr(t, "id", None) == "TAMPERING_TEST_FILES" for t in node.targets
        ):
            return set(ast.literal_eval(node.value))
    raise AssertionError(
        "tests/conftest.py 里找不到 TAMPERING_TEST_FILES 赋值——清单被改名/搬走了，"
        "本守卫需同步更新"
    )


def test_tamper_file_lists_are_in_sync():
    """两份「篡改型测试文件」清单必须集合相等（漏登即静默失效，见模块 docstring）。"""
    serial = _serial_list_files()
    backstop = _conftest_tampering_files()
    serial_by_name = {os.path.basename(p): p for p in serial}

    only_serial = sorted(set(serial_by_name) - backstop)   # 缺快照兜底
    only_backstop = sorted(backstop - set(serial_by_name))  # 被丢进并行组

    assert not only_serial and not only_backstop, (
        "两份篡改型测试清单不一致：\n"
        "  仅在 pytest_serial_files.txt（缺快照兜底，崩溃残留无人还原）：%s\n"
        "  仅在 TAMPERING_TEST_FILES（会进并行组，篡改窗口期其它 worker 读脏 canon）：%s\n"
        "处理：把上述文件补进缺失的那一份。两文件 docstring 均定义自身为「篡改型测试"
        "文件清单」，不变式是集合相等；若确实需要不一致，须先改定义再放开本断言。"
        % (
            [serial_by_name[n] for n in only_serial] or "无",
            only_backstop or "无",
        )
    )


# ======================================================================
# F6（· 审计档 §二 D3-11）：串行清单 × 稳定性分层的互查
# 串行清单登记的是「会篡改真实仓库文件」的测试——它们写 canon.d/、生成物、
# 三端源码等受控/冻结资产，自身却长期散登（serial 9 文件中仅 1 个进了
# stability controlled）。A17①：8 个存量文件整体升格受控层，
# 原「数量 ratchet（基线 8，只进不退）」随升格失效，收紧为**硬不变式**
# （serial ∖ controlled 必须为空）＝新增篡改型测试必须同批登记分层，不得漏登。
# 同批裁定：`server/tests/p*_guards.spec.ts` 红线族维持自由层（条数以现盘为准、本注释不抄
# 计数—— 实测已 8 件而旧「7 条」无人回写；防护在 Japa
# 全量红线门禁，不在文件分层），故本互查只覆盖串行清单，不涉及红线 spec。
# ======================================================================


def _serial_uncontrolled(paths=None):
    cfg = sc.load_stability()
    return sorted(
        p
        for p in (_serial_list_files() if paths is None else paths)
        if sc.classify(p, cfg) != "controlled"
    )


def test_serial_list_paths_exist():
    """互查①：串行清单每条路径必须真实存在（改名/删除残留 = 该文件静默掉出串行组）。"""
    dead = [p for p in sorted(_serial_list_files()) if not os.path.exists(os.path.join(ROOT, p))]
    assert not dead, (
        "pytest_serial_files.txt 存在死引用（文件已不存在，串行登记静默失效）：%s"
        "——文件改名/搬走须同步本清单" % dead
    )


def _assert_serial_all_controlled(paths):
    missing = _serial_uncontrolled(paths)
    assert not missing, (
        "篡改型测试未登记治理分层（在串行清单却非 stability 受控层）：%s\n"
        "  → 会改真实仓库文件的守卫测试属受控层，须同步 canon.d/stability.yaml 的 controlled"
        "（并附理由重算 test_guards_ratchet.py 指纹快照）；确需豁免须老板裁定，禁静默漏登"
        % missing
    )


def test_serial_all_in_controlled():
    """互查②（A17① 后为硬不变式）：串行清单每条路径都须在 stability controlled 内。"""
    _assert_serial_all_controlled(_serial_list_files())


def test_serial_controlled_invariant_catches_violation():
    """互查② 守卫的守卫：注入一条「在串行清单、不在受控层」的路径时必须判红（防空壳）。"""
    probe = "tests/test_zz_unregistered_tamper_probe.py"
    assert sc.classify(probe, sc.load_stability()) != "controlled", (
        "探针路径已落入受控层——自证失效，须换一个未登记路径名"
    )
    failed = False
    try:
        _assert_serial_all_controlled(set(_serial_list_files()) | {probe})
    except AssertionError:
        failed = True
    assert failed, "注入未登记路径 %s 仍判绿 —— 互查② 是空壳" % probe


# ======================================================================
# L65（· docs/system/待办.md 登记的 P2 待办）：
# TAMPERING_TARGETS「登记完整性」机器闸
#
# 待办原文：快照还原清单无机器闸——新增篡改型用例只靠注释自觉登记，漏登即把
# 崩溃残留留给后续所有会话；既有守卫只钉「文件清单」集合相等，从未校验
# 「篡改型用例实际写的文件路径」是否都在 TAMPERING_TARGETS 里。
#
# 本闸做法（纯 AST 静态解析，毫秒级；零执行、零写盘、不依赖 DB/node）：
# 从 TAMPERING_TEST_FILES 指向的 9 个测试源码里提取「会写/删路径」的调用点，
# 对路径实参做简单常量折叠（os.path.join/dirname/abspath、模块级与函数内赋值、
# for 循环可解析迭代器、pytest.mark.parametrize 的元组列），逐条分类：
#   ① 折叠出字符串且落在仓库内 → 必须被 TAMPERING_TARGETS 覆盖（精确相等，
#      或目标是目录时的前缀覆盖），否则判「漏登」红；
#   ② 折叠结果含 tmp_path（pytest 临时目录，仓库外绝对路径）→ 非 git 跟踪
#      路径，天然不在快照清单职责内（见 conftest docstring「tmp_path 不在其列」）；
#   ③ 落在 _WRITE_TARGET_EXEMPTIONS 显式豁免（gitignored 目录，逐条附书面理由，
#      与 conftest docstring 的「不纳入」约束一一对应）→ 放行；
#   ④ 静态折叠不出路径、又无 tmp_path 血统 → 判「不可解析」红（fail-loud）。
#      禁「匹配不到就算通过」——否则闸会随新写入形态静默失明。
#
# 有意不覆盖的形态（均为「写不进 git 跟踪路径」或不存在于本域）：
#   - os.makedirs / Path.mkdir：只建目录；跟踪文件恒存在（mkdir exist_ok 为 no-op），
#     新建目录若污染 git status 属 conftest 快照目录条目扩展问题（当前清单无目录），
#     且现存调用点全部指向 scripts/tmp（豁免③）或 tmp_path（②）。
#   - JS 的 fs.writeFileSync 等：TAMPERING_TEST_FILES 全部是 .py，无 JS 写入形态。
#   - 仅运行时动态拼装的路径：落入 ④ 判红，强迫显式化，而非静默漏网。
# ======================================================================

_TESTS_DIR = os.path.join(ROOT, "tests")

# tmp_path fixture 名：其值由 pytest 注入、恒在仓库外（<tmp>/pytest-of-*），
# 与 _WRITE_TARGET_EXEMPTIONS 不同族——豁免针对「仓库内 gitignored 目录」，
# tmp_path 直接落在仓库外，按 conftest docstring 口径不属于篡改目标概念。
_TMP_FIXTURE = "tmp_path"

# 显式豁免表：仓库内 gitignored 临时区（键为仓库根相对 posix 路径前缀，值为书面理由）。
# 与 conftest docstring「登记判据（补齐，Q2）」段的排除口径一一对应——
# 那里的原话：「gitignored 路径（scripts/tmp/、tests/.pytest_cache/）与 pytest
# tmp_path 不在其列」。新增条目必须附同等强度的书面依据，禁凭感觉放行。
_WRITE_TARGET_EXEMPTIONS = {
    "scripts/tmp": (
        "conftest docstring 明文排除：gitignored（残留不污染 git status），且被 xdist "
        "并行组 test_components.py 使用，整体快照删除会误伤并行会话"
    ),
    "tests/.pytest_cache": (
        "conftest docstring 明文排除：gitignored pytest 缓存目录，残留不进 git status，"
        "无需快照还原兜底"
    ),
}
# 仅用于 tmp 血统目录名比对的额外根（node_modules 内不存在篡改型用例写入，此表当前为空；
# 留显式空集而非默认放行，任何扩充都必须写理由并过老板审）。
_DORMANT_EXEMPTIONS = {}

# 常量折叠支持的 os.path 函数（真实函数直接套用，参数取笛卡尔积）。
_PATH_FUNCS = {
    "os.path.join": os.path.join,
    "os.path.dirname": os.path.dirname,
    "os.path.abspath": os.path.abspath,
    "os.path.basename": os.path.basename,
    "os.path.relpath": os.path.relpath,
    "os.path.normpath": os.path.normpath,
}

# 「会写/删路径」的模块级调用 → 代表写入/删除目标的参数位置元组。
_WRITE_CALLS = {
    "os.remove": (0,),
    "os.unlink": (0,),
    "shutil.rmtree": (0,),
    "shutil.copy": (1,),          # 目标是 dst（src 只读）
    "shutil.copyfile": (1,),
    "shutil.copytree": (1,),
    "shutil.move": (1,),
    "os.rename": (1,),            # 目标 dst
    "os.replace": (1,),
}

# Path 风格方法调用：目标即接收者表达式。
_PATH_WRITE_METHODS = ("write_text", "write_bytes", "unlink")

# open(..., mode) 含这些字符即视为写形态；mode 不可静态折叠时保守按写处理。
_WRITE_MODE_CHARS = set("wax+")


class _External(object):
    """哨兵：该表达式含 tmp_path 血统，折叠终点在仓库外，无需登记。"""


_EXTERNAL = _External()


class _Iter(object):
    """包装 for 循环目标：取值 = 迭代器折叠出的字符串集。"""

    __slots__ = ("node",)

    def __init__(self, node):
        self.node = node


class _Column(object):
    """包装 pytest.mark.parametrize 列：取值 = 元组表第 index 列的字符串并集。"""

    __slots__ = ("node", "index")

    def __init__(self, node, index):
        self.node = node
        self.index = index


def _dotted(node):
    """Name/Attribute 链 → "os.path.join" 式点名字；链根非 Name 则返回 None。"""
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
        return ".".join(reversed(parts))
    return None


def _conftest_tampering_targets():
    """AST 解析 conftest 的 `TAMPERING_TARGETS` 字面量 → 绝对路径集合。

    元素现形态恒为 `_abs("a", "b", ...)`（_abs 在 conftest 内即 join(ROOT, *parts)）；
    兼容裸字符串字面量。任何其它形态直接 fail-loud——清单被改写法时必须同步本闸，
    禁止静默返回空集造成恒绿。
    """
    with open(_CONFTEST, encoding="utf-8") as f:
        tree = ast.parse(f.read(), filename=_CONFTEST)
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            getattr(t, "id", None) == "TAMPERING_TARGETS" for t in node.targets
        ):
            if not isinstance(node.value, (ast.List, ast.Tuple)):
                raise AssertionError(
                    "TAMPERING_TARGETS 不再是列表字面量（形态变更）——本闸须同步更新"
                )
            out = []
            for elt in node.value.elts:
                if (
                    isinstance(elt, ast.Call)
                    and _dotted(elt.func) == "_abs"
                    and not elt.keywords
                    and all(
                        isinstance(a, ast.Constant) and isinstance(a.value, str)
                        for a in elt.args
                    )
                ):
                    out.append(os.path.normpath(
                        os.path.join(ROOT, *[a.value for a in elt.args])
                    ))
                    continue
                try:
                    val = ast.literal_eval(elt)
                except (ValueError, TypeError):
                    raise AssertionError(
                        "TAMPERING_TARGETS 出现无法识别的元素形态（既非 _abs(<字面量段>) "
                        "也非字符串字面量）——本闸须同步 conftest 新形态，禁静默跳过"
                    )
                if not isinstance(val, str):
                    raise AssertionError(
                        "TAMPERING_TARGETS 元素字面量非字符串（%r）——本闸须同步更新" % (val,)
                    )
                out.append(os.path.normpath(val if os.path.isabs(val) else os.path.join(ROOT, val)))
            assert out, "TAMPERING_TARGETS 为空——快照兜底已失效，本闸失去对照集（fail-loud）"
            return out
    raise AssertionError(
        "tests/conftest.py 里找不到 TAMPERING_TARGETS 赋值——清单被改名/搬走了，"
        "本守卫需同步更新"
    )


def _classify_write_call(node):
    """Call 节点 → 「写/删目标路径」调用点 [(lineno, kind, path_node, mode_node)]。

    非写/删形态返回空列表。open 缺 mode 恒 'r'（纯读）不计；mode 存在即交给
    violations() 折叠判定，折叠不出保守按写处理。
    """
    out = []
    fn = _dotted(node.func)
    if fn in ("open", "io.open"):
        if node.args:
            mode_node = node.args[1] if len(node.args) >= 2 else next(
                (kw.value for kw in node.keywords if kw.arg == "mode"), None
            )
            if mode_node is not None:
                out.append((node.lineno, fn, node.args[0], mode_node))
    elif fn in _WRITE_CALLS:
        for idx in _WRITE_CALLS[fn]:
            if len(node.args) > idx:
                out.append((node.lineno, fn, node.args[idx], None))
    elif (
        isinstance(node.func, ast.Attribute)
        and node.func.attr in _PATH_WRITE_METHODS
    ):
        base = node.func.value
        bd = _dotted(base) if isinstance(base, (ast.Name, ast.Attribute)) else None
        if bd in ("os", "os.path", "shutil"):
            return out  # os.unlink 等已在 _WRITE_CALLS 分支处理
        out.append((node.lineno, "Path." + node.func.attr, base, None))
    return out


class _Resolver(object):
    """给定作用域链（内层在前 + 模块层最后）的常量折叠器。

    resolve 返回 set[str] / _EXTERNAL / None（None = 静态折叠不出字符串路径）。
    同名多赋值取并集（同作用域内过近似，只会更严不会漏）；含环/超深 → None。
    """

    def __init__(self, chain, file_abs):
        self.chain = chain
        self.file_abs = file_abs
        self._cache = {}
        self._in_progress = set()

    def _lookup(self, name):
        for env in self.chain:
            if name in env:
                return env[name]
        return None

    def resolve(self, node, depth=0):
        if depth > 24:
            return None
        if isinstance(node, _Iter):
            v = self.resolve(node.node, depth + 1)
            return v if isinstance(v, set) else None
        if isinstance(node, _Column):
            return self._column_values(node.node, node.index)
        if isinstance(node, ast.Constant):
            return {node.value} if isinstance(node.value, str) else None
        if isinstance(node, ast.Name):
            return self._resolve_name(node.id, depth)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            left = self.resolve(node.left, depth + 1)
            if left is _EXTERNAL:
                return _EXTERNAL  # tmp_path 血统传染（Path / 拼接仍在仓库外）
            right = self.resolve(node.right, depth + 1)
            if left is None or right is None:
                return None
            return {os.path.join(a, b) for a in left for b in right}
        if isinstance(node, ast.Call):
            fn = _dotted(node.func)
            if fn in _PATH_FUNCS:
                f = _PATH_FUNCS[fn]
                arg_sets = []
                for a in node.args:
                    v = self.resolve(a, depth + 1)
                    if v is _EXTERNAL:
                        return _EXTERNAL
                    if v is None:
                        return None
                    arg_sets.append(v)
                if not arg_sets:
                    return None
                return {f(*combo) for combo in itertools.product(*arg_sets)}
            return None
        if isinstance(node, (ast.List, ast.Tuple)):
            out = set()
            for e in node.elts:
                v = self.resolve(e, depth + 1)
                if not isinstance(v, set):
                    return None
                out |= v
            return out or None
        return None

    def _resolve_name(self, name, depth):
        if depth > 24:
            return None
        if name in self._cache:
            return self._cache[name]
        if name in self._in_progress:
            return None
        result = None
        nodes = self._lookup(name)
        if nodes:
            self._in_progress.add(name)
            strings = set()
            external = False
            for value_node in nodes:
                v = self.resolve(value_node, depth + 1)
                if v is _EXTERNAL:
                    external = True
                elif isinstance(v, set):
                    strings |= v
            self._in_progress.discard(name)
            if strings:
                result = strings
            elif external:
                result = _EXTERNAL
        elif name == _TMP_FIXTURE:
            result = _EXTERNAL
        elif name == "__file__":
            result = {self.file_abs}
        elif name == "ROOT":
            # 多数测试文件 `from _arch_util import ROOT`（import 非赋值，走此分支）；
            # test_design_canon 自行赋值 ROOT 时走 nodes 折叠，结果一致。
            result = {ROOT}
        self._cache[name] = result
        return result

    def _column_values(self, values_node, index):
        rows = None
        candidates = [values_node]
        if isinstance(values_node, ast.Name):
            candidates = list(self._lookup(values_node.id) or []) or [values_node]
        for cand in candidates:
            if isinstance(cand, (ast.List, ast.Tuple)):
                try:
                    rows = ast.literal_eval(cand)
                    break
                except (ValueError, TypeError):
                    continue
        if not isinstance(rows, (list, tuple)):
            return None
        out = set()
        for row in rows:
            if isinstance(row, (list, tuple)):
                if index < len(row) and isinstance(row[index], str):
                    out.add(row[index])
            elif index == 0 and isinstance(row, str):
                out.add(row)
        return out or None


class _WriteSiteAnalyzer(object):
    """单文件「写路径常量折叠器」（作用域感知，单遍收集）。

    模块级赋值构成 module env；每个函数体的赋值 / for 目标 / 自身 parametrize 列
    构成局部 env，写点按父链从内层函数向外查找、最后落到 module env。分作用域是
    为归因精确：不同用例同名参数（如 G2 与 FE 两组表都叫 gen_rel）不得互相污染，
    否则会把某函数从未写入的路径误报成它的篡改点。

    性能：一次显式栈遍历同时建 parent 表与节点序列，随后仅在平铺序列上单遍绑定
    env 与收集写点（无 ast.walk 生成器开销、无按函数重复原子树），9 个文件全量
    毫秒级（纯静态，无任何执行/IO/DB）。
    """

    _FUNC_TYPES = (ast.FunctionDef, ast.AsyncFunctionDef)

    def __init__(self, rel_path, tree, file_abs):
        self.rel_path = rel_path
        self.file_abs = file_abs
        parents = {}
        order = []
        stack = [tree]
        while stack:
            node = stack.pop()
            order.append(node)
            for child in ast.iter_child_nodes(node):
                parents[child] = node
                stack.append(child)
        self.module_env = {}
        func_envs = {}
        self._tree = tree  # 持有以保 id(node) 键在生命周期内稳定
        for node in order:
            if isinstance(node, self._FUNC_TYPES):
                func_envs[id(node)] = {}
        self.func_envs = func_envs

        def _env_chain_of(node):
            """node 的最内层函数 env → …→ 最外层 → module env（内层在前）。"""
            chain = []
            p = parents.get(node)
            while p is not None:
                if isinstance(p, self._FUNC_TYPES):
                    env = func_envs.get(id(p))
                    if env is not None:
                        chain.append(env)
                p = parents.get(p)
            chain.append(self.module_env)
            return chain

        self.sites = []
        for node in order:
            if isinstance(node, self._FUNC_TYPES):
                env = func_envs[id(node)]
                for dec in node.decorator_list:
                    if (
                        isinstance(dec, ast.Call)
                        and _dotted(dec.func) == "pytest.mark.parametrize"
                        and len(dec.args) >= 2
                        and isinstance(dec.args[0], ast.Constant)
                        and isinstance(dec.args[0].value, str)
                    ):
                        arg_names = [
                            s.strip()
                            for s in dec.args[0].value.split(",")
                            if s.strip()
                        ]
                        for i, nm in enumerate(arg_names):
                            env.setdefault(nm, []).append(_Column(dec.args[1], i))
            elif (
                isinstance(node, ast.Assign)
                and len(node.targets) == 1
                and isinstance(node.targets[0], ast.Name)
            ):
                # 绑定到最内层 env（函数体）；模块级赋值的最内层 env 即 module env。
                # 同一函数内同名多赋值由 _Resolver 取并集（过近似，只会更严）。
                _env_chain_of(node)[0].setdefault(node.targets[0].id, []).append(node.value)
            elif isinstance(node, ast.For) and isinstance(node.target, ast.Name):
                _env_chain_of(node)[0].setdefault(node.target.id, []).append(_Iter(node.iter))
            elif isinstance(node, ast.Call):
                for lineno, kind, path_node, mode_node in _classify_write_call(node):
                    self.sites.append(
                        (lineno, kind, path_node, mode_node, _env_chain_of(node))
                    )

    def violations(self, registered):
        """返回 (可静态分类的写/删点总数, 违规描述列表)。"""
        viols = []
        static_writes = 0
        for lineno, kind, path_node, mode_node, chain in self.sites:
            resolver = _Resolver(chain, self.file_abs)
            if mode_node is not None:
                mv = resolver.resolve(mode_node)
                if isinstance(mv, set) and not any(_WRITE_MODE_CHARS & set(v) for v in mv):
                    continue  # 明确纯读（'r'/'rb'）
            static_writes += 1  # mode 折叠不出时也保守按写处理
            pv = resolver.resolve(path_node)
            if pv is _EXTERNAL:
                continue  # ② tmp_path 血统，仓库外
            if pv is None:
                viols.append(
                    "%s:%d %s 的写入目标路径静态折叠不出（非字面量/os.path.join/parametrize "
                    "可解析形态，且不落 tmp_path）——若真执行必污染工作树，快照兜底却罩不住；"
                    "请改写为字面量路径并登记 TAMPERING_TARGETS，或确认只写 tmp_path"
                    % (self.rel_path, lineno, kind)
                )  # ④ fail-loud
                continue
            for p in pv:
                p = os.path.normpath(p)
                if not os.path.isabs(p):
                    # 相对字面量按「cwd=仓库根」落点折算（pre-commit/本地 pytest 均从
                    # 仓库根启动，open('server/.env','w') 实际写到的就是仓库内文件）
                    p = os.path.normpath(os.path.join(ROOT, p))
                if not (p == ROOT or p.startswith(ROOT + os.sep)):
                    continue  # 折叠出仓库外绝对路径，非篡改目标
                rel = p[len(ROOT) + 1:].replace(os.sep, "/")
                if _prefix_matches(rel, _WRITE_TARGET_EXEMPTIONS) or _prefix_matches(rel, _DORMANT_EXEMPTIONS):
                    continue  # ③ 显式豁免（附书面理由）
                if any(p == t or (os.path.isdir(t) and p.startswith(t + os.sep)) for t in registered):
                    continue  # ① 已登记，快照罩得住
                viols.append(
                    "%s:%d %s 写到仓库跟踪路径「%s」——未登记进 tests/conftest.py::"
                    "TAMPERING_TARGETS，用例崩溃/被杀时快照还原兜底罩不住此残留"
                    % (self.rel_path, lineno, kind, rel)
                )
        return static_writes, viols


def _prefix_matches(rel, prefixes):
    return any(rel == k or rel.startswith(k + "/") for k in prefixes)


def test_tampering_write_paths_all_registered():
    """L65 机器闸：篡改型用例写/删的每个仓库路径，必须已登记进 TAMPERING_TARGETS。"""
    registered = set(_conftest_tampering_targets())
    files = sorted(_conftest_tampering_files())
    assert files, "TAMPERING_TEST_FILES 为空——本闸失去扫描对象（空壳，fail-loud）"
    viols = []
    total_static = 0
    for fname in files:
        fpath = os.path.join(_TESTS_DIR, fname)
        assert os.path.isfile(fpath), (
            "TAMPERING_TEST_FILES 指向不存在的 tests/%s——登记已漂移，先修清单" % fname
        )
        with open(fpath, encoding="utf-8") as f:
            tree = ast.parse(f.read(), filename=fpath)
        static_writes, v = _WriteSiteAnalyzer("tests/" + fname, tree, fpath).violations(registered)
        total_static += static_writes
        viols.extend(v)
    assert total_static > 0, (
        "9 个篡改型测试文件里未折叠出任何可静态分类的写/删调用点——闸已退化为空壳"
        "（大概率是写入形态或解析器失配），须核对 _classify_write_call/_WriteSiteAnalyzer"
    )
    assert not viols, (
        "TAMPERING_TARGETS 漏登（新增篡改写入点只靠注释自觉登记，漏登即把崩溃残留"
        "留给后续所有会话）：\n  %s\n"
        "处理：把上述路径补进 tests/conftest.py::TAMPERING_TARGETS（conftest 属稳定性"
        "受控层，须走老板批准 + [STABLE-CORE]）；若确属仓库外/gitignored 临时区，"
        "改写调用使路径显式落 tmp_path 或 _WRITE_TARGET_EXEMPTIONS 已有前缀，"
        "禁未经裁定新增豁免条目。" % "\n  ".join(viols)
    )


_PROBE_UNREGISTERED_SRC = (
    "import os\n"
    "ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))\n"
    "def test_probe():\n"
    "    with open(os.path.join(ROOT, 'server', '.env'), 'w', encoding='utf-8') as f:\n"
    "        f.write('x')\n"
    "    os.remove(os.path.join(ROOT, 'canon.d', 'zz-nonexistent-probe.yaml'))\n"
)

_PROBE_OK_SRC = (
    "import os\n"
    "ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))\n"
    "def test_probe(tmp_path):\n"
    "    (tmp_path / 'a.ts').write_text('x', encoding='utf-8')\n"
    "    d = tmp_path / 'sub'\n"
    "    d.mkdir()\n"
    "    (d / 'b.js').write_bytes(b'x')\n"
    "    with open(os.path.join(ROOT, 'scripts', 'tmp', 'p.wxss'), 'w') as f:\n"
    "        f.write('x')\n"
    "    os.remove(os.path.join(ROOT, 'canon.d', 'design.yaml'))\n"
    # 「已登记路径」样例必须取**当下仍在册**的条目：wxml 的三条随 test_wxml_handlers 出组
    # 已从 TAMPERING_TARGETS 删除，沿用旧样例会让本自证误红。
    "    for fact in [os.path.join(ROOT, '_drift-自证.md')]:\n"
    "        with open(fact, 'a', encoding='utf-8') as f:\n"
    "            f.write('\\n')\n"
    "    with open(os.path.join(ROOT, 'docs', 'system', 'STATE_CANON.md'), encoding='utf-8') as f:\n"
    "        f.read()\n"
)


def test_tamper_targets_membership_guard_catches_violation():
    """L65 闸的守卫的守卫（内存注入，零写盘）：漏登必红、合法形态必绿（防空壳）。"""
    registered = set(_conftest_tampering_targets())
    # 两个探针源码只喂给 ast.parse，标签名不对应盘上文件（写盘探针会留 untracked 残留，
    # 且让本用例依赖工作区干净）；因此不拼 ROOT 锚定路径——拼了会被
    # tests/test_guard_liveness.py L3「死路径守卫」闸判成不存在的读取路径。
    probe_path = "tests/_probe_unregistered_tamper.py"
    tree = ast.parse(_PROBE_UNREGISTERED_SRC, filename=probe_path)
    static_writes, viols = _WriteSiteAnalyzer(
        "probe.py", tree, probe_path
    ).violations(registered)
    assert static_writes == 2, "探针应有 2 个可静态分类写点，实得 %d——解析器失配" % static_writes
    assert len(viols) == 2, "注入 server/.env 与未登记 canon.d 两条漏登仍不判红——闸是空壳：%r" % (viols,)
    assert any("server/.env" in v for v in viols), viols
    assert any("canon.d/zz-nonexistent-probe.yaml" in v for v in viols), viols

    ok_path = "tests/_probe_ok_tamper.py"
    tree_ok = ast.parse(_PROBE_OK_SRC, filename=ok_path)
    static2, viols2 = _WriteSiteAnalyzer("probe_ok.py", tree_ok, ok_path).violations(registered)
    assert static2 == 5, "合法探针应分类 5 个写点（4 写 1 删，纯读不计），实得 %d——解析器失配" % static2
    assert not viols2, (
        "tmp_path 仓库外 / scripts/tmp 显式豁免 / 已登记路径 / 纯读 被误判红（闸过松或"
        "分类错）：%r" % (viols2,)
    )
