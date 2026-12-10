#!/usr/bin/env bash
# =============================================================================
# deploy-ecs.sh — 阿里云 ECS 蓝绿发布脚本（单机一体化部署）
#
# 设计原则：
#   - 构建与运行分离：在 releases/<timestamp>/ 里装依赖、build，成功后才切换软链接
#   - DB 备份：MySQL 用 mysqldump | gzip → archive/db-pre-*.sql.gz（明文旧件 *.sql 仍认，见 db_restore）；
#              DB_CONNECTION=sqlite 时 fallback 到文件 cp（兼容旧部署）
#   - 备份回收：archive/*.tar.gz 留 KEEP_ARCHIVE 个；db-pre-<ts>.sql(.gz) 留 KEEP_DB_BACKUPS 份（默认 1）
#              keep 名额之外另设留底宽限窗 KEEP_DB_GRACE_MINUTES（默认 120 分钟）＋上限 KEEP_DB_GRACE_MAX（默认 2 份）
#              ＝窗内生成的件本轮禁裁，防同机其它长作业的回滚依据被数分钟后的下一次发布裁走（判据见 prune_db_backups）
#     ——2026-10-04 前 dump 只产不收，实测堆到 135 份、磁盘一度只剩 3.1 GB，故补裁剪（见 prune_db_backups）
#   - 备份前置容量闸：产 dump 前现查 archive 所在盘可用量，低于 DB_BACKUP_MIN_FREE_MB（默认 300 MB）
#     即**拒做快照并在 migration 之前中止**——「warn 后照跑 DDL」等于改坏库却没有可 restore 的一份（见 require_disk_headroom）
#   - 原子切换：软链接 current → releases/xxx，秒级无 downtime
#   - 可回滚：软链接指回旧版 + 恢复 DB dump；回滚前强制先快照当前活库 → archive/db-live-*.sql.gz
#              （restore 含 DROP DATABASE，没这份副本就没有任何退路）
#   - 入口互斥：deploy / rollback 全程持 $APP_ROOT/.deploy-lock，拒两双手同时改（见 main）
#
# 目录结构（由 `init` 子命令创建）：
#   ├── current → releases/20260828-221530/    ← nginx/PM2 只认这个
#   ├── releases/
#   │   ├── 20260828-221530/server/  admin-web/
#   │   │   └── server/shared → ../../shared/   ← 整体软链（data/数据库、uploads/附件、backups/）
#   │   └── 20260827-100000/...
#   ├── shared/
#   │   ├── data/                              ← SQLite 活数据库（旧部署兼容）
#   │   ├── uploads/                          ← 附件存储（E-18）
#   │   ├── backups/                          ← 备份产物
#   │   └── .env                              ← 生产环境变量（MySQL 连接或旧 DB_FILE）
#   └── archive/
#       ├── 20260827-100000.tar.gz
#       ├── db-pre-*.sql(.gz)                 ← 每次 deploy 前的库快照（回滚候选，按 KEEP_DB_BACKUPS 裁剪保留最近 N 份）
#       └── db-live-*.sql.gz                  ← 每次 rollback 前的活库快照（非回滚候选，见 C 修法）
#
# 用法：
#   bash scripts/deploy-ecs.sh init                          # 首次在 ECS 上初始化目录
#   bash scripts/deploy-ecs.sh deploy                        # 标准部署（构建→备份→切换→归档）
#   bash scripts/deploy-ecs.sh deploy --skip-migration       # 跳过 migration（仅纯前端改动）
#   bash scripts/deploy-ecs.sh deploy --only <server|web>    # 只部署某一端
#   bash scripts/deploy-ecs.sh rollback                      # 回滚到上一版（含 DB restore）
#   bash scripts/deploy-ecs.sh rollback --to 20260827-100000 # 回滚到指定版本
#   bash scripts/deploy-ecs.sh list                          # 列出 releases + archive
#   bash scripts/deploy-ecs.sh doctor                        # 环境检查
#   bash scripts/deploy-ecs.sh --help
# =============================================================================
set -euo pipefail

# ---------- 配置 ----------
APP_ROOT="${APP_ROOT:-/www/wwwroot/app}"
REPO_URL="${REPO_URL:-git@gitee.com:app/app.git}"
BRANCH="${BRANCH:-main}"
PM2_NAME="${PM2_NAME:-adonis-api}"
# app 的 V8 老空间上限（MB）。取值依据＝现查该进程匿名页常态 253 MB、历史峰值 ≈340 MB（VmHWM 365,904 kB），512 留 1.5× 余量。
#   不设限时 node 按物理内存一半自适应（该机 1,871 MB ⇒ 老空间 936 MB，读回 heap_size_limit 1,032 MB），
#   比同刻 MemAvailable（875—886 MB）还大 ⇒ 内存吃紧时内核必然先挑它（mysqld 有 OOMScoreAdjust=-900 护着）。
#   超上限的表现＝V8 抛 OOM 并带栈进日志，而不是被 SIGKILL 静默带走。
SERVER_MAX_OLD_SPACE_MB="${SERVER_MAX_OLD_SPACE_MB:-512}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3333/health}"
KEEP_RELEASES="${KEEP_RELEASES:-3}"          # 保留最近 N 个 releases，更老的归档（2026-10-05 由 5 下调：现查 5 枚占 2.0 G、单枚现役约 414 MB，老板裁「下调保留数＝削回滚能力」；候选面收窄后回滚到更早 release 需先手工另存 DB 快照）
KEEP_ARCHIVE="${KEEP_ARCHIVE:-3}"          # 归档 *.tar.gz 最多保留 N 个（2026-10-05 由 10 下调：现查单枚约 79 MB、10 枚占 781 MB，而该机盘 97% 用——这层占用要让给回滚包）
KEEP_DB_BACKUPS="${KEEP_DB_BACKUPS:-1}"     # archive/db-pre-<ts>.sql(.gz) 保留最近 N 份（2026-10-04 补：曾永不回收堆到 135 份挤爆盘；判据见 prune_db_backups）
KEEP_DB_GRACE_MINUTES="${KEEP_DB_GRACE_MINUTES:-120}"  # keep 名额之外的留底宽限窗（分钟）；文件名时间戳落在窗内的 db-pre 本轮禁裁＝同机其它长作业的回滚依据（2026-10-13 老板裁「宽限窗内禁裁」；0＝关闭）
KEEP_DB_GRACE_MAX="${KEEP_DB_GRACE_MAX:-2}"            # 宽限窗内最多额外留 N 份（磁盘账的上限；窗内第 N+1 枚照裁并打 db_pre_grace_cap_exceeded 哨兵，禁静默删）
DB_BACKUP_MIN_FREE_MB="${DB_BACKUP_MIN_FREE_MB:-300}"  # 产 dump 前 archive 盘的最小可用量（MB）；不足即拒做快照并在迁移前中止（gzip 后单份实测约 165 MB，取近两倍留库增长余量）；判据见 require_disk_headroom
NM_CACHE="${NM_CACHE:-1}"                    # 1=启用依赖缓存（默认）；0=每次强制 npm ci
NM_CACHE_DIR="${NM_CACHE_DIR:-$APP_ROOT/shared/nm-cache}"
NM_CACHE_KEEP="${NM_CACHE_KEEP:-2}"          # 每个工程保留最近 N 份缓存（按 mtime 淘汰；2026-10-05 由 3 下调：现查 admin 一枚 480 MB／server 一枚 352 MB，三副本共占 2.5 G）

# 自身路径与启动时的内容 hash（自更新守卫用，见 cmd_deploy 拉代码后的 re-exec）
SELF_PATH="$(cd "$(dirname "$0")" 2>/dev/null && pwd)/$(basename "$0")"
SELF_HASH_BEFORE="$(sha256sum "$SELF_PATH" 2>/dev/null | cut -c1-16)"

# 颜色输出
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log_info()    { echo -e "${GREEN}[INFO]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC} $*" >&2; }
log_step()    { echo -e "\n${GREEN}==== $* ====${NC}"; }

die() { log_error "$*"; exit 1; }

# health_probe_once — 探一次 /health，返回 0=健康。deploy 与 rollback 两条链共用同一判据。
# 为什么必须共用：/health 挂了 token 中间件（server/app/middleware/health_token_middleware.ts，
# HEALTH_CHECK_TOKEN 一旦配置，缺头即 401），两条链各写一遍 curl 时极易一边带头一边漏——
# 而回滚侧的健康环在 OD-02 修法 B 之后是「30 次全失败即 exit 1」，缺头＝把一次已经成功的
# 不可逆 restore 报成失败（2026-10-01 复核 §10.3 时实测到该分叉：deploy 带头、rollback 不带头）。
health_probe_once() {
  if [ -n "${HEALTH_CHECK_TOKEN:-}" ]; then
    curl -sf -H "X-Health-Token: ${HEALTH_CHECK_TOKEN}" "$HEALTH_URL" >/dev/null 2>&1
  else
    curl -sf "$HEALTH_URL" >/dev/null 2>&1
  fi
}

# ---------- DB 备份前置容量闸（2026-10-05 补；判据由 tests/test_deploy_ecs_db_backup_prune.py 钉住）----------
# 动机：dump 改 gzip 后单份约 165 MB，但盘 97% 用时连这 165 MB 也写得半截；而旧写法把备份失败一律
#   降成「warn＋DB_BAK 置空」，第 5 步 migration 照跑＝DDL 没有任何回滚包（2026-10-05 现查 avail 仅 1.4 G）。
# 契约（三档返回码，禁混档——调用方按档位决定拦还是放行）：
#   0＝现查余量够，照常快照；
#   1＝闸门自身取不到读数（目录不存在／df 不可用）⇒ **放行并 warn**：备份是机会性动作，禁因工具
#       问题把发布主流程拦死（与 prune_db_backups「清理失败不阻断」同一口径）；
#   2＝现查余量低于阈值 ⇒ 拒做快照，调用方必须 fail-closed（第 4 步据此在迁移之前 die）。
# 只读：df 不写盘、不改任何文件。阈值变量 DB_BACKUP_MIN_FREE_MB（默认 300＝gzip 后单份实测约
#   165 MB 的近两倍，给库增长留余量）。
require_disk_headroom() {
  local target_dir="$1" need_mb="$2"
  if [[ ! "$need_mb" =~ ^[0-9]+$ ]]; then
    log_warn "DB_BACKUP_MIN_FREE_MB 非非负整数（当前值：${need_mb:-空}），按 300 执行"
    need_mb=300
  fi
  local avail_kb=""
  avail_kb="$(df -P -k "$target_dir" 2>/dev/null | awk 'NR==2 {print $4}')" || avail_kb=""
  if [ -z "$avail_kb" ]; then
    log_warn "容量闸取不到 $target_dir 的可用量读数（disk_headroom_unknown），本次不拦"
    return 1
  fi
  local need_kb=$(( need_mb * 1024 ))
  log_info "容量闸现查：$target_dir avail_kb=$avail_kb 阈值_mb=${need_mb}"
  if [ "$avail_kb" -lt "$need_kb" ]; then
    log_error "现查可用量 $avail_kb KB 低于阈值 $need_kb KB（disk_headroom_insufficient）⇒ 拒做新快照"
    return 2
  fi
  return 0
}

