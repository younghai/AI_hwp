#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/hwp-golden.XXXXXXXX")"
mkdir -p "$RUN_DIR/generated" "$RUN_DIR/work"
: > "$RUN_DIR/.env"

snapshot_originals() {
    python3 - "$ROOT" <<'PY'
import hashlib
import json
import sys
from pathlib import Path
root = Path(sys.argv[1])
files = list((root / "generated").rglob("*")) if (root / "generated").exists() else []
files = [path for path in files if path.is_file()]
env_file = root / "server" / ".env"
if env_file.exists():
    files.append(env_file)
print(json.dumps({str(path.relative_to(root)): hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(files)}))
PY
}

BEFORE="$(snapshot_originals)"
PORT="$(python3 - <<'PY'
import socket
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    print(listener.getsockname()[1])
PY
)"

NODE_ENV=test AUTH_MODE=local HOST=127.0.0.1 PORT="$PORT" \
GENERATED_DIR="$RUN_DIR/generated" WORK_DIR="$RUN_DIR/work" \
SERVER_ENV_FILE="$RUN_DIR/.env" DOTENV_CONFIG_PATH="$RUN_DIR/.env" \
node "$ROOT/server/index.js" > "$RUN_DIR/server.log" 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT

READY=0
for _ in $(seq 1 50); do
    if curl -fsS "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then
        READY=1
        break
    fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then break; fi
    sleep 0.2
done

RESULT=0
if [ "$READY" -ne 1 ]; then
    echo "격리 서버 시작 실패: $RUN_DIR/server.log"
    RESULT=1
elif ! SERVER_URL="http://127.0.0.1:$PORT" bash "$ROOT/testdata/run-golden.sh" "$@"; then
    RESULT=1
fi

AFTER="$(snapshot_originals)"
if [ "$BEFORE" != "$AFTER" ]; then
    echo "기존 generated 파일 또는 server/.env 변경 감지"
    RESULT=1
else
    echo "기존 generated 파일과 server/.env 해시 보존 확인"
fi

echo "격리 검증 자료: $RUN_DIR"
exit "$RESULT"
