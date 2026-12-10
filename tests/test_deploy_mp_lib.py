"""deploy-mp.sh 发布守卫测试（P1 缺陷 2026-08-24 登记 docs/system/待办.md）。

背景：微信开发者工具 CLI 上传遇到 wxml 编译错误（如「Bad attr wx:else」）时**退出码仍为 0**
且不写 --info-output 产物文件 → 仅凭退出码会把失败误判为成功 → deploy.sh 误回写版本号
+ 刷新基线。修正见 scripts/lib/deploy-mp.sh 的 deploy_mp_cli_success（退出码 + info 产物
存在性双校验）。

本测试：
  1. deploy_mp_cli_success 四象限行为（含「rc=0 但 info 缺失 = 假成功」必须判失败）；
  2. 防空壳守卫：deploy.sh 必须真的 source 库，且 upload/preview 两条链都用了双校验
     （防「库修好了但脚本没接线」的假绿）；
  3. 通道次序守卫：上传／预览按平台取默认通道（Windows＝HTTP 优先、macOS＝CLI 优先，
     2026-10-08 老板令），次序单源 `mp_channel_order()`，两通路均未成须 fail-closed。
"""
import os
import re
import shlex
import shutil
import subprocess
import sys

import pytest

import pytest

from _arch_util import ROOT

_LIB = os.path.join(ROOT, "scripts", "lib", "deploy-mp.sh")
_DEPLOY = os.path.join(ROOT, "scripts", "deploy.sh")


def _call(rc, info):
    """在隔离 bash 里 source 库并调用 deploy_mp_cli_success，返回退出码。

    用 env -i 干净环境：沙箱 safe-bin shim 会污染内置 echo 的 UTF-8 输出字节
    （全角字符首字节被吃），导致 subprocess text 解码失败——干净环境免疫。
    """
    script = "source '%s'; deploy_mp_cli_success %s '%s'" % (_LIB, rc, info)
    r = subprocess.run(
        ["env", "-i", "HOME=" + os.path.expanduser("~"),
         "PATH=/usr/bin:/bin", _bash_exe(), "-c", script],
        capture_output=True, text=True, timeout=30,
    )
    return r.returncode, (r.stdout + r.stderr)


def _assert_rc(expect, rc, out):
    assert rc == expect, (
        "deploy_mp_cli_success(%s) 返回 %s，期望 %s\n输出：%s" % (rc, rc, expect, out)
    )


def test_mp_success_rc0_with_info_file(tmp_path):
    """rc=0 且 info 产物存在 → 成功。"""
    info = tmp_path / "upload-info.json"
    info.write_text('{"size": {"total": 100}}', encoding="utf-8")
    rc, out = _call(0, info)
    _assert_rc(0, rc, out)


def test_mp_fake_success_rc0_missing_info(tmp_path):
    """rc=0 但 info 产物缺失 = 微信 CLI 假成功（本次 P1 缺陷主场景）→ 必须判失败。"""
    info = tmp_path / "missing-info.json"  # 不存在
    rc, out = _call(0, info)
    _assert_rc(1, rc, out)
    assert "fake success" in out, "失败信息应提示 fake success 以利排障：\n" + out


def test_mp_fail_nonzero_rc(tmp_path):
    """rc 非 0（真实 CLI 报错）→ 失败。"""
    info = tmp_path / "upload-info.json"
    info.write_text("{}", encoding="utf-8")
    rc, out = _call(1, info)
    _assert_rc(1, rc, out)


def test_mp_fail_nonzero_rc_missing_info(tmp_path):
    """rc 非 0 且 info 缺失 → 失败（双条件都不满足）。"""
    info = tmp_path / "missing-info.json"
    rc, out = _call(1, info)
    _assert_rc(1, rc, out)