# ---------- DB 备份/恢复 ----------
# 从 shared/.env 读取 MySQL 连接参数，做 mysqldump / mysql < dump
# 如果 DB_CONNECTION=sqlite（旧部署兼容），fallback 到文件 cp
db_backup() {
  local out_file="$1"
  local hr_rc=0
  require_disk_headroom "$(dirname "$out_file")" "$DB_BACKUP_MIN_FREE_MB" || hr_rc=$?
  if [ "$hr_rc" -eq 2 ]; then
    return 2
  fi
  set -a && source "$SHARED_DIR/.env" && set +a

  if [ "${DB_CONNECTION:-}" = "sqlite" ]; then
    # SQLite fallback：直接 cp 文件
    local db_file="${DB_FILE:-$SHARED_DIR/data/database.sqlite}"
    if [[ "$db_file" != /* ]]; then db_file="$SHARED_DIR/data/$(basename "$db_file")"; fi
    if [ -f "$db_file" ]; then
      cp "$db_file" "$out_file" && return 0
    else
      return 1
    fi
  fi

  # MySQL：mysqldump
  local host="${DB_HOST:-127.0.0.1}"
  local port="${DB_PORT:-3306}"
  local user="${DB_USER:-root}"
  local pass="${DB_PASSWORD:-}"
  local db="${DB_DATABASE:-app}"

  log_info "mysqldump $host:$port/$db | gzip → $(basename "$out_file")"
  # 压缩落盘（老板 2026-10-05 裁「甲·dump 改 gzip 落盘」）。动机读数（现查于 ECS 2026-10-05）＝
  #   明文单份 1,480,399,378 B（1.38 GiB）、40G 系统盘 used 97%、avail 1.4G ⇒ 盘满时 mysqldump
  #   写半截即失败，第 4 步「迁移前退路」直接落空（DB_BAK 置空、迁移裸跑无回滚包）。
  #   压缩比取样实算（同一份明文，head 200MB 与中段 800MB 起各取 200MB，管道内 gzip、零落盘）＝
  #     gzip -1 → 0.109／0.116（整库落盘约 165 MB）；gzip -9 → 0.077。
  #   取 -1：-9 只再多省约 50 MB（165 MB→114 MB），代价是 dump 期间与 mysqld、三个 Node 进程抢
  #   CPU——该机内存仅 1.87 G，不该为这 0.1 个百分点的盘位去压读路径；165 MB 本身已把单份占用
  #   从 3.7% 盘降到 0.4%。
  #
  #   的形态失去对象，单趟 mysqldump 即回滚包）。
  {
    MYSQL_PWD="$pass" mysqldump -h"$host" -P"$port" -u"$user" \
      --no-tablespaces --single-transaction --routines --triggers \
      "$db" 2>/dev/null || exit 1
  } | gzip -1 > "$out_file"
  # 管道两端的退出码都要查：mysqldump 失败时 gzip 仍会正常收尾（末位 $? 只反映 gzip）
  local dump_rc="${PIPESTATUS[0]}" gz_rc="${PIPESTATUS[1]}"
  if [ "$dump_rc" -ne 0 ] || [ "$gz_rc" -ne 0 ] || [ ! -s "$out_file" ]; then
    # 半截件不留：它会通过裁剪与选取函数的文件名格式闸被当成回滚候选（restore 一份打不开的 gz ＝
    #   在 DROP DATABASE 之后才暴雷）。与回滚侧活库快照同一处置口径。
    rm -f -- "$out_file"
    log_error "DB 备份失败（mysqldump rc=${dump_rc}／gzip rc=${gz_rc}），半截文件已删除"
    return 1
  fi
  return 0
}

db_restore() {
  local sql_file="$1"
  set -a && source "$SHARED_DIR/.env" && set +a

  if [ "${DB_CONNECTION:-}" = "sqlite" ]; then
    local db_file="${DB_FILE:-$SHARED_DIR/data/database.sqlite}"
    if [[ "$db_file" != /* ]]; then db_file="$SHARED_DIR/data/$(basename "$db_file")"; fi
    cp "$sql_file" "$db_file" && return 0
  fi

  local host="${DB_HOST:-127.0.0.1}"
  local port="${DB_PORT:-3306}"
  local user="${DB_USER:-root}"
  local pass="${DB_PASSWORD:-}"
  local db="${DB_DATABASE:-app}"

  # 清库 → 重建 → 导入
  MYSQL_PWD="$pass" mysql -h"$host" -P"$port" -u"$user" -e "DROP DATABASE IF EXISTS \`$db\`; CREATE DATABASE \`$db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" 2>/dev/null
  # 按落盘形态解包：`.gz` 走 gzip 解流，其余（明文 dump／db-live 件）原样进 stdin。
  # 两条并存是必需的：裁剪只保最近 N 份，archive 里可能同时有改法前的明文件与改法后的 gz 件。
  if [ "${sql_file##*.}" = "gz" ]; then
    gzip -dc "$sql_file" | MYSQL_PWD="$pass" mysql -h"$host" -P"$port" -u"$user" "$db" 2>/dev/null
  else
    MYSQL_PWD="$pass" mysql -h"$host" -P"$port" -u"$user" "$db" < "$sql_file" 2>/dev/null
  fi
}

# ---------- 迁移失败分诊：本趟到底有没有动过库结构（2026-10-07 批 H·老板裁「甲·①＋③叠加」）----------
# 动机（现网实证一次）＝2026-10-05 切流趟迁移 225 在 fail-closed 抛错、**零 DDL**，旧写法仍无条件
#   走 db_restore()＝`DROP DATABASE` 整库回滚：波及与本次改动完全无关的业务表，并把
#   「dump 快照 → restore 完成」窗口内的写入一并吞掉（可证面＝当趟灌库台账自增 id 4391~4394 缺行）。
#   裁定＝失败后先比对「本趟是否已产生 DDL」：未产生 → 完全不 restore；已产生 → 也**不自动 restore**，
#   停在 pre-deploy 快照（第 4 步那份 db-pre-*.sql.gz）并 die 等人工。两条分支都不再有自动整库回滚。
# 本函数＝只读探针：把现库结构（表/列/列型/可空/字符序 ＋ 表/索引/列/序号/唯一性）排序后压成一枚
#   sha256。迁移前后各取一次，两值相等即「本趟一步 DDL 都没落」。
#   只 SELECT information_schema，零写、零 DDL、零配置改动。
# 诚实边界（三条，别把它读成"库内容指纹"）：
#   ① 只覆盖**结构**（列与索引），不覆盖数据 ⇒ 「零 DDL」不等于「库没被写过」，迁移正文里的
#      数据回填/播种在本判据下不可见。这是刻意的：本批要判的是"该不该有回滚包"，而回滚包的
#      危害面正是 DDL 之外那些无关表的整表覆盖。
#   ② 取不到读数（连不上库／无权限／输出空）时**不判"零 DDL"**：返回 rc=2，调用方按「无法判定」
#      走更重的那一档文案。fail-open 成"零 DDL"会让人误信"库原样未动"而去查错方向。
#   ③ SQLite 腿没有 information_schema，返回固定串恒等 ⇒ 判"零 DDL"，与该腿的实际风险面一致
#      （新库／本地场景，restore 同样不该自动发生）。
db_schema_fingerprint() {
  set -a && source "$SHARED_DIR/.env" && set +a

  if [ "${DB_CONNECTION:-}" = "sqlite" ]; then
    printf 'sqlite-no-information-schema\n'
    return 0
  fi

  local host="${DB_HOST:-127.0.0.1}"
  local port="${DB_PORT:-3306}"
  local user="${DB_USER:-root}"
  local pass="${DB_PASSWORD:-}"
  local db="${DB_DATABASE:-app}"

  local raw=""
  # 一次取完两维（列＋索引），ORDER BY 全列 ⇒ 行序稳定 ⇒ 指纹只随结构变、不随 MySQL 返回顺序变。
  raw="$(MYSQL_PWD="$pass" mysql -h"$host" -P"$port" -u"$user" -N -B -e "
    SELECT 'C', TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE, IFNULL(COLLATION_NAME,'')
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='${db}'
    UNION ALL
    SELECT 'I', TABLE_NAME, INDEX_NAME, COLUMN_NAME, CAST(SEQ_IN_INDEX AS CHAR), IFNULL(NON_UNIQUE,'')
      FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='${db}'
    ORDER BY 1,2,3,4,5,6" 2>/dev/null)"
  if [ -z "$raw" ]; then
    log_warn "结构指纹取不到读数（连不上库／${db} 不存在／无权限）＝无法判定本趟是否已产生 DDL"
    return 2
  fi
  printf '%s\n' "$raw" | sha256sum | cut -d' ' -f1
}

# ---------- DB dump 保留裁剪（2026-10-04 补；判据由 tests/test_deploy_ecs_db_backup_prune.py 钉住）----------
# 动机：deploy 第 4 步每次产 archive/db-pre-<ts>.sql(.gz)，旧「归档清理」只 glob *.tar.gz 做 KEEP_ARCHIVE
#   裁剪——dump 只产不收，实测 2026-10-04 已堆 135 份、近两天单份达 1.36 GB，磁盘空闲一度只剩 3.1 GB。
# 契约：
#   - 严格只匹配 db-pre-<YYYYMMDD-HHMMSS>.sql 或其 .gz 形态（格式闸与选取函数
#     select_db_backup_not_after 同构）；db-live-*.sql(.gz)（回滚前活库快照，非回滚候选亦非
#     回收对象）、SQLite 时代遗留 db-pre-*.db.bak 与其它任何文件一律分毫不动，
#     畸形命名的 db-pre-* 件也不占 keep 名额；
#   - 按文件名字面时间戳保留最近 N 份（定宽 ⇒ 字典序降序＝新在前），更老的删除；不靠 mtime
#     （复制/搬运可改写 mtime），与选取函数「只信文件名」同一哲学；
#   - 逐枚打印删了什麼；单枚 rm 失败仅 warn，函数恒返回 0——清盘是机会性回收，禁阻断发布主流程
#     （调用点另以 `|| log_warn` 兜住整段异常）。
#   - 跨会话留底宽限（2026-10-13 老板裁「宽限窗内禁裁」）：keep 名额之外，文件名时间戳落在
#     KEEP_DB_GRACE_MINUTES（默认 120 分钟）窗内的件**本轮不裁**，最多额外留
#     KEEP_DB_GRACE_MAX 份（默认 2）。动机＝2026-10-05 实测那枚 1.48 G 的
#     db-pre-20261005-013236.sql 在对端 01:36 那次发布的 KEEP_DB_BACKUPS=1 下 4 分钟后消失，
#     长作业的回滚依据被静默裁掉且无任何提示回到我这侧。
#     宽限只信文件名字面 ts（与上面「不靠 mtime」同哲学）；本地时钟减 N 分钟判不出来时
#     （date 两形态都不认）落「不设宽限」＝退回旧行为，禁因工具缺失阻断清盘。
#     窗内但额外名额已满 ⇒ 照裁并打显眼哨兵 db_pre_grace_cap_exceeded，禁静默。
# 与回滚的交互边界（属预期，勿当回归「修」）：保留数收窄后，回滚到更早 release 时可能只剩
#   「晚于目标的 dump」或无 dump——前者落选取函数 rc=2 fail-closed die（需人工核对），后者落
#   rc=1「纯代码回退，无数据风险」；两档语义不因本函数改变，函数本体也一字不动。
prune_db_backups() {
  local archive_dir="$1" keep="$2"
  local grace="${3:-${KEEP_DB_GRACE_MINUTES:-120}}"
  local grace_max="${4:-${KEEP_DB_GRACE_MAX:-2}}"
  if [[ ! "$keep" =~ ^[0-9]+$ ]]; then
    log_warn "KEEP_DB_BACKUPS 非非负整数（当前值：${keep:-空}），按 1 执行"
    keep=1
  fi
  if [[ ! "$grace" =~ ^[0-9]+$ ]]; then
    log_warn "KEEP_DB_GRACE_MINUTES 非非负整数（当前值：${grace:-空}），按 120 执行"
    grace=120
  fi
  if [[ ! "$grace_max" =~ ^[0-9]+$ ]]; then
    log_warn "KEEP_DB_GRACE_MAX 非非负整数（当前值：${grace_max:-空}），按 2 执行"
    grace_max=2
  fi
  local cutoff=""
  if [ "$grace" -gt 0 ]; then
    cutoff="$(date -v-"${grace}"M +%Y%m%d-%H%M%S 2>/dev/null || true)"
    [[ "$cutoff" =~ ^[0-9]{8}-[0-9]{6}$ ]] || cutoff="$(date -d "-${grace} minutes" +%Y%m%d-%H%M%S 2>/dev/null || true)"
    if [[ ! "$cutoff" =~ ^[0-9]{8}-[0-9]{6}$ ]]; then
      cutoff=""
      log_warn "本地时钟判不出宽限截止（date 两形态均不认），本轮不设宽限"
    fi
  fi
  local f base ts kept=0 grace_kept=0
  while IFS= read -r f; do
    base="${f##*/}"
    [[ "$base" =~ ^db-pre-([0-9]{8}-[0-9]{6})\.sql(\.gz)?$ ]] || continue
    ts="${BASH_REMATCH[1]:-}"
    if [ "$kept" -lt "$keep" ]; then
      kept=$((kept + 1))
      continue
    fi
    if [ -n "$cutoff" ] && [[ "$ts" > "$cutoff" ]]; then
      if [ "$grace_kept" -lt "$grace_max" ]; then
        grace_kept=$((grace_kept + 1))
        log_info "  宽限窗内留底（${grace} 分钟内生成，禁裁＝跨会话回滚依据）: $base"
        continue
      fi
      log_warn "  db_pre_grace_cap_exceeded：$base 在宽限窗内但额外留底已满 ${grace_max} 份，本轮回收"
    fi
    if rm -f -- "$f"; then
      log_info "  裁剪旧 DB dump: $base"
    else
      log_warn "  DB dump 裁剪失败（不阻断发布）: $base"
    fi
  done < <(ls -1 "$archive_dir"/db-pre-*.sql "$archive_dir"/db-pre-*.sql.gz 2>/dev/null | sort -r)
  return 0
}

# ---------- 路径派生 ----------
RELEASES_DIR="$APP_ROOT/releases"
SHARED_DIR="$APP_ROOT/shared"
ARCHIVE_DIR="$APP_ROOT/archive"
CURRENT_LINK="$APP_ROOT/current"
GIT_DIR="$APP_ROOT/.git-deploy"              # 本地 clone 的仓库（纯 fetch，检出时才写入 releases）
NGINX_CONF_DIR="${NGINX_CONF_DIR:-/etc/nginx/conf.d}"   # 现网 conf 目录（nginx-audit 对账面，可覆盖以便测试）
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
NEW_RELEASE_DIR="$RELEASES_DIR/$TIMESTAMP"

# ---------- 发布/回滚入口互斥 ----------
# 本机 deploy.sh 那把锁在老板电脑上（.deploy-state），管不到 ECS 上同时伸出的第二双手：
# 两个会话各跑一次本脚本时，后跑的 migration／含 DROP DATABASE 的 restore 会踩掉先跑者的
# 成果，表现为「两次都报成功，库里只剩后一次的数据」。锁原语与 deploy.sh 同源
# （scripts/lib/deploy-lock.sh：mkdir 原子占锁 + 超 TTL 抢占，不按 PID 判活定生死），
# 锁目录另起一处，两把锁各管各的机器、互不看见。
DEPLOY_LOCK_LIB="$(dirname "$SELF_PATH")/lib/deploy-lock.sh"
ECS_DEPLOY_LOCK_DIR="${ECS_DEPLOY_LOCK_DIR:-$APP_ROOT/.deploy-lock}"
# 缺库即拒发：静默降级成「无锁发布」正好把本要防的互踩放回原地，故不给 fallback 路径。
[ -r "$DEPLOY_LOCK_LIB" ] || die "缺少发布互斥锁库 $DEPLOY_LOCK_LIB —— 本脚本拒绝在无锁状态下发布/回滚"
# shellcheck source=scripts/lib/deploy-lock.sh
source "$DEPLOY_LOCK_LIB"

# ---------- 帮助 ----------
usage() { cat <<EOF
deploy-ecs.sh — ECS 蓝绿发布

用法: bash scripts/deploy-ecs.sh <command> [options]

命令:
  init                初始化目录结构 + 首次 git clone
  deploy              执行完整部署（构建→备份→切换→归档）
  rollback            回滚到上一版本（先强制快照当前活库，快照失败即拒做 restore）
  list                列出所有 releases 和 archive
  doctor              检查 ECS 环境依赖
  nginx-audit         nginx 模板 ↔ 现网 conf/片段 哈希对账（只读；漂移即停等授权）

deploy 选项:
  --skip-migration    跳过 DB migration（纯前端/静态资源改动时用）
  --only <server|web> 只部署后端或前端
  --no-build          不重新 build（复用已存在的最新 release 产物）

rollback 选项:
  --to <timestamp>    指定回滚版本（默认上一版）

环境变量（可覆盖默认值）:
  APP_ROOT       部署根目录 (默认 /www/wwwroot/app)
  REPO_URL       Git 仓库地址
  BRANCH         部署分支 (默认 migrate/adonisjs)
  PM2_NAME       PM2 进程名 (默认 adonis-api)
  HEALTH_URL     健康检查地址
  KEEP_RELEASES  保留最近 N 个 release (默认 3；2026-10-05 由 5 下调，现查 5 枚占 2.0 G)
  KEEP_ARCHIVE   归档 *.tar.gz 最多保留 N 个 (默认 3；2026-10-05 由 10 下调，单枚约 79 MB)
  DB_BACKUP_MIN_FREE_MB 产 DB dump 前现查 archive 所在盘的可用量（MB，默认 300）。不足则**拒做新
                  快照并在 migration 之前中止**（零 DDL、零切流，中止无损失）；df 取不到读数时
                  只 warn 放行，禁因工具问题拦死发布（判据见 require_disk_headroom）
  KEEP_DB_BACKUPS 每次 deploy 前的库快照 archive/db-pre-<YYYYMMDD-HHMMSS>.sql(.gz) 按文件名时间戳
                  保留最近 N 份、更老的随发布自动回收 (默认 1；0=全部回收)。只回收该严格格式件，
                  db-live-*.sql(.gz)（回滚前活库快照）与其它文件不碰；回收失败不阻断发布
  KEEP_DB_GRACE_MINUTES keep 名额之外的留底宽限窗（分钟）：文件名时间戳落在窗内的 db-pre 本轮禁裁
                  (默认 120；0=关闭)。动机＝同机其它长作业刚产的回滚依据被 keep=1 在数分钟后裁掉
  KEEP_DB_GRACE_MAX 宽限窗内最多额外留 N 份 (默认 2)；窗内第 N+1 枚照裁并打哨兵
                  db_pre_grace_cap_exceeded，禁静默删（磁盘账由该上限押住）
                  注：dump 内容为整库全量（无排除面）
  NGINX_CONF_DIR 现网 nginx conf 目录 (默认 /etc/nginx/conf.d；对账闸读取面)
  ECS_DEPLOY_LOCK_DIR 发布/回滚互斥锁目录 (默认 $APP_ROOT/.deploy-lock；与老板本机
                  deploy.sh 的 .deploy-state 锁各自独立)
  DEPLOY_LOCK_TTL 锁超时秒数 (默认 3600；超 TTL 的残留锁由下一个进程自动抢占)
  NGINX_AUDIT_SKIP=1  老板授权「本批不带 nginx 变更」时放行对账闸（默认漂移即停）
  SCHEMA_TS_SKIP=1    老板授权「本批不带 schema.ts 再生」时放行迁移后的 schema.ts 在位检查
                   （deploy 第 5.5 步；默认现场文件缺失或为空即中止切流；产物出 git 后不再比 \$columns）
EOF
}

# ---------- doctor ----------
cmd_doctor() {
  log_step "环境检查"

  local ok=1

  for cmd in node npm git pm2; do
    if command -v "$cmd" >/dev/null 2>&1; then
      log_info "$cmd → $(command -v "$cmd") ($( $cmd --version 2>/dev/null || echo '?' ))"
    else
      log_error "$cmd 未安装！"
      ok=0
    fi
  done

  # 检查 Node 版本 ≥ 24（flydrive@2 / knex-dynamic-connection@5 强制要求）
  local node_ver
  node_ver="$(node -e 'process.stdout.write(process.versions.node.split(".")[0])')"
  if [ "$node_ver" -ge 24 ]; then
    log_info "Node 版本 OK (v$(node -e 'process.stdout.write(process.versions.node)'))"
  else
    log_error "Node 版本过低！当前 v$(node -e 'process.stdout.write(process.versions.node)')，需要 ≥ 24"
    ok=0
  fi

  # 检查 APP_ROOT 可写
  if [ -d "$APP_ROOT" ] && [ -w "$APP_ROOT" ]; then
    log_info "$APP_ROOT 可写"
  else
    log_warn "$APP_ROOT 不存在或不可写（init 时创建）"
  fi

  # 检查 nginx
  if command -v nginx >/dev/null 2>&1; then
    log_info "nginx → $(nginx -v 2>&1)"
    # P0-02：检查 nginx 是否配置了 /uploads/ 静态服务 location
    local nginx_conf_uploads=0
    for conf_file in /etc/nginx/conf.d/*.conf /etc/nginx/nginx.conf; do
      [ -f "$conf_file" ] || continue
      if grep -qE "location\s+/uploads/" "$conf_file" 2>/dev/null; then
        nginx_conf_uploads=1
        log_info "  ✅ /uploads/ location 在 $(basename "$conf_file") 中已配置"
        break
      fi
    done
    if [ "$nginx_conf_uploads" -eq 0 ]; then
      log_warn "  ⚠️ 未找到 /uploads/ location 配置 → 头像等上传图片会 404！"
      log_warn "     参考 scripts/tmp/ssl-app.conf 或 docs/ops/ECS蓝绿部署方案.md step 3.5"
    fi
  else
    log_warn "nginx 未安装（如果用宝塔反代可忽略）"
  fi

  # 检查 .env 关键变量
  if [ -f "$SHARED_DIR/.env" ]; then
    if grep -q '^UPLOAD_DIR=' "$SHARED_DIR/.env"; then
      log_info "✅ UPLOAD_DIR 已配置: $(grep '^UPLOAD_DIR=' "$SHARED_DIR/.env" | cut -d= -f2)"
    else
      log_warn "⚠️ .env 缺少 UPLOAD_DIR — Drive uploads disk 可能落错位置"
    fi
  fi

  [ "$ok" -eq 1 ] && log_info "✅ 环境就绪" || die "❌ 环境不满足，请先修复以上问题"
}

# ---------- 拉码到 .git-deploy（deploy / web-only 两条链共用） ----------
# .git-deploy 由 init 的 `git clone --depth 1 --branch <分支>` 建起＝**single-branch clone**：
#   remote.origin.fetch 里只有建库那一刻的那一枚分支。本仓历史上以 migrate/adonisjs 建库、
#   发布分支后来换成 main，于是 refs/remotes/origin/main 从未被更新过——`git reset --hard
#   origin/main` 落到陈旧快照（2026-09-07 实测「发完线上还是老代码」）。
#   当时的绕法＝删 ref 再显式 refspec fetch：救得了当次发布，但配置仍缺该分支，任何**其它**
#   消费者（git log origin/main、事后取证、cmd_doctor 类只读判断）读到的还是旧 ref。
#   现把配置一次补齐（set-branches --add 幂等，只追加不覆盖已有映射），显式 refspec fetch
#   与 reset 照旧保留——shallow clone 下这是最稳的落点，也顺带纠正历史遗留的陈旧 ref。
_fetch_branch_into_deploy_clone() {
  if ! ( cd "$GIT_DIR" && git remote set-branches --add origin "$BRANCH" ) 2>/dev/null; then
    log_warn "remote.origin.fetch 未能追加 ${BRANCH}（本次拉码不受影响：下面走显式 refspec）"
  fi
  ( cd "$GIT_DIR" \
    && git update-ref -d "refs/remotes/origin/$BRANCH" 2>/dev/null || true \
    && git fetch origin "$BRANCH:refs/remotes/origin/$BRANCH" \
    && git reset --hard "origin/$BRANCH" )
}

# ---------- init ----------
cmd_init() {
  log_step "初始化目录结构"

  mkdir -p "$RELEASES_DIR" "$SHARED_DIR/data" "$SHARED_DIR/uploads" "$SHARED_DIR/backups" "$ARCHIVE_DIR"

  # shared/.env 若不存在，从 .env.example 生成
  if [ ! -f "$SHARED_DIR/.env" ]; then
    if [ -f "$GIT_DIR/server/.env.example" ]; then
      cp "$GIT_DIR/server/.env.example" "$SHARED_DIR/.env"
      log_warn "已生成 $SHARED_DIR/.env — 请填入生产环境密钥（MySQL: DB_CONNECTION=mysql + DB_HOST/PORT/USER/PASSWORD/DATABASE；旧 SQLite: DB_CONNECTION=sqlite + DB_FILE）"
    else
      log_warn "未找到 .env.example，稍后手动创建 $SHARED_DIR/.env"
    fi
  fi

  # 生产 .env 必须有 UPLOAD_DIR（P0-02 附件存储）
  if ! grep -q '^UPLOAD_DIR=' "$SHARED_DIR/.env"; then
    log_info "自动注入 UPLOAD_DIR 到 $SHARED_DIR/.env"
    echo "" >> "$SHARED_DIR/.env"
    echo "# ===== 附件存储 =====" >> "$SHARED_DIR/.env"
    echo "UPLOAD_DIR=$SHARED_DIR/uploads" >> "$SHARED_DIR/.env"
  fi

  # clone 仓库
  if [ ! -d "$GIT_DIR" ]; then
    log_info "首次 clone $REPO_URL (branch=$BRANCH)..."
    git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$GIT_DIR"
  else
    log_info "仓库已存在，fetch 最新..."
    # 走与发布链同一入口：bare `git fetch origin <分支>` 在 single-branch clone 下不会更新
    # 未登记的远程 ref（init 曾在此把陈旧 origin/main 原样留给 deploy）。
    _fetch_branch_into_deploy_clone
  fi

  log_info "✅ 初始化完成"
  echo ""
  log_warn "下一步："
  echo "  1. 编辑 $SHARED_DIR/.env，设置："
  echo "     - NODE_ENV=production"
  echo "     - DB_CONNECTION=mysql + DB_HOST/PORT/USER/PASSWORD/DATABASE（或旧 DB_CONNECTION=sqlite + DB_FILE）"
  echo "     - APP_KEY=<随机32字符>"
  echo "  2. 执行 bash scripts/deploy-ecs.sh deploy"
}

# ---------- deploy ----------
cmd_deploy() {
  local skip_migration=0 only_target="" no_build=0
  # 自更新守卫（见下方 DEPLOY_ECS_REEXEC 块）要用 exec 重跑「同一组参数」，而下面的解析循环
  #   会把 "$@" 逐条 shift 空——不在入口留原始 argv，带参模式就会在「本次发布恰好改到了本脚本」
  #   时被静默丢光、语义换回缺省（2026-10-05 线上实证：--skip-migration 丢失 → migration 照跑 →
  #   225 fail-closed 抛 → 按既有纪律整库 restore）。
  #   转发处的 ${arr[@]+"${arr[@]}"} 写法＝set -u 下空数组的安全展开（bash 3.2 裸展会报 unbound）。
  local -a _orig_args=("$@")

  while [ $# -gt 0 ]; do
    case "$1" in
      --skip-migration) skip_migration=1 ;;
      --only) only_target="$2"; shift ;;
      --no-build) no_build=1 ;;
      *) die "未知参数: $1" ;;
    esac
    shift
  done

  # web 专属路径：纯前端发布只构建 admin-web 同步 shared，不新建/切换 current、不重启 PM2、
  # 不跑后端健康检查（否则把 current 切到 server 未构建的 release → 健康检查失败自动回滚，
  # 且 sync_admin_web_shared 在回滚前永不执行，前端永远不更新）。详见 deploy_web_only。
  if [ "$only_target" = "web" ]; then
    deploy_web_only "$skip_migration"
    return
  fi

  cmd_doctor

  # ---- 0. 确保 init 过 ----
  if [ ! -d "$RELEASES_DIR" ]; then
    log_error "目录未初始化，先跑: bash scripts/deploy-ecs.sh init"
    exit 1
  fi
  if [ ! -f "$SHARED_DIR/.env" ]; then
    die "$SHARED_DIR/.env 不存在！请先 init 并配置生产密钥"
  fi

  # ---- 1. 拉最新代码（含 .git-deploy 的 branch refspec 自愈，判据见 _fetch_branch_into_deploy_clone） ----
  log_step "拉取最新代码"
  _fetch_branch_into_deploy_clone
  local NEW_SHA
  NEW_SHA="$(cd "$GIT_DIR" && git rev-parse --short HEAD)"
  log_info "新 commit: $NEW_SHA ($(cd "$GIT_DIR" && git log -1 --pretty=%s))"

  # 自更新守卫：上面的 git reset 会把本脚本一并更新，但 bash 持有的是旧文件描述符，
  #   继续执行仍是旧逻辑 —— 表现为「改了部署脚本，要下一次部署才生效」（曾致依赖缓存
  #   首轮静默失效）。检测到自身内容变化就以新版本重新执行；DEPLOY_ECS_REEXEC 防重复。
  if [ "${DEPLOY_ECS_REEXEC:-0}" != "1" ]; then
    local self_after
    self_after="$(sha256sum "$SELF_PATH" 2>/dev/null | cut -c1-16)"
    if [ -n "$SELF_HASH_BEFORE" ] && [ -n "$self_after" ] && [ "$self_after" != "$SELF_HASH_BEFORE" ]; then
      log_info "本脚本已更新（$SELF_HASH_BEFORE → ${self_after}），以新版本重新执行"
      # exec 替换进程镜像 → EXIT trap 随之作废、且新进程沿用同一 pid：不先释放锁，
      # 新版本重启时会去抢「自己刚建的」锁并 fail-closed，把一次正常发布卡成互斥假冲突。
      deploy_lock_release || true
      DEPLOY_ECS_REEXEC=1 exec bash "$SELF_PATH" deploy ${_orig_args[@]+"${_orig_args[@]}"}
    fi
  fi

  # ---- 1.5 nginx 模板 ↔ 现网对账（只读闸；漂移即停等授权）----
  # 放在拉码之后、构建之前：模板是刚 fetch 到的那份，且发现漂移时还没产生任何构建开销。
  # 置 NGINX_AUDIT_SKIP=1 ＝老板授权本批不带 nginx 变更，函数内会降级为 WARN 放行。
  cmd_nginx_audit

  # ---- 2. 准备 release 目录 ----
  log_step "准备 release 目录 $TIMESTAMP"
  mkdir -p "$NEW_RELEASE_DIR"

  # 从 GIT_DIR 检出（排除 node_modules/dist 等大目录，用 sparse 的思路）
  rsync -a --exclude='.git' --exclude='node_modules' --exclude='admin-web/node_modules' \
    --exclude='admin-web/dist' --exclude='server/build' --exclude='server/tmp' \
    --exclude='server/shared' \
    "$GIT_DIR/" "$NEW_RELEASE_DIR/"

  # 软链接 shared 里的东西（server/shared 整体 → 部署机持久目录；含 data/数据库、uploads/附件、backups/）
  ln -sfn "$SHARED_DIR/.env"        "$NEW_RELEASE_DIR/server/.env"
  ln -sfn "$SHARED_DIR"             "$NEW_RELEASE_DIR/server/shared"

  log_info "✅ release 目录就绪: $NEW_RELEASE_DIR"

  # ---- 3. 构建（server + admin-web）----
  if [ "$no_build" -eq 0 ]; then
    if [ "$only_target" != "web" ]; then
      build_server "$NEW_RELEASE_DIR" "$skip_migration"
    fi
    if [ "$only_target" != "server" ]; then
      build_web "$NEW_RELEASE_DIR"
    fi
  else
    log_warn "--no-build 已设置，跳过构建"
  fi

  # ---- 4. DB 备份 ----
  local DB_BAK="$ARCHIVE_DIR/db-pre-$TIMESTAMP.sql.gz"
  log_step "DB 备份 → $DB_BAK"
  local db_bak_rc=0
  db_backup "$DB_BAK" || db_bak_rc=$?
  if [ "$db_bak_rc" -eq 0 ]; then
    log_info "✅ DB backup 完成 ($(stat -c%s "$DB_BAK" 2>/dev/null || echo '?') bytes)"
  elif [ "$db_bak_rc" -eq 2 ]; then
    # 容量闸拒做＝没有回滚包。此时 DDL 一步未执行、软链未动，中止是零损失的；
    # 反过来「warn 后照跑迁移」才是事故形态（改库改坏了却没有一份可 restore 的 dump）。
    log_error "DB 备份被容量闸拒做（archive 盘可用量低于 ${DB_BACKUP_MIN_FREE_MB} MB）"
    rm -rf "$NEW_RELEASE_DIR"
    die "部署中止：零 DDL、零切流。先回收 ${ARCHIVE_DIR}（旧 *.tar.gz 按 KEEP_ARCHIVE、旧 dump 按 KEEP_DB_BACKUPS 自动裁剪，人工遗留件需手工清），或临时下调阈值 DB_BACKUP_MIN_FREE_MB 后重试"
  else
    log_warn "DB backup 跳过（可能新库或未配置 DB 连接）"
    DB_BAK=""
  fi

  # ---- 5. migration ----
  # ace 必须用 tsx 跑（node ace.ts 有 Node 原生 type-stripping bug，commands 加载为空）
  # --force 跳过 production 环境的交互式确认
  if [ "$skip_migration" -eq 0 ] && [ "$only_target" != "web" ]; then
    log_step "执行 DB migration"
    # TZ 显式注入（U-P1-16 部署侧双保险，2026-09-17）：migration/播种写日期类数据时
    # 进程时区必须是东八，否则与 weekdayOf 的东八墙钟口径不一致（见 schedule-shared.ts）
    # 迁移前取一次结构指纹（批 H 甲档分诊的左半边）。取不到不阻断发布，只让失败时少一枚读数，
    # 失败分支会把它如实报成「无法判定」并走最重档文案。
    local pre_fp="" pre_fp_rc=0
    pre_fp="$(db_schema_fingerprint)" || pre_fp_rc=$?
    (cd "$NEW_RELEASE_DIR/server" && TZ=Asia/Shanghai NODE_ENV=production npx --no-install tsx ace.ts migration:run --force) || {
      # ---- 批 H·甲档（老板 2026-10-07 裁「甲·①＋③叠加」）：失败后**两条分支都不自动 restore** ----
      #   旧写法＝此处无条件 db_restore()＝DROP DATABASE 整库回滚，粒度过宽（现网 2026-10-05 零 DDL
      #   的一次 fail-closed 也触发了整库 restore，吞掉无关表与快照窗口内的写入）。
      #   新语义＝先比对「本趟是否已产生 DDL」：未产生→完全不 restore；已产生→停在 pre-deploy 快照、
      #   die 等人工裁定（整库回滚自此是**人工动作**，不再是发布链的自动副作用）。
      local post_fp="" post_fp_rc=0
      post_fp="$(db_schema_fingerprint)" || post_fp_rc=$?
      log_error "migration 失败！先分诊：本趟是否已产生 DDL"
      if [ "$pre_fp_rc" -ne 0 ] || [ "$post_fp_rc" -ne 0 ]; then
        log_error "  分诊＝**无法判定**（迁移前后任一次取不到结构指纹）⇒ 按「可能已产生 DDL」的最重档处置：不动库"
      elif [ "$pre_fp" = "$post_fp" ]; then
        log_info "  分诊＝本趟**零 DDL**（迁移前后结构指纹逐字相同 ${pre_fp:0:16}…）⇒ 库结构未被改动，完全不 restore"
        log_info "  注意：本判据只覆盖结构，不覆盖数据 ⇒ 「零 DDL」不等于「库无任何写入」，正文里的数据腿须另查"
      else
        log_error "  分诊＝本趟**已产生 DDL**（前 ${pre_fp:0:16}… ≠ 后 ${post_fp:0:16}…）"
        log_error "  已跑完的迁移可能已改动库结构。**不自动整库回滚**＝此处旧写法会 DROP DATABASE 覆盖整库，"
        log_error "  波及与本次改动完全无关的业务表，并把「快照→restore 完成」窗口内的写入一并吞掉（2026-10-05 实证）"
      fi
      if [ -n "$DB_BAK" ] && [ -f "$DB_BAK" ]; then
        log_warn "  pre-deploy 快照原地保留：$DB_BAK"
        log_warn "  要整库回滚须**人工**执行并自己核对选哪一份 dump（见 docs/ops/发布与回滚.md §五）。"
        log_warn "  ⚠️ 别顺手敲 \`deploy-ecs.sh rollback\`：它按「≤ 目标 release 时间戳」选 dump，而本趟未切流、"
        log_warn "     这份快照的时间戳晚于现役 release，那条命令会选到**上一趟**的备份而不是本趟快照。"
      else
        log_warn "  本趟无 pre-deploy 快照（DB_BAK 为空＝新库或未配置 DB 连接）"
      fi
      rm -rf "$NEW_RELEASE_DIR"
      die "migration 失败，部署中止：未切流（旧版本仍在服务），库按上述分诊结论原样保留、零自动 restore"
    }
    log_info "✅ migration 完成"
    # ---- 5.5 schema.ts 现场重生 + 在位检查（OD-06-A → 编译产物出 git 后降级）----
    # Lucid 的 migration:run 在 production 下不会自动跑 schema:generate
    # （node_modules/@adonisjs/lucid/build/commands/migration/run.js:66-69 的
    # `if (this.schemaGenerate === false || this.app.inProduction) return`）。产物出 git 后 release
    # 里不再随 git 带来 schema.ts，故这里显式按刚迁完的活库生成一次——只写新 release 目录，
    # 不写 git 仓库、不改活库。生成失败由下面的在位检查拦下（SCHEMA_TS_SKIP=1 可授权放行）。
    log_step "schema.ts 现场重生（schema:generate，按刚迁完的活库）"
    local schema_gen_rc=0
    (cd "$NEW_RELEASE_DIR/server" && TZ=Asia/Shanghai NODE_ENV=production npx --no-install tsx ace.ts schema:generate) || schema_gen_rc=$?
    if [ "$schema_gen_rc" -ne 0 ]; then
      log_warn "schema:generate 退出码 ${schema_gen_rc}；在位检查将据此判定（SCHEMA_TS_SKIP=1 可授权放行）"
    fi
    log_step "schema.ts 在位检查（现场重生，非 git 副本）"
    if ! schema_ts_reconcile "$NEW_RELEASE_DIR"; then
      rm -rf "$NEW_RELEASE_DIR"
      # die 已在函数内报过处置两选项，这里只补一句现场态，避免「中止」被读成「库也没动」
      log_error "现场：DDL 已执行、未切流（旧版本仍在服务），release 目录 $TIMESTAMP 已清理"
      exit 1
    fi
  else
    log_warn "跳过 migration (skip=$skip_migration only=$only_target)；schema.ts 在位检查随之跳过（迁移未跑，无「迁移后现场重生面」可查）"
  fi

  # ---- 6. 切换软链接（原子）----
  log_step "切换 current → $TIMESTAMP"
  local OLD_LINK=""
  if [ -L "$CURRENT_LINK" ]; then
    OLD_LINK="$(readlink "$CURRENT_LINK")"
    log_info "上一版本: $(basename "$OLD_LINK")"
  fi

  # 原子切换：先指向新目录，成功后再处理旧目录
  ln -sfn "$NEW_RELEASE_DIR" "$CURRENT_LINK"
  log_info "✅ 软链接已更新"

  # ---- 7. 重启服务 ----
  # 注意：不能用 pm2 reload！reload 不会更新进程 exec cwd（钉死在首次
  # 创建时解析出的 release 路径），切换 current 后服务仍跑旧代码。
  # 必须 delete + start，让新进程 cwd 指向当前 current 解析出的新 release。
  # 同时 source shared/.env 让所有关键变量（UPLOAD_DIR/DB_FILE/PORT...）进进程环境，
  # 不再依赖 AdonisJS 内部 dotenv 加载顺序。
  # TZ=Asia/Shanghai 显式注入（U-P1-16 部署侧双保险，2026-09-17）：进程时区决定
  # `new Date(...).getHours()` 一类本地取值的解释口径。代码侧已改成与 TZ 无关的东八
  # 伪 UTC 实现（schedule-shared.ts weekdayOf），此处再钉死进程 TZ，二者任一生效即正确。
  # 注意：不能只依赖 shared/.env 的 TZ——dotenv 在进程启动后才加载，且旧版 .env 可能无此行。
  log_step "PM2 restart $PM2_NAME (delete + start)"
  pm2 delete "$PM2_NAME" 2>/dev/null || true
  # NODE_OPTIONS 拼接把 --max-old-space-size 放最后：同名旗标后出现者胜（生产实算），
  # 所以 shared/.env 里若已有旧值也不会顶掉本行的 512。
  (cd "$CURRENT_LINK/server" && set -a && source "$SHARED_DIR/.env" && set +a && TZ=Asia/Shanghai NODE_ENV=production NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${SERVER_MAX_OLD_SPACE_MB}" pm2 start "npx" --name "$PM2_NAME" -- tsx bin/server.ts)
  pm2 save
  log_info "✅ PM2 restart 完成"

  # ---- 8. 健康检查 ----
  log_step "健康检查 $HEALTH_URL"
  # 重新 source .env 确保 HEALTH_CHECK_TOKEN 在当前 scope（deploy 用 set -e，变量可能未透传）
  set -a && source "$SHARED_DIR/.env" && set +a
  local health_ok=0
  for i in $(seq 1 60); do
    if health_probe_once; then
      health_ok=1
      log_info "✅ 健康检查通过 (第 ${i} 次尝试)"
      break
    fi
    sleep 2
  done

  if [ "$health_ok" -eq 0 ]; then
    log_error "❌ 健康检查失败！回滚..."
    # 回滚软链接 + 重启进程（同样 delete + start，确保 cwd 指向回滚后的 release）
    if [ -n "$OLD_LINK" ]; then
      ln -sfn "$OLD_LINK" "$CURRENT_LINK"
      pm2 delete "$PM2_NAME" 2>/dev/null || true
      (cd "$CURRENT_LINK/server" && set -a && source "$SHARED_DIR/.env" && set +a && TZ=Asia/Shanghai NODE_ENV=production NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${SERVER_MAX_OLD_SPACE_MB}" pm2 start "npx" --name "$PM2_NAME" -- tsx bin/server.ts)
      pm2 save
    fi
    # 回滚 DB
    if [ -n "$DB_BAK" ] && [ -f "$DB_BAK" ]; then
      db_restore "$DB_BAK" && log_info "DB 已回滚"
    fi
    rm -rf "$NEW_RELEASE_DIR"
    die "部署失败，已自动回滚"
  fi

  # ---- 9. 同步 admin-web 前端到 shared（nginx root 落点）----
  # admin.example.com / example.com 的 nginx root 固定指向 shared/admin-web，
  # 该路径独立于 releases/<ts>/ 的蓝绿 current 软链——不显式同步则线上前端永不更新。
  log_step "同步 admin-web dist → shared/admin-web"
  sync_admin_web_shared

  # ---- 10. 归档旧版本 ----
  log_step "归档清理"
  if [ -n "$OLD_LINK" ] && [ -d "$OLD_LINK" ]; then
    local OLD_TS
    OLD_TS="$(basename "$OLD_LINK")"
    local ARCHIVE_FILE="$ARCHIVE_DIR/$OLD_TS.tar.gz"
    log_info "归档旧版 → $ARCHIVE_FILE"
    tar -czf "$ARCHIVE_FILE" -C "$RELEASES_DIR" "$OLD_TS"
    rm -rf "$OLD_LINK"
  fi

  # 清理过旧的 releases（永不删除 current 指向的版本，防止 mtime 排序混乱误删）
  local releases
  local current_target
  releases="$(ls -1dt "$RELEASES_DIR"/*/ 2>/dev/null | wc -l)"
  current_target="$(readlink -f "$CURRENT_LINK" 2>/dev/null)"
  if [ "$releases" -gt "$KEEP_RELEASES" ]; then
    log_info "清理超过 $KEEP_RELEASES 个的旧 releases..."
    ls -1dt "$RELEASES_DIR"/*/ | tail -n +$((KEEP_RELEASES + 1)) | while read -r d; do
      if [ -n "$current_target" ] && [ "$(readlink -f "$d")" = "$current_target" ]; then
        log_warn "  跳过 current 指向的 release: $(basename "$d")"
        continue
      fi
      rm -rf "$d"
      log_info "  删除 $(basename "$d")"
    done
  fi

  # 清理过旧的 archive
  local archives
  archives="$(ls -1t "$ARCHIVE_DIR"/*.tar.gz 2>/dev/null | wc -l)"
  if [ "$archives" -gt "$KEEP_ARCHIVE" ]; then
    log_info "清理超过 $KEEP_ARCHIVE 个的旧 archives..."
    ls -1t "$ARCHIVE_DIR"/*.tar.gz | tail -n +$((KEEP_ARCHIVE + 1)) | while read -r f; do
      rm -f "$f"
      log_info "  删除 $(basename "$f")"
    done
  fi

  # 清理过旧的 DB dump（db-pre-<ts>.sql(.gz)，保留最近 KEEP_DB_BACKUPS 份；2026-10-04 补，
  # 此前 dump 永不回收曾堆 135 份挤爆盘）——严格格式、db-live/其它件不碰、失败不阻断，见 prune_db_backups 头注
  log_info "清理 DB dump（保留最近 $KEEP_DB_BACKUPS 份）..."
  prune_db_backups "$ARCHIVE_DIR" "$KEEP_DB_BACKUPS" || log_warn "DB dump 清理异常（不阻断发布）"

  # ---- 11. 汇总 ----
  echo ""
  echo "========================================="
  log_info "🎉 部署成功！"
  echo "  版本:    $TIMESTAMP"
  echo "  Commit:  $NEW_SHA"
  echo "  路径:    $NEW_RELEASE_DIR"
  echo "  当前:    $(readlink "$CURRENT_LINK")"
  echo "  DB 备份: $DB_BAK"
  [ -n "$OLD_LINK" ] && echo "  旧版归档: $ARCHIVE_DIR/$(basename "$OLD_LINK").tar.gz"
  echo "========================================="
}

# ---------- node_modules 缓存（按锁定文件 + file: 本地依赖内容 hash）----------
# 背景：npm ci 的语义是「先删 node_modules 再全新安装」，依赖一个字节没变也会全量重来
#   —— 每次部署白装 704(server) + 679(admin-web) 个包，既耗时又制造内存峰值（与后续 build
#   叠加时把 1.87G 内存的 ECS 顶到 OOM 边界）。
# 做法：以「package.json + package-lock.json + 全部 file: 本地依赖源码树」的内容 hash 为 key，
#   命中则 cp -al 硬链接复用上次安装结果（秒级完成，inode 共享故几乎零额外磁盘）；未命中才
#   npm ci 并把结果存入缓存。
# 为什么 key 必须含 file: 依赖内容（不可回退成只看锁文件）：@app/common 是 file:../packages/common
#   工作区依赖，package-lock 对 file: 项记的是「路径链接」而非内容 integrity——改 packages/common
#   的导出（如新增 isWeekend）而 package.json/lock 一字未动时，只看锁文件的 key 不变 → cp -al 命中旧缓存
#   → 把陈旧 @app/common 装进 release，线上运行期 SyntaxError「does not provide an export named ...」
#   （2026-10-01 实证）。故把被引用的本地包源码并入 key：改 file-dep 内容即换代、逼 npm ci 重装。
#   取「整棵源码树」而非「npm pack 实际打包子集」＝key 是超集，只会多失效（偶发一次冷缓存重装）、
#   绝不会漏失效，方向正确（宁可慢、不可陈旧）。
# 安全边界：
#   - 每个 release 仍是独立目录树，只是文件 inode 共享；删除 release 只减引用计数，缓存不受影响。
#   - 命中缓存时不执行 npm ci，构建期对 node_modules 的写入仅限 vite/tsx 自带的 .cache 目录
#     （内部带内容 hash 校验，跨 release 复用安全）。
#   - 任何一步失败都自动回退到 npm ci，缓存只是加速项、不是正确性的依赖项。
#   - NM_CACHE=0 可整体关闭（排查依赖问题时用）。

# 打印 $1（工程目录）所有 file: 依赖「被引用源码树」的确定性聚合摘要；无 file 依赖则无输出。
# 逐依赖：node 解析 package.json 取 deps/devDeps/optionalDeps 里以 file: 开头的目标路径（免手写
#   正则踩 JSON 转义）→ 相对 $1 拼成实体路径 → 对其文件树（排除 node_modules/.git）逐文件 sha256sum
#   再聚合（LC_ALL=C sort -z 定序，同内容必同 key）。目录缺失输出哨兵行逼 key 换代、让 npm ci 报错而非静默旧包。
nm_file_dep_hashes() {
  local proj="$1" deps dep path
  deps="$(node -e '
    const fs=require("fs");
    const pj=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
    const out=new Set();
    for (const sec of ["dependencies","devDependencies","optionalDependencies"]) {
      const d=pj[sec]||{};
      for (const v of Object.values(d))
        if (typeof v==="string" && v.startsWith("file:")) out.add(v.slice(5));
    }
    process.stdout.write([...out].join("\n"));
  ' "$proj/package.json" 2>/dev/null)"
  [ -n "$deps" ] || return 0
  while IFS= read -r dep; do
    [ -n "$dep" ] || continue
    path="$proj/$dep"
    if [ ! -d "$path" ]; then
      echo "MISSING:$dep"
      continue
    fi
    find "$path" -type f -not -path '*/node_modules/*' -not -path '*/.git/*' -print0 \
      | LC_ALL=C sort -z \
      | xargs -0 sha256sum 2>/dev/null \
      | sha256sum
  done <<< "$deps"
}

nm_hash() {  # $1=工程目录 → 打印 16 位 hash（锁文件 + file: 本地依赖内容）
  {
    cat "$1/package.json" "$1/package-lock.json" 2>/dev/null
    nm_file_dep_hashes "$1"
  } | sha256sum | cut -c1-16
}

nm_prune() {  # $1=label：按 mtime 保留最近 NM_CACHE_KEEP 份
  local label="$1"
  ls -1dt "$NM_CACHE_DIR/$label-"*/ 2>/dev/null | tail -n +$((NM_CACHE_KEEP + 1)) | while read -r d; do
    log_info "淘汰旧依赖缓存: $(basename "$d")"
    rm -rf "$d"
  done
}

