# HWP Demo 감사 후 수정 결과

검증일: 2026-09-19 · 기준 HEAD: `16ef2350a18e23895c3abffe5e249531c08df105` · 변경은 로컬 미커밋 상태.

현재 상태: 주요 수정 구현과 로컬 기능 검증 완료. 독립 코드 재검토 APPROVE, 독립 화면 검토 2개 PASS. 외부 배포하지 않았다.

최종 소스 변경 지문: `795f6758abcc7bb050ffc34b1dd649082febee90b7d2cd2fb0dc8d7a74df7b73`. [검증 대장](../.work/remediation-2026-09-19/ledger.json).

## 반영한 동작

| 감사 항목 | 수정 결과 | 검증 |
|---|---|---|
| S1 문서 소유권 | 영속 메타데이터에 소유자 ID 저장. 이력·다운로드·변환에서 같은 소유권 검사. 다운로드는 private/no-store. 기존 소유자 없는 파일은 보존하고 protected에서 숨김 | 실제 빌더로 만든 문서: 작성자 200, 타 사용자 404, 익명 401, 타 사용자 이력 제외·변환 404 |
| S2 설정 권한·환경변수 삽입 | protected 설정 쓰기 403, UI는 배포 관리 안내. local 입력 타입·길이·제어문자 검사 및 dotenv 직렬화 | HTTP 거부·직렬화 회귀. 테스트 쓰기는 격리 |
| S3–S4 인증·바인딩 | protected mock 로그인 금지, 실제 OAuth 미설정 시작 거부. Compose 호스트 포트는 loopback 기본값. 외부 local 바인딩은 명시적 예외 필요 | 인증 조건별 회귀·Compose 구성 확인 |
| C1 다중 XML 구역 | manifest/spine/실제 파일을 검사해 지원하지 않는 다중 구역 템플릿은 422. 모든 구역을 마커 검증 | 실제 다중 구역 업로드 422 `UNSUPPORTED_SECTION_LAYOUT` |
| C2 필수 검증 | native 검증 실행/출력 실패는 503, 문서 오류는 실패 처리. 검증 불가를 통과로 표시하지 않음 | 실제 잘못된 파일 503, 정상 생성물 native 통과 |
| C3 이전 결과 다운로드 | 편집·원본 교체·문서 유형/필드 변경 시 생성물 무효화. 작업 revision과 취소 신호로 늦은 결과 차단 | 클라이언트 회귀 및 최종 브라우저 검증. 편집 시 이전 검증 알림도 즉시 제거 |
| C4 도형 누락 | 도형 삽입 개수/보고서 검증, 누락은 422. 결과 보고서 보존 | 실패 주입 회귀 |
| A1 중복 AI 호출 | SSE 실패 후 자동 새 생성 제거. 제공자 오류는 즉시 실패, JSON/스키마 실패만 최대 한 번 재시도. 모든 응답 사용량 합산 | 로컬 모의 제공자: 인증 오류 1회, 파싱 복구 최대 2회, SSE 중단 자동 재요청 0회 |
| A2 취소 전달 | HTTP 종료 신호를 AI·변환·빌드·검증에 전달. 대기 작업 제거, 실행 프로세스 종료 후 슬롯 반환. 변환 부분 파일 정리 | 실제 로컬 HTTP/자식 프로세스 취소 회귀 |
| D1 Multer | 2.3.0으로 고정, 큰 숫자 배열 인덱스 제한 | 설치·잠금 일치, 관련 권고 제외 |
| 성능·자원 | 워커 큐 길이/대기시간/출력 상한, multipart 전체/개별/동시 요청 상한, 도형 최대 20개·래스터화 동시 3개, 추출 후 불필요 렌더 중단 | 경계값·과부하·취소 회귀 |
| 기타 보안 | OAuth state를 시작 브라우저·사용자에 연결, TTL 저장소 용량 제한, auth rate limit, 명시적 프록시 설정, 요청/응답 로그에서 인증 헤더와 query 제거 | 인증·HTTP 회귀 |
| 추가 검토 | Google 안정 ID 기준 OAuth 소유권, 갱신 중복 제거와 취소/timeout, stale 파일 파싱·HWP/PDF 다운로드 차단 | 독립 검토 후 회귀 추가 |

복구 가능한 작업 조회나 durable AI job 저장을 새로 만들지는 않았다. SSE 결과가 유실되면 오류를 보여 주고 자동 유료 작업 재실행을 막는다. 사용자가 직접 다시 생성한 요청은 새 작업이다.

## 로컬 검증

- 독립 화면 검토: 최종 7개 상태 모두 PASS. 편집 직후 이전 검증 알림 제거와 비활성 버튼 표시 확인. [화면 검토 기록](../.work/remediation-2026-09-19/visual-summary.md).
- 전체 테스트 **260개 통과**: 클라이언트 91 / 서버 122 / Python 47.
- 프로덕션 빌드 PASS, 린트 오류 0·기존 경고 2(`useAuth`, `useProviders`).
- 변경된 서버/공유 JS 44개 구문 검사, Python 4개 compile 검사 PASS.
- 실제 브라우저: 복구 → 원본 재업로드 → 빌드 → 제목/본문 편집 → 이전 다운로드/검증 제거 → 다시 빌드 → 회의 정보 변경 → 재빌드 → HWPX 다운로드 PASS.
- 실제 내려받은 HWPX의 새 제목·본문·회의 일시·참석자 마커 확인, 이전 제목·본문 마커 없음. 회의 메타데이터는 대응하는 표 셀이 있는 양식에서 검증했다.
- PDF 버튼으로 생성된 실제 파일 확인: 2페이지, 161,173 bytes, `%PDF-`/EOF 확인. 브라우저 download-event 도구는 Blob 저장을 감지하지 못했으나 파일이 실제 저장됐다.
- 마지막 코드 재로딩 이후 브라우저 console 오류 0. 편집 중 HMR의 과거 hook-order 오류는 재로딩 전 기록으로 구분했다.
- `tools/smoke-test.sh` 실제 API → HWPX → 다운로드 → 마커 검사 PASS.
- 재시작 전 보존 대상 생성 파일 11개 모두 같은 SHA-256 유지.