def test_deploy_sh_sources_lib_and_uses_guard():
    """防空壳：deploy.sh 必须真的 source 公共库，且 upload/preview 都调用双校验。"""
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    # ① source 挂载
    assert "source \"$REPO_ROOT/scripts/lib/deploy-mp.sh\"" in src, \
        "deploy.sh 未 source scripts/lib/deploy-mp.sh（假绿风险）"
    assert os.path.exists(_LIB), "scripts/lib/deploy-mp.sh 不存在"
    # ② upload 链接线：先采集退出码再双校验
    assert 'deploy_mp_cli_success "$rc" "$info"' in src, \
        "upload_experience 未使用 deploy_mp_cli_success 双校验（拍摄链丢失）"
    # ③ preview 链接线
    assert 'deploy_mp_cli_success "$rc" "$info"' in src, \
        "preview_experience 未使用 deploy_mp_cli_success 双校验（预览链丢失）"
    assert src.count("deploy_mp_cli_success") >= 3, \
        "deploy.sh 中 deploy_mp_cli_success 出现次数异常（应 source 注释+upload+preview 等处 ≥3）"


def test_compute_sha_excludes_tool_noise():
    """防空壳：compute_sha 必须排除本地工具噪音文件（否则跑测试后 dry-run 误判 UPLOAD/部署）。

    P2 修正（2026-08-24）：miniprogram/tsconfig.sim.json（测试 harness 每次重写）/
    project.private.config.json（微信 IDE 私有配置）/.DS_Team（macOS 元数据）在 find 扫描
    工作树时被计入 sha → 聚合基线在无源码变更时漂移，dry-run 误判 UPLOAD/部署。
    注意不能按「git 跟踪态」整体排除（admin-web/.env.production 等被 ignore 的部署参数必须参与）。
    """
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    # 找 compute_sha 函数体（到下一个 '}' 前的完整段）
    start = src.index("compute_sha()")
    brace = src.index("{", start)
    # 同缩进函数结束：找下一个 "\n}\n" 层级的闭括号（简化：取到 sha_mp 定义前）
    end = src.index("sha_mp()", start)
    body = src[start:end]
    for noise in ("tsconfig.sim.json", "project.private.config.json", ".DS_Team"):
        assert "! -name '%s'" % noise in body, \
            "compute_sha 未排除工具噪音 %s（跑测试后 dry-run 会误判 UPLOAD/部署）" % noise
    # 防「按 git 跟踪态整体排除」的错误修法：不得出现 files-from/check-ignore 之类整体忽略
    assert "check-ignore" not in body, "compute_sha 不得按 git 跟踪态整体排除（会漏算 .env.production 等部署参数）"


def test_update_canon_no_project_state_dependency():
    """防空壳：deploy.sh 升体验版号后不再依赖/改写 PROJECT_STATE.md（2026-08-25 废弃）。

    历史：部署升号后曾靠自动给 PROJECT_STATE.md 上一条部署记录补「（此前版本）」豁免词
    避免 canon 漂移误拦（#13/#15 踩坑）。2026-08-25 起版本号语义守卫（validate_canon
    version_fact）已让旧版本号默认豁免，PROJECT_STATE.md 整体废弃（部署历史 = git log），
    deploy.sh 不得再引用或补注该文件。本用例防假绿：若未来有人把补注逻辑接回来必被拦。
    """
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    # ① 不得再出现 PROJECT_STATE 补注逻辑
    assert "PROJECT_STATE.md 上一条部署记录已补" not in src, \
        "deploy.sh 残留 PROJECT_STATE 补注逻辑（该文件已废弃）"
    assert "PROJECT_STATE.md" not in src, \
        "deploy.sh 仍引用 PROJECT_STATE.md（应依赖 git log / 语义守卫）"
    # ② 升版本号 / lastCommit / lastUploadDate 回写 canon.d/deploy.yaml 的核心逻辑仍在
    assert "currentExperienceVersion:" in src, \
        "deploy.sh 升版本号回写 canon.d/deploy.yaml 逻辑丢失（假绿风险）"


def _auto_desc_body():
    """现摘 deploy.sh 里 auto_desc 的函数体（禁复制粘贴，防测试与脚本漂移）。"""
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    start = src.index("auto_desc() {")
    return src[start:src.index("\n}\n", start) + 3]


