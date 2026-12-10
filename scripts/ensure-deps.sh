#!/usr/bin/env bash
# ensure-deps.sh — 跨端 node 依赖校验与自动安装（2026-08-26 建，2026-09-02 扩 L0-①）。
#
# 背景一（原）：packages/common 以 file: 依赖被三端引用（miniprogram / admin-web /
#   三端 node_modules/@app/common 符号链接缺失 → node:test / vitest 必红
#   （曾实测 admin.test.js 因 require('@app/common') 失败而门禁假红）。
#
# 背景二（2026-09-02 实测，L0-①）：只查共享包不够 —— **声明与磁盘会漂移**。
#   pino-pretty 在 server/package.json、package-lock.json、node_modules/.package-lock.json
#   三处都声明了，磁盘上 node_modules/pino-pretty 却不存在（并发 npm install 互相踩）。
#   后果不是「某个用例红」，而是 config/logger.ts 非生产态 push targets.pretty() →
#   **任何非生产 Adonis 启动（dev / migration / japa / M5 桥）直接崩**
#   "unable to determine transport target for pino-pretty" —— 全段门禁假红且报错指向不明。
#   故新增「package.json 声明 vs node_modules 磁盘」一致性校验，把这类静默缺失提前拦下。
#
# 机制（幂等）：
#   1) 逐端检查 node_modules/@app/common 是否为有效链接；
#   2) 逐端校验 package.json 的 dependencies + devDependencies 是否都能在 node_modules 找到
#      （跳过 optionalDependencies —— fsevents 之类平台专属包在其它 OS 本就不装，属正常）。
#   3) 逐端对 node_modules/@app/common 副本做内容级比对（导出符号名集合 ＋ **逐文件字节指纹**，
#      2026-10-03 老板裁「甲·副本新鲜改比 .d.ts 内容指纹」）。file: 依赖在 --install-links 下是
#      实体拷贝，源包更新后副本不会自动同步——仅补链接/补声明校验发现不了这种「链接在、内容旧」
#      的静默漂移。
#      为什么符号集合不够（同机两次实测）：契约产物 action-contract.d.ts 的变更常常是**接口体内部的
#      键形状**（新增一条 action 腿、把 `string` 改可空），导出的**类型名一个不加**——符号集合比对判
#      「新鲜」，vue-tsc 却在消费端报 TS18046 `'r' is of type 'unknown'`（重载失配落进 `T = unknown`）。
#      本包无构建步骤、入口文件即发布文件 ⇒ 副本与源包**逐字节等形**才是不变式，指纹不等即判陈旧。
#   4) 逐路径做**跨树解析探测**（④，2026-10-14 老板裁「甲 本窗做」＝批次 C 根修）：把
#      `packages/common`（源包）与 `<端>/node_modules/@app/common`（副本）各自解析成物理路径，
#      与本轮比对基准（DEP_BASE_DIR）的物理路径比较，判断是否「软链穿出本树」。为什么必须查：
#      worktree / 双树并存时按纪律把整棵 `node_modules` 软链到主树（见 AGENTS.md 环境事实块），
#      于是 ③ 的字节比对读的是**另一棵树**的文件——本树契约改动根本没进比对，脚本照样打
#      「副本与源包等形（新鲜）」＝**真假绿**。同族形态已在取证树上实测：那里的
#      `node_modules/@app/common` 是软链，一次 `cp -R` 顺链把文件写进了主树（跨树写，被覆盖方
#      毫不知情）。探测把「解析出本树」这件事变成可见读数，而不是靠人记住目录是不是软链。
#      源包穿出基准 ⇒ 记红（比对本体失效，不许以「齐备」名义放行）；副本穿出基准 ⇒ 只警示不记红
#      （软链整棵 node_modules 是在册的正常形态，红会连坐并行会话的门禁），但点名外部落点，
#      并禁掉该端的 --fix-stale（否则删除动作落进外部目录＝2026-09-30 那起连坐的形态）。
#   · 链接缺失 / 声明缺失 → 对该端 npm install 自愈（幂等，秒级）。
#   · 副本陈旧（③ stale/broken）默认**只记红并打印可照抄的修复命令，绝不 rm/重装**：
#     删除窗口会连坐同机其它会话正持有该目录的 node 进程（成片
#     Cannot find module '@app/common'，红在被踢方、红因在提交方），修复动作交人。
#     ——该默认口径就是 pre-commit 用的口径（门禁内永不删）。
#   · 副本陈旧 + 显式 --fix-stale → 先删该端副本再以 --install-links=true --no-save 重装，
#     装完复比一次（复比不过仍记红，禁把「跑过了」写成「修好了」）。调用方＝
#     scripts/bootstrap-dev.sh（一次性备环境入口，无并行会话持有副本）；
#     争用责任由调用方承担，故该位绝不由门禁传入。
#   · `--no-save` 不是可选装饰＝**package-lock 的 @app/common 锁形单一口径＝link 形**
#     （2026-10-03 批 Q2 乙统一，判据 tests/test_package_lock_shape.py）。
#     --install-links=true 不带 --no-save 会把锁翻成 copy 形（version + resolved: file:…），
#     锁与磁盘谁最后写谁赢 ⇒ 同一件事在「默认装」与「刷新副本」之间来回翻面；
#     实体化只作为运行期／打包面，不回写名册。
#   齐备端零开销跳过——可安全挂入 pre-commit 每次提交。
#
# 用法：
#   bash scripts/ensure-deps.sh               # 缺链接/缺声明则安装；陈旧只报不修（默认）
#   bash scripts/ensure-deps.sh --check       # 仅报告，不装不删（供 CI / 手动巡检 / bootstrap 体检）
#   bash scripts/ensure-deps.sh --fix-stale   # 缺链接/缺声明装 ＋ 陈旧副本刷新（仅环境入口用）
#
# 测试用覆盖变量（默认不设、行为不变；仅供 fixture 验证比对逻辑，pre-commit 不涉及）：
#   ENSURE_DEPS_SHARED_BASE=<目录>  把陈旧校验的「源包 + 三端副本」基准整体挪到该目录
#                                   （需仿 <dir>/packages/common 与
#                                   <dir>/<端>/node_modules/@app/common 布局）。
#                                   只挪第 3 项比对，不挪第 1/2 项的 REPO_ROOT；
#                                   基准非仓库根时陈旧除记红外另打一行基准不一致提醒。
#                                   ④ 的跨树判定同样以该基准为「本树」（挪动后仍可比照）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