# 装包腿限流（老板 2026-10-06 裁「丙」，方案档 docs/方案/2026-10-06-夜备份腿OOM归因与处置方案.md §五丙）：
#   事实依据＝本机 `npm ci` 自 2026-10-04 起被宿主 OOM 杀 2 次，10-06 20:42:17 那次连坐杀 mysqld(1064311)，
#   正落在发布窗口内（journalctl -k 计数，取证脚本 scripts/tmp/c6983-bk-probe*.sh）。
#   ionice -c2 -n7＝best-effort 类最低 IO 档；nice -n19＝CPU 最低档——两枚只降**争抢**（装包期间不再把
#   mysqld 的工作集与夜备份的读挤在同一档），**不降 npm ci 自身的内存峰值**；峰值面由同批的 甲1（vm.swappiness
#   0→10，允许换页而非直接杀）＋ 甲2（mysqld OOMScoreAdjust=-900）兜。
#   双端兼容＝运行时探测（同 deploy.sh 定位 node／微信 CLI 的姿势，禁写死平台）；两者任一缺失即整组降级为
#   空数组，命令行逐字退回原样。`${VAR[@]+...}` 写法＝bash 4.2/4.3 在 set -u 下展开空数组会报 unbound variable。
if command -v ionice >/dev/null 2>&1 && command -v nice >/dev/null 2>&1; then
  NPM_PRIO=(ionice -c2 -n7 nice -n19)
