# Skill: Dev Server Restart (fresh state)

**When to use**: `package.json` 수정, `vite.config.js` 수정, node_modules 재설치, Vite/rhwp WASM 관련 이슈, "이상한 캐시 문제" 체감 시.

**왜 존재하는지**: Vite dev 서버는 HMR 로 코드 변경을 반영하지만, **의존성 변경은 반영 안 함**. 메모리의 모듈 그래프가 stale 이 된다. 브라우저도 WASM / JS 파일을 캐시한다. 이 조합으로 `*Vite import requires a callable*` 같은 난해한 에러가 재현된다.

## 단계

1. 이 repo 의 dev 프로세스 종료 (cwd 가 repo 인 vite / express / concurrently 만)
   ```bash
   bash hooks/post-deps-change.sh
   lsof -nP -iTCP:5192 -iTCP:8792 -sTCP:LISTEN
   # 출력 비어 있어야 함
   ```

2. Vite cache 삭제 (양쪽 location) — 1의 훅이 이 repo의
   `client/node_modules/.vite`와 루트 `node_modules/.vite`만 처리한다

3. 필요 시 node_modules 재설치
   ```bash
   pnpm install
   ```

4. 검증용 dev 서버를 격리 경로로 재기동
   ```bash
   VERIFY_ROOT="$(mktemp -d)"
   mkdir -p "$VERIFY_ROOT/generated" "$VERIFY_ROOT/work"
   : > "$VERIFY_ROOT/server.env"
   GENERATED_DIR="$VERIFY_ROOT/generated" \
   WORK_DIR="$VERIFY_ROOT/work" \
   SERVER_ENV_FILE="$VERIFY_ROOT/server.env" \
   DOTENV_CONFIG_PATH="$VERIFY_ROOT/server.env" \
   pnpm run dev
   ```
   개발 모드의 자동 생성 파일 정리는 비활성화되어 있어야 한다. 위 환경변수는
   smoke/golden 실행이 만드는 파일과 설정까지 기존 `generated/`, `server/.env`에서
   분리한다. `NODE_ENV=production`이나 TTL 우회값으로 개발 서버를 띄우지 않는다.

5. 브라우저 하드 리프레시
   - Mac: `Cmd + Shift + R`
   - DevTools 열고 Network 탭 → **Disable cache** 체크

6. Smoke test와 골든 검사로 확인
   ```bash
   bash tools/smoke-test.sh
   bash scripts/run-golden-isolated.sh
   ```
   두 검증 후 기존 `generated/` 파일과 `server/.env`의 내용·해시가 시작 전과
   같아야 한다. 검증용 파일은 `$VERIFY_ROOT`에만 있어야 한다.

7. 검증 종료
   - `$VERIFY_ROOT` 경로를 기록하고 범위를 확인한다.
   - 기존 `generated/`나 `server/.env`를 정리 대상으로 사용하지 않는다.
   - 임시 경로 삭제도 명시적으로 확인한 범위에서만 수행한다.

## 절대 하지 말 것

- 전역 `pkill -f vite` / `pkill -f concurrently` → 같은 머신의 다른 프로젝트 dev 서버까지 죽는다. 1의 훅을 쓸 것
- 서버 안 내리고 `pnpm install` → 기존 프로세스가 stale 모듈 유지
- 한쪽 cache 만 지우기 → workspace 는 양쪽에 잠재적 cache
- 실제 `generated/` 또는 `server/.env`를 검증 fixture/정리 대상으로 사용하기
- dirty worktree에서 `git checkout`, `git restore`, 광범위한 `rm -rf`로 롤백하기
- 브라우저 리프레시 안 하고 "고쳐졌을 것" 추측 → WASM 은 HTTP 캐시에 그대로 박혀 있음
