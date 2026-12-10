# -*- coding: utf-8 -*-
"""sync_test_config.py 自动维护脚本的单元测试。

覆盖场景：
- 自动扫描 pytest/Japa/node_test/vitest 文件
- 新增测试文件 → 自动补入 files map（默认 true）
- --dry-run 只打印 diff 不修改
- --prune 删除磁盘上不存在的旧条目
- 空仓库扫描 → 生成合法空配置
"""
import json
import os
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import sync_test_config as stc  # noqa: E402


@pytest.fixture
def _mock_repo(tmp_path, monkeypatch):
    """在 tmp_path 下创建模拟仓库结构。"""
    # 创建测试文件
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests" / "test_a.py").write_text("def test_x(): pass\n")
    (tmp_path / "tests" / "test_b.py").write_text("def test_y(): pass\n")
    (tmp_path / "tests" / "conftest.py").write_text("")
    (tmp_path / "tests" / "_arch_util.py").write_text("")

    (tmp_path / "server").mkdir()
    (tmp_path / "server" / "tests").mkdir()
    (tmp_path / "server" / "tests" / "auth.spec.ts").write_text("")
    (tmp_path / "server" / "tests" / "health.spec.ts").write_text("")

    # monkeypatch ROOT 指向 tmp_path
    monkeypatch.setattr(stc, "ROOT", str(tmp_path))
    monkeypatch.setattr(stc, "CONFIG_FILE", str(tmp_path / "test.config.json"))
    return tmp_path


class TestScanTests:
    def test_scan_pytest_files(self, _mock_repo):
        files = stc.scan_pytest(str(_mock_repo))
        assert "test_a.py" in files
        assert "test_b.py" in files
        # conftest 和 _arch_util 应排除
        assert "conftest.py" not in files
        assert "_arch_util.py" not in files

    def test_scan_japa_files(self, _mock_repo):
        files = stc.scan_japa(str(_mock_repo))
        assert "auth.spec.ts" in files
        assert "health.spec.ts" in files


