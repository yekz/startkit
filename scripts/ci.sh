#!/usr/bin/env bash
# ci.sh -- single local CI entry. Prepared for open-source release.
# Current ruling: the repo does not connect to remote CI (AGENTS.md section 1.1).
# This script runs locally only. It does not install git hooks.
# Success: rc=0. Any failed step stops the run at once (fail-fast).
#
# Usage:
#   bash scripts/ci.sh             # full regression run
#   bash scripts/ci.sh --list      # list steps only, run nothing
#   bash scripts/ci.sh --dry-run   # print commands, run nothing
#   bash scripts/ci.sh --static-only  # skip DB-dependent steps (server test, root pytest)
#   PYTHON=/path/to/python bash scripts/ci.sh   # override python
#
# Comments use ASD-STE100 short sentences. One thought per sentence.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) PLATFORM="windows-git-bash" ;;
  Darwin) PLATFORM="macos" ;;
  Linux) PLATFORM="linux" ;;
  *) PLATFORM="unknown" ;;
esac

# Find a python interpreter with pytest and pyyaml.
# Try the workbuddy venv first, then the project venv, then PATH.
_find_py() {
  local c
  for c in \
    "${PYTHON:-}" \
    "$HOME/.workbuddy/binaries/python/envs/default/bin/python3" \
    "$HOME/.workbuddy/binaries/python/envs/default/Scripts/python.exe" \
    "$REPO_ROOT/.venv/bin/python3" \
    "$REPO_ROOT/.venv/Scripts/python.exe" \
    "python3" \
    "python"; do
    [ -n "$c" ] || continue
    if command -v "$c" >/dev/null 2>&1 && "$c" -c "import pytest, yaml" >/dev/null 2>&1; then
      echo "$c"
      return 0
    fi
  done
  return 1
}

DRY=0
LIST=0
STATIC=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --list) LIST=1 ;;
    --static-only) STATIC=1 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "[ci] Unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

PY="$(_find_py 2>/dev/null)" || PY=""
if [ "$LIST" = "0" ] && [ -z "$PY" ]; then
  echo "[ci] No python interpreter has pytest and pyyaml." >&2
  echo "[ci] Run scripts/bootstrap-dev.sh or set PYTHON=/path/to/python." >&2
  exit 2
fi

STEP_N=0
FAILS=0
START_TS=$(date +%s)

# _step <display name> <display command> <command...>
# Fail-fast: stop on the first failed step.
_step() {
  local name="$1" disp="$2"
  shift 2
  STEP_N=$((STEP_N + 1))
  local t0 t1 rc
  printf '\n[ci] Step %s: %s\n[ci]   $ %s\n' "$STEP_N" "$name" "$disp"
  t0=$(date +%s)
  if [ "$DRY" = "1" ]; then
    rc=0
  else
    "$@"
    rc=$?
  fi
  t1=$(date +%s)
  if [ "$rc" = "0" ]; then
    printf '[ci]   rc=0  %ss\n' "$((t1 - t0))"
  else
    printf '[ci]   rc=%s  %ss  <== FAIL at step %s: %s\n' "$rc" "$((t1 - t0))" "$STEP_N" "$name" >&2
    FAILS=$((FAILS + 1))
    printf '\n[ci] Stopped at step %s of the full run. Earlier steps passed.\n' "$STEP_N" >&2
    printf '[ci] Steps run: %s. Total time: %ss\n' "$STEP_N" "$(( $(date +%s) - START_TS ))" >&2
    exit 1
  fi
}

_in_dir() {
  local d="$1"
  shift
  ( cd "$REPO_ROOT/$d" && "$@" )
}

# Brand and hardcoded value scan.
# The pattern also appears in this script. Exclude this script only.
# The published repo name startkit is allowed in official repo links.
# Exclude CHANGELOG.md so the official compare link does not fail the scan.
# Lock files carry base64 integrity hashes. Some hashes contain the letter
# sequence "Mtj" by chance. Exclude lock files from the scan. The hash is
# machine data, not a brand word. Editing it would break integrity checks.
# git grep rc: 0=hits found, 1=no hits, >1=error.
_brand_scan() {
  local pattern='chonghuo|明天见|明天見|seeyoutomorrow|startkit|MTJ|mtj|Mtj|8.137.20.100|1.15.160.177|oYV093'
  local tmp_hits
  tmp_hits="$(mktemp)"
  git grep -nE "$pattern" -- . \
    ':(exclude)scripts/ci.sh' \
    ':(exclude)CHANGELOG.md' \
    ':(exclude)package-lock.json' \
    ':(exclude)admin-web/package-lock.json' \
    ':(exclude)miniprogram/package-lock.json' \
    ':(exclude)server/package-lock.json' > "$tmp_hits" 2>&1
  local grc=$?
  if [ "$grc" -gt 1 ]; then
    printf '[ci] Brand scan command failed. rc=%s\n' "$grc" >&2
    cat "$tmp_hits" >&2
    rm -f "$tmp_hits"
    return 1
  fi
  if [ "$grc" -eq 0 ]; then
    local n
    n=$(wc -l < "$tmp_hits" | tr -d ' ')
    printf '[ci] Brand residue found. %s lines. First 20:\n' "$n" >&2
    head -20 "$tmp_hits" >&2
    rm -f "$tmp_hits"
    return 1
  fi
  rm -f "$tmp_hits"
  return 0
}