증거: [최종 화면 검증](../.work/remediation-2026-09-19/browser-round3.json), [전체 실행 기록](../.work/remediation-2026-09-19/browser-checks.json), [독립 코드 검토](../.work/remediation-2026-09-19/review.md), [통합 테스트 로그](../.work/remediation-2026-09-19/test-all-final.log).

실제 소유권 검증 근거는 `.work/remediation-2026-09-19/ownership-e2e.json`, 다운로드는 `owner-download.hwpx`다. 제목/본문 마커 모두 확인했다. 실제 문서 구조 검증은 native 엔진으로 수행했고 선택형 Polaris는 미설치다.

## 남은 범위와 제한

- 문서 유형별 입력값은 양식의 대응하는 라벨/값 표 셀을 채운다. 해당 셀이 없는 일반 양식에 새 메타데이터 표를 자동 추가하는 기능은 없다.
- 실제 Google/provider OAuth 교환, 유료 AI 호출, 운영 트래픽 부하는 실행하지 않았다. 제공자 취소가 이미 발생한 비용의 환급을 보장하지는 않는다.
- Java 변환기 경로가 없어 실제 HWP 왕복과 한컴 오피스 열기는 미검증이다. Polaris도 미설치다.
- 다중 XML 구역은 안전하게 거절한다. 여러 페이지와 여러 XML 구역은 다른 개념이며, 단일 구역의 여러 페이지 문서는 허용한다.
- 인증 세션과 OAuth 토큰은 프로세스 메모리다. 재시작 후 재로그인이 필요하며 여러 서버 인스턴스의 공유 인증 저장소는 구현하지 않았다. 문서 소유권 메타데이터는 `.work/artifacts`에 영속 저장한다.
- 생성 파일 정리는 보존 정책에 따른다. 현재 localhost는 기존 파일 보호를 위해 TTL/용량 정리를 사실상 유예한 설정으로 실행했다. 운영 보존 정책을 확정한 것으로 해석하면 안 된다.
- 의존성 감사의 나머지 high 1 / moderate 5 / low 2는 별도 적용성 검토 대상이다. Multer 관련 권고만 이번 패치에서 해소했다.
- LSP 진단은 환경의 timeout/미설치 때문에 확보하지 못했다. 구문 검사·린트·실제 테스트·빌드로 검증하며 LSP 통과를 주장하지 않는다.

## 검증 중 설정 파일 변경 사고

13:37:21 KST에 수정 전 권한 결함을 재현하던 테스트가 실제 `server/.env`에 가짜 OpenAI 키를 저장했다. 가짜 값은 exact-match로 빈 값으로 바꿨으며 다른 내용은 byte 단위로 보존했다. 사고 상태는 접근 권한 600의 비공개 백업으로 남겼다. 테스트의 설정 쓰기는 격리된 sink로 바꿨고 이후 테스트 전후 실제 `.env` 해시가 동일함을 확인했다.

이전 OpenAI 값의 백업은 찾지 못했다. 이전 감사에서 데모 모드를 확인했지만, 이를 원래 키가 비어 있었다는 확정 증거로 사용하지 않는다. 기존 키 복원을 완료했다고 주장하지 않는다. 상세 기록: [설정 파일 사고 기록](../.work/remediation-2026-09-19/security-env-incident.md).

## 실행

[로컬 화면](http://localhost:5192) · [API 상태](http://127.0.0.1:8792/api/health)

```bash
GENERATED_TTL_MS=9007199254740991 GENERATED_MAX_BYTES=9007199254740991 pnpm run dev
```

## 주요 변경 파일

- 인증·소유권: `server/lib/authGuard.js`, `artifacts.js`, `oauthTokens.js`, `httpMiddleware.js`, 인증/생성물/이력/설정 라우트, `docker-compose.yml`.
- 문서 정확성: `server/services/hwpxBuilder.js`, `validator.js`, `scripts/hwpx/template_sections.py`, `scripts/build_hwpx.py`, `shared/schema.js`.
- AI·자원: `server/services/ai.js`, `draft.js`, `hwpConvert.js`, `server/lib/utils.js`, `multipart.js`, `requestAbort.js`, `shared/limits.js`.
- 화면 상태: `client/src/App.jsx`, `hooks/useDraft.js`, `useDocumentFlow.js`, `useRhwp.js`, `lib/exportForm.js`, `rasterize.js`, `pdf.js`, `ProviderSettings.jsx`, `ValidationPanel.jsx`, `styles.css`, `lib/feedback.js`.
- 실행 일관성: 기존 머신 전용 pnpm store 경로를 `.npmrc`에서 제거하고, Multer 선언과 잠금을 2.3.0으로 일치시켰다. 동결 잠금 검사 통과.

검증 화면은 [완료 상태](../.work/remediation-2026-09-19/ui/round3/02-built-preview.png)와 [보호 모드 설정](../.work/remediation-2026-09-19/ui/round3/05-protected-settings.png)에 저장했다. 초기 full-page 캡처의 JPEG/PNG 확장자 불일치와 중복 이어붙이기 문제는 비공개 증거 폴더로 분리하고, 정상 viewport 캡처를 PNG로 변환해 재검사했다.
