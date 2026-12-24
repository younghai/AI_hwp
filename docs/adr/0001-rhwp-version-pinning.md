# ADR 0001: `@rhwp/core` 버전 pin

**Status**: Accepted — 2026-04-20 · **Updated 2026-12-24 (현재 pin `0.9.3`)**
**Context**: `client/package.json`, `server/package.json`

## Decision

클라이언트와 서버의 `@rhwp/core`는 같은 버전으로 **exact pin** 한다. 현재 고정 버전은 `0.9.3`이다.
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
- 브라우저는 `pageCount()`와 `renderPageSvg()`로 미리보기를 만들고, 서버의 rhwp 변환 워커는 `exportHwp()`와 `exportHwpx()`로 문서를 저장한다.

## Upgrade Checklist (향후 시도 시)

1. 클라이언트와 서버의 `package.json`에 같은 버전을 정확히 지정하고 `pnpm install`로 lockfile을 갱신한다.
2. `tools/smoke-test.sh` PASS 확인
3. 브라우저 수동 테스트: 파일 업로드 → 미리보기 → AI 생성 → 다운로드 → 한컴에서 열기
4. 이 ADR에 변경 버전과 검증 결과를 기록한다.
5. `docs/lessons-learned.md` 에 경험 기록

## Update Log

- **2026-12-24**: 클라이언트와 서버의 `@rhwp/core`를 `0.9.1`에서 `0.9.3`으로 고정했다. lockfile에는 npm 공식 메타데이터의 SHA-512 무결성 값을 반영했다. [rhwp 0.9.3 릴리스 노트](https://github.com/edwardkim/rhwp/releases/tag/v0.9.3)
  - GitHub Actions에서 두 패키지 모두 0.9.3 설치를 확인했다. 클라이언트 106건, 서버 161건, Python 80건, 골든 문서 7건과 브라우저 전체 흐름이 통과했다. 서버 테스트에 실제 HWP→HWPX→HWP 변환이 포함됐다. [검증 결과](https://github.com/younghai/AI_hwp/actions/runs/51549998554)
- **2026-07-10**: `0.7.2` → `0.7.17` 로 exact pin 승격. 브라우저 실측(샘플→미리보기 3p→AI 생성→빌드→다운로드, 콘솔 에러 0)과 컨테이너 E2E 통과 확인. exact-pin 결정은 유지. (당시 이 ADR 갱신 스텝 4가 누락됐던 것을 리팩토링 감사에서 발견·정정.)
- **2026-09-25**: `0.7.17` → `0.8.6` 로 exact pin 승격 (lockfile 변경은 `@rhwp/core` 한 건).
  - 호환성: 사용 API(`default` init, `new HwpDocument(Uint8Array)`, `pageCount()`, `renderPageSvg()`, `free()`) 시그니처 동일. 업스트림 CHANGELOG 0.7.18~0.8.6 전 구간 "공개 API 하위 호환 유지", 0.8.x 신규 API는 추가형(opt-in). wasm-bindgen 호스트 import 추가분은 `getRandomValues`·`putImageData`·`setTransform`(표준 브라우저 API)뿐 — 0.7.3 사고 같은 커스텀 전역 요구 없음.
  - 검증: 클라 테스트 91/91 · 서버 122/122 · lint 0 error · `vite build` 통과(번들 wasm = 설치본 byte-identical), `tools/smoke-test.sh` 6/6 PASS, 브라우저 실측(샘플 HWPX 2p 파싱·미리보기 → 데모 초안 5섹션 → HWPX 빌드 → 생성본 3p 미리보기, 미리보기 fetch 바이트 = 디스크 파일 SHA-256 일치, 마커 7/7, HWP 83p 업로드 파싱, PDF 내보내기 3p — 전 페이지 `renderPageSvg`→jsPDF, 유효 PDF, 콘솔 에러 0). 한컴에서 열기는 미실시(이 Mac에 한컴오피스 미설치) — rhwp는 다운로드 바이트를 만들지 않음(HWPX=Python 빌더, HWP=hwpConverter).
  - 동작 차이: `rhwp_bg.wasm` 5.9MB → 9.9MB. 조판 개선으로 84쪽 HWP 샘플이 83쪽으로 계산됨. 장식 기호(`❍`)와 PUA 문자(`U+F02B1`류)는 SVG 텍스트에서 빠지고 `·`·번호가 실제 글리프로 복원 — AI 원문 컨텍스트가 오히려 깨끗해짐.
- **2026-11-12**: 클라이언트와 서버의 `@rhwp/core`를 `0.8.6` → `0.9.0`으로 고정하고 npm 배포 무결성 값을 lockfile에 반영했다. [rhwp 0.9.0 릴리스 노트](https://github.com/edwardkim/rhwp/releases/tag/v0.9.0)
- **2026-12-04**: 클라이언트와 서버의 `@rhwp/core`를 `0.9.0` → `0.9.1`로 고정했다. npm 배포 패키지의 SHA-512와 `pnpm-lock.yaml`의 무결성 값이 일치한다. [rhwp 0.9.1 릴리스 노트](https://github.com/edwardkim/rhwp/releases/tag/v0.9.1)
  - 검증에서 클라이언트 95건, 서버 82건, Python 51건과 프로덕션 빌드가 통과했다. 설치한 WASM과 빌드된 WASM의 SHA-256이 일치했다.
  - 골든 문서 5종을 서버 서비스에서 생성해 내용 검사를 통과했다. 각 HWPX를 Java 없이 HWP로 변환하고 두 형식을 WASM으로 다시 열어 모든 페이지의 SVG와 검증 문구를 확인했다. 로컬 포트 바인딩 제한으로 HTTP 테스트 일부와 브라우저 전체 흐름은 검증하지 못했다.
  - `rhwp_bg.wasm`의 원본 크기는 0.9.0의 26.8 MB에서 0.9.1의 27.9 MB로 늘었다.
