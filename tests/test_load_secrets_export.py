# -*- coding: utf-8 -*-
"""`scripts/load-secrets.py` 的 export 语句必须可被 shell 安全解析（2026-09-19 建）。

背景：该脚本无参数时打印 `export K=V` 供 `eval "$(python3 scripts/load-secrets.py)"`
注入环境（ECS 侧 server 进程 / 运维脚本用）。原实现直接 f-string 拼值
（`print(f"export {k}={v}")`），值一旦含空格、`&`、引号、`#`、`$` 等 shell 元字符，
`eval` 就会**截断值并把后半截当命令执行**（例：口令 `a b&c` → 只导出 `a`，并后台起一个
叫 `b&c` 的空任务）。口令/模板 ID 由人工在 gitignored `canon.secrets.yaml` 里维护，
元字符并非假想场景。

守卫项：
  E1：每行 export 经 `shlex.split` 必须恰好两 token（`export` 与 `K=V`），且 V 逐字等于原值。
  E2：真起一个 bash 做 `eval` 回环，环境变量必须拿到逐字原值（防「结构对但语义错」）。
  E3（防空壳）：把未加引号的错误写法喂给同一断言，必须红。
"""
import contextlib
import importlib.util
import io
import os
import shlex
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(ROOT, "scripts", "load-secrets.py")

# 刻意覆盖的空格与 shell 元字符（不含反引号/命令替换，测试本身不得执行任何命令）
SENTINELS = {
    "qwen": {
        "apiKey": "sk-sentinel a&b 'c' \"d\" #e $NOT_A_REAL_ENV_VAR_XYZ",
    },
    "feishu": {"webhookUrl": "https://open.feishu.cn/send?key=1&x=2"},
    "wechat": {"appId": "wx Sentinel"},
}
EXPECTED = {
    "QWEN_API_KEY": SENTINELS["qwen"]["apiKey"],
    "FEISHU_WEBHOOK": SENTINELS["feishu"]["webhookUrl"],
    "WECHAT_APPID": SENTINELS["wechat"]["appId"],
}


def _load_script_module():
    spec = importlib.util.spec_from_file_location("app_load_secrets", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _emit_exports(monkeypatch, tmp_path):
    """把脚本的密钥源指向临时哨兵文件，跑一次「无参数打印 export」模式，返回 stdout。"""
    import yaml

    secrets = tmp_path / "canon.secrets.yaml"
    secrets.write_text(yaml.safe_dump({"secrets": SENTINELS}, allow_unicode=True),
                       encoding="utf-8")

    mod = _load_script_module()
    monkeypatch.setattr(mod, "SECRETS_PATH", str(secrets))
    monkeypatch.setattr(mod, "CANON_PATH", str(tmp_path / "absent-canon.yaml"))
    monkeypatch.setattr(sys, "argv", [SCRIPT])

    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(io.StringIO()):
        rc = mod.main()
    assert rc == 0, "脚本无参数模式应正常退出（rc=%s）" % rc
    return buf.getvalue()


def _assert_roundtrip(text):
    """E1+E2：逐行结构校验 + 真 bash eval 回环。"""
    lines = [ln for ln in text.splitlines() if ln.strip()]
    assert lines, "脚本未输出任何 export 行"
    pairs = {}
    for ln in lines:
        toks = shlex.split(ln)
        assert len(toks) == 2, "export 行被 shell 解析成 %d 段（值未加引号）：%r" % (
            len(toks), ln)
        verb, assign = toks
        assert verb == "export", "首 token 应为 export，实得 %r" % verb
        k, _, v = assign.partition("=")
        pairs[k] = v

    for k, want in EXPECTED.items():
        assert k in pairs, "缺少变量 %s（哨兵值应被导出）" % k
        assert pairs[k] == want, "E1 结构解析值失真：%r ≠ %r" % (pairs[k], want)

    # E2：交给真 bash，断言落进环境的逐字值
    probe = 'eval "$(cat)"\n' + "".join(
        'printf "%s\\n" "$' + k + '"\n' for k in EXPECTED
    )
    out = subprocess.run(
        ["bash", "-c", probe],
        input="\n".join(lines), capture_output=True, text=True, timeout=30,
    )
    got = out.stdout.splitlines()
    assert out.returncode == 0, "bash eval 失败：%s" % out.stderr
    assert got == [EXPECTED[k] for k in EXPECTED], (
        "E2 shell 回环值失真（疑未加引号被截断）：got=%r want=%r"
        % (got, [EXPECTED[k] for k in EXPECTED])
    )


@pytest.mark.skipif(
    os.name != "posix",
    reason="POSIX-only：E2 断言交真 bash `eval \"$(cat)\"` 回环校验单引号转义，Windows bash 语义不等价",
)
def test_export_lines_survive_shell_eval(tmp_path, monkeypatch):
    """E1+E2：真实脚本输出的 export 行必须原样穿过 shell。"""
    _assert_roundtrip(_emit_exports(monkeypatch, tmp_path))


def test_detector_catches_unquoted_output():
    """E3：未加引号的错误写法必须被同一断言判红（防空壳）。"""
    bad = "export QWEN_API_KEY=%s\n" % EXPECTED["QWEN_API_KEY"]
    with pytest.raises(AssertionError):
        _assert_roundtrip(bad)