def _run_auto_desc(tmp_path, subject):
    """在隔离 bash 里跑现摘的 auto_desc 主体。

    git 用 bash function 打桩（只喂 log 的 subject），故不依赖真仓库／网络；cwd 落在空目录，
    让 canon.d/deploy.yaml 基线读不到、走「最近提交」分支。返回 subprocess CompletedProcess
    （bytes 输出，供调用方做**严格** UTF-8 解码）。
    """
    script = (
        'git() { if [ "$1" = log ]; then printf \'%s\' "$FAKE_SUBJECT"; fi; }\n'
        "PY=" + shlex.quote(sys.executable) + "\n" + _auto_desc_body() + "\nauto_desc\n"
    )
    return subprocess.run(
        ["env", "-i", "HOME=" + os.path.expanduser("~"), "PATH=/usr/bin:/bin",
         "FAKE_SUBJECT=" + subject, _bash_exe(), "-c", script],
        capture_output=True, cwd=str(tmp_path), timeout=60,
    )


def test_auto_desc_truncates_by_character_not_byte(tmp_path):
    """回归守卫（2026-09-30 P2）：auto_desc 的防御性截断必须按 Unicode 字符，不得用 `cut -c`。

    现象：`cut -c1-100` 在 macOS/BSD 上数的是**字节**且不吃 locale（旧行内注释自称「UTF-8 安全」是错的），
    中文 subject 会在三字节序列中间落刀 → 输出含落单引导字节 → 下游 `wx_http_query` 的
    `urllib.parse.quote()` 抛 UnicodeEncodeError ⇒ HTTP 上传通路恒崩、静默降级 CLI 且体验版变更说明丢失。
    判据：全角中文长 subject 下，截断输出必须**严格** UTF-8 可解、恰 100 字符、且不等于原文。
    """
    subject = "调拨与借用列表缺省店视图" * 20  # 260 字符 / 780 字节，必触发截断
    r = _run_auto_desc(tmp_path, subject)
    assert r.returncode == 0, "auto_desc 退出码非 0：" + r.stderr.decode("utf-8", "replace")
    raw = r.stdout
    if raw.endswith(b"\n"):
        raw = raw[:-1]  # 消费点 desc="$(auto_desc)" 会剥掉命令替换的尾换行（旧 cut 实现正是靠它补的尾 \n）
    try:
        out = raw.decode("utf-8")  # 严格解码：切在多字节中间必在此抛
    except UnicodeDecodeError as e:
        raise AssertionError(
            "auto_desc 输出不是合法 UTF-8（截断按字节切的，末字节=%r）：%s"
            % (raw[-6:], e)
        )
    assert out and out != subject, "auto_desc 未截断超长描述（原样回传：%r）" % (out[:40],)
    assert len(out) == 100, "auto_desc 截断长度应为 100 字符，实际 %d 字符" % len(out)
    # 防空壳：截断的**可执行语句**里不得出现按字节的 cut（注释里点名该坑是允许的；
    # 同族 3 处 cut -c 在 deploy-ecs.sh、输入纯 hex sha，切不坏，不在此闸内）
    code = "\n".join(l for l in _auto_desc_body().splitlines() if not l.lstrip().startswith("#"))
    assert "cut -c" not in code, "auto_desc 仍用 cut -c 截断中文描述（字节截断会切断多字节字符）"


def test_auto_desc_keeps_short_desc_intact(tmp_path):
    """正例对照：未超 100 字符的描述不得被截断逻辑改动（只削超长，不动短串）。"""
    r = _run_auto_desc(tmp_path, "fix(报表): 单行主题")
    assert r.returncode == 0
    assert r.stdout.decode("utf-8").rstrip("\n") == "fix(报表): 单行主题"


def _mp_leg_body(fn):
    """现摘 deploy.sh 里某一 MP 通路函数体（禁复制粘贴，防测试与脚本漂移）。"""
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    start = src.index(fn + "() {")
    return src[start:src.index("\n}\n", start) + 3]