else
  NPM_PRIO=()
fi

# 用法：nm_install <工程目录> <label> [npm ci 的额外参数...]
nm_install() {
  local proj="$1" label="$2"; shift 2
  local key cache
  key="$(nm_hash "$proj")"
  [ -n "$key" ] || { echo "!! 无法计算依赖 hash（缺少 package.json/package-lock.json）" >&2; return 1; }
  cache="$NM_CACHE_DIR/$label-$key"

  # 命中：硬链接复用
  if [ "$NM_CACHE" = "1" ] && [ -d "$cache/node_modules" ]; then
    if cp -al "$cache/node_modules" "$proj/node_modules" 2>/dev/null; then
      log_info "✅ $label 依赖命中缓存 ${key}（硬链接复用，跳过 npm ci）"
      return 0
    fi
    log_warn "$label 缓存复用失败，回退 npm ci"
    rm -rf "$proj/node_modules"
  fi

  # 未命中/回退：正常安装
  (cd "$proj" && ${NPM_PRIO[@]+"${NPM_PRIO[@]}"} npm ci --no-audit --no-fund --prefer-offline "$@") || return 1

  # 入缓存
  if [ "$NM_CACHE" = "1" ]; then
    mkdir -p "$cache" || log_warn "缓存目录创建失败，跳过入缓存"
    rm -rf "$cache/node_modules"
    if cp -al "$proj/node_modules" "$cache/node_modules" 2>/dev/null; then
      log_info "✅ $label 依赖已入缓存 $key"
    else
      log_warn "$label 依赖入缓存失败（不影响本次部署）"
      rm -rf "$cache"
    fi
    nm_prune "$label"
  fi
  return 0
}

