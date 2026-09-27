# ADR 0001: `@rhwp/core` 버전 pin

**Status**: Accepted — 2026-04-20 · **Updated 2026-09-25 (현재 pin `0.8.6`)**
**Context**: `client/package.json`

## Decision

`@rhwp/core` 는 **exact pin** (caret `^` 금지). **현재 pin: `0.8.6`** (client/package.json 이 정본).
아래 Rationale의 0.7.2/0.7.3 은 이 결정을 낳은 최초 사고 기록이며, 현재 버전이 아니다.

## Rationale

2026-04-20 업그레이드 시도에서 `^0.7.2` → 0.7.3 자동 설치 → Vite dev 환경에서 WASM instantiate 실패:

```
WebAssembly.instantiate(): Import #1 "./rhwp_bg.js"
  "__wbg_measureTextWidth_0962d94b80b2a16a": function import requires a callable
```

rhwp.js 글루와 WASM 바이너리 바인딩 해시 (0.7.3) 는 일치했지만, 파일시스템 / Vite 서버 레벨에서는 정상이었음에도 브라우저 인스턴스화에서 실패. 원인 심층 조사 결과 Vite의 모듈 캐시와 0.7.3의 wasm-bindgen 글루 간 상호작용 이슈로 추정 (재현 일관성 낮음).

롤백 (0.7.2) 후 즉시 정상 동작 복구.

## Consequences

- **보수적 업그레이드**: 새 릴리즈가 나와도 자동 반영 안 됨. 의도적 업그레이드만 허용
- **업그레이드 절차**: ADR 새 버전 번호 기록 + 이 ADR 업데이트 + `tools/smoke-test.sh` full pass 확인 후 머지
- **trade-off**: 0.7.3+ 의 새 기능 (예: `exportHwpx`, 고급 렌더 품질) 은 포기. 현재는 `pageCount()` + `renderPageSvg()` 만 쓰므로 0.7.2 로 충분

## Upgrade Checklist (향후 시도 시)

1. `npm install @rhwp/core@<new>` 를 임시 브랜치에서
2. `tools/smoke-test.sh` PASS 확인
3. 브라우저 수동 테스트: 파일 업로드 → 미리보기 → AI 생성 → 다운로드 → 한컴에서 열기
4. 성공 시 `package.json` 에 exact pin + 이 ADR 업데이트
5. `docs/lessons-learned.md` 에 경험 기록

## Update Log

- **2026-07-10**: `0.7.2` → `0.7.17` 로 exact pin 승격. 브라우저 실측(샘플→미리보기 3p→AI 생성→빌드→다운로드, 콘솔 에러 0)과 컨테이너 E2E 통과 확인. exact-pin 결정은 유지. (당시 이 ADR 갱신 스텝 4가 누락됐던 것을 리팩토링 감사에서 발견·정정.)
- **2026-09-25**: `0.7.17` → `0.8.6` 로 exact pin 승격 (lockfile 변경은 `@rhwp/core` 한 건).
  - 호환성: 사용 API(`default` init, `new HwpDocument(Uint8Array)`, `pageCount()`, `renderPageSvg()`, `free()`) 시그니처 동일. 업스트림 CHANGELOG 0.7.18~0.8.6 전 구간 "공개 API 하위 호환 유지", 0.8.x 신규 API는 추가형(opt-in). wasm-bindgen 호스트 import 추가분은 `getRandomValues`·`putImageData`·`setTransform`(표준 브라우저 API)뿐 — 0.7.3 사고 같은 커스텀 전역 요구 없음.
  - 검증: 클라 테스트 91/91 · 서버 122/122 · lint 0 error · `vite build` 통과(번들 wasm = 설치본 byte-identical), `tools/smoke-test.sh` 6/6 PASS, 브라우저 실측(샘플 HWPX 2p 파싱·미리보기 → 데모 초안 5섹션 → HWPX 빌드 → 생성본 3p 미리보기, 미리보기 fetch 바이트 = 디스크 파일 SHA-256 일치, 마커 7/7, HWP 83p 업로드 파싱, PDF 내보내기 3p — 전 페이지 `renderPageSvg`→jsPDF, 유효 PDF, 콘솔 에러 0). 한컴에서 열기는 미실시(이 Mac에 한컴오피스 미설치) — rhwp는 다운로드 바이트를 만들지 않음(HWPX=Python 빌더, HWP=hwpConverter).
  - 동작 차이: `rhwp_bg.wasm` 5.9MB → 9.9MB. 조판 개선으로 84쪽 HWP 샘플이 83쪽으로 계산됨. 장식 기호(`❍`)와 PUA 문자(`U+F02B1`류)는 SVG 텍스트에서 빠지고 `·`·번호가 실제 글리프로 복원 — AI 원문 컨텍스트가 오히려 깨끗해짐.