MODE="install"
FIX_STALE=0
for _arg in "$@"; do
  case "$_arg" in
    --check) MODE="check" ;;
    --fix-stale) FIX_STALE=1 ;;
    *)
      echo "[ensure-deps] ❌ 未知参数：${_arg}（可用：无参数 / --check / --fix-stale）" >&2
      exit 2
      ;;
  esac
done
# 互斥：--check 的语义是「不装不删」，与刷新副本相抵。静默让一方赢会让人以为传了位却没生效，
# 故 fail-loud（同 git-lock 的 --message/--message-file 互斥口径）。
if [ "$MODE" = "check" ] && [ "$FIX_STALE" = "1" ]; then
  echo "[ensure-deps] ❌ --check 与 --fix-stale 互斥（前者纯只读，后者要删重装）" >&2
  exit 2
fi

# 端目录（相对仓库根）。@app/common 为唯一跨端 file: 共享包，新增共享包在此扩展即可。
# 2026-09-02：server 端纳入 —— 它承载 japa 与 M5 桥，正是 pino-pretty 缺失的重灾区；
# 且其依赖体量最大，并发 install 时最容易被踩出「声明有、磁盘无」。
ENDS=("server" "miniprogram" "admin-web")
PKG="@app/common"

# ④ 跨树解析探测的两个原语（不依赖 node／realpath，纯 shell＋`pwd -P`，双端兼容）：
#   _phys <路径> —— 目录（含软链）解析成物理路径；路径不存在或进不去则返回空串（不误报）。
#   _within <根> <路径> —— 判断物理路径是否落在根内（相等或为其子路径）。两侧都已是物理形，
#     故不需要再做符号链解绕；比较按前缀，避免 `..` 之外的相对写法混进来。
_phys() {
  local _p="$1"
  [ -e "$_p" ] || return 0
  ( cd "$_p" 2>/dev/null && pwd -P ) || true
}