# ---------- build_server ----------
build_server() {
  local dir="$1"
  log_step "准备 AdonisJS 后端"

  # 全量装（保留 devDeps：tsx 用于直接跑 TypeScript，绕开 ace build）
  # 依赖未变时命中缓存、硬链接复用（见 nm_install）
  # 2026-09-12：--install-links —— npm 11 起对 file: 协议依赖（@app/common）强制要求
  #   该参数，否则 npm ci 报 EUSAGE「Missing: @app/common@0.1.0 from lock file」（admin-web 同款既有）
  nm_install "$dir/server" server --install-links || die "后端依赖安装失败"

  # 验证 tsx 可用（ace 必须用 tsx 跑：node ace.ts 的 Node 原生 type-stripping 会吞掉 rcFile.commands）
  if ! (cd "$dir/server" && npx --no-install tsx --version >/dev/null 2>&1); then
    die "tsx 不可用！请确认 devDependencies 安装完整"
  fi

  log_info "✅ 后端依赖就绪（tsx 直接跑源码模式）"
}

# ---------- sync_admin_web_shared_to ----------
# shared/admin-web 是 admin./example.com vhost 的 nginx web root，独立于蓝绿 current
# 软链；把指定 dist 目录同步过去（含 ADMIN_WEB_DIST_DIR 本地注入产物）。
# 源缺失时保留旧版并告警，不阻断部署收尾。
sync_admin_web_shared_to() {
  local dist_dir="$1"
  if [ ! -d "$dist_dir" ]; then
    log_warn "无 admin-web/dist，跳过 shared 同步（shared/admin-web 保留旧版）"
    return 0
  fi
  if ! command -v rsync >/dev/null 2>&1; then
    log_warn "rsync 不可用，跳过 shared/admin-web 同步（需手动：rsync -a --delete $dist_dir/ $SHARED_DIR/admin-web/）"
    return 0
  fi
  mkdir -p "$SHARED_DIR/admin-web"
  rsync -a --delete "$dist_dir/" "$SHARED_DIR/admin-web/"
  log_info "✅ admin-web dist 已同步 → $SHARED_DIR/admin-web"
}

