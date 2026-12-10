#!/usr/bin/env python3
# scripts/docs_lint.py —— AI 文档一致性校验器（常驻）
#
# 设计目的：把「AI 改不全 / 改得越多漂移越多」变成机器在改动后拦下，
#           而不是指望 AI 自己查全。非零退出码 = 有 error，可直接接 CI / pre-commit。
#
# 关键设计：所有检查都做了【误报抑制】。
#   - 版本号 / 禁用词这两类「可变事实」只存在一处真相：docs/system/术语与版本.md（单源）。
#     本校验器直接读取该文件（lint:version / lint:forbidden 标记），使「文档说法」与「校验规则」同源。
#   - 版本检查只报「把【非现行版本】标为现行/权威源」这一最危险、最典型的 AI 漂移，
#     不扫所有旧版本号（全仓 V2.1 出现上百次多为合法旧版指称，否则告警疲劳）。
#   - 术语/版本检查豁免归档目录、规则定义文件、版本演进说明文件。
#
# 运行：python3 scripts/docs_lint.py
import os, re, subprocess, sys

# Windows 控制台默认 GBK，本脚本打 ✅/❌ 会 UnicodeEncodeError 直接崩在成功分支上
# （实测 ：全绿仍 exit 1 的前兆是 traceback）。把 stdout/stderr 钉成 UTF-8。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(REPO, 'docs')

# ---------------- 配置（单源：从 docs/system/术语与版本.md 读取） ----------------
# 设计意图：版本号 / 禁用词这两类「可变事实」只应存在一个真相。
# 文档侧真相在 docs/system/术语与版本.md，机器侧（本校验器）直接读它，
# 二者同源 → 不可能互相漂移。文件缺失或标记缺失时回落到内置默认值，保证健壮性。
CANONICAL_FILE = os.path.join(DOCS, 'system', '术语与版本.md')

def _load_term_map(txt):
    """解析 lint:term 规范词=别称1,别称2 标记，返回 [(canonical, [aliases]), ...]。"""
    out = []
    for m in re.finditer(r'lint:term\s+(\S+?)=([^\n]*)', txt):
        canonical = m.group(1)
        aliases = [a.strip() for a in m.group(2).split(',') if a.strip()]
        if aliases:
            out.append((canonical, aliases))
    return out

def _load_canonical():
    ver, terms = 'V3.0', []
    term_map = []
    try:
        txt = open(CANONICAL_FILE, encoding='utf-8').read()
    except OSError:
        return ver, terms, term_map
    mv = re.search(r'lint:version\s+(V[\d.]+)', txt)
    if mv:
        ver = mv.group(1)
    mf = re.findall(r'lint:forbidden\s+(\S+)', txt)
    if mf:
        terms = mf
    term_map = _load_term_map(txt)
    return ver, terms, term_map

CANONICAL_VERSION, FORBIDDEN_TERMS, TERM_MAP = _load_canonical()

EXCLUDE_DIRS = ['/archive/', '/品牌色探索/', '/out/', '/generated/']   # 历史归档 / 探索稿集合 / docs/out 生成物（gen_output_docs.py 自动生成，链接为文档服务路由语义）/ docs/generated 旧整篇产物目录（2026-08-21 起模板源落板块、产物落 docs_dist/<板块>/，旧目录已删，保留豁免防历史链接误报），豁免
EXCLUDE_FILES = {'index.md'}                      # 纯索引文件豁免死链/孤儿
TERM_EXEMPT_FILES = {'docs/system/工程纪律手册.md',        # 规则定义文件，正文引用规范词与别称
                     'docs/system/术语与版本.md',          # 单源文件自身定义规范词与别称
                     }  # 新旧角色对照表，豁免术语扫描（历史方案档已随开源清理删除）
VERSION_EXEMPT_FILES = {'docs/design/archive/视觉规范-V2.1.md',  # 归档规范本体
                         'docs/design/小程序端/视觉规范.md'}        # 现行规范，仅历史性地提及 V2.1
# 历史设计原型（极光）：V2.1 为其当时基准，全文大量旧版指称为设计事实，豁免版本扫描
ASSET_VERSION_EXEMPT = {'docs/design/小程序端/极光同行者-设计原型.html'}

