// tests/fixtures/rules_anchor_probe.js
// G-R5w 行号锚自证夹具 —— 仅供 tests/test_rules_registry.py 的「正确锚不误报」正例使用。
// 不含可执行断言、不被测试运行器收集；第 2 行是关键词行（location.delete + location_id）。
call('location.delete', { team_id: 1, location_id: 1, parent_id: null })
