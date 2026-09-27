# HWP Demo 소스 감사 결과

검사일: 2026-09-19 · 기준 커밋: `16ef2350a18e23895c3abffe5e249531c08df105`

## 판정과 범위

**분석 완료. 외부 다중 사용자 서비스 배포는 보류(FAIL / NOT READY).** localhost 데모는 실행 중이고 샘플 → 초안 → HWPX 생성 → 렌더 → 다운로드까지 동작한다. 다만 문서 정확성과 권한 경계에서 높은 우선순위의 결함을 재현했다. 기존 테스트 통과는 이 결함들이 없다는 뜻이 아니다.

- 접속: [로컬 화면](http://127.0.0.1:5192) · [API 상태](http://127.0.0.1:8792/api/health)
- 대상: React/Vite 클라이언트, Express API, Python HWPX 빌더·검증기, 인증·설정·업로드·이력, AI 호출 및 작업 큐, 배포 기본 설정.
- 수행: 소스/설계 문서 검토, 기존 테스트·빌드·린트, 합성 문서와 임시 설정 파일로 HTTP 재현, 로컬 모의 AI 서버, 실제 브라우저 클릭 및 다운로드 대상 바이트 검사.
- 변경: 감사 문서와 재현 자료만 작성했다. 제품 소스, 실제 `.env`, 자격증명, 의존성 선언/잠금 파일을 수정하지 않았다. 커밋·푸시·배포·외부 AI 호출도 하지 않았다.
- 심각도: P1은 해당 기능 또는 외부 배포 전에 해결할 높은 위험, P2는 장애·비용·성능을 악화시키는 위험이다. 조건 없는 P0/실제 운영 침해는 확인하지 않았다. 개별 검토의 중복 및 더 높은 잠정 등급은 이 통합 보고서에서 조정했다.

## 우선 해결할 문제

| ID | 등급 | 문제와 영향 | 근거 수준 |
|---|---|---|---|
| S1 | P1 | protected 모드에서도 다른 사용자의 생성 문서 목록·다운로드 접근 가능 | 실제 HTTP 재현 |
| S2 | P1 | 일반 로그인 사용자가 전역 API/OAuth 설정 변경 가능, 설정 값 개행으로 다른 환경변수 삽입 | 권한 경로 확인 + 복제 설정 파일 재현 |
| S3 | P1 | non-production protected 모드에서 OAuth 미설정 시 임의 이메일 mock 로그인 | 실제 HTTP 재현, 환경 조건 있음 |
| S4 | P1 | 기본 Docker Compose가 인증 없는 local 모드를 모든 호스트 인터페이스에 게시 | 배포 설정 확인, 현재 localhost 노출 아님 |
| C1 | P1 | 여러 XML 구역을 가진 HWPX에서 뒤쪽 원본 내용이 결과에 잔존 | 실제 빌드·ZIP 내용 검사 |
| C2 | P1 | 검증기 실행 실패를 `ok: true`로 판단 | 실제 검증기 실패 재현 |
| C3 | P1 | 초안 수정 후에도 수정 전 HWPX 다운로드 가능 | 실제 브라우저 + 파일 바이트 검사 |
| C4 | P1 | 다이어그램 삽입 실패 보고가 클라이언트에서 유실 | 소스 경로 확인, 장애 주입 미실시 |
| A1 | P1 | SSE 종료 후 재생성과 무차별 재시도로 한 의도가 최대 4회 AI 시도로 확대 | 클라이언트 재현 + 로컬 모의 제공자 + 분기 상한 |
| A2 | P1 | UI 취소가 서버 AI 호출을 중단하지 않음 | 로컬 모의 제공자 HTTP 재현 |
| D1 | P1 | 설치된 Multer 2.2.0이 multipart DoS 권고 영향 범위에 해당 | 공식 권고 + 잠금 파일, 장애 재현 실패 |

### S1. 로그인과 문서 소유권이 분리되어 있지 않다

[정적 파일 제공](../server/index.js#L43)은 세션 존재만 확인한다. [이력](../server/routes/history.js#L14)은 공용 생성 디렉터리를 읽으며, [HWP 변환](../server/routes/convertHwp.js#L27)도 소유권을 확인하지 않는다. UUID 파일명은 이력이 노출하므로 접근통제가 되지 않는다.

합성 사용자 B가 실제 export를 완료(200)한 뒤 A가 B의 파일을 이력에서 보고 다운로드(200, ZIP 확인)했다. 익명 요청은 401이었다. **인증은 동작하지만 사용자 간 격리가 없다.** 실제 사용자 문서는 열지 않았다.

수정 기준: 생성물에 안정적인 owner ID를 기록하고 생성·이력·다운로드·변환에서 같은 권한 검사를 적용한다. A의 파일명을 알아도 B는 403/404여야 하며 B의 이력에도 없어야 한다. 기존 소유자 정보 없는 파일의 처리 정책도 명시해야 한다.

근거: [ownership-probe.json](../.work/audit-2026-09-19/ownership-probe.json)

### S2. 설정 쓰기 권한과 값 검증이 부족하다

[설정 API](../server/routes/providers.js#L29)는 관리자 여부 없이 모든 세션에 전역 설정 쓰기를 허용한다. [환경 파일 저장](../server/lib/env.js#L46)은 키 이름만 제한하고 값을 `KEY=value`로 그대로 직렬화한다.

원본 모듈을 임시 디렉터리에 복제해 합성 키 값에 개행과 `AUTH_MODE=local`을 넣자 별도 환경변수 행이 생겼다. 실제 `.env`는 건드리지 않았다. 추가 행의 적용은 재시작 및 외부 환경변수 우선순위에 따라 달라진다. 원격 코드 실행을 재현했다는 의미는 아니다.

수정 기준: protected 환경에서 설정 API를 비활성화하거나 명시적인 관리자만 허용한다. 값의 타입·길이·개행/NUL 등을 검증한다. 공용 배포 비밀값을 일반 사용자 HTTP 요청으로 수정하지 못하게 한다. 사용자별 키 기능이 필요하면 별도 제품 정책과 저장 경계로 구현한다.

근거: [runtime-probes.json](../.work/audit-2026-09-19/runtime-probes.json)

### S3–S4. 보호 모드와 외부 바인딩의 설정 조합이 안전하지 않다

[mock 로그인 조건](../server/routes/googleAuth.js#L26)은 `NODE_ENV`와 Google 설정만 확인하고 `AUTH_MODE`는 확인하지 않는다. `AUTH_MODE=protected`, `NODE_ENV=test`, OAuth 미설정 조건에서 mock 요청이 200과 세션 쿠키를 반환했다. production 모드에 동일한 우회가 있다고 주장하지 않는다.

[Compose](../docker-compose.yml)는 `8792:8792`, `HOST=0.0.0.0`, 기본 `AUTH_MODE=local` 조합이다. 호스트 방화벽과 네트워크가 허용하면 로그인 없이 접근 가능하다. **현재 직접 실행 중인 서버는 127.0.0.1에 바인딩되어 있어 이 조건과 다르다.**

수정 기준: protected에서는 환경과 무관하게 mock을 금지하고 실제 인증 구성이 없으면 시작을 거부한다. 로컬 Compose는 `127.0.0.1:8792:8792`로 묶는다. 외부 바인딩과 local 인증 조합은 명시적인 개발 예외 없이 시작하지 못하게 한다.

### C1. 두 번째 이후 문서 구역에 원본이 남는다

[구역 교체](../scripts/hwpx/sections.py#L85)와 [다이어그램 삽입](../scripts/hwpx/diagrams.py#L96)이 `Contents/section0.xml`만 처리한다. [마커 검사 도구](../tools/verify-hwpx-markers.py#L25)도 첫 구역만 본다.

OPF에 두 구역을 선언한 합성 HWPX를 실제 빌드했다. 빌드는 exit 0, 첫 구역에는 새 본문이 들어갔지만 `section1.xml`에는 `SECOND_SECTION_STALE_MARKER`가 남았고 전체 검증은 `ok: true`였다. 패키지의 `Preview/PrvText.txt`에는 잔존 내용이 없었다. 초안에 없는 이전 내용이나 민감한 템플릿 내용이 최종 문서에 남을 수 있다. 브라우저 결과 미리보기가 항상 이를 숨긴다는 주장은 아니다.

수정 기준: OPF spine의 모든 구역을 처리하거나 지원 전까지 다중 구역 템플릿을 명확한 422 오류로 거절한다. 임의의 뒤쪽 구역을 조용히 삭제하면 안 된다. 전체 구역의 새 마커·원본 잔존·섹션 수를 검사하는 회귀 검증이 필요하다.

근거: [correctness-evidence.json](../.work/audit-2026-09-19/correctness-evidence.json), [실제 결과 HWPX](../.work/audit-2026-09-19/correctness-outputs/multi-section-built.hwpx)

### C2. 검사를 하지 못했는데 통과로 표시한다

[검증기 래퍼](../server/services/validator.js#L8)는 실행 상태를 무시하고 빈 출력·파싱 실패·예외를 빈 위반 목록으로 바꾼다. [최종 판정](../server/services/validator.js#L48)은 오류 목록이 없으면 `ok: true`이며 native 엔진은 무조건 `available: true`다.

존재하지 않는 합성 파일을 검사했을 때 native 워커는 exit 2와 빈 stdout을 반환했는데, 집계 결과는 `ok: true`, 오류 0, native 사용 가능이었다. Polaris도 미설치였다.

수정 기준: 검사 완료·문서 위반·검사 불가를 구분하고 필수 엔진의 실패는 성공으로 바꾸지 않는다. exit code와 JSON 스키마를 함께 검증하되, 문서 위반을 보고하는 정상적인 non-zero 종료와 실행 자체의 실패를 구분한다. UI에 검사 불가를 표시해야 한다.

### C3. 편집 중인 내용과 다운로드 파일이 다르다

[초안 변경 함수](../client/src/hooks/useDraft.js#L141)가 기존 export 상태를 무효화하지 않는다. [다운로드](../client/src/hooks/useDraft.js#L127)는 기존 URL을 사용하고 [버튼](../client/src/components/ControlPanel.jsx#L145)은 계속 활성화된다.

실제 화면에서 `AUDIT_BEFORE_20260919`로 생성한 다음 “초안 수정”에서 제목과 본문을 바꿨다. 다운로드 URL은 그대로였고 다운로드 이벤트가 발생했다. 해당 URL의 실제 ZIP에는 이전 제목이 있고 새 제목과 새 본문은 없었다. 127.0.0.1에 남아 있던 기존 초안을 보존하기 위해 별도 localhost origin에서 합성 문서로 검사했다.

수정 기준: export와 초안 revision/hash를 연결한다. 제목·본문·순서·섹션·다이어그램 변경 시 다운로드·PDF/HWP 변환·기존 검증 상태를 무효화한다. 빌드 도중 수정한 경우에도 옛 빌드 응답이 최신 초안의 결과로 채택되지 않아야 한다.

근거: [stale-export-browser.json](../.work/audit-2026-09-19/stale-export-browser.json), [검사한 다운로드 바이트](../.work/audit-2026-09-19/stale-export-downloaded.hwpx)

### C4. 다이어그램 누락 경고가 사라진다

브라우저 PNG 생성과 서버 fallback이 모두 실패하면 [Python](../scripts/hwpx/diagrams.py#L136)은 누락을 보고한다. [서버 응답](../server/services/hwpxBuilder.js#L209)에는 `diagramReport`가 있지만 [클라이언트 결과 구성](../client/src/hooks/useDraft.js#L115)이 이를 버린다. 이후 [경고 처리](../client/src/hooks/useDocumentFlow.js#L124)는 없는 값을 읽는다.

수정 기준: 보고서를 끝까지 전달하고 요청한 도형 수와 실제 삽입 수가 다르면 지속적인 불완전 상태를 보여준다. 성공한 문서처럼 알리지 않아야 한다. 이 항목은 소스 경로 확인이며 실제 렌더러 장애 주입까지 수행하지 않았다.

## 과도한 API 호출과 성능

### A1. 재시도와 fallback이 중복 작업을 만든다

[SSE 처리](../client/src/lib/draftStream.js#L55)는 서버가 진행 이벤트를 보냈어도 결과 없이 스트림이 끝나면 `stream-unavailable`로 분류한다. [클라이언트](../client/src/hooks/useDraft.js#L64)는 일반 생성 API를 새로 호출하고, [서버](../server/services/draft.js#L105)는 각 요청마다 최대 두 번 제공자를 호출한다. 작업 ID 기반 중복 방지가 없다.

진행 이벤트 후 EOF를 준 hook 검사에서 `/api/generate-draft/stream` 다음 `/api/generate-draft` 호출을 확인했다. 로컬 모의 제공자에서 다음도 재현했다.

- 확정적인 401에도 제공자를 두 번 호출한다.
- 첫 응답이 잘못된 JSON이고 둘째가 유효한 경우 실제 합계 입력/출력 토큰은 300/30인데 표시값은 200/20이었다. 앞선 응답의 사용량을 잃는다.
- 시도당 timeout 45초로, 두 차례 순차 timeout이면 대략 90초까지 늘어날 수 있다. 이는 설정상 상한이며 실제 지연 부하 측정값은 아니다.

| 사용자 의도/조건 | 클라이언트 생성 요청 | 제공자 호출 시도 | 판단 |
|---|---:|---:|---|
| 정상 초안 생성 | 1 | 1 | 정상 |
| AI JSON/스키마 실패 후 복구 | 1 | 2 | 명세가 허용한 1회 재시도, 사용량 합산 필요 |
| 확정적인 인증 오류 | 1 | 2 | 동일 실패의 불필요한 재시도 |
| 이미 접수된 SSE가 결과 없이 종료 | 2 | 최대 4 | 두 생성 요청 × 각 최대 2회 |
| 취소 후 다시 생성 | 2개의 작업 | 최대 4 | 이전 서버 작업이 계속될 수 있음 |

**최대 4회는 코드 분기의 상한이며 실제 4회 과금 측정값이 아니다.** 인증 오류가 반드시 과금되는 것도 아니다. 외부 AI 요청은 0회로 검사했다.

수정 기준: 하나의 작업 ID/멱등성 키로 SSE와 결과 조회가 동일한 생성 작업을 공유하게 한다. 결과 수신 실패를 새 유료 작업 실행으로 복구하지 않는다. 인증·모델 오류 등 확정적 실패는 재시도하지 않고, 파싱 복구와 일시 장애 재시도의 정책을 분리한다. 모든 응답의 사용량을 합산하며 과금 여부를 알 수 없는 시도는 미확정으로 표시한다.

근거: [ai-call-probe.json](../.work/audit-2026-09-19/ai-call-probe.json), [SSE 재현 테스트](../.work/audit-2026-09-19/useDraft-performance-probe.test.jsx)

### A2. 취소 후에도 서버 작업이 계속된다

[클라이언트 취소](../client/src/hooks/useDraft.js#L132)는 브라우저 fetch만 끊는다. [생성 라우트](../server/routes/draft.js#L21)는 연결 종료 신호를 서비스/제공자에 전달하지 않는다. 로컬 제공자가 응답하기 전에 SSE 클라이언트를 취소했지만 제공자 연결은 완료 시점까지 살아 있었다.

수정 기준: 요청 종료 → 생성 서비스 → 제공자/워커로 AbortSignal을 전달하고 재시도 전에도 확인한다. 대기 중 워커는 큐에서 제거해야 한다. 제공자가 이미 처리한 비용의 환급까지 보장할 수는 없지만 이후 불필요한 시도·CPU 작업은 막을 수 있다. export 워커의 동일 문제는 소스 경로로 확인했으며 워커 취소 부하 재현은 하지 않았다.

### P2 성능·자원 제어 항목

| 항목 | 코드 근거 | 영향과 수정 기준 |
|---|---|---|
| 워커 대기열 무제한 | [utils.js:7](../server/lib/utils.js#L7), [대기 후 timeout 시작:39](../server/lib/utils.js#L39) | 동시 실행 수만 제한하고 대기 수·시간·취소를 제한하지 않는다. 전역 큐 상한, 대기 deadline, 사용자별 동시성, 429/503 조기 거절 필요. 실제 OOM은 재현하지 않았다. |
| 서버 추출 성공 후 로컬 렌더 지속 | [useRhwp.js:111](../client/src/hooks/useRhwp.js#L111) | 변환기가 있을 때 서버 추출이 끝나도 추가 최대 49페이지 WASM 렌더 결과를 나중에 버릴 수 있다. 성공 시 페이지별 루프 중단 필요. 현재 JVM 부재로 해당 조건의 실측은 못 했다. |
| 도형 PNG 동시 생성 수 무제한 | [exportForm.js:25](../client/src/lib/exportForm.js#L25), [서버 20개 한도](../server/routes/export.js#L14) | 21개 이상도 모두 렌더 후 서버에서 거절 가능. 공용 개수 상한을 사전 검증하고 소수 동시 작업으로 제한. |
| 스트림 rate limit 이중 차감 | [index.js:45](../server/index.js#L45), [경로 목록](../server/lib/httpMiddleware.js#L70) | 부모/자식 경로가 모두 매칭되어 1회 요청 후 30→28 실측. 스트림만 쓰면 명목 30회가 약 15회가 된다. 정확한 경로로 한 번만 차감. |
| multipart 메모리 상한의 합산 부재 | [export.js:8](../server/routes/export.js#L8) | memoryStorage는 source + 최대 20개 이미지에 파일별 한도를 적용한다. 후단 PNG 검증 전에 합산 메모리 및 동시 요청을 제한할 필요가 있다. 실제 최대 메모리 측정값은 없다. |

정상적인 추가 호출도 구분했다. native/Polaris는 서로 다른 검증기이고, 생성된 HWPX를 다시 GET해 미리보기로 읽는 것은 바이트 동일성에 필요하다. PDF 전체 페이지 렌더도 별도 사용자 요청이다. HWP의 AI용 본문 추출과 최종 양식 변환은 다른 결과를 만들므로 단순히 하나를 없애면 안 된다.

## 의존성과 기타 보안 항목

### D1. Multer 권고의 실제 적용 범위

설치/잠금 버전은 2.2.0이다. 공식 권고는 이 버전을 포함한 `<2.3.0`의 필드명 처리 DoS를 보고한다: [프로세스 종료 위험](https://github.com/advisories/GHSA-wc9g-mqfw-jrwm), [과도한 배열 인덱스 CPU 사용](https://github.com/advisories/GHSA-535w-7cp7-47q4).

두 개의 제한된 격리 HTTP 재현은 400을 반환했고 프로세스는 정상 종료했다. **현재 검사에서 프로세스 크래시를 재현했다고 보고하지 않는다.** 그러나 업로드 라우트가 영향받는 버전을 사용하므로 공급자 수정 버전 반영과 해당 회귀 검사가 필요하다. diskStorage 파일 디스크립터 누수 권고는 이 앱의 memoryStorage에 직접 적용하지 않았다.

`pnpm audit --prod --json` 결과는 high 4 / moderate 5 / low 3 / critical 0이지만 이를 그대로 12개 실질 결함으로 세지 않았다. `ip-address`, DOMPurify, qs 등은 앱의 사용 조건을 따로 검토했다. 근거: [dependency-audit.json](../.work/audit-2026-09-19/dependency-audit.json), [제한된 재현 결과](../.work/audit-2026-09-19/multer-probe.json).

P2로 남긴 보안 항목은 OAuth state의 시작 브라우저/세션 연결 부재, callback URL의 code/state 로그 기록, 인증용 TTL 저장소의 용량 상한 및 `/auth` rate limit 부재다. reverse proxy 배포 시 client IP/limiter 설정 검증도 필요하다. 실제 OAuth 토큰 교환이나 계정 탈취는 시험하지 않았다. 세부 조건과 코드 위치는 [보안 검토 원문](../.work/audit-2026-09-19/security.md)에 있다.

업로드 extension/MIME/magic, ZIP 경로 탈출 검사, XML 방어 파서, shell을 사용하지 않는 subprocess 인자 전달, 다이어그램 XML escape는 확인했다. 이번 범위에서 명령 주입·ZIP 경로 탈출·다이어그램 입력 XSS는 확인하지 않았다. 악성 HWPX 렌더러 전체에 대한 안전성 보증은 아니다.

기타 정확성 항목: API export에서 문자열이 아닌 body를 빈 문자열로 바꾸는 동작은 명시적인 422 검증으로 바꿔야 한다. `Preview/PrvText.txt`의 4,000자 제한은 패키지 텍스트 미리보기의 제한이며, 실제 HWPX 본문이나 브라우저 결과 미리보기가 잘렸다는 근거로 사용하지 않았다.

## 검증 결과와 한계

| 검사 | 결과 |
|---|---|
| 클라이언트 기존 테스트 | 60/60 PASS |
| 서버 기존 테스트 | 60/60 PASS |
| Python 기존 테스트 | 45/45 PASS |
| 합계 | **165/165 PASS**, 위 결함을 막는 회귀 범위는 부족 |
| 린트 | 오류 0, 기존 경고 2 (`useAuth`, `useProviders`) |
| 프로덕션 클라이언트 빌드 | PASS, 449 modules |
| JS/Python 구문 검사 | PASS |
| 추가 SSE/재시도 probe 테스트 | 각 1개 PASS: 결함의 현재 동작을 재현하는 검사 |
| 실제 브라우저 | 샘플 → 데모 초안 → 생성 → 결과 렌더 → 다운로드 성공, 수정 후 이전 파일 다운로드 결함 재현 |
| localhost 재확인 | 화면 HTTP 200, API `ok: true`, `ready: true` |
| 제품 tracked diff | 없음 |

LSP는 구성된 서버의 timeout/부재로 깨끗한 진단을 확보하지 못했다. 구문 검사·린트·테스트를 대체 근거로 기록하며 LSP 통과를 주장하지 않는다. 실서비스 부하/처리량, 실제 유료 AI·OAuth, Java 변환기의 실제 HWP 왕복, 한컴 오피스 열기, Polaris 검증은 확인하지 못했다. 현재 Java/Polaris 부재와 데모 모드 때문에 별도 검증이 필요하다.

브라우저 화면의 “한컴 오피스에서 정상적으로 열립니다” 문구는 실제 한컴 오피스 실행 증거가 아니다. 이번 보고서는 해당 문구를 호환성 검증 결과로 사용하지 않는다.

## 수정 순서와 완료 기준

1. **외부 접근 경계:** S1–S4를 묶어 소유권, 설정 권한, mock 조건, 바인딩을 일관되게 수정한다. 두 사용자와 익명 요청으로 접근 거절을 검증한다.
2. **문서 신뢰성:** C1–C4를 수정한다. 모든 구역의 잔존 마커, 검증 실패, 편집 후 이전 파일, 도형 누락을 실패 회귀로 먼저 고정한다. 실제 export → GET → ZIP 내용과 최신 초안 revision을 비교한다.
3. **호출 비용:** A1–A2를 수정한다. 진행 이벤트 후 EOF에도 동일 작업을 재사용하고, 401은 한 번만 시도하며, 재시도 사용량을 합산한다. 취소 신호가 제공자와 대기 워커에 도달하는지 확인한다.
4. **장애 내성:** Multer 수정 버전과 회귀를 반영하고 큐·합산 업로드·도형 동시성 상한 및 rate limit 중복을 수정한다. 운영 목표에 맞는 제한 부하 검사를 별도로 수행한다.
5. **서비스 승인:** 수정 후 전체 테스트·빌드·린트를 다시 실행하고 실제 인증·변환기·한컴 호환성·배포 구성을 확인한다. 로컬 체크 성공만으로 외부 서비스 준비 완료로 바꾸지 않는다.

## 재현 자료와 검토 기록

검토 원문: [보안](../.work/audit-2026-09-19/security.md) · [문서 정확성](../.work/audit-2026-09-19/correctness.md) · [호출·성능](../.work/audit-2026-09-19/performance.md) · [QA](../.work/audit-2026-09-19/qa.md) · [설계 컨텍스트](../.work/audit-2026-09-19/context.md)

동일 SHA의 다섯 lane 및 루트 runtime verdict는 [검증 기록](../.work/audit-2026-09-19/ledger.json)에 묶었다. 보조 보고서의 P0 표기와 “paid calls” 표현은 이 통합 문서의 조건부 P1 및 “제공자 호출 시도” 해석을 따른다.

문서 결함은 프로젝트 루트에서 다음 명령으로 합성 파일만 이용해 재현할 수 있다.

```bash
python3 .work/audit-2026-09-19/reproduce-correctness.py all
pnpm -C client exec vitest run ../.work/audit-2026-09-19/useDraft-performance-probe.test.jsx --environment jsdom --root ..
pnpm -C server exec vitest run ../.work/audit-2026-09-19/draft-retry-performance-probe.test.js --root ..
```

현재 localhost는 기존 생성 파일이 시작 시 자동 정리되지 않도록 임시 보존 설정으로 실행했다. 서버가 종료된 경우 같은 방식으로 재실행한다. 이 설정은 장기 운영용 저장 정책이 아니다.

```bash
GENERATED_TTL_MS=9007199254740991 GENERATED_MAX_BYTES=9007199254740991 pnpm run dev
```
