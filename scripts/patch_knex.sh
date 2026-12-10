#!/bin/bash
# Knex 的 MySQL whereLike 用 utf8_bin 排序，与项目 utf8mb4 字符集冲突，报错原文＝
# COLLATION 'utf8_bin' is not valid for CHARACTER SET 'utf8mb4'（Japa `audit.list` 首当其冲）。
# 本脚本把那枚 collation 改为 utf8mb4_bin，postinstall 与手动执行走同一入口。
# server/package.json 的 postinstall 从 server/ 目录执行，所以路径相对 server/；
# 在仓库根手动执行时由第二枚候选路径接住。
# 写入姿势＝临时文件整体替换，禁 `sed -i`：BSD 形态要 `-i ''`，GNU 形态会把 `''` 当成
# 待改文件名（实测报 `can't read s/COLLATE utf8_bin/...: No such file or directory`），
# 改不动还照打成功行＝假绿。改完必现查残留，残留即在非零出口停下。
set -eu

COMPILER_REL="node_modules/knex/lib/dialects/mysql/query/mysql-querycompiler.js"
if [ -f "${COMPILER_REL}" ]; then
  KNEX_COMPILER="${COMPILER_REL}"
elif [ -f "server/${COMPILER_REL}" ]; then
  KNEX_COMPILER="server/${COMPILER_REL}"
else
  echo "⚠️  Knex mysql-querycompiler.js not found, skipping patch"
  exit 0
fi

if ! grep -q "COLLATE utf8_bin" "${KNEX_COMPILER}"; then
  echo "✅ Knex collation 已是 utf8mb4_bin，无需改"
  exit 0
fi

TMP_PATCHED="$(mktemp)"
sed 's/COLLATE utf8_bin/COLLATE utf8mb4_bin/g' "${KNEX_COMPILER}" > "${TMP_PATCHED}"
cat "${TMP_PATCHED}" > "${KNEX_COMPILER}"
rm -f "${TMP_PATCHED}"

if grep -q "COLLATE utf8_bin" "${KNEX_COMPILER}"; then
  echo "❌ Knex patch 未落地：${KNEX_COMPILER} 内仍存 COLLATE utf8_bin" >&2
  exit 1
fi

echo "✅ Knex patched: utf8_bin → utf8mb4_bin"