# 完整部署收尾调用：同步当前 release 的 web dist
sync_admin_web_shared() {
  sync_admin_web_shared_to "$NEW_RELEASE_DIR/admin-web/dist"
}

# ---------- deploy_web_only ----------
# admin-web 由 nginx 直接从 shared/admin-web 服务，与后端蓝绿 current 软链完全解耦。
# 纯前端发布（--only web）必须「只构建 web + 同步 shared」，绝不能新建/切换 current、重启 PM2、
# 跑后端健康检查——否则会把 current 切到一个 server 未构建的 release，PM2 起不来 → 健康检查失败
# → 自动回滚，且 sync_admin_web_shared（step 9）在回滚前永不执行，前端反而永远不更新
# （2026-09-16 实证坏路径：deploy --skip-migration --only web 必失败自动回滚）。
# 此路径不触碰 server/current/PM2，故无回滚概念；构建或同步失败即终止，不影响线上服务。
deploy_web_only() {
  local skip_migration="$1"

  log_step "admin-web 纯前端发布（不走蓝绿 current / 不重启 PM2）"

  cmd_doctor

  if [ ! -d "$RELEASES_DIR" ]; then
    die "目录未初始化，先跑: bash scripts/deploy-ecs.sh init"
  fi
  if [ ! -f "$SHARED_DIR/.env" ]; then
    die "$SHARED_DIR/.env 不存在！请先 init 并配置生产密钥"
  fi

  # 拉最新代码（获取最新 admin-web 源码；与 deploy 链同一入口，禁在此另写一份 fetch 序列）
  log_step "拉取最新代码"
  _fetch_branch_into_deploy_clone
  local NEW_SHA
  NEW_SHA="$(cd "$GIT_DIR" && git rev-parse --short HEAD)"
  log_info "新 commit: $NEW_SHA ($(cd "$GIT_DIR" && git log -1 --pretty=%s))"

  # 临时构建目录（只取 admin-web，避免污染 server 与 .git-deploy clone）
  local WEB_BUILD_DIR="$RELEASES_DIR/web-only-$TIMESTAMP"
  mkdir -p "$WEB_BUILD_DIR"
  rsync -a --exclude='.git' --exclude='node_modules' --exclude='dist' \
    "$GIT_DIR/admin-web/" "$WEB_BUILD_DIR/admin-web/"

  # 构建 web（依赖缓存命中则秒级；ADMIN_WEB_DIST_DIR 注入时为标准本地产物解包路径）
  build_web "$WEB_BUILD_DIR"

  # 同步到 nginx root（shared/admin-web）—— 唯一线上生效点
  sync_admin_web_shared_to "$WEB_BUILD_DIR/admin-web/dist"

  # 清理临时构建目录（前端已落到 shared，无需持久 release）
  rm -rf "$WEB_BUILD_DIR"

  echo ""
  echo "========================================="
  log_info "🎉 admin-web 前端发布完成（current / PM2 未变动，无回滚）"
  echo "  Commit:  $NEW_SHA"
  echo "  同步至:  $SHARED_DIR/admin-web"
  echo "========================================="
}

