# Skill: Dependency Upgrade (특히 rhwp / native binding 포함 패키지)

**When to use**: `package.json` 의 의존성 버전을 올리거나 새 패키지 추가 시. 특히:
- `@rhwp/core` — ADR-0001 참조
- `cairosvg`, `cairocffi` — 네이티브 cairo 의존
- wasm-bindgen 기반 패키지 일반

**Rule R2 (CLAUDE.md)**: 네이티브 바인딩 있는 deps 는 `^` 금지, **exact pin**.

## 단계

1. 업그레이드 제안 전에 ADR/lessons-learned 확인
   ```bash
   rg -n '<package-name>' docs/ client/package.json pnpm-lock.yaml
   ```

2. 현재 작업을 보존한 채 변경 범위 기록
   ```bash
   git status --short
   git diff -- client/package.json pnpm-lock.yaml
   pnpm -C client add --save-exact <package>@<version>
   ```
   다른 변경이 있는 파일을 `git checkout`, `git restore`, `reset`으로 되돌리지 않는다.

3. 격리된 골든 검사 + 실제 화면 수동 테스트
   ```bash
   bash hooks/post-deps-change.sh
   bash scripts/run-golden-isolated.sh
   # 브라우저 하드 리프레시 + 실제 업로드 → 생성 → 다운로드 → 한컴에서 열기
   ```
   브라우저 검증용 dev 서버도 `skills/dev-server-restart.md`의 격리 환경변수를
   사용한다. 검증 전후 기존 `generated/`와 `server/.env`가 그대로여야 한다.

4. 성공 시
   - `package.json` 에 **exact pin** (`"<version>"` — `^`, `~` 금지)
   - `docs/adr/` 에 새 ADR 추가 또는 기존 ADR 업데이트
   - `docs/lessons-learned.md` 에 경험 기록

5. 실패 시
   - 먼저 `git diff -- client/package.json pnpm-lock.yaml`로 이번 변경만 식별한다.
   - 기존 사용자 변경을 보존한 채 이번 의존성 변경만 역패치하고 `pnpm install`한다.
   - `git checkout`, `git restore`, 광범위한 `rm -rf`로 dirty worktree를 덮어쓰지 않는다.
   - `docs/lessons-learned.md` 에 실패 원인 기록 → 다음에 같은 시도 반복 금지

## 롤백 체크리스트 (rhwp 0.7.3 → 0.7.2 실패 케이스 기준)

- [ ] `client/package.json` 의 이번 변경만 역패치
- [ ] `pnpm install` 로 lockfile/설치 상태 복원
- [ ] `pnpm -C client why @rhwp/core` 로 해석되는 버전 확인
- [ ] `bash hooks/post-deps-change.sh` 로 이 repo 프로세스와 Vite cache만 정리
- [ ] dev 서버 재시작
- [ ] 브라우저 하드 리프레시
- [ ] `bash tools/smoke-test.sh` PASS
- [ ] `scripts/run-golden-isolated.sh` PASS 및 기존 생성 파일/`server/.env` 해시 보존
- [ ] `docs/lessons-learned.md` 업데이트