class TestSyncConfig:
    def test_creates_default_config_when_missing(self, _mock_repo):
        """配置文件不存在 → 创建含扫描到文件的新配置。"""
        assert not os.path.exists(stc.CONFIG_FILE)
        result = stc.sync_config(dry_run=False)
        assert os.path.exists(stc.CONFIG_FILE)
        with open(stc.CONFIG_FILE, encoding="utf-8") as f:
            cfg = json.load(f)
        # pytest 系统应包含扫描到的文件
        assert cfg["pytest"]["files"]["test_a.py"] is True
        assert cfg["pytest"]["files"]["test_b.py"] is True
        # conftest 不在
        assert "conftest.py" not in cfg["pytest"]["files"]
        # japa 同
        assert cfg["japa"]["files"]["auth.spec.ts"] is True

    def test_dry_run_no_modify(self, _mock_repo):
        """dry-run=True → 不创建/修改配置文件。"""
        result = stc.sync_config(dry_run=True)
        assert not os.path.exists(stc.CONFIG_FILE)
        # 但应该报告新增数量
        assert result["added"] > 0

    def test_cli_check_mode_is_read_only(self, _mock_repo, monkeypatch, capsys):
        """`--check` 是只读体检：必须与 --dry-run 同样不落盘（2026-09-30 修前的 bug——
        它照写注册表，一次「查漂移」就 +286 条目），且缺条目时退出码 1。"""
        monkeypatch.setattr(sys, "argv", ["sync_test_config.py", "--check"])
        assert stc.main() == 1
        assert not os.path.exists(stc.CONFIG_FILE)
        assert "新增" in capsys.readouterr().out

    def test_cli_check_mode_passes_when_in_sync(self, _mock_repo, monkeypatch):
        """磁盘与注册表一致时 `--check` 返回 0 且不改文件。"""
        stc.sync_config(dry_run=False)
        before = open(stc.CONFIG_FILE, "rb").read()
        monkeypatch.setattr(sys, "argv", ["sync_test_config.py", "--check"])
        assert stc.main() == 0
        assert open(stc.CONFIG_FILE, "rb").read() == before

    def test_adds_new_files_to_existing_config(self, _mock_repo):
        """已存在配置 + 新增测试文件 → 自动补入。"""
        # 先创建一个只有部分文件的配置
        existing = {
            "version": 1,
            "pytest": {"enabled": True, "files": {"test_a.py": True}},
            "japa": {"enabled": True, "files": {"auth.spec.ts": True}},
            "node_test": {"enabled": True, "files": {}},
            "vitest": {"enabled": True, "files": {}},
        }
        with open(stc.CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(existing, f)
        result = stc.sync_config(dry_run=False)
        assert result["added"] >= 2  # test_b.py + health.spec.ts
        with open(stc.CONFIG_FILE, encoding="utf-8") as f:
            cfg = json.load(f)
        assert cfg["pytest"]["files"]["test_b.py"] is True
        assert cfg["japa"]["files"]["health.spec.ts"] is True

    def test_preserves_existing_disabled_state(self, _mock_repo):
        """已存在的 enabled=false 配置 → 同步后不被覆盖。"""
        existing = {
            "version": 1,
            "pytest": {"enabled": True, "files": {"test_a.py": False, "test_b.py": True}},
            "japa": {"enabled": True, "files": {"auth.spec.ts": True}},
            "node_test": {"enabled": True, "files": {}},
            "vitest": {"enabled": True, "files": {}},
        }
        with open(stc.CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(existing, f)
        stc.sync_config(dry_run=False)
        with open(stc.CONFIG_FILE, encoding="utf-8") as f:
            cfg = json.load(f)
        assert cfg["pytest"]["files"]["test_a.py"] is False  # 保留 disabled

    def test_prune_removes_deleted_files(self, _mock_repo):
        """--prune=True → 删除磁盘上已不存在的配置条目。"""
        existing = {
            "version": 1,
            "pytest": {
                "enabled": True,
                "files": {"test_a.py": True, "test_deleted.py": False, "test_b.py": True},
            },
            "japa": {"enabled": True, "files": {"auth.spec.ts": True}},
            "node_test": {"enabled": True, "files": {}},
            "vitest": {"enabled": True, "files": {}},
        }
        with open(stc.CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(existing, f)
        result = stc.sync_config(dry_run=False, prune=True)
        assert "test_deleted.py" in result["removed"]["pytest"]
        with open(stc.CONFIG_FILE, encoding="utf-8") as f:
            cfg = json.load(f)
        assert "test_deleted.py" not in cfg["pytest"]["files"]

    def test_empty_files_map_defaults(self, _mock_repo):
        """首次创建时，所有新文件的默认值都是 true。"""
        stc.sync_config(dry_run=False)
        with open(stc.CONFIG_FILE, encoding="utf-8") as f:
            cfg = json.load(f)
        for fname, enabled in cfg["pytest"]["files"].items():
            assert enabled is True, f"新文件 {fname} 应为 enabled=true"
        for fname, enabled in cfg["japa"]["files"].items():
            assert enabled is True


class TestRealRepoRegistry:
    """真仓库登记表对提交门禁可见性的对账（2026-09-30 收口「在册却不可见」时加）。

    这三处曾是漂移的温床：套件被 suite.enabled 一刀切禁用、files map 无人消费、
    磁盘新增文件不补登记。断言全部走真实 ROOT/CONFIG_FILE（不用 _mock_repo）。
    """

    def test_真配置与磁盘零漂移(self):
        result = stc.sync_config(dry_run=True)
        assert result["added"] == 0, (
            f"磁盘有 {result['added']} 个测试文件未登记进 test.config.json"
            "（跑 `python scripts/sync_test_config.py --prune` 补齐）"
        )
        assert not result["removed"], (
            f"test.config.json 存在磁盘上已不存在的条目：{result['removed']}"
            "（同上命令清理）"
        )

    def test_node_test_套件启用且文件级开关被门禁消费(self):
        cfg = json.load(open(stc.CONFIG_FILE, encoding="utf-8"))
        nt = cfg["node_test"]
        assert nt["enabled"] is True, (
            "node_test.suite.enabled=false 会让 141 个小程序逻辑 E2E 在 pre-commit 整体隐身"
        )
        assert set(nt["files"]) == stc.scan_node_test(stc.ROOT), (
            "node_test files map 与磁盘 tests/miniprogram/*.test.js 不一致"
        )
        hook = open(
            os.path.join(stc.ROOT, "scripts", "git-hooks", "pre-commit"), encoding="utf-8"
        ).read()
        assert "filter_files('node_test'" in hook, (
            "pre-commit 的 node_test 段未消费 files map —— "
            "文件级 enabled=false 会退化成纯装饰（在册不可见复发）"
        )

    def test_工程流程域名册全部在pytest登记表内(self):
        """K4 降档族（canon.d/test-domains.yaml domains.process.pytest_extra）逐枚必须登记进
        test.config.json 的 pytest.files——名册脱离登记表＝sync --check 查不到的暗档，
        门禁 filter_files 与 fail-closed 回退都按 files map 说话，未登记即口径分叉。"""
        import yaml
        cfg = json.load(open(stc.CONFIG_FILE, encoding="utf-8"))
        with open(os.path.join(stc.ROOT, "canon.d", "test-domains.yaml"), encoding="utf-8") as f:
            table = yaml.safe_load(f) or {}
        spec = (table.get("domains") or {}).get("process") or {}
        extra = spec.get("pytest_extra") or []
        assert extra, "domains.process.pytest_extra 为空——K4 降档名册断链"
        unregistered = [rel for rel in extra
                        if os.path.basename(rel) not in cfg["pytest"]["files"]]
        assert not unregistered, (
            "工程流程域守卫未登记进 test.config.json（跑 python3 scripts/sync_test_config.py 补齐）："
            + ", ".join(unregistered)
        )