# ---------- build_web ----------
build_web() {
  local dir="$1"
  log_step "构建 admin-web"

  # 2026-09-07：.env.production 被 .gitignore 屏蔽，但 VITE_API_BASE 必须注入正确值。
  #   关键：用相对路径 /api —— admin.app 域的 nginx 已配 /api reverse proxy 到后端 3333，
  #   同源请求 = 零 CORS 问题。绝对路径 https://api.app... 反而引入跨域。
  #   头像 URL 解析另算：admin-web/utils/url.ts 的 resolveAssetUrl 自己拼域名（用 API_BASE 去掉 /api 后的 host）。
  cat > "$dir/admin-web/.env.production" <<'ADMIN_ENV_EOF'
VITE_API_BASE=/api
ADMIN_ENV_EOF

  # ECS 物理内存 1.87G，vite build 渲染 chunk 阶段曾被 OOM killer 杀（exit 137；实测 swap 扩 4G +
  #   swappiness=100 + drop_caches 均无效：需 >1G 堆，物理 available 仅 ~1G）。两条路径按 ADMIN_WEB_DIST_DIR 分流，
  #   **依赖装不装跟着路径走，不再无条件全量装**：
  #   a) 注入已构建 dist（本机/ECS 本地路径）＝**2026-09-14 起的标准流程**：deploy.sh 先本机构建 dist
  #      → scp 上传 → 以 ADMIN_WEB_DIST_DIR 注入本脚本 ⇒ ECS 只解包不编译，**前端依赖一个都不装**。
  #      （2026-10-05 老板裁定：本路径上 vite/typescript 在 ECS 侧零消费面，此前 `nm_install admin` 排在
  #      分流判断之前、装完 679 包只为收尾那句 `rm -rf admin-web/node_modules` 再删掉＝每次部署白装一次全量
  #      ＋制造一次内存峰值＋长期养一枚实测 480 MB 的 shared/nm-cache/admin-* 缓存。）
  #      产物形态契约：该目录即 dist 内容直出（index.html 在目录根）；多嵌一层 dist/ 会让
  #      nginx root（shared/admin-web）找不到入口 → 管理后台整站 403（2026-09-13 线上实证）。
  #   b) 未注入时在 ECS 构建（回退路径：本机打不出 dist 时用 deploy.sh --ecs-build-web 显式选择）
  #      ⇒ 这条分支**必须**装依赖（vite/typescript 在 devDeps 里，build 需要；--install-links 处理
  #      file: 依赖 @app/common），并给 Node 设堆上限让 V8 到阈值前主动 GC（1024MB 曾生效，现因代码增大
  #      不稳，缺省值可经 ADMIN_BUILD_MAX_OLD_SPACE_MB 覆盖）——2026-09-11 OOM 止血原方案。
  #   ⚠️ 38201d1b（并行 KB 合并）曾将本 build 段回退为裸 npm run build，2026-09-12 恢复（受控层改动禁被并行覆盖）
  if [ -n "${ADMIN_WEB_DIST_DIR:-}" ]; then
    if [ ! -d "$ADMIN_WEB_DIST_DIR" ]; then
      die "ADMIN_WEB_DIST_DIR 不存在: $ADMIN_WEB_DIST_DIR"
    fi
    rm -rf "$dir/admin-web/dist"
    cp -a "$ADMIN_WEB_DIST_DIR" "$dir/admin-web/dist"
    log_info "✅ admin-web dist 由本地构建注入（ADMIN_WEB_DIST_DIR=${ADMIN_WEB_DIST_DIR}），跳过 vite build 与前端依赖安装"
  else
    nm_install "$dir/admin-web" admin --install-links || die "admin-web 依赖安装失败"
    (
      cd "$dir/admin-web" || exit 1
      NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${ADMIN_BUILD_MAX_OLD_SPACE_MB:-1024}" npm run build
    )
  fi

  if [ ! -d "$dir/admin-web/dist" ]; then
    die "admin-web dist/ 不存在！"
  fi

  # build 完删 node_modules 省空间（纯前端 dist/ 足够）
  rm -rf "$dir/admin-web/node_modules"

  log_info "✅ admin-web build 完成"
}

# ---------- rollback ----------
# 回滚 DB 备份选取（抽成独立函数供离线单测，判据见 tests/test_deploy_ecs_rollback_guard.py）。
# 契约：stdout 打印「时间戳 ≤ target_ts 的最新一份 db-pre-<ts>.sql(.gz)」完整路径；返回码分型：
#   0 = 命中；
#   1 = archive 内没有任何格式合规的 db-pre-*.sql(.gz)（调用方可判「纯代码回退，无数据风险」）；
#   2 = 有备份但全部晚于 target_ts —— restore 它们＝把更新的备份（含较新业务数据）灌回旧代码，
#       调用方必须 fail-closed 非零退出，绝不静默回落取最新；
#   3 = target_ts 不符 YYYYMMDD-HHMMSS（与 releases/ 目录名同格式）——无从比较，同样 fail-closed。
# 时间口径：文件名 <ts> 由 deploy 侧 `db-pre-$TIMESTAMP.sql.gz`（TIMESTAMP=date +%Y%m%d-%H%M%S）生成，
# 两侧先校验同一固定宽度格式，再去 '-' 按数值比较（不靠 mtime、不靠字符串字典序）。
select_db_backup_not_after() {
  local archive_dir="$1" target_ts="$2"
  local f base ts t target_n="" best_ts="" best="" found_any=0
  [[ "$target_ts" =~ ^[0-9]{8}-[0-9]{6}$ ]] || return 3
  t="${target_ts//-}"
  target_n="$((10#$t))"
  for f in "$archive_dir"/db-pre-*.sql "$archive_dir"/db-pre-*.sql.gz; do
    [ -f "$f" ] || continue
    base="${f##*/}"
    ts="${base#db-pre-}"
    ts="${ts%.sql.gz}"
    ts="${ts%.sql}"
    [[ "$ts" =~ ^[0-9]{8}-[0-9]{6}$ ]] || continue
    found_any=1
    t="${ts//-}"
    (( 10#$t <= target_n )) || continue
    if [[ -z "$best_ts" || "$t" -gt "$best_ts" ]]; then
      best_ts="$t"
      best="$f"
    fi
  done
  if [ -n "$best" ]; then
    printf '%s\n' "$best"
    return 0
  fi
  if [ "$found_any" -eq 1 ]; then
    return 2
  fi
  return 1
}

cmd_rollback() {
  local target=""

  while [ $# -gt 0 ]; do
    case "$1" in
      --to) target="$2"; shift ;;
      *) die "未知参数: $1" ;;
    esac
    shift
  done

  log_step "回滚"

  # 确定回滚目标
  local target_release=""
  if [ -n "$target" ]; then
    target_release="$RELEASES_DIR/$target"
    if [ ! -d "$target_release" ]; then
      # 尝试从 archive 解压
      local arc="$ARCHIVE_DIR/$target.tar.gz"
      if [ -f "$arc" ]; then
        log_info "从 archive 解压 $arc"
        tar -xzf "$arc" -C "$RELEASES_DIR"
        target_release="$RELEASES_DIR/$target"
      else
        die "找不到 release 或 archive: $target"
      fi
    fi
  else
    # 默认上一版：releases/ 里除了 current 指向的那个，取最新
    local current_ts
    if [ -L "$CURRENT_LINK" ]; then
      current_ts="$(basename "$(readlink "$CURRENT_LINK")")"
    fi
    target_release="$(ls -1dt "$RELEASES_DIR"/*/ 2>/dev/null | grep -v "$current_ts" | head -1)"
    if [ -z "$target_release" ]; then
      die "没有可回滚的上一版本！"
    fi
  fi

  local target_ts
  target_ts="$(basename "$target_release")"
  log_info "回滚目标: ${target_ts}"

  # DB restore 选取先于任何变更动作：选不到「≤ target_ts」的备份即中止（此时软链未动、DB 未碰，
  # 回滚零副作用）。取「时间上最近的任意备份」是错的——可能晚于目标时刻，restore 它＝丢新数据。
  local rollback_db_backup="" sel_rc=0
  rollback_db_backup="$(select_db_backup_not_after "$ARCHIVE_DIR" "$target_ts")" || sel_rc=$?
  case "$sel_rc" in
    0) log_info "DB 回滚包选定: $(basename "$rollback_db_backup")（时间戳 ≤ ${target_ts}）" ;;
    1) log_warn "archive 内没有任何 db-pre-*.sql(.gz) 备份，跳过 DB restore（本次仅回退代码，无数据风险）" ;;
    2) die "回滚中止：不存在时间戳 ≤ ${target_ts} 的 DB 备份（现有备份全部晚于该时刻，restore 任一份都会丢弃较新的业务数据）。请先人工核对 ${ARCHIVE_DIR}/ 下的备份再决定是否强行回退。" ;;
    *) die "回滚中止：目标时间戳格式非法：${target_ts}（应为 YYYYMMDD-HHMMSS，与 releases/ 目录名同格式），无法安全比对备份。" ;;
  esac

  # 回滚前强制快照「当前活库」（§9 批 A 之 C）。动机：下面的 db_restore 内含 DROP DATABASE，
  # 选取哪怕只错一分钟口径，回滚后连「回不去」都没有副本可追；快照失败即 fail-closed，
  # 宁可不回滚也不做无退路的不可逆动作。命名刻意用 db-live- 前缀避开上面选取函数的
  # db-pre-*.sql(.gz) glob——它的时间戳必然晚于回滚目标，一旦被当成回滚包，就重演「丢新数据」缺陷
  # （判据由 tests/test_deploy_ecs_rollback_guard.py 钉住）。
  log_step "回滚前强制备份当前活库"
  local live_backup="$ARCHIVE_DIR/db-live-$TIMESTAMP.sql.gz"
  mkdir -p "$ARCHIVE_DIR" || die "归档目录不可创建：${ARCHIVE_DIR}（活库快照无处可落，回滚中止）"
  if db_backup "$live_backup"; then
    log_info "✅ 活库快照完成 → $(basename "$live_backup") ($(stat -c%s "$live_backup" 2>/dev/null || echo '?') bytes)"
  else
    rm -f "$live_backup"
    die "回滚中止：活库快照失败（mysqldump 未成功，半截文件已删除）。DB restore 是不可逆动作，无快照＝丢数据无退路，故 fail-closed；请先核对 $SHARED_DIR/.env 的 DB_* 连接参数与磁盘余量，确认库本身可读后重跑本命令。"
  fi

  # 交换软链接
  local prev_current=""
  if [ -L "$CURRENT_LINK" ]; then
    prev_current="$(readlink "$CURRENT_LINK")"
  fi
  ln -sfn "$target_release" "$CURRENT_LINK"
  log_info "✅ 软链接 → $target_ts"

  # DB restore（只允许 restore 上面选定的「≤ target_ts」备份；无备份即纯代码回退）
  if [ -n "$rollback_db_backup" ]; then
    log_info "DB 回滚 from $(basename "$rollback_db_backup")"
    if db_restore "$rollback_db_backup"; then
      log_info "✅ DB 已 restore（该备份时间点之后的业务数据已按回滚语义丢弃，不可逆）"
    else
      log_error "DB restore 失败！库可能处于「已 DROP 未导入」的中间态。"
      log_error "  已生效事实：软链已切至 ${target_ts}；请人工重导 $(basename "${rollback_db_backup}") 或正确备份，勿盲目切回旧版。"
      exit 1
    fi
  fi

  # PM2 重启（和 deploy 一致：delete + start，确保 cwd 指向回滚后的 release + source .env 注入所有变量）
  log_step "PM2 restart $PM2_NAME"
  pm2 delete "$PM2_NAME" 2>/dev/null || true
  (cd "$CURRENT_LINK/server" && set -a && source "$SHARED_DIR/.env" && set +a && TZ=Asia/Shanghai NODE_ENV=production NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${SERVER_MAX_OLD_SPACE_MB}" pm2 start "npx" --name "$PM2_NAME" -- tsx bin/server.ts)
  pm2 save

  # 健康检查：30 次全失败＝回滚失败，必须非零退出并如实打印已生效的不可逆事实；
  # 失败仍打「回滚完成」横幅＝摧毁回滚链最后一道信任，禁止。
  log_step "健康检查"
  # token 与 deploy 同源同法：.env 里没有 HEALTH_CHECK_TOKEN 就裸探，有就必须带头，
  # 否则 30 次全 401 ＝ 把已完成的不可逆 restore 报成失败（判据见 health_probe_once 头注）。
  set -a && source "$SHARED_DIR/.env" && set +a
  local healthy=0
  for i in $(seq 1 30); do
    if health_probe_once; then
      healthy=1
      break
    fi
    sleep 2
  done
  if [ "$healthy" -ne 1 ]; then
    log_error "健康检查失败：${HEALTH_URL} 连续 30 次未通过，本脚本以失败退出（不回滚已完成动作、不假装成功）"
    log_error "已生效事实："
    log_error "  1) 软链已切至 ${target_ts}（代码回退已发生）"
    if [ -n "$prev_current" ]; then
      log_error "     如需人工切回代码：ln -sfn ${prev_current} ${CURRENT_LINK} && pm2 restart ${PM2_NAME}"
    fi
    if [ -n "$rollback_db_backup" ]; then
      log_error "  2) DB 已 restore 自 $(basename "$rollback_db_backup") —— 该备份时间点之后的写入已丢失，此步不可逆；"
      log_error "     切勿未经数据评估直接切回上一 release（旧新代码与已回退的库两者组合均有数据风险）。"
      log_error "     回滚前的活库快照在 ${live_backup} —— 被 restore 覆盖掉的写入只能由它追回，重导前先与业务确认时间窗。"
    fi
    log_error "  排障入口：pm2 logs ${PM2_NAME}；确认服务恢复后再重跑本命令或人工处置。"
    exit 1
  fi
  log_info "✅ 回滚成功，健康检查通过"

  echo ""
  echo "========================================="
  log_info "🎉 回滚完成 → $target_ts"
  [ -n "$prev_current" ] && echo "  之前版本: $(basename "$prev_current") (仍在 releases/ 或 archive/)"
  echo "========================================="
}