errors, warnings = [], []

def walk_md():
    out = []
    for root, dirs, files in os.walk(DOCS):
        for f in files:
            if f.endswith('.md'):
                out.append(os.path.join(root, f))
    return out

MD_FILES = walk_md()


def git_ignored_docs():
    """docs/ 下被 .gitignore 忽略的机器产物绝对路径集合。

    这类文件（如 docs/testing/覆盖矩阵报告.md）由 canon_orchestrator 的 coverage 步就地再生、
    不入库，导航里没有它们是设计使然——「未挂 _sidebar＝孤儿」这条判据对它们无意义。
    """
    try:
        out = subprocess.run(
            ["git", "-c", "core.quotePath=false", "ls-files", "--others", "--ignored",
             "--exclude-standard", "docs/"],
            cwd=REPO, capture_output=True, text=True, timeout=30,
            encoding="utf-8", errors="replace")
    except Exception:
        return set()
    return {os.path.normpath(os.path.join(REPO, ln.strip()))
            for ln in out.stdout.splitlines() if ln.strip().endswith(".md")}


GIT_IGNORED_DOCS = git_ignored_docs()
REL = lambda p: os.path.relpath(p, REPO).replace(os.sep, '/')
IN_EXCL_DIR = lambda rel: any(d in ('/' + rel) for d in EXCLUDE_DIRS)

# ---------------- 单文件模式（--files，方案文档产出即快检） ----------------
# 设计意图（门禁前置化，P3）：方案文档在制期间即可定向快检死链/术语/版本，
# 避免只能等 commit 时被 pre-commit 全仓卡（已两次踩坑）。
# 用法：python scripts/docs_lint.py --files docs/方案/YYYY-MM-DD-标题.md [更多...]
# 语义：--files 模式下跳过「孤儿文档」「领域术语别称」两类全局性检查，
#       只跑死链 / 死链-html / 死链-md / 术语漂移 / 版本断言漂移（方案文档被卡的检查）。
def _parse_files_mode(argv):
    """解析 --files 后的文件名列表；未给 --files 返回 None（全仓模式）。"""
    if '--files' not in argv:
        return None
    idx = argv.index('--files')
    paths = [a for a in argv[idx + 1:] if not a.startswith('-')]
    if not paths:
        sys.stderr.write("docs_lint --files 模式需要至少一个文件路径\n")
        sys.exit(2)
    out = []
    for p in paths:
        cand = p if os.path.isabs(p) else os.path.join(REPO, p)
        if not os.path.isfile(cand):
            sys.stderr.write("docs_lint --files：文件不存在 %s\n" % p)
            sys.exit(2)
        # 职责边界：docs_lint 只负责 docs/ 一致性；传 docs/ 外文件是误用，显式报错防静默跳过
        if not os.path.abspath(cand).startswith(os.path.abspath(DOCS) + os.sep):
            sys.stderr.write("docs_lint --files：仅支持 docs/ 下的 .md 文件（%s 不在 docs/ 内）\n" % p)
            sys.exit(2)
        out.append(os.path.abspath(cand))
    return out

FILES_MODE = _parse_files_mode(sys.argv)
if FILES_MODE is not None:
    MD_FILES = [p for p in MD_FILES if os.path.abspath(p) in set(FILES_MODE)]

link_re = re.compile(r'\]\(([^)]+)\)')
# 盲区修复：反引号包裹的 .html/.htm 文件引用（如 `docs/design/x.html`、
# `v3-对比.html`）此前未被 link_re 捕获，导致探索稿/对比稿死链漏抓。
html_backtick_re = re.compile(r'`([^`]+\.html?)`', re.IGNORECASE)
# 盲区修复 G-3（SYS-01 / ARCH-05 / 主线①）：反引号包裹的 .md 文档引用
# （如 `docs/data/字段口径.md`、`./docs/术语.md`）此前未被 link_re 捕获，
# 导致正文里「以代码块/行内反引号书写」的文档链接死链漏抓。
md_backtick_re = re.compile(r'`([^`]+\.md)`', re.IGNORECASE)
ver_re = re.compile(r'(现行|当前|权威源|沿用|基准|基调).{0,12}(V\d+\.\d+)|(V\d+\.\d+).{0,12}(现行|当前|权威源|沿用|基准|基调)')