# MP 上传／预览的通道次序守卫
# 实测成因（同日 1.0.43 两趟失败日志与工具侧 WeappLog 逐条对账）：发布工程落在
#   scripts/tmp/<worktree> 时，开发者工具对每次上传都开**新的临时工程窗口**
#   （`openProjectWindow … alreadyImported:false isTemp:true`，当日 9/9 条；主树发布窗
#   ～10-07 为 0 条）⇒ 每次上传都是冷编译；实例挂满 12 个工程窗口时工具报
#   `checkPluginInfo fail with error: timeout` / `routeTo appLaunch timeout` 并 SIGTERM 掉编译子进程
#   ⇒ CLI 侧 compile_start Timeout（rc=0 假成功）、HTTP 侧异步任务被回收。
#   主树窗口热时 /v2/upload 直接回同步 success、不进轮询＝「以前很快」的形态。
# 裁定沿革： HTTP 优先 →  CLI 优先 →  按平台分（Windows 回 HTTP 优先）。


@pytest.mark.parametrize("is_win,expect", ((1, "http cli"), (0, "cli http")))
def test_mp_channel_order_is_http_first_on_windows_cli_first_otherwise(tmp_path, is_win, expect):
    """次序单源的行为守卫：mp_channel_order 在 Windows 吐 `http cli`、其余平台吐 `cli http`。"""
    body = _mp_leg_body("mp_channel_order")
    rc, out, _ = _run_shell(tmp_path, body + "\nIS_WIN=%d\nmp_channel_order" % is_win)
    assert rc == 0, "mp_channel_order(IS_WIN=%d) 退出码非 0：%s" % (is_win, out)
    assert out.strip() == expect, "IS_WIN=%d 应得 %r，实际 %r" % (is_win, expect, out.strip())


# 分发器 → 通路 helper → 该通路真实调用（upload 与 preview 同形）
_MP_LEGS = {
    "upload_experience": {
        "cli_fn": "upload_via_cli", "http_fn": "upload_via_http",
        "cli_call": "wx_cli upload", "http_call": "wx_http_api /v2/upload",
        "args": '"$version" "$desc" "$info"',
    },
    "preview_experience": {
        "cli_fn": "preview_via_cli", "http_fn": "preview_via_http",
        "cli_call": "wx_cli preview", "http_call": "wx_http_api /v2/preview",
        "args": '"$qr" "$info"',
    },
}


@pytest.mark.parametrize("fn", sorted(_MP_LEGS))
def test_mp_leg_dispatches_over_channel_order_without_loopback(fn):
    """分发器只认 mp_channel_order 的次序；两条通路各自实调；禁互相回落；均未成须 fail-closed。"""
    spec = _MP_LEGS[fn]
    body = _mp_leg_body(fn)
    # ① 次序取自单源函数，分发器内禁写死先后
    assert 'order="$(mp_channel_order)"' in body, "%s 未从 mp_channel_order 取通道次序" % fn
    assert "for ch in $order; do" in body, "%s 未按次序循环派发" % fn
    # ② 两条通路 helper 都在派发环里
    for key in ("cli_fn", "http_fn"):
        assert '%s %s' % (spec[key], spec["args"]) in body, \
            "%s 未派发 %s" % (fn, spec[key])
    # ③ 通路 helper 里是真实调用（按行尾**单**枚续行符精确匹配＝防「把命令改名/挪走」被子串蒙过）
    cli_body = _mp_leg_body(spec["cli_fn"])
    assert re.search(r"^\s*%s \\$" % re.escape(spec["cli_call"]), cli_body, re.M), \
        "%s 里找不到以续行形式发起的 `%s` 调用" % (spec["cli_fn"], spec["cli_call"])
    assert spec["http_call"] in _mp_leg_body(spec["http_fn"]), \
        "%s 里 %s 通路丢失" % (spec["http_fn"], spec["http_call"])
    # ③b HTTP 通路的端口冷判前置：`.ide` 只在开发者工具进程运行时存在 ⇒ 未命中须先预热再判不可用
    #   （实跑：工具冷着时 HTTP 首轮恒「端口未命中」，CLI 预热打出 11218 后 .ide 才落盘）
    http_body = _mp_leg_body(spec["http_fn"])
    assert "wx_cli_preheat" in http_body and \
        http_body.index("wx_cli_preheat") < http_body.index("本通路不可用"), \
        "%s 未先把服务端口预热起来就判「本通路不可用」（工具冷启时 HTTP 永远走不到）" % spec["http_fn"]
    # ④ 禁成环：任一通路 helper 不得再指回另一条通路（派发只归分发器）
    assert spec["http_fn"] not in cli_body and spec["cli_fn"] not in _mp_leg_body(spec["http_fn"]), \
        "%s 的两条通路互指成环（换通路只由分发器决定）" % fn
    # ⑤ fail-closed：两条通路均未成必须显式失败（禁走到最后静默 return 0）
    assert body.rstrip().endswith("return 1\n}"), \
        "%s 末尾未对「CLI 与 HTTP 两条通路均未成功」fail-loud（禁静默成功）" % fn