# ---------- list ----------
cmd_list() {
  log_step "Releases"

  if [ ! -d "$RELEASES_DIR" ]; then
    log_warn "releases 目录不存在（未 init）"
    return
  fi

  if [ -L "$CURRENT_LINK" ]; then
    local cur_ts
    cur_ts="$(basename "$(readlink "$CURRENT_LINK")")"
    echo -e "  ${GREEN}▶ $cur_ts${NC}  ← current"
  fi

  ls -1dt "$RELEASES_DIR"/*/ 2>/dev/null | while read -r d; do
    local ts
    ts="$(basename "$d")"
    if [ -L "$CURRENT_LINK" ] && [ "$(readlink "$CURRENT_LINK")" = "$d" ]; then
      continue  # 已打印
    fi
    local size
    size="$(du -sh "$d" 2>/dev/null | cut -f1)"
    echo "    $ts  ($size)"
  done

  echo ""
  log_step "Archive"
  ls -1t "$ARCHIVE_DIR"/*.tar.gz 2>/dev/null | while read -r f; do
    local size
    size="$(du -sh "$f" | cut -f1)"
    echo "    $(basename "$f")  ($size)"
  done
  ls -1t "$ARCHIVE_DIR"/db-pre-*.db.bak 2>/dev/null | while read -r f; do
    echo "    $(basename "$f")"
  done

  echo ""
  log_step "Current"
  if [ -L "$CURRENT_LINK" ]; then
    echo "  current → $(readlink "$CURRENT_LINK")"
  else
    echo "  未设置"
  fi

  echo ""
  log_step "磁盘"
  df -h "$APP_ROOT" | tail -1
}

# ---------- nginx 模板 ↔ 现网对账（纯只读，禁任何生产写） ----------
#   现网漂移也无人提醒 —— 本闸把「模板 vs 现网」的哈希对账做成每次发布必过的机器闸。
# 对账的是「两份件的内容指纹」，不是「有没有 location /uploads/」这类关键字体检
#   （那是 doctor 的活）；漂移即停，绝不自动 cp / nginx -t / reload（那是生产写，须老板授权）。
# 片段落点名与仓库源件名不同（security-headers.conf 是现网既有名），照 pairs 写死。
# 2026-10-15 体检 §7 Q-新5：`ip-proxy.conf`（80 端口 default_server，备案前的 IP 直连入口）
#   此前只活在现网、仓内无源件＝对账闸永远看不见它，硬化与压缩三条建议一条都不落到它身上。
#   老板裁「甲＝纳入模板与对账」⇒ 入 pairs 一行，源件＝scripts/ip-proxy.conf。
#      故 pairs 里这两行是**成对生效**的：单独撤任一份会让另一份 `nginx -t` 解析不到上游。
nginx_drift_pairs() {
  printf '%s\n' \
    "scripts/ssl-app.conf|ssl-app.conf" \
    "scripts/nginx-security-headers.conf|security-headers.conf" \
    "scripts/ip-proxy.conf|ip-proxy.conf"
}

# ---------- schema.ts 在位检查（OD-06-A → 编译产物出 git 后降级为丙案，2026-12-10） ----------
# 【为何拆掉原判据】旧版在这里用 \`git -C "$GIT_DIR" show HEAD:server/database/schema.ts\`
#   取 HEAD 副本，与迁移后现场重生的 schema.ts 只比 \`static $columns\` 行。编译产物移出
#   git 后 HEAD 里不再有该文件，git show 必失败 → 旧版按漂移处理 → 每次发布恒红（自红闸）。
# 【为何不取乙案（canon 真值直比）】\`tests/test_schema_ts_freshness.py\` 的判据要读
#   canon.d/data.collections.yaml，ECS 侧需 python3 + pyyaml。本脚本从 :47 到结尾零 python
#   调用，cmd_doctor 只探 node/npm/git/pm2，ECS 未 provision 该工具链；现引入等于给发布加
#   一道未验证前置，且判据 CLI 不属本文件写范围。
# 【为何不取甲案（现场再生第二份）】scratch 库再生成需 mysqldump + 建库权限，ECS 未必具备；
#   比前一版 current 的副本则会随 canon 正常变更而不同，制造假红。
# 【现行判据＝丙案】发布前只查 schema.ts 在现场存在且非空。迁移产物出 git 后 release 里不再
#   随 git 带来该文件，故发布链在 5.5 显式跑一次 schema:generate 按刚迁完的活库生成它；
#   Lucid 在 production 下不会由 migration:run 自动重生（run.js:66-69 的 inProduction 早退）。
#   本闸只查这次生成的落盘结果：存在且非空即通过，不比 git 副本、不比 canon。
# 【放弃的判据】原 \`static $columns\` 逐行结构对账（字段集合/顺序）不再由发布链拦截。
#   结构漂移的唯一真值点收敛到本地守卫 \`tests/test_schema_ts_freshness.py\`，靠 agent 自觉回归；
#   发布链不再做 canon ↔ schema.ts 漂移检查。
# ⚠️ 诚实边界不变：本闸拦在切流前，但 DDL **已经执行**（本发布链的既有形状＝迁移先于切流，
#   OD-11 记的就是它）。所以红的时候是「旧版本继续服务 + 库已前移」，不是回到发布前。
schema_ts_reconcile() {
  local release_dir="$1"
  local disk="$release_dir/server/database/schema.ts"
  if [ -f "$disk" ] && [ -s "$disk" ]; then
    log_info "  ✅ schema.ts 已由 5.5 步 schema:generate 现场重生且在位非空（$(wc -c < "$disk" | tr -d '[:space:]') bytes）"
    return 0
  fi
  if [ "${SCHEMA_TS_SKIP:-0}" = "1" ]; then
    log_warn "已按 SCHEMA_TS_SKIP=1 放行（＝老板授权本批不带 schema.ts 再生；现场文件缺失或为空）"
    return 0
  fi
  log_error "  🔴 schema.ts 未在现场重生或为空（${disk}）"
  log_error "5.5 步的 schema:generate 应按刚迁完的活库整份写出该文件；产物已出 git，发布链不再取 HEAD 副本。
  处置两条，均需老板授权——
  ① 正常姿势：本地排查为何未产出（跑 \`cd server && npm run migration:run\` 复现；该文件禁手改），修好后重发；
  ② 本批确实不涉及结构、授权放行：SCHEMA_TS_SKIP=1 bash scripts/deploy-ecs.sh deploy。
  放弃的判据：发布前不再比 \$columns 结构漂移；该项由本地守卫 tests/test_schema_ts_freshness.py 承担。"
  return 1
}

cmd_nginx_audit() {
  log_step "nginx 模板 ↔ 现网对账（只读）"
  local drift=0 line src dst rs rc ps
  # 名册先整份读进数组，再 for 遍历。
  #   `while read …; do …; done < <(…)` 的 body 里只要出现管道（如 `sha256sum … | cut -d' ' -f1`），
  #   该管道的子 shell 会继承循环的 stdin，把名册剩余行一并读走 —— 实测只对账第一对就 EOF，
  #   `security-headers.conf` 与 `ip-proxy.conf` 静默不查（2026-11-09 定位；同一测例组的
  #   「现网缺片段件必拦」「授权位放行」两红即由此暴露）。改数组后循环不再依赖 stdin。
  local -a audit_pairs=()
  while IFS= read -r line; do audit_pairs+=("$line"); done < <(nginx_drift_pairs)
  if [ "${#audit_pairs[@]}" -gt 0 ]; then
  for line in "${audit_pairs[@]}"; do
    src="${line%%|*}"; dst="${line##*|}"
    rs="$GIT_DIR/$src"; ps="$NGINX_CONF_DIR/$dst"
    if [ ! -f "$rs" ]; then
      log_error "  $src → 仓库侧缺件（${rs}）"; drift=1; continue
    fi
    if [ ! -r "$ps" ]; then
      # 现网 conf.d 常需提权读；不可读按漂移处理（fail-closed），但给出可行动动作
      log_error "  $dst → 现网件不可读或不存在（${ps}；须 sudo 或补装）"; drift=1; continue
    fi
    local rsha psha
    rsha="$(sha256sum "$rs" | cut -d' ' -f1)"
    psha="$(sha256sum "$ps" | cut -d' ' -f1)"
    if [ "$rsha" = "$psha" ]; then
      log_info "  ✅ $dst 与模板一致（${rsha:0:12}）"
    else
      drift=1
      # 漂移报告整段走 stderr（与 log_error 同流），否则摘要与告警分落两流、顺序错乱
      local dlines
      dlines="$(diff -u "$ps" "$rs" 2>/dev/null | head -20)" || true
      log_error "  🔴 $dst 与模板不一致（模板 ${rsha:0:12} / 现网 ${psha:0:12}）"
      log_error "     差异行数：$(printf '%s\n' "$dlines" | grep -cE '^[+-][^+-]' || true) 行；摘要（前 20 行）："
      while IFS= read -r dl; do log_error "       $dl"; done <<< "$dlines"
    fi
  done
  fi

  if [ "$drift" -ne 0 ]; then
    if [ "${NGINX_AUDIT_SKIP:-0}" = "1" ]; then
      log_warn "已按 NGINX_AUDIT_SKIP=1 放行（＝老板授权本批不带 nginx 变更）"
      return 0
    fi
    die "nginx 配置漂移：模板与现网不一致。处置只有两条，均需老板授权——
  ① 推送现网：对报漂移的那一对按 pairs 落点名拷——sudo cp \"$GIT_DIR/<仓库源件>\" \"$NGINX_CONF_DIR/<现网件名>\" && sudo nginx -t && sudo nginx -s reload；
  ② 本批确实不涉及 nginx、授权放行：NGINX_AUDIT_SKIP=1 bash scripts/deploy-ecs.sh deploy。
  本脚本绝不自动 cp / reload（那是生产写）。"
  fi
  log_info "nginx 对账通过"
}

# ---------- main ----------
main() {
  local cmd="${1:-}"
  shift || true

  # 加锁在 dispatch 之前：deploy 与 rollback 都会动 releases/ 软链和活库，二者之间也要互斥
  # （rollback 撞 deploy ＝ 用 restore 抹掉对方刚跑完的 migration）。只读子命令
  # （list/doctor/nginx-audit/help）不加锁，免得把「看一眼」变成「排队」。
  case "$cmd" in
    deploy|rollback)
      DEPLOY_LOCK_DESC="deploy-ecs.sh $cmd"
      deploy_lock_acquire "$ECS_DEPLOY_LOCK_DIR" || exit 1
      trap 'deploy_lock_release' EXIT
      trap 'deploy_lock_release; trap - EXIT; exit 130' INT TERM
      ;;
  esac

  case "$cmd" in
    init)     cmd_init "$@" ;;
    deploy)   cmd_deploy "$@" ;;
    rollback) cmd_rollback "$@" ;;
    list)     cmd_list "$@" ;;
    doctor)   cmd_doctor "$@" ;;
    nginx-audit) cmd_nginx_audit "$@" ;;
    ""|--help|-h|help) usage ;;
    *) die "未知命令: $cmd (bash scripts/deploy-ecs.sh --help)" ;;
  esac
}

main "$@"