# ---------------- 1. 死链（.md 内部链接，按 Docsify 解析） ----------------
KNOWN_EXT = ('.md', '.html', '.css', '.js', '.json', '.png', '.jpg',
             '.jpeg', '.gif', '.svg', '.pdf')

def _board_dirs():
    """docs_dist/ 实际存在的板块目录（单一事实源：产物落盘即回退有效）。

    替代此前硬编码 ('system','ops','design','data','architecture') —— 缺 testing/prd/方案
    等板块会导致指向 docs_dist/testing/覆盖矩阵报告.md 这类有效链接被误判死链。
    --compile 每次落盘后此处自动收敛，无需随新板块手工改清单。
    """
    dist = os.path.join(REPO, 'docs_dist')
    if not os.path.isdir(dist):
        return ()
    boards = []
    for name in sorted(os.listdir(dist)):
        p = os.path.join(dist, name)
        if os.path.isdir(p) and not name.startswith(('.', '_')):
            boards.append(name)
    return tuple(boards)


def resolve(target, base_dir):
    # outputs/ 与 /src/ 均为文档服务路由（serve_docs.py：/docs/src/ → 仓库根 outputs/），
    # 统一映射到仓库根 outputs/ 解析，避免把有效路由误判为死链。
    if target.startswith('/src/'):
        cand = os.path.join(REPO, 'outputs', target[len('/src/'):])
    elif target.startswith('outputs/'):
        cand = os.path.join(REPO, target)
    elif target.startswith('/docs/'):
        cand = os.path.join(DOCS, target[len('/docs/'):])  # Docsify 站点路径 /docs/x → docs/x
    elif target.startswith('/'):
        cand = os.path.join(DOCS, target.lstrip('/'))
    else:
        cand = os.path.join(base_dir, target)
        # 仓库根相对路径（server/…、scripts/…、tools/…、miniprogram/…、admin-web/…、
        # canon.d/…、AGENTS.md 等）：docs 树内不存在这些顶层目录，base_dir 拼接必 miss，
        # 会把「代码/运行产物路径」误判为 docs 死链（如 scripts/tmp/ 运行产物 git 不跟踪）。
        # 改按仓库根解析：命中 repo 真实文件即有效；未命中因 repo_rel 不以 docs 板块前缀
        # 开头，由下方前缀判断自然放行（代码/产物存在性不归文档一致性管）。
        if ('/' in target and not target.startswith(('.', '/', '../', './'))):
            first = target.split('/', 1)[0]
            if (first not in ('docs', 'docs_dist', 'outputs', 'out')
                    and os.path.isdir(os.path.join(REPO, first))
                    and not os.path.isdir(os.path.join(DOCS, first))):
                cand = os.path.join(REPO, target)
    cand = cand.split('#')[0].split('?')[0]
    if os.path.exists(cand):
        return True
    # 代码/配置文件路径（docs/ 目录外的 .js/.ts/.css/.json/.yaml/.yml/.sh/.html/.vue 等）
    # 不属于「文档一致性」范畴——代码文件的存在性由 git / CI / 运行时验证。
    # 仅当目标文件在 docs/ / docs_dist/ / outputs/ 内时才视为文档死链。
    cand_norm = cand.replace('\\', '/')
    repo_rel = os.path.relpath(cand, REPO).replace('\\', '/') if os.path.isabs(cand) else cand_norm.lstrip('/')
    if not repo_rel.startswith(('docs/', 'docs_dist/', 'outputs/', 'out/')):
        return True
    # 统一编译模型（V1 §5.3，板块落位）：整篇机器文档（STATE/ENV/DESIGN/
    # COLLECTION/RULES）模板 = docs/<板块>/<名>.md（git 跟踪户籍），产物 = docs_dist/<板块>/<名>.md
    # （serve 站点根 = docs_dist/，docs/ 仅存模板源）；gen_output_docs 输出挂载落 docs_dist/out/。
    # 正文里指向这两类产物的链接（/<板块>/X、../<板块>/X、docs/<板块>/X、/out/ 等，docs_lint 按源
    # docs/ 树解析）在源树中找不到文件，但产物按文件名唯一落在 docs_dist/<板块>/ ——此处回退解析，
    # 避免把有效链接误判为死链（docs_lint 校验源树，serve 读 docs_dist）。
    cand_norm = cand.replace('\\', '/').rstrip('/')
    if '/generated/' in cand_norm:
        # 旧路由（/generated/X，前）→ 按文件名映射回板块产物，兼容历史链接
        b = os.path.basename(cand)
        for alt in (os.path.join(REPO, 'docs_dist', 'generated', b),
                    os.path.join(REPO, 'docs_dist', 'generated', b + '.md')):
            if os.path.exists(alt):
                return True
    if '/out/' in cand_norm or cand_norm.endswith('/out'):
        # /out/ 为 gen_output_docs 输出挂载目录（docs_dist/out/），Docsify 读目录索引 README.md。
        # docs_dist 是编译产物（git 不跟踪、未构建时物理不存在），serve 时由 gen_output_docs 保证生成；
        # 不依赖物理存在，识别为产物路由语义即放行（避免未构建时误杀合法链接）。
        return True
    if 'docs_dist/' in cand_norm:
        # 显式指向板块编译产物（docs_dist/<板块>/<名>.md）：源真相在 docs/<板块>/<名>.md（git 跟踪户籍），
        # 产物由 build_docs --compile 生成。不依赖 docs_dist 物理存在，识别为产物路由语义即放行。
        return True
    # 板块产物回退：源树不可见（模板源 git 跟踪但链接按产物语义写），产物 docs_dist/<板块>/<名>.md 存在即有效
    for _board in _board_dirs():
        for alt in (os.path.join(REPO, 'docs_dist', _board, os.path.basename(cand)),
                    os.path.join(REPO, 'docs_dist', _board, os.path.basename(cand) + '.md')):
            if os.path.exists(alt):
                return True
    if cand.endswith(KNOWN_EXT):
        return False  # 显式带扩展名却不存在 = 真死链，不再猜测
    # 版本号里的 .0/.1 会骗过 splitext，故直接试候选路径
    for c in (cand + '.md', os.path.join(cand, 'README.md')):
        if os.path.exists(c):
            return True
    return False