_within() {
  case "$2" in
    "$1" | "$1"/*) return 0 ;;
    *) return 1 ;;
  esac
}

# 输出「package.json 已声明、node_modules 磁盘上不存在」的直接依赖名（空格分隔）。
# 用 node 而非 jq：jq 不保证跨端存在，node 是本项目硬前提。
# 端目录不存在 / 无 package.json 时返回空（交由上层分支判定，不误报）。
_missing_declared() {
  local END_DIR="$1"
  [ -f "$END_DIR/package.json" ] || return 0
  [ -d "$END_DIR/node_modules" ] || return 0
  ( cd "$END_DIR" && node -e '
    const fs = require("fs"), path = require("path")
    const dir = process.cwd()
    let pkg
    try { pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) } catch { process.exit(0) }
    // optionalDependencies 不校验：fsevents / rollup 平台包在其它 OS 本就不装
    const optional = new Set(Object.keys(pkg.optionalDependencies || {}))
    const names = new Set([
      ...Object.keys(pkg.dependencies || {}),
      ...Object.keys(pkg.devDependencies || {}),
    ])
    const miss = []
    for (const n of names) {
      if (optional.has(n)) continue
      if (!fs.existsSync(path.join(dir, "node_modules", n))) miss.push(n)
    }
    process.stdout.write(miss.join(" "))
  ' 2>/dev/null ) || true
}

# 该端是否在 package.json 里声明了共享包（未声明就不该要求链接存在）
_declares_pkg() {
  grep -q "\"$PKG\"" "$1/package.json" 2>/dev/null
}

# 「源包 vs 各端 node_modules/@app/common 副本」内容级比对，两路并列（任一路不等即 stale）：
#   路 A「导出符号名集合」——六个发布文件的具名导出面（按 package.json main/exports/types 指向的
#     真实分发面取，全部 git 跟踪手写源、本包无构建步骤）：
#       · index.js —— require 后取 module.exports 运行时键（文件内明文约定「显式列出所有
#         成员、禁 spread」，是 CJS 侧权威导出面；require 失败即判副本损坏/broken）；
#       · index.mjs —— `export function/const` 具名 + `export default {...}` 块内标识符
#         （Vite/ESM 侧消费面，文件头约定与 index.js 同名导出集合）；
#       · index.d.ts / action-contract.d.ts / dtos.d.ts / canon-enums.types.ts ——
#         `export [declare] function|const|interface|type|enum NAME`、`export type { A, B }`
#         与 `export type * from './dtos'`（后者按 dtos.d.ts 声明名展开）（三端 tsc 消费面）。
#   路 B「逐文件字节指纹」（2026-10-03 老板裁「甲·副本新鲜改比 .d.ts 内容指纹」）——同样这六个文件
#     逐个 sha256 比源包与副本。**只走路 A 会假绿**：契约产物的常见变更是接口体内的键形状
#     （新增一条 action 腿、把 `string` 改可空），导出类型名一个不加，符号集合恒等＝判新鲜，
#     而 vue-tsc 读的是文件内容（实测本机三端副本的 action-contract.d.ts／canon-enums.types.ts
#     与源包差 411/1 行、符号集合却完全相等，两档并行会话因此在 admin-web 类型闸上连红两轮）。
# 入口文件即发布文件 ⇒ 副本与源包**逐字节等形**才是不变式，指纹不等即判陈旧。
# 入参：$1=源包目录（node 在该目录内运行，向上两级解析出基准根，副本落点恒为
#   <基准根>/<端名>/node_modules/@app/common；只传端名不传路径，规避 Git Bash 下
#   MSYS 路径经环境变量传给 Windows 版 node 不被转换的问题）。每端输出一行
#   「端名\t状态\t详情」：
#   ok=两路皆等；stale=副本缺/多导出符号，或任一发布文件字节不等；broken=副本入口加载失败；
#   skip=该端没有副本目录（交由链接检查处理）；nosrc=源包不可读（跳过比对，不误报）。
# 单次 node 启动完成全部比对（毫秒级），不在检查路径调 npm/tsc、不全量遍历 node_modules。
_app_common_report() {
  local SRC="$1"; shift
  ( cd "$SRC" && DEP_LABELS="$*" node -e '
    const fs = require("fs"), path = require("path"), crypto = require("crypto");
    const srcDir = process.cwd();
    const base = path.resolve(srcDir, "..", "..");
    const ends = (process.env.DEP_LABELS || "").split(/\s+/).filter(Boolean);
    // 发布文件面：本包无构建步骤，这六件既是 package.json 指向的分发面、也是三端 tsc 的读入面
    const FILES = ["index.js", "index.mjs", "index.d.ts", "action-contract.d.ts", "dtos.d.ts", "canon-enums.types.ts"];
    function fingerprints(dir) {
      const out = {};
      for (const f of FILES) {
        const p = path.join(dir, f);
        out[f] = fs.existsSync(p) ? crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex") : "-";
      }
      return out;
    }
    const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
    function declNames(txt) {
      const s = new Set(); let m;
      const re1 = /^[ \t]*export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
      while ((m = re1.exec(txt))) s.add(m[1]);
      const re2 = /^[ \t]*export\s+type\s*\{([^}]*)\}/gm;
      while ((m = re2.exec(txt))) {
        for (const p of m[1].split(",")) {
          const t = p.trim(); if (!t) continue;
          const parts = t.split(/\s+as\s+/);
          s.add(parts[parts.length - 1].trim());
        }
      }
      const d = txt.match(/export\s+default\s*\{([\s\S]*?)\n\}/);
      if (d) for (const n of (stripComments(d[1]).match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || [])) s.add(n);
      return s;
    }
    function symbols(dir) {
      const set = new Set();
      try {
        for (const k of Object.keys(require(path.join(dir, "index.js")))) set.add(k);
      } catch (e) {
        return { set, broken: String((e && e.message) || e).split("\n")[0] };
      }
      for (const f of FILES) {
        if (f === "index.js") continue;
        const p = path.join(dir, f);
        if (fs.existsSync(p)) for (const n of declNames(stripComments(fs.readFileSync(p, "utf8")))) set.add(n);
      }
      return { set, broken: "" };
    }
    function emit(label, status, detail) {
      process.stdout.write(label + "\t" + status + (detail ? "\t" + detail : "") + "\n");
    }
    if (!fs.existsSync(path.join(srcDir, "index.js"))) {
      for (const l of ends) emit(l, "nosrc", "源包入口不存在: " + path.join(srcDir, "index.js"));
      process.exit(0);
    }
    const srcSym = symbols(srcDir);
    if (srcSym.broken) {
      for (const l of ends) emit(l, "nosrc", "源包 index.js 加载失败: " + srcSym.broken);
      process.exit(0);
    }
    const srcFp = fingerprints(srcDir);
    ends.forEach((l) => {
      const copy = path.join(base, l, "node_modules", "@app", "common");
      if (!fs.existsSync(path.join(copy, "index.js"))) { emit(l, "skip", ""); return; }
      const c = symbols(copy);
      if (c.broken) { emit(l, "broken", c.broken); return; }
      const missing = [...srcSym.set].filter((n) => !c.set.has(n)).sort();
      const extra = [...c.set].filter((n) => !srcSym.set.has(n)).sort();
      const cpFp = fingerprints(copy);
      const drift = FILES.filter((f) => srcFp[f] !== cpFp[f]);
      if (missing.length || extra.length || drift.length) {
        const parts = [];
        if (missing.length || extra.length) parts.push("缺[" + missing.join(",") + "] 多[" + extra.join(",") + "]");
        if (drift.length) parts.push("字节不等[" + drift.join(",") + "]");
        emit(l, "stale", parts.join("；"));
        return;
      }
      emit(l, "ok", "");
    });
  ' 2>/dev/null ) || true
}

# 单端比对结果查询：从 DEP_REPORT 的「标签\t状态\t详情」行里按标签精确取「状态\t详情」
_app_report_line() {
  printf '%s\n' "$DEP_REPORT" | awk -F '\t' -v l="$1" '$1 == l { print $2 "\t" $3; exit }'
}

# --fix-stale 专用：删掉该端副本再按 --install-links=true 重装（实体拷贝，软链打包不认），
# 装完**只比重装那一端**复比一次——npm 对 file: 依赖可能按自身备忘判「up to date」而没真落新件，
# 复比不过就必须记红，禁把「跑过一条命令」写成「修好了」。
# `--no-save` 是**锁形单一口径**的一部分（2026-10-03 批 Q2 乙）：npm 带 --install-links=true 而
# 不带 --no-save 时，会顺手把 package-lock 里 @app/common 从 link 形改写成 copy 形
# （`version` + `resolved: file:…`），而磁盘上的软链／实体拷贝谁最后写锁谁说了算 ⇒ 同一个缺陷
# 会以「锁与磁盘互相翻面」的形态反复回来。探针三档对照（净态最小假仓库，npm 11.11.0）＝
#   A 默认 install → 磁盘软链＋锁 link 形；
#   B --install-links=true --no-save → 磁盘实体拷贝＋锁**保持** link 形（本脚本要的形态）；
#   C --install-links=true 无 --no-save → 磁盘实体拷贝＋锁翻 copy 形（＝G1b 记录的那次翻面）。
# 判据钉在 tests/test_package_lock_shape.py（三端锁 link 形单一源）。
# 入参：$1=端名，$2=④-b 的跨树判定结果（1＝该端副本解析到基准树之外）。
# 跨树那一路**先拒再删**：`rm -rf node_modules/@app/common` 在整棵 node_modules 是软链时删的是
# 外树目录——争用面比本树大得多（外树通常是正在开发的主树），而 --fix-stale 的授权语义只覆盖
# 「一次性备环境入口、无并行会话持有本树副本」，从不覆盖别人的树。
_refresh_stale_copy() {
  local _end="$1"
  local _link_out="${2:-0}"
  local _dir="$REPO_ROOT/$_end"
  if [ "$_link_out" = "1" ]; then
    echo "[ensure-deps] ❌ $_end: 副本解析到基准树之外（见上方 ④-b 提示），--fix-stale 拒绝对该端动手（删除会落到外树）" >&2
    echo "[ensure-deps]    出路：在该端把 node_modules 落成实体目录后再刷新；或到副本真正所属的那棵树里执行刷新。" >&2
    return 1
  fi
  echo "[ensure-deps] 🔧 --fix-stale：刷新 $_end 的 $PKG 副本（先删后装，落回实体拷贝；--no-save 不回写锁）" >&2
  if ! ( cd "$_dir" && rm -rf "node_modules/$PKG" \
           && npm install --install-links=true --no-save --no-audit --no-fund >&2 ); then
    echo "[ensure-deps] ❌ $_end: 刷新失败（npm install 非零退出）" >&2
    return 1
  fi
  local _post
  _post="$(_app_common_report "$DEP_SRC_DIR" "$_end" | cut -f2)"
  if [ "$_post" = "ok" ]; then
    echo "[ensure-deps] ✅ $_end: $PKG 副本已刷新（与源包等形：符号集合＋文件字节指纹两路均等）"
    return 0
  fi
  echo "[ensure-deps] ❌ $_end: 装完复比仍不一致（状态 ${_post:-无输出}），本端仍记红" >&2
  return 1
}

_rc=0
_saw_link_out=0

# ③ 的比对基准：默认仓库根；ENSURE_DEPS_SHARED_BASE 仅供 fixture 验证挪动比对目录布局
# （要求该目录下仿 <base>/packages/common 与 <base>/<端>/node_modules/@app/common）。
DEP_BASE_DIR="${ENSURE_DEPS_SHARED_BASE:-$REPO_ROOT}"
DEP_SRC_DIR="$DEP_BASE_DIR/packages/common"
DEP_BASE_PHYS="$(_phys "$DEP_BASE_DIR")"

# ④-a 源包跨树探测：`packages/common` 若是软链且落到基准之外，③ 的比对对象就不是本树的契约。
# node 侧的 process.cwd() 与 ③ 内部反推的基准根都随软链解到外树去，因此**这一路必须在 shell 侧查**，
# 不能指望 ③ 自己发现——它只会拿外树源包比外树副本，两边同旧，输出照旧是「新鲜」。记红 fail-closed。
if [ -n "$DEP_BASE_PHYS" ] && [ -d "$DEP_SRC_DIR" ]; then
  _src_phys="$(_phys "$DEP_SRC_DIR")"
  if [ -n "$_src_phys" ] && ! _within "$DEP_BASE_PHYS" "$_src_phys"; then
    echo "[ensure-deps] ❌ 共享包源包解析到基准树之外：${DEP_SRC_DIR} → ${_src_phys}" >&2
    echo "[ensure-deps]    后果：本轮 ③ 比的是外树的字节，本树契约改动没进比对，其「新鲜」读数不作数（真假绿）。" >&2
    echo "[ensure-deps] 修复：把本树的 packages/common 落为实体目录（勿软链指向他树）；" >&2
    echo "[ensure-deps]    若刻意把基准挪到外树（ENSURE_DEPS_SHARED_BASE），请把该变量指向源包真正所属的那棵树。" >&2
    _rc=1
  fi
fi

DEP_REPORT=""
if command -v node >/dev/null 2>&1; then
  if [ -d "$DEP_SRC_DIR" ]; then
    DEP_REPORT="$(_app_common_report "$DEP_SRC_DIR" "${ENDS[@]}")"
    if [ -z "$DEP_REPORT" ]; then
      echo "[ensure-deps] ⚠️ 陈旧比对无输出（node 执行异常），本轮跳过" >&2
    fi
  else
    echo "[ensure-deps] ⚠️ 共享包源包目录不存在（${DEP_SRC_DIR}），跳过陈旧校验" >&2
  fi
else
  echo "[ensure-deps] ⚠️ node 不可用，跳过共享包副本陈旧校验" >&2
fi

for END in "${ENDS[@]}"; do
  END_DIR="$REPO_ROOT/$END"
  LINK="$END_DIR/node_modules/$PKG"
  _end_bad=0
  _end_stale=0

  # ① 共享包链接
  if [ -e "$LINK" ]; then
    echo "[ensure-deps] ✅ $END: $PKG 链接存在"
  elif _declares_pkg "$END_DIR"; then
    echo "[ensure-deps] ⚠️ $END: $PKG 链接缺失" >&2
    _end_bad=1
  fi

  # ② L0-①：声明 vs 磁盘一致性
  if [ -f "$END_DIR/package.json" ] && [ -d "$END_DIR/node_modules" ]; then
    MISS=$(_missing_declared "$END_DIR")
    if [ -n "${MISS// /}" ]; then
      echo "[ensure-deps] ⚠️ $END: package.json 已声明但 node_modules 缺失 → ${MISS}" >&2
      _end_bad=1
    else
      echo "[ensure-deps] ✅ $END: 声明依赖与磁盘一致"
    fi
  fi

  # ③ 共享包副本内容级陈旧比对（路 A 导出符号集合 ＋ 路 B 六个发布文件字节指纹，任一不等即 stale）
  if [ -n "$DEP_REPORT" ]; then
    _line="$(_app_report_line "$END")"
    _st="$(printf '%s' "$_line" | cut -f1)"
    _dt="$(printf '%s' "$_line" | cut -f2)"
    case "$_st" in
      ok)
        echo "[ensure-deps] ✅ $END: $PKG 副本与源包等形（新鲜：导出符号集合＋发布文件字节指纹两路均等）"
        ;;
      stale|broken)
        echo "[ensure-deps] ⚠️ $END: $PKG 副本与源包不一致（${_st}）→ ${_dt}" >&2
        _end_bad=1
        _end_stale=1
        ;;
      nosrc)
        echo "[ensure-deps] ⚠️ $END: 跳过陈旧校验（${_dt}）" >&2
        ;;
      *)
        ;;  # skip：副本目录不存在，由 ① 链接检查负责
    esac
  fi

  # ④-b 副本跨树探测：`node_modules/@app/common` 解析后落在基准树之外（整棵 node_modules 软链到
  # 主树，或该目录本身是软链）时，③ 的「新鲜」读数是拿本树源包比**外树副本**——两侧不同源，
  # 绿灯不代表本树依赖齐备。该形态本身是 worktree 的在册姿势（AGENTS.md 环境事实块），故**只警示
  # 不记红**：记红会连坐按纪律建取证树的人的门禁。但两点必须落实：① 点名外部落点，让人看得见
  # 比的是谁；② 该端的 --fix-stale 禁掉——`rm -rf` 顺软链删的是外树目录，正是 2026-09-30 那起
  # 「红在被踢方、红因在提交方」的连坐形态。
  _end_link_out=0
  if [ -e "$LINK" ] && [ -n "$DEP_BASE_PHYS" ]; then
    _link_phys="$(_phys "$LINK")"
    if [ -n "$_link_phys" ] && ! _within "$DEP_BASE_PHYS" "$_link_phys"; then
      _end_link_out=1
      _saw_link_out=1
      echo "[ensure-deps] ⚠️ $END: $PKG 副本解析到基准树之外 → ${_link_phys}（只提示不记红：软链整棵 node_modules 是 worktree 在册形态）" >&2
      echo "[ensure-deps]    后果：③ 的字节比对读的是上述外树文件，本树副本新鲜度未获证明；该端禁用 --fix-stale（删除会落到外树）。" >&2
    elif [ -L "$LINK" ]; then
      # 软链指向本树源包（npm 默认装成的形态）：③ 逐字节必然等形＝恒绿判据，无从执法，
      # 而小程序打包不认软链。同样只提示不记红（内容确实同源，不是真假绿，只是比对失去意义）。
      echo "[ensure-deps] ⚠️ $END: $PKG 是指向本树源包的软链（非实体拷贝）→ ③ 的字节比对恒等形、不具判别力，且小程序打包不认软链" >&2
      echo "[ensure-deps] 修复：照抄下行在该端落成实体拷贝：cd \"$END_DIR\" && npm install --install-links=true --no-save --no-audit --no-fund" >&2
    fi
  fi

  # 陈旧（stale/broken）默认两模式统一只报不修：rm 副本的争用面——删除窗口会连坐同机
  # 其它会话正持有该目录的 node 进程（Cannot find module '@app/common'，红在被踢方、
  # 红因在提交方）。修复命令整行可照抄（先删后装保证落回实体拷贝而非软链，
  # 软链形态小程序打包不认；`--no-save` 保证只动磁盘不把锁从 link 形翻成 copy 形，
  # 见 _refresh_stale_copy 上方三档探针对照），执行动作交人。
  # 唯一例外＝显式 --fix-stale（见下）：由一次性备环境入口担争用责任，门禁不传该位。
  if [ "$_end_stale" = "1" ] && [ "$FIX_STALE" != "1" ]; then
    if [ "$DEP_BASE_DIR" != "$REPO_ROOT" ]; then
      echo "[ensure-deps]    （本轮比对基准非仓库根：${DEP_BASE_DIR}，差异清单与下行路径请对照真实仓库核实）" >&2
    fi
    if [ "$_end_link_out" = "1" ]; then
      # 跨树形态下**不给**「在本端 rm -rf」的照抄命令——那条命令删的是外树的目录，照抄即事故。
      echo "[ensure-deps] 修复：本端副本在基准树之外（落点见上方 ④-b），请到**副本真正所属的那棵树**里对该端刷新；" >&2
      echo "[ensure-deps]    或先把本端 node_modules 换成本树实体目录，再照本脚本通用形态执行（删本树副本＋--install-links=true --no-save 重装）。" >&2
      echo "[ensure-deps]    该端已禁用 --fix-stale（脚本对跨树副本拒绝对手，见 _refresh_stale_copy 的闸门）。" >&2
    else
      echo "[ensure-deps] 修复：照抄下行整行执行（macOS / Git Bash；本脚本不会自动执行）：" >&2
      echo "[ensure-deps]   cd \"$END_DIR\" && rm -rf \"node_modules/$PKG\" && npm install --install-links=true --no-save --no-audit --no-fund" >&2
      echo "[ensure-deps]   或在一次性备环境入口跑 bash scripts/ensure-deps.sh --fix-stale 交脚本对该端动手（门禁内禁用该位）" >&2
    fi
  fi

  if [ "$_end_bad" = "0" ]; then continue; fi

  if [ "$MODE" = "check" ]; then
    _rc=1
    continue
  fi

  if [ ! -d "$END_DIR" ]; then
    echo "[ensure-deps] ❌ $END: 端目录不存在（${END_DIR}），跳过" >&2
    _rc=1
    continue
  fi

  if [ "$_end_stale" = "1" ]; then
    # --fix-stale：由调用方（bootstrap-dev.sh 的一次性备环境语义）授权动手刷新，
    # 刷成功才放行该端；默认口径仍记红不放行（下游 node 闸门本就会假红）。
    if [ "$FIX_STALE" = "1" ] && _refresh_stale_copy "$END" "$_end_link_out"; then
      continue
    fi
    _rc=1
    continue
  fi

  echo "[ensure-deps] 在 $END 执行 npm install（修复缺失依赖）…" >&2
  if ( cd "$END_DIR" && npm install --no-audit --no-fund --prefer-offline >&2 ); then
    STILL_MISS=$(_missing_declared "$END_DIR")
    if [ -z "${STILL_MISS// /}" ] && { [ -e "$LINK" ] || ! _declares_pkg "$END_DIR"; }; then
      echo "[ensure-deps] ✅ $END: 依赖已补齐"
    else
      echo "[ensure-deps] ❌ $END: 安装后仍缺失 → ${STILL_MISS:-"$PKG 链接"}" >&2
      _rc=1
    fi
  else
    echo "[ensure-deps] ❌ $END: npm install 失败（详见上方输出）" >&2
    _rc=1
  fi
done

if [ "$MODE" = "check" ] && [ "$_rc" = "0" ]; then
  if [ -n "$DEP_REPORT" ]; then
    echo "[ensure-deps] ✅ 全部端依赖齐备（共享包链接 + 声明/磁盘一致 + 共享包副本与源包等形）"
  else
    # node 不可用时 ③ 未执行，成果描述不含陈旧校验项
    echo "[ensure-deps] ✅ 全部端依赖齐备（共享包链接 + 声明/磁盘一致）"
  fi
  # 汇总行只说「齐备」，但 ④-b 警示过的端其新鲜度是外树字节背书的——绿灯旁边必须留一句限制，
  # 否则巡检输出让人以为本树副本被证过（记红会连坐取证树，故这里只补限制说明、不改退出码）。
  if [ "$_saw_link_out" = "1" ]; then
    echo "[ensure-deps]    注：有端副本解析到基准树之外（见上方 ④-b 点名），本轮未证明**本树**那份副本的新鲜度。" >&2
  fi
fi
exit $_rc
