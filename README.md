# AI HWP

HWP·HWPX 양식을 업로드해 AI 문서 초안을 만들고, 기존 표의 지정한 칸을 채우는 로컬 문서 생성 서비스입니다. 최신 통합본은 이 저장소의 `main` 루트에서 실행합니다.

**2026년 12월 24일 업데이트**

- 클라이언트와 서버의 문서 엔진을 **rhwp 0.9.3**으로 변경했습니다.
- 최신 통합 소스와 실행 가이드를 기본 브랜치에 정리했습니다. 기존 v1~v4 자료는 [이전 버전 보관함](./archive/README.md)에서 확인할 수 있습니다.
- HWPX 지정 칸 입력, 편집 가능한 비교표·일정표, 미리보기와 다운로드 일치 검증을 제공합니다.

[오늘의 변경사항](./CHANGELOG.md#2026-12-24) · [전체 변경 이력](./CHANGELOG.md) · [폴더 구조](#폴더-구조) · [자동 테스트 결과](https://github.com/younghai/AI_hwp/actions/workflows/ci.yml)

> 현재 엔진의 지원 범위와 기존에 확인된 문서 표시 문제는 [변경 이력의 품질 점검](./CHANGELOG.md#2026-12-24)을 참고하세요. 유료 AI 제공자 호출과 한컴오피스에서 열기는 별도 검증이 필요합니다.

## 🚀 Quick Start

```bash
# 요구사항: Node 22+, pnpm 10, Python 3.9+
pnpm install --frozen-lockfile             # client + server 의존성 설치
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt   # 다이어그램용 (선택)

cp server/.env.example server/.env         # AI API 키 입력 (UI에서 입력해도 됨)
pnpm run dev                               # client(5192) + server(8792) 동시 실행
```

- **클라이언트** — http://127.0.0.1:5192
- **서버 API** — http://127.0.0.1:8792
- 대체 포트로 실행 — `pnpm run dev:auto` (client 5193 + server 8793)

AI API 키는 두 가지 방법으로 설정할 수 있습니다.

1. `server/.env` 파일에 직접 입력 (`ANTHROPIC_API_KEY` 등 — 서버 재시작 필요)
2. 로컬 모드에서 UI 우측 상단 **프로바이더 설정**에 입력 → `server/.env`에 저장. protected 모드의 공용 키는 배포 환경에서만 관리합니다.

> 💡 **API 키 없이도 전체 흐름을 체험할 수 있습니다.** 키가 없으면 "데모" 프로바이더가 자동 선택되어 예시 초안을 생성합니다(실제 AI 아님). 실제 AI 생성만 키가 필요합니다. 편집 중인 초안은 자동 저장되어 새로고침해도 복구할 수 있습니다.

### 🔐 외부 배포 (protected 모드)

로컬 기본값은 `AUTH_MODE=local`(단일 사용자용)입니다. 랜딩 페이지에서 문서 작업을 바로 시작할 수 있고, 화면에서 문서를 다운로드할 때 Google 로그인을 안내합니다. 외부/팀에 공개하려면 `server/.env`에서 아래를 설정합니다. [환경변수 예시](server/.env.example)

```bash
AUTH_MODE=protected          # 실제 AI 생성과 다운로드에 Google 로그인 세션 필요
NODE_ENV=production          # mock 로그인 비활성 + 쿠키 secure(HTTPS)
GOOGLE_CLIENT_ID=...         # protected 모드는 Google OAuth 필요
GOOGLE_CLIENT_SECRET=...
```

protected 모드에서는 로그인 전 예시 초안 생성과 HWPX 미리보기를 체험할 수 있습니다. 로그인하면 같은 미리보기 문서의 다운로드를 이어갑니다. 인증이 필요한 경로와 산출물은 세션별로 제한되며, HTTPS 프록시 뒤에서 운영합니다.

- Google 사용자 ID를 생성물 소유자로 기록합니다. 생성 파일과 `.work/artifacts`의 소유권 메타데이터를 함께 백업·복원해야 합니다. 기존 소유자 정보가 없는 파일은 삭제하지 않으며 protected 모드에서 공개하지 않습니다.
- protected 모드에서는 mock 로그인과 웹 공용 키 변경을 사용할 수 없습니다. 사용자별 provider OAuth 연결은 별도입니다.
- 신뢰하는 reverse proxy를 사용할 때만 정확한 hop 수로 `TRUST_PROXY_HOPS`를 설정하세요. 프록시를 우회하는 직접 접근은 네트워크에서 차단해야 합니다.
- `AUTH_MODE=local`은 기본적으로 loopback에서만 시작합니다. 컨테이너 내부 바인딩 예외 `ALLOW_INSECURE_LOCAL_AUTH=true`는 호스트 포트를 loopback에 게시한 로컬 실행에만 사용하세요.

### 🐳 Docker (단일 컨테이너 배포)

Node·Python·libcairo(다이어그램용)·한글 폰트가 모두 포함된 단일 이미지로, 하나의 프로세스가 API와 빌드된 SPA를 함께 서빙합니다. **호스트에 cairo/폰트가 없어도 다이어그램 임베딩이 그대로 동작**합니다.

```bash
docker compose up --build            # 빌드 후 http://127.0.0.1:8792
# 직접 실행할 수도 있습니다
docker build -t ai-hwp .
docker run -p 127.0.0.1:8792:8792 -e ALLOW_INSECURE_LOCAL_AUTH=true ai-hwp
```

- 실제 AI 키/OAuth 시크릿은 이미지에 굽지 않습니다 — 런타임에 주입하세요. `cp server/.env.example .env` 후 채우면 `docker compose`가 자동 로드합니다(`.env`, 선택).
- 외부 공개 시 `AUTH_MODE=protected` + `NODE_ENV=production` + `GOOGLE_CLIENT_ID/SECRET` + HTTPS 프록시를 함께 설정하세요.
- 프로덕션 서버는 `HOST=0.0.0.0`으로 바인딩되며(컨테이너 기본), 로컬 직접 실행은 `127.0.0.1`이 기본입니다.

## 🎨 기능

- **HWP/HWPX 업로드** — 드래그앤드롭 + 클릭, 파일 크기/페이지 수/형식 표시 (extension + MIME + magic bytes 3중 검증)
- **rhwp 로컬 파싱** — 브라우저에서 첫 페이지를 미리 보고 본문을 추출합니다. 표 구조 추출과 HWPX 생성에는 원본 파일을 앱 서버로 보냅니다. 실제 AI 생성에는 추출한 본문을 선택한 AI 제공자에게 보냅니다.
- **문서 타입** — 보고서 / 제안서 / 회의록 / 공문서 / 기본 문서 (타입별 목차 템플릿 제공)
- **AI 초안 생성** — Anthropic Claude / OpenAI / Kimi / xAI (API 키 저장 + OAuth 지원)
- **SQLite 사용량 원장** — 최근 24시간 토큰·추정 비용·요청 수를 사용자별로 기록하고, 한도를 넘기면 실제 AI 호출 전에 차단합니다. 데모 호출은 과금 한도에서 제외합니다.
- **표·흐름도 자동 삽입** — 비교표와 일정표는 다운로드한 HWPX에서 셀을 편집할 수 있습니다. 흐름도는 PNG로 삽입합니다. 보고서 데모에서 두 표를 확인할 수 있습니다.
- **양식 구조 분석** — HWPX 업로드 시 빌더와 같은 분류기로 채울 섹션·본문 단락 수를 읽어 화면에 보여 주고, 그 구조를 AI 프롬프트에 그대로 전달합니다. 표 안 첨부 양식의 라벨은 본문 섹션에서 제외합니다.
- **HWPX 내보내기** — 양식 유지 + AI 본문 치환 + 구조 검증(validation) 후 다운로드
- **HWP 양식과 다운로드** — HWP 원본을 HWPX 양식으로 변환하고, 생성된 HWPX는 HWP로도 내려받을 수 있습니다. Java 변환기를 실행할 수 없는 환경에서는 내장 rhwp 엔진을 사용합니다.

### 공문 양식에서 지정한 칸만 채우기

첫 화면에서 **공문 담당자 지정 입력** 샘플을 선택하거나, HWPX 업로드 후 **작업 방식 → 양식의 지정 칸만 채우기**를 선택합니다. 같은 항목명이 여러 번 나와도 구역·표·행·열로 구분합니다. 원본 값을 수정하고 **입력한 칸으로 HWPX 생성**을 누르면 저장한 HWPX를 다시 열어 선택한 칸의 값과 나머지 입력 칸의 원본 값을 대조합니다. 화면에는 확인한 칸 수와 변경 전후 값을 표시합니다. 위치나 값이 달라지면 해당 파일의 다운로드를 중단합니다.

이 모드는 AI 호출 없이 본문 표의 항목명과 오른쪽 값 칸을 한 쌍씩 읽습니다. 한 문단의 일반 텍스트 값을 지원하며 중첩 표나 개체가 들어 있는 칸은 편집 대상에서 제외합니다. 원본에 있던 값을 직접 지우면 해당 칸이 비워집니다.

### 다이어그램 사전 요건 (선택)

흐름도의 PNG 변환이 실패하면 서버가 `libcairo`를 이용해 재시도합니다. 양쪽 변환이 모두 실패하면 생성을 중단합니다. 비교표와 일정표는 PNG 변환 없이 생성합니다. 표와 흐름도를 합해 문서당 최대 20개를 삽입할 수 있습니다.

```bash
brew install cairo          # macOS (서버가 /opt/homebrew/lib 을 자동 탐색)
apt-get install libcairo2   # Debian/Ubuntu
```

### 문서 생성과 오류 처리

- HWPX 양식의 XML 구역을 문서에 선언된 순서대로 편집합니다. 구역 선언과 실제 파일 구성이 일치하지 않으면 생성을 중단합니다.
- 초안 생성은 원문 추출이 끝난 뒤 활성화됩니다. 서버의 표 구조 추출에 실패하거나 10초를 넘기면 브라우저에서 추출한 텍스트를 사용합니다.
- 초안을 수정하면 이전 결과의 다운로드·변환을 비활성화합니다. 수정한 내용으로 다시 생성한 뒤 다운로드하세요.
- 필수 검증기를 실행할 수 없거나 문서 오류가 발견되면 완료로 표시하지 않습니다. Polaris는 선택적 검증기입니다.
- AI 스트림 연결이 끊겨도 새 유료 생성을 자동 실행하지 않습니다. 파싱/스키마 복구는 최대 1회이며, 제공자 오류는 자동 재시도하지 않습니다.
- AI 응답이 길이 한도에서 잘리거나 제공자가 작성을 거절하면 별도 오류로 알리고 다시 요청하지 않습니다. Anthropic 호출은 스트리밍으로 받아 작성 중인 섹션 수를 표시하며, 45초 동안 아무 응답이 없을 때만 중단합니다.
- 원문 텍스트(12,000자), 작성 목표(400자), 추가 참고(300자)의 상한은 서버에서도 검사합니다. 상한을 넘는 요청은 AI를 호출하기 전에 거절합니다.
- HWPX 양식 구조 분석에 실패해도 초안 생성은 계속됩니다. 이 경우 기존 텍스트 휴리스틱으로 섹션 수를 추정합니다.
- AI 사용량은 SQLite 원장(`.work/usage.sqlite`, `USAGE_DB_PATH`로 변경 가능)에 소유자 해시와 토큰·비용만 기록합니다. 기본 한도는 최근 24시간 토큰 2,000,000개, 추정 비용 US$20, 요청 200개이며 `USAGE_DAILY_TOKEN_LIMIT`, `USAGE_DAILY_COST_LIMIT_USD`, `USAGE_DAILY_REQUEST_LIMIT`로 바꾸거나 0으로 끕니다. 현재 여유는 `GET /api/usage`와 생성 응답의 `usage.quota`에서 확인할 수 있습니다.
- 본문은 줄바꿈이 있으면 줄마다 한 문단, 줄바꿈이 없으면 문장마다 한 문단으로 들어갑니다. `2026. 7. 3.` 같은 날짜, 항목 기호(`1.`, `가.`), 영문 약어에서는 나누지 않습니다.
- 로컬 검증 결과와 실제 AI·Google OAuth·한컴 오피스 호환성·운영 부하 검증은 별개입니다. 상세 변경과 검증 기록은 `docs/remediation-2026-09-19.md`를 참고하세요.

## 폴더 구조

| 경로 | 내용 |
| --- | --- |
| [`client/`](./client/) | React 화면, 문서 미리보기와 브라우저 측 파싱 |
| [`server/`](./server/) | Express API, AI 호출, 인증, HWP 변환과 사용량 관리 |
| [`shared/`](./shared/) | 클라이언트와 서버가 함께 쓰는 검증·변환 코드 |
| [`scripts/`](./scripts/) | Python HWPX 생성기, 양식 분석과 문서 품질 검사 |
| [`templates/`](./templates/) | 기본 HWPX 양식과 예시 문서 |
| [`testdata/`](./testdata/) · [`e2e/`](./e2e/) | 문서 검증 사례와 브라우저 전체 흐름 테스트 |
| [`docs/`](./docs/) | 설계 결정, 기능별 설계, 품질 점검 및 개선 기록 |
| [`tools/`](./tools/) · [`hooks/`](./hooks/) · [`skills/`](./skills/) | 검증 도구와 개발 작업 지침 |
| [`specs/`](./specs/) | 문서 유형별 검증 규칙 |
| [`archive/previous-main/`](./archive/previous-main/) | 이전 기본 브랜치의 v1~v4와 문서 보관본 |
| [`CHANGELOG.md`](./CHANGELOG.md) | 날짜별 변경 이력과 확인된 제한사항 |
| [`.github/workflows/`](./.github/workflows/) | 기본 브랜치의 자동 설치·테스트·브라우저 검증 |

## 🧪 검증 명령

| 목적 | 명령 |
|------|------|
| **완료 선언 전 필수 검증** | `bash hooks/pre-completion-checklist.sh` |
| 단독 E2E 스모크 테스트 | `bash tools/smoke-test.sh` |
| 브라우저 스모크 (Playwright) | `pnpm run test:e2e` |
| HWPX 마커 검증 | `python3 tools/verify-hwpx-markers.py <hwpx_path> MARKER1 ...` |
| 격리 골든 문서 품질 검사 | `bash scripts/run-golden-isolated.sh` |
| 클라이언트 프로덕션 빌드 | `pnpm -C client build` |
| 서버 syntax 체크 | `cd server && for f in index.js lib/*.js services/*.js routes/*.js; do node --check "$f"; done` |

## 변경 이력

[전체 변경 이력](./CHANGELOG.md)에서 날짜별 내용과 검증 범위를 확인할 수 있습니다.

| 날짜 | 주요 변경 |
| --- | --- |
| [2026-12-24](./CHANGELOG.md#2026-12-24) | 기본 브랜치 통합, 폴더 정리, rhwp 0.9.3 업데이트와 검증 |
| [2026-12-14](./CHANGELOG.md#2026-12-14) | 지정 칸 입력, 편집 가능한 표, AI 초안과 사용량 관리 |
| [2026-12-04](./CHANGELOG.md#2026-12-04) | rhwp 0.9.1 적용 |
| [2026-09-27](./CHANGELOG.md#2026-09-27) | 문서 품질 CI와 테스트 파일 보존 |
| [2026-07-12](./CHANGELOG.md#2026-07-12) | HWP 다운로드와 배포 정리 |
| [2026-07-03](./CHANGELOG.md#2026-07-03) | v4 안정화 및 보안 개선 |

## 🔁 의존성 변경 후 필수 절차

`package.json` 수정, `pnpm install`, 또는 "이상한 캐시 문제" 체감 시:

```bash
bash hooks/post-deps-change.sh   # 프로세스 kill + Vite cache 삭제
pnpm run dev                     # dev 서버 재시작
# 브라우저에서 Cmd+Shift+R (하드 리프레시)
bash tools/smoke-test.sh         # 정상성 재검증
```

## 📜 Self-Learning Protocol

프로젝트는 사용 중 **스스로 학습**하도록 설계:

1. **실수 발생** → `docs/lessons-learned.md` 맨 위 항목 추가 + `CLAUDE.md` 관련 규칙에 이력 업데이트
2. **같은 작업 반복** → `skills/<workflow>.md` 추가
3. **망가지는 케이스** → `hooks/*.sh` 에 가드 + `tools/*` 에 검증 도구 추가

자세한 사용법은 [`CLAUDE.md`](./CLAUDE.md) 참고.

## 🔗 참고

- 문서 파싱/렌더링/변환: [`@rhwp/core`](https://www.npmjs.com/package/@rhwp/core) (`0.9.3` exact pin)
- HWPX 빌더: [`scripts/build_hwpx.py`](./scripts/build_hwpx.py) (repo 내장)

## ⚖️ 라이선스

이 저장소는 [MIT License](./LICENSE)로 배포됩니다.

Docker 이미지에 번들되는 HWP→HWPX 변환기 [vsdn/hwpConverter](https://github.com/vsdn/hwpConverter)는
**Apache-2.0**이며 별도 고지를 따릅니다 — [`NOTICE`](./NOTICE) 및 이미지 내
`vendor/hwpconverter/LICENSE-hwpConverter` 참조 (repo에는 소스가 포함되지 않고 빌드 시 지정 커밋을 받아옵니다).
