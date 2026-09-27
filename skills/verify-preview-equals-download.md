# Skill: Verify Preview = Download

**When to use**: 초안 생성 / HWPX 빌드 / `apply_smart_replacements` / `normalize_toc` / `_normalize_paragraph` 관련 코드를 수정한 직후. 또는 "AI 내용 반영 안 된다" 같은 사용자 리포트 대응 시.

**완료 선언 전에 반드시 돌릴 것** (CLAUDE.md R1).

## 단계

1. 결정적 골든 검사를 격리 환경에서 먼저 실행
   ```bash
   bash scripts/run-golden-isolated.sh
   ```
   이 스크립트는 `GENERATED_DIR`, `WORK_DIR`, `SERVER_ENV_FILE`,
   `DOTENV_CONFIG_PATH`를 임시 경로로 분리한다. 실행 전후 기존
   `generated/` 파일과 `server/.env` 해시가 같아야 한다.

2. 격리된 dev 서버 기동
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
   기본 주소는 client `http://127.0.0.1:5192`, server
   `http://127.0.0.1:8792`다. 검증용 산출물과 설정 변경은
   `$VERIFY_ROOT`에만 남긴다.

3. 별도 터미널에서 smoke-test 실행
   ```bash
   bash tools/smoke-test.sh
   ```

4. 실패 항목 진단
   - **단계 5 wasm magic 불일치** → Vite cache stale. `bash hooks/post-deps-change.sh` 실행 후 격리 dev 서버 재시작
   - **단계 6 markers missing** → Python `apply_smart_replacements` / `normalize_toc` 회귀. `docs/adr/0003-ai-content-integrity.md` invariant 위반 여부 확인
   - **health/providers 실패** → 서버 부팅 로그와 `http://127.0.0.1:8792/api/health` 응답 확인

5. 수동 추가 검증 (edge case)
   ```bash
   # AI가 1 섹션, 1 문장만 주는 시나리오
   curl -X POST http://127.0.0.1:8792/api/export-hwpx \
     -F "title=EDGE_1" \
     -F "toc=섹션A" \
     -F 'sections=[{"heading":"섹션A","body":"OneSentence."}]' \
     -F 'diagrams=[]' \
     -F "sourceMode=hwpx-template" \
     -F "sourceFile=@templates/gonmun.hwpx" | jq -r .downloadUrl | xargs -I {} curl http://127.0.0.1:8792{} -o "$VERIFY_ROOT/edge1.hwpx"

   python3 tools/verify-hwpx-markers.py "$VERIFY_ROOT/edge1.hwpx" OneSentence
   # 결과: 정확히 1회. 중복 있으면 pad 버그 회귀
   ```

검증이 끝난 뒤 `$VERIFY_ROOT` 경로를 기록한다. 임시 파일 삭제는 범위를
확인하고 명시적으로 결정하며, 기존 `generated/`나 `server/.env`를 정리 대상으로
사용하지 않는다.

## Failure Mode 체크리스트

- [ ] 마커가 **정확히 1회씩** 등장 (중복 0)
- [ ] `추가 섹션 N` 같은 pad 헤딩 0개
- [ ] `원본 서식에 맞게 기술합니다` 같은 generic fallback 0개
- [ ] AI 가 준 body 없으면 해당 섹션은 빈 상태 (placeholder 누수 0)
- [ ] 제목 단락에 `폰트 HY헤드라인M, 크기 18` 같은 템플릿 보일러플레이트 0개