for path in MD_FILES:
    rel = REL(path)
    if rel in EXCLUDE_FILES or IN_EXCL_DIR(rel):
        continue
    base = os.path.dirname(path)
    txt = open(path, encoding='utf-8').read()
    for m in link_re.finditer(txt):
        t = m.group(1).strip()
        if not t or t.startswith(('http://', 'https://', 'mailto:', '/project-state', '/ws/', '/docs/audit')):
            continue
        if t.startswith('#'):
            continue
        if not resolve(t, base):
            errors.append(f"[死链] {rel}  ->  {t}")

# ---------------- 1b. .html 探索稿/对比稿死链（盲区修复） ----------------
# 仅查 .html/.htm（用户盲区：探索稿对比稿这类可打开文件），且只查「像路径」的
# （含 / 或以 ./ ../ / 开头），避免把正文里的代码/路径陈述（.md/.js/.json 等）误判为死链。
# 品牌色探索目录纳入检查（用户点名的盲区）；archive 维持豁免（其相对路径约定不同）。
def _resolve_html_ref(t, base):
    """与 1c（_resolve_md_ref）同口径：先按仓库根解析，再回落 resolve()。

    正文反引号里的引用以「仓库根相对路径」书写是主流惯例（全仓 433 处 `docs/…` 反引号引用），
    但 resolve() 对 docs/ 开头的目标刻意排除仓库根解析（因多数是产物语义），而它的产物回退
    只覆盖 .md —— .html 无回退，于是 .html 引用会按文档相对解析拼成 base/docs/… 必然 miss。
    实例：docs/design/小程序端/视觉规范.md 引用 `docs/design/小程序端/component-demo-v3.1.html`
    （文件真实存在）被判 [死链-html]，阻塞该文档及本轮所有会话的 pre-commit。
    命中仓库根 = 文件确实存在，语义上本就不是死链；未命中则原样回落 resolve()，判定不放宽。
    """
    t2 = t.split('#')[0].split('?')[0]
    if os.path.exists(os.path.join(REPO, t2)):
        return True
    return resolve(t, base)

