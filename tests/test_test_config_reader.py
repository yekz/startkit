# -*- coding: utf-8 -*-
"""test_config.py 配置读取模块单元测试。

覆盖场景：
- 配置文件缺失 → fail-safe 全 enabled
- JSON 格式损坏 → fail-safe 全 enabled + 警告
- suite 级 enabled=false → 该系统全部跳过
- files map 级 enabled=false → 仅该文件跳过
- files map 中无某文件 → 默认 enabled（新文件自动执行）
- filter_files 过滤
"""
import json
import os
import sys
import tempfile

import pytest

# 将 scripts/ 加入 import 路径
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
from test_config import load_config, is_enabled, filter_files, CONFIG_FILE  # noqa: E402


@pytest.fixture
def _work_with_config(monkeypatch, tmp_path):
    """辅助 fixture：在临时目录创建 config.json 并 monkeypatch CONFIG_FILE 指向它。"""
    def _make(content_dict):
        f = tmp_path / "test.config.json"
        f.write_text(json.dumps(content_dict, ensure_ascii=False), encoding="utf-8")
        monkeypatch.setattr("test_config.CONFIG_FILE", str(f))
        return f
    return _make


# ============================================================
# load_config 测试
# ============================================================

class TestLoadConfig:
    def test_missing_file_returns_default(self, tmp_path, monkeypatch):
        """配置文件不存在 → 返回默认配置（全系统 enabled）。"""
        monkeypatch.setattr("test_config.CONFIG_FILE", str(tmp_path / "nonexistent.json"))
        cfg = load_config()
        assert cfg["version"] == 1
        assert cfg["pytest"]["enabled"] is True
        assert cfg["japa"]["enabled"] is True
        assert cfg["node_test"]["enabled"] is True
        assert cfg["vitest"]["enabled"] is True

    def test_malformed_json_returns_default(self, tmp_path, monkeypatch):
        """JSON 损坏 → 返回默认配置 + 不抛异常。"""
        f = tmp_path / "bad.json"
        f.write_text("{ not valid json", encoding="utf-8")
        monkeypatch.setattr("test_config.CONFIG_FILE", str(f))
        # 不应抛异常
        cfg = load_config()
        assert cfg["pytest"]["enabled"] is True

    def test_valid_config_loaded(self, _work_with_config):
        """合法 JSON → 正确加载。"""
        cfg_dict = {
            "version": 1,
            "pytest": {"enabled": True, "files": {"test_a.py": True}},
            "japa": {"enabled": False, "files": {}},
        }
        _work_with_config(cfg_dict)
        cfg = load_config()
        assert cfg["pytest"]["enabled"] is True
        assert cfg["japa"]["enabled"] is False
        assert cfg["pytest"]["files"]["test_a.py"] is True


# ============================================================
# is_enabled 测试
# ============================================================

class TestIsEnabled:
    def test_missing_config_file_all_enabled(self, tmp_path, monkeypatch):
        """配置缺失 → 所有文件 enabled。"""
        monkeypatch.setattr("test_config.CONFIG_FILE", str(tmp_path / "nonexistent.json"))
        assert is_enabled("pytest", "test_x.py") is True
        assert is_enabled("japa", "auth.spec.ts") is True

    def test_suite_disabled_all_files_skipped(self, _work_with_config):
        """suite.enabled=false → 该系统所有文件跳过。"""
        _work_with_config({
            "version": 1,
            "pytest": {"enabled": False, "files": {"test_a.py": True}},
        })
        # 即使 files 里标了 true，suite 级 false 优先
        assert is_enabled("pytest", "test_a.py") is False
        assert is_enabled("pytest", "test_other.py") is False

    def test_file_disabled_individually(self, _work_with_config):
        """suite enabled + 单个文件 false → 仅该文件跳过。"""
        _work_with_config({
            "version": 1,
            "pytest": {"enabled": True, "files": {"test_slow.py": False, "test_fast.py": True}},
        })
        assert is_enabled("pytest", "test_slow.py") is False
        assert is_enabled("pytest", "test_fast.py") is True
        # 未配置的新文件 → 默认 enabled
        assert is_enabled("pytest", "test_new.py") is True

    def test_unknown_system_defaults_enabled(self, _work_with_config):
        """配置里没有的 system key → 默认 enabled。"""
        _work_with_config({
            "version": 1,
            "pytest": {"enabled": True, "files": {}},
        })
        # node_test 未配置 → 应该也 enabled
        assert is_enabled("node_test", "some.test.js") is True


# ============================================================
# filter_files 测试
# ============================================================

class TestFilterFiles:
    def test_filters_disabled_files(self, _work_with_config):
        """从文件列表中过滤掉 disabled 的。"""
        _work_with_config({
            "version": 1,
            "pytest": {"enabled": True, "files": {"test_a.py": False, "test_b.py": True}},
        })
        result = filter_files("pytest", ["test_a.py", "test_b.py", "test_c.py"])
        # test_a 被过滤；test_b 保留；test_c 未配置默认保留
        assert result == ["test_b.py", "test_c.py"]

    def test_suite_disabled_returns_empty(self, _work_with_config):
        """suite.enabled=false → 返回空列表。"""
        _work_with_config({
            "version": 1,
            "pytest": {"enabled": False, "files": {"test_a.py": True}},
        })
        result = filter_files("pytest", ["test_a.py", "test_b.py"])
        assert result == []

    def test_missing_config_all_pass(self, tmp_path, monkeypatch):
        """配置缺失 → 全部文件通过。"""
        monkeypatch.setattr("test_config.CONFIG_FILE", str(tmp_path / "nonexistent.json"))
        files = ["test_a.py", "test_b.py"]
        assert filter_files("pytest", files) == files