# ============================================================================
# HTTP 兜底异步任务轮询（真因收口）
#
# 现场：MP 1.0.30 连败两趟，日志末行恒为
#   !! [MP] 任务失败/超时: {"error":"task not found or result has expired"}
#   （run1 异步任务 #18、run2 异步任务 #2，两次同形）
# 真因：wx_http_wait_task 的 t 形参带一个 ** 抓包时刻的死 token 常量**
#   （t="${2:-1787821626900}"，git log -S 定位＝1f777a37b），而两个调用点
#   （upload / preview 的 303 分支）只传 task_id、从不把 303 体里真实回带的
#   ?t=<token> 传进来。于是首帧必以「任务号 + 一个月前的 token」查询，
#   开发者工具侧按 (id, t) 对账 → 恒回 "task not found or result has expired"
#   → 被 *'"error"'* 分支当终态直接判失败。**异步分支自 从未成立过**；
#   工程热（CLI 刚编译完）时 /v2/upload 走同步 success、不进轮询，所以「以前很顺畅」。
# ============================================================================

_TOKEN = "1777000000000"  # 桩体里 303 回带的真实 token（非脚本内任何常量）


def _shell_fn_body(name):
    """现摘 deploy.sh 里指定 shell 函数体（禁在测试里复制实现，防漂移）。"""
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    start = src.index(name + "() {")
    return src[start:src.index("\n}\n", start) + 3]


def _bash_exe():
    """bash 的绝对路径。

    这些用例用 `env -i` 起干净环境，PATH 里只有 curl 打桩目录与 /usr/bin:/bin。
    Windows 上 `env` 解析 `bash` 不认 MSYS 的 /usr/bin，直接报
    「env: failed to run command 'bash': No such file or directory」(rc=127)。
    因此**必须用绝对路径**调用 bash —— 打桩目录仍靠 PATH 生效。
    """
    found = shutil.which("bash")
    if not found:
        pytest.fail("本组用例需要 bash（Git Bash / WSL / Linux 均可），当前 PATH 里没有")
    return found


def _run_shell(tmp_path, script, bodies=None):
    """隔离 bash 跑 script：curl 打桩（按调用次序吐 bodies/*.txt，并把 URL 记到 curl.log）。"""
    stub_dir = tmp_path / "bin"
    stub_dir.mkdir()
    stub = stub_dir / "curl"
    stub.write_text(
        "#!/usr/bin/env bash\n"
        'url="${@: -1}"\n'
        'printf \'%s\n\' "$url" >> "$CURL_LOG"\n'
        'n=$(grep -c . "$CURL_LOG")\n'
        'f="$BODIES/resp-$n.txt"\n'
        '[ -f "$f" ] && cat "$f"\n',
        encoding="utf-8",
    )
    stub.chmod(0o755)
    (tmp_path / "bodies").mkdir()
    if bodies:
        for i, body in enumerate(bodies, start=1):
            (tmp_path / "bodies" / ("resp-%d.txt" % i)).write_text(body, encoding="utf-8")
    r = subprocess.run(
        ["env", "-i", "HOME=" + os.path.expanduser("~"),
         "PATH=%s:/usr/bin:/bin" % stub_dir,
         "CURL_LOG=%s" % (tmp_path / "curl.log"),
         "BODIES=%s" % (tmp_path / "bodies"),
         "WX_HTTP_PORT=11218",
         _bash_exe(), "-c", script],
        capture_output=True, text=True, timeout=60,
    )
    log = tmp_path / "curl.log"
    urls = log.read_text(encoding="utf-8").splitlines() if log.exists() else []
    return r.returncode, (r.stdout + r.stderr), urls