for path in MD_FILES:
    rel = REL(path)
    if rel in EXCLUDE_FILES or '/archive/' in ('/' + rel) or '/out/' in ('/' + rel):
        continue
    base = os.path.dirname(path)
    txt = open(path, encoding='utf-8').read()
    for m in html_backtick_re.finditer(txt):
        t = m.group(1).strip()
        if not (('/' in t) or t.startswith(('.', '/'))):
            continue
        if t.startswith(('http://', 'https://', 'mailto:', '/project-state', '/ws/')):
            continue
        if t.startswith('#'):
            continue
        if not _resolve_html_ref(t, base):
            errors.append(f"[死链-html] {rel}  ->  {t}")

# ---------------- 1c. .md 文档引用死链（盲区修复 G-3） ----------------
# 仅查 .md（用户盲区：正文/代码块中以反引号书写的文档链接），且只查「像路径」的
# （含 / 或以 ./ ../ / 开头），避免把正文里的普通 `.md` 文件名误判为死链。
# 解析口径：以 `docs/` 开头的引用按仓库绝对路径解析（文档常以此风格书写）；
#          其余按相对当前文件解析。archive 引用与带占位符（YYYY-MM-DD/{}/通配）
#          的模板路径豁免，避免误报（与 EXCLUDE_DIRS='/archive/' 一致）。
def _resolve_md_ref(t, base):
    # 文档常以仓库绝对路径风格书写（docs/ tests/ outputs/ …），
    # 故先按仓库根解析，失败再按相对当前文件解析，二者皆无才判死链。
    t2 = t.split('#')[0].split('?')[0]
    if os.path.exists(os.path.join(REPO, t2)):
        return True
    if os.path.exists(os.path.join(base, t2)):
        return True
    # 仓库代码/产物目录（server/ tools/ scripts/ miniprogram/ …，docs 板块外）：
    # 正文反引号里引用它们是「路径描述」而非文档链接，存在性不归文档一致性管
    #（如 server/scripts/tmp/ 运行产物 git 不跟踪）。板块目录名（system/ops/…）不在此列，
    # 仍走下方产物回退保留拼写检查。
    t2n0 = t2.replace('\\', '/')
    if '/' in t2n0 and not t2n0.startswith(('.', '/', '../', './')):
        _first = t2n0.split('/', 1)[0]
        if (_first not in _board_dirs() and _first not in ('docs', 'docs_dist', 'outputs', 'out')
                and os.path.isdir(os.path.join(REPO, _first))):
            return True
    # 统一编译模型回退：docs/generated/<X> / docs/out/<X> 实为 docs_dist 下产物，按文件名回退；
    # 板块产物（docs/system|ops|design|data|architecture/<名>.md 指 docs_dist/<板块>/<名>.md）同理。
    t2n = t2.replace('\\', '/')
    if '/generated/' in t2n or '/out/' in t2n:
        alt_dir = 'generated' if '/generated/' in t2n else 'out'
        b = os.path.basename(t2n)
        for cand in (os.path.join(REPO, 'docs_dist', alt_dir, b),
                     os.path.join(REPO, 'docs_dist', alt_dir, b + '.md')):
            if os.path.exists(cand):
                return True
        if alt_dir == 'out':
            # /out/ 为 gen_output_docs 输出挂载目录（docs_dist/out/），serve 时生成；
            # docs_dist 未构建时物理不存在，识别为产物路由语义即放行（不依赖物理存在）。
            return True
    if 'docs_dist/' in t2n:
        # 显式指向板块编译产物（docs_dist/<板块>/<名>.md）：源真相在 docs/<板块>/<名>.md，
        # 产物由 build_docs --compile 生成。不依赖 docs_dist 物理存在，识别为产物路由语义即放行。
        return True
    for _board in _board_dirs():
        b = os.path.basename(t2n)
        for cand in (os.path.join(REPO, 'docs_dist', _board, b),
                     os.path.join(REPO, 'docs_dist', _board, b + '.md')):
            if os.path.exists(cand):
                return True
    return False

