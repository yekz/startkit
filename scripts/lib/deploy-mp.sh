# =============================================================================
# deploy-mp.sh — 小程序发布公共库（被 deploy.sh source，也可被测试独立 source）
#
# 背景（P1 缺陷 2026-08-24 登记 docs/system/待办.md）：
#   微信开发者工具 CLI 上传遇到 wxml 编译错误（如「Bad attr wx:else」）时，
#   **退出码仍为 0** 且不写 --info-output 产物文件 → 仅凭退出码判断会把失败
#   误判为成功 → deploy.sh 误回写版本号 + 刷新基线（重跑判定 SKIP，修复代码传不上去）。
#
# 修正：单一判定函数 deploy_mp_cli_success —— 退出码 + info 产物存在性双校验，
#   两者任一不满足即判失败。upload/preview 两条链统一走它，测试也直接断言它。
# =============================================================================

# deploy_mp_cli_success <cli_exit_code> <info_file>
#   返回 0 = 上传/预览成功（CLI 退出码 0 且 info 产物真实存在）
#   返回 1 = 失败（CLI 非零退出，或退出码 0 但 info 产物缺失 = 微信 CLI 假成功）
deploy_mp_cli_success() {
  local rc="$1" info="$2"
  if [ "$rc" -ne 0 ]; then
    echo "!! [MP] wx CLI exited non-zero (rc=$rc), treated as FAIL" >&2
    return 1
  fi
  if [ ! -f "$info" ]; then
    echo "!! [MP] wx CLI rc=0 but info file missing ($info) -- suspected fake success (compile error), treated as FAIL" >&2
    return 1
  fi
  return 0
}