def test_http_task_ref_parses_id_and_token(tmp_path):
    """303 体里 task_id 与 t 必须成对解出（缺任何一枚都不能去轮询）。"""
    body = "See Other. Redirecting to /v2/taskresult/18?t=" + _TOKEN
    rc, out, _ = _run_shell(
        tmp_path,
        _shell_fn_body("wx_http_task_ref") + "\nwx_http_task_ref '%s'" % body,
    )
    assert rc == 0, "wx_http_task_ref 未能从 303 体解出引用：%s" % out
    assert out.split() == ["18", _TOKEN], "应解出 (task_id, t) 两枚，实际：%r" % out


def test_http_task_ref_rejects_tokenless_body(tmp_path):
    """反例：体里没有 t → 必须非 0 退出（禁退化成猜 token）。"""
    rc, out, urls = _run_shell(
        tmp_path,
        _shell_fn_body("wx_http_task_ref") +
        "\nwx_http_task_ref 'See Other. Redirecting to /v2/taskresult/18' || echo PARSE_FAIL",
    )
    assert "PARSE_FAIL" in out, "缺 token 的 303 体被当成可轮询引用（应判解析失败）"
    assert urls == [], "解析阶段不应发出任何网络请求：%s" % urls


def test_wait_task_refuses_missing_token(tmp_path):
    """fail-closed：不传 token 时不得拿任何常量去查询（本条锁死 2026-10-06 真因）。"""
    rc, out, urls = _run_shell(
        tmp_path,
        _shell_fn_body("wx_http_wait_task") + "\nwx_http_wait_task 18 || echo NO_TOKEN_REFUSED",
    )
    assert rc == 0, "桩脚本自身应跑通：%s" % out
    assert "NO_TOKEN_REFUSED" in out, "缺 token 却返回了 0（假绿）：%s" % out
    assert urls == [], "缺 token 仍发出了轮询请求：%s" % urls


def test_wait_task_uses_passed_token(tmp_path):
    """正例：传入的 token 必须原样出现在轮询 URL 上，且 success 体判成功。"""
    rc, out, urls = _run_shell(
        tmp_path,
        _shell_fn_body("wx_http_wait_task") +
        "\nwx_http_wait_task 18 %s && echo OK $WX_HTTP_TASK_RESULT" % _TOKEN,
        bodies=['{"success":true,"size":{"total":1}}'],
    )
    assert rc == 0, "wx_http_wait_task 应判成功：%s" % out
    assert urls and "t=%s" % _TOKEN in urls[0], "首帧未使用传入 token：%s" % urls
    assert "OK" in out, "终态未回传 WX_HTTP_TASK_RESULT：%s" % out


def test_deploy_sh_has_no_dead_token_constant_and_call_sites_pass_token():
    """根因闸：① 脚本内禁残留 2026-08-27 那次抓包的死 token 默认值；
    ② upload/preview 两个轮询调用点都必须把 token 一并传进 wx_http_wait_task。"""
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    assert "1787821626900" not in src, \
        "deploy.sh 残留 2026-08-27 抓包时刻的死 token（异步轮询首帧必被工具侧判 expired）"
    calls = re.findall(r'wx_http_wait_task\s+"?\$?task_id"?\s*([^\n]*)', src)
    assert calls, "deploy.sh 未找到 wx_http_wait_task 调用点（接线丢失，本闸失去意义）"
    for tail in calls:
        first_arg = tail.strip()
        assert first_arg and not first_arg.startswith(")"), \
            "调用点只传了 task_id、未传 token：%r" % tail
        assert "$t" in first_arg or "_t" in first_arg, \
            "调用点第二参数不是 token 变量：%r" % tail
