#!/usr/bin/env bash
# post-deps-change.sh
#
# Run me right after modifying package.json or installing packages.
# Ensures dev server / cache doesn't hold stale module graph (R3 in CLAUDE.md).
#
# Only THIS checkout's dev stack is stopped: a process must run with its cwd at
# the repo root, client/ or server/ AND match a dev-stack command. The old
# global `pkill -f vite` also killed other projects' vite servers, and the
# express dev server runs as plain `node index.js` (cwd server/), which never
# matched 'server/index.js' anyway.
#
# Usage:
#   bash hooks/post-deps-change.sh

set -e
# Physical path: lsof reports cwd without symlinks.
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"

# PIDs whose cwd is the repo root, client/ or server/ (not nested worktrees).
repo_pids() {
  lsof -d cwd -Fn 2>/dev/null | awk -v root="$REPO_ROOT" '
    /^p/ { pid = substr($0, 2) }
    /^n/ {
      dir = substr($0, 2)
      if (dir == root || dir == root "/client" || dir == root "/server") print pid
    }'
}

# Space-prefixed PIDs among REPO_PIDS whose full command line matches the ERE.
match() {
  local pid
  for pid in $REPO_PIDS; do
    if ps -o command= -p "$pid" 2>/dev/null | grep -Eq "$1"; then
      printf ' %s' "$pid"
    fi
  done
}

report() {
  if [ -n "$2" ]; then echo "  ✓ $1 killed (pid$2)"; else echo "  · $1 미실행"; fi
}

echo "=== 1. Dev 서버 종료 (이 repo 프로세스만) ==="
if command -v lsof >/dev/null 2>&1; then
  REPO_PIDS=$(repo_pids)
  # Snapshot every target before killing: concurrently takes its children down,
  # so matching after the first kill would under-report.
  # Patterns stay narrow: other tools (Codex/MCP daemons...) also run
  # `node /abs/path/index.js` with this repo as cwd and must survive.
  VITE=$(match 'vite/bin/vite\.js')
  EXPRESS=$(match '(^|/)node (\./)?(server/)?index\.js( |$)')
  CONCURRENTLY=$(match 'bin/concurrently\.js')
  TARGETS="$VITE$EXPRESS$CONCURRENTLY"
  if [ -n "$TARGETS" ]; then
    kill $TARGETS 2>/dev/null || true
    sleep 1
  fi
  report vite "$VITE"
  report express "$EXPRESS"
  report concurrently "$CONCURRENTLY"
  for pid in $TARGETS; do
    if kill -0 "$pid" 2>/dev/null; then echo "  ! pid $pid 아직 살아 있음 — 직접 확인 필요"; fi
  done
else
  echo "  ! lsof 없음 — 다른 프로젝트를 죽이지 않도록 자동 종료를 건너뜀. dev 서버를 직접 내리세요."
fi

echo ""
echo "=== 2. Vite cache 삭제 ==="
for d in "$REPO_ROOT/client/node_modules/.vite" "$REPO_ROOT/node_modules/.vite"; do
  if [ -d "$d" ]; then
    rm -rf "$d"
    echo "  ✓ removed $d"
  else
    echo "  · $d 없음"
  fi
done

echo ""
echo "=== 3. 설치된 rhwp 버전 확인 ==="
for pj in "$REPO_ROOT/node_modules/@rhwp/core/package.json" "$REPO_ROOT/client/node_modules/@rhwp/core/package.json"; do
  if [ -f "$pj" ]; then
    V=$(python3 -c "import json; print(json.load(open('$pj'))['version'])" 2>/dev/null || echo "?")
    echo "  · $pj → $V"
  fi
done

echo ""
echo "=== 4. 다음 단계 ==="
cat <<'NEXT'
  1. 'pnpm run dev' 로 재기동
  2. 브라우저에서 Cmd+Shift+R (하드 리프레시)
  3. 'bash tools/smoke-test.sh' 로 확인
NEXT