for path in MD_FILES:
    rel = REL(path)
    if rel in EXCLUDE_FILES or '/archive/' in ('/' + rel) or '/out/' in ('/' + rel):
        continue
    base = os.path.dirname(path)
    txt = open(path, encoding='utf-8').read()
    for m in md_backtick_re.finditer(txt):
        t = m.group(1).strip()
        if not (('/' in t) or t.startswith(('.', '/'))):
            continue
        if t.startswith(('http://', 'https://', 'mailto:', '/project-state', '/ws/')):
            continue
        if t.startswith('#'):
            continue
        if '/archive/' in t or 'YYYY-MM-DD' in t or '{' in t or '*' in t or '<' in t or '>' in t:
            continue  # 归档引用 / 模板占位符路径（如 docs/<板块>/<名>.md），非真实链接
        if t.startswith(('scripts/tmp/', 'tools/tmp/', 'tests/tmp-')):
            continue  # gitignored 临时产物目录，不检查是否存在（**存在性**不管 ≠ 指针可以乱指：
            # 指引面向它写死具体工件由下方 1d 段（D7）判红，两条豁免不是一回事）
        if t.startswith(('~/', '~\\')):
            continue  # 用户主目录路径（如 ~/.workbuddy/MEMORY.md）：不属于仓库内文档，
            # 死链判定按仓库根解析必然不存在（实证误报），直接放行
        if not _resolve_md_ref(t, base):
            errors.append(f"[死链-md] {rel}  ->  {t}")

# ---------------- 1d. 指引面的 gitignored 死指针（D7，判据单源在脚本侧） ----------------
# 为什么 1c 放行、此处却拦：1c 的 `scripts/tmp/` 豁免是为「运行产物存在性不归文档一致性管」
# （引用一个未跟踪目录里的东西，本仓库跑不跑得起与文档无关）。但**豁免存在性 ≠ 该指针对**——
# 指引面写死一个草稿区工件路径，新 worktree / 换机克隆后 `scripts/tmp/` 是空的，下一个会话
# 照提示找不到东西只能另发明一套（坑档 §7.2 的 `shoumian_*.py` 即此形状）。
# 执法面清单与豁免措辞一律复用 scripts/check_scratch_pointer.py，禁在两处各写一把尺。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_scratch_pointer as _scratch  # noqa: E402

for path in MD_FILES:
    rel = REL(path)
    if not _scratch.is_scanned(rel):
        continue
    txt = open(path, encoding='utf-8').read()
    for ln, ptr in _scratch.find_scratch_pointers(txt):
        errors.append(f"[gitignored 死指针] {rel}:{ln}  ->  {ptr}"
                      "（指引/台账/行动面不得指向 scripts/tmp/ 里的一次性产物："
                      "要么把工件入库并改指针，要么删指针／把结论写进正文）")

# ---------------- 2. 术语漂移（禁用词） ----------------
for path in MD_FILES:
    rel = REL(path)
    if IN_EXCL_DIR(rel) or rel in TERM_EXEMPT_FILES:
        continue
    for i, line in enumerate(open(path, encoding='utf-8'), 1):
        for term in FORBIDDEN_TERMS:
            if term in line:
                errors.append(f"[术语] {rel}:{i} 含禁用词「{term}」（应为 老板/店长/店员，违反 §9.2）")

# ---------------- 3. 版本断言漂移（现行/权威源 指向非现行版本） ----------------
for path in MD_FILES:
    rel = REL(path)
    if IN_EXCL_DIR(rel) or rel in VERSION_EXEMPT_FILES:
        continue
    for i, line in enumerate(open(path, encoding='utf-8'), 1):
        m = ver_re.search(line)
        if m:
            found = m.group(2) or m.group(3)
            if found and found != CANONICAL_VERSION:
                errors.append(f"[版本] {rel}:{i} 将 {found} 标为现行/权威源（现行应为 {CANONICAL_VERSION}，见 docs/system/术语与版本.md）")