if [ "$LIST" = "1" ]; then
  echo "[ci] Full local CI. Platform: $PLATFORM"
  echo "  1. Secret scan: python scripts/secret_scan.py"
  echo "  2. Canon and API doc generation: python tools/gen_coverage_yaml.py; python tools/gen_db_schema.py --init-bundle; python tools/canon_orchestrator.py --all; python scripts/gen_api_docs.py"
  echo "  3. Docs lint: python scripts/docs_lint.py"
  echo "  4. Change linkage: python scripts/check_change_linkage.py --warn-only"
  echo "  5. Server test and lint: npm run test; npm run lint"
  echo "  6. Admin-web type-check, test and lint"
  echo "  7. Miniprogram typecheck and lint"
  echo "  8. Refresh guard roster and run root pytest: python tools/gen_guard_roster.py; python -m pytest tests/ -q"
  echo "  9. Brand and hardcoded residue scan: git grep -nE"
  exit 0
fi

printf '[ci] Platform: %s. Python: %s\n' "$PLATFORM" "$PY"
if [ "$STATIC" = "1" ]; then
  echo "[ci] Static mode: DB-dependent steps will be skipped."
fi

_step "secret scan" "$PY scripts/secret_scan.py" \
  "$PY" scripts/secret_scan.py

_step "canon and API doc generation" "$PY tools/gen_coverage_yaml.py; $PY tools/gen_db_schema.py --init-bundle; $PY tools/canon_orchestrator.py --all; $PY scripts/gen_api_docs.py" \
  bash -c "'$PY' tools/gen_coverage_yaml.py && '$PY' tools/gen_db_schema.py --init-bundle && '$PY' tools/canon_orchestrator.py --all && '$PY' scripts/gen_api_docs.py"

_step "docs lint" "$PY scripts/docs_lint.py" \
  "$PY" scripts/docs_lint.py

_step "change linkage (warn-only)" "$PY scripts/check_change_linkage.py --warn-only --repo ." \
  "$PY" scripts/check_change_linkage.py --warn-only --repo .

if [ "$STATIC" = "1" ]; then
  echo "[ci]   [skip] server test (needs MySQL)"
else
  _step "server test" "(cd server && npm run test)" \
    _in_dir server npm run test
fi

_step "server lint" "(cd server && npm run lint)" \
  _in_dir server npm run lint

_step "admin-web type-check" "(cd admin-web && npm run type-check)" \
  _in_dir admin-web npm run type-check

_step "admin-web test" "(cd admin-web && npm run test)" \
  _in_dir admin-web npm run test

_step "admin-web lint" "(cd admin-web && npm run lint)" \
  _in_dir admin-web npm run lint

_step "miniprogram typecheck" "(cd miniprogram && npm run typecheck)" \
  _in_dir miniprogram npm run typecheck

_step "miniprogram lint" "(cd miniprogram && npm run lint)" \
  _in_dir miniprogram npm run lint

if [ "$STATIC" = "1" ]; then
  echo "[ci]   [skip] root pytest (needs MySQL)"
else
  # Japa tests may rewrite tracked inputs. Regenerate the roster after Japa finishes.
  _step "refresh guard roster" "$PY tools/gen_guard_roster.py" \
    "$PY" tools/gen_guard_roster.py
  _step "root pytest" "$PY -m pytest tests/ -q" \
    "$PY" -m pytest tests/ -q
fi

_step "brand and hardcoded residue scan" "git grep -nE" \
  _brand_scan

if [ "$STATIC" = "1" ]; then
  printf '\n[ci] PASS. %s steps passed (static mode). Total time: %ss\n' "$STEP_N" "$(( $(date +%s) - START_TS ))"
else
  printf '\n[ci] PASS. All %s steps passed. Total time: %ss\n' "$STEP_N" "$(( $(date +%s) - START_TS ))"
fi
exit 0