# ---------------- 3b. 版本断言漂移（资产 .css / .html，防止样式/原型漏标旧版） ----------------
def walk_assets():
    out = []
    for root, dirs, files in os.walk(DOCS):
        for f in files:
            if f.endswith(('.css', '.html')):
                out.append(os.path.join(root, f))
    return out

for path in walk_assets():
    rel = REL(path)
    if IN_EXCL_DIR(rel) or rel in VERSION_EXEMPT_FILES or rel in ASSET_VERSION_EXEMPT:
        continue
    for i, line in enumerate(open(path, encoding='utf-8'), 1):
        m = ver_re.search(line)
        if m:
            found = m.group(2) or m.group(3)
            if found and found != CANONICAL_VERSION:
                errors.append(f"[版本] {rel}:{i} 将 {found} 标为现行/权威源/沿用基调（现行应为 {CANONICAL_VERSION}，见 docs/system/术语与版本.md）")

# ---------------- 4. 孤儿文档（现行 .md 未进 _sidebar.md） ----------------
# 单文件模式（--files）跳过：孤儿是全局性概念（依赖全仓文档与 _sidebar 的对照），
# 定向快检一个在制方案文档时无意义且会产生噪音。
if FILES_MODE is None:
    sb = open(os.path.join(DOCS, '_sidebar.md'), encoding='utf-8').read()
    sb_targets = set()
    for m in link_re.finditer(sb):
        t = m.group(1).strip().lstrip('/').split('#')[0]
        if t.endswith('.md'):
            t = t[:-3]
        if t:
            sb_targets.add(t)
    for path in MD_FILES:
        rel = REL(path)
        if rel in EXCLUDE_FILES or IN_EXCL_DIR(rel) or os.path.normpath(path) in GIT_IGNORED_DOCS:
            continue
        # 孤儿检查特例：基础设施文件、adr/ 仅经 README 索引、自动生成文档（*-generated.md，内联引用即可，不入导航）
        if rel in ('docs/README.md', 'docs/_sidebar.md', 'docs/system/术语与版本.md') or '/adr/' in rel or rel.endswith('-generated.md'):
            continue
        doc = rel[len('docs/'):] if rel.startswith('docs/') else rel
        doc = doc[:-3] if doc.endswith('.md') else doc
        if doc not in sb_targets:
            warnings.append(f"[孤儿] {rel} 未出现在 _sidebar.md（新增文档须进导航）")

# ---------------- 5. 领域术语别称（建议级，仅告警不阻断） ----------------
# 设计：别名出现不阻断提交（避免误报疲劳），仅给「建议改用规范词」提示。
# 单源定义在 docs/system/术语与版本.md §领域术语；该文件本身与自动生成文档豁免扫描。
# 单文件模式（--files）跳过：别称为建议级噪音，快检方案文档时不关心。
for path in MD_FILES:
    rel = REL(path)
    if IN_EXCL_DIR(rel) or rel in TERM_EXEMPT_FILES or rel.endswith('-generated.md'):
        continue
    for i, line in enumerate(open(path, encoding='utf-8'), 1):
        for canonical, aliases in TERM_MAP:
            for alias in aliases:
                if alias in line:
                    warnings.append(f"[领域术语] {rel}:{i} 出现别称「{alias}」，建议改用规范词「{canonical}」（见 docs/system/术语与版本.md §领域术语）")

# ---------------- 输出 ----------------
print('=' * 60)
print(f'AI 文档一致性校验  ·  docs/ 下 {len(MD_FILES)} 个 .md · {len(walk_assets())} 个 .css/.html')
print('=' * 60)
if errors:
    print(f'\n❌ ERROR（{len(errors)}）—— 阻断提交：')
    for e in errors:
        print('   ' + e)
if warnings:
    print(f'\n⚠️  WARN（{len(warnings)}）—— 建议处理：')
    for w in warnings:
        print('   ' + w)
if not errors and not warnings:
    print('\n✅ 全部通过，无漂移。')
print('=' * 60)
sys.exit(1 if errors else 0)
