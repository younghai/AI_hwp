# AI HWP — HWP 템플릿 기반 AI 문서 생성 서비스

HWP/HWPX 양식을 올려 AI로 회의록·사업계획서·제안서·공문 초안을 만들거나, AI 호출 없이 HWPX 표에서 선택한 칸만 채울 수 있습니다.

- **HWPX 미리보기와 다운로드에 같은 파일을 사용합니다.** 화면에는 처음 5쪽까지 표시합니다. HWP 변환본은 쪽 나눔이 달라질 수 있습니다.
- localhost에서 독립 실행 — 외부 경로 의존 없음 (`scripts/`, `templates/` 내장)
- 원본: [younghai/AI_hwp](https://github.com/younghai/AI_hwp) 의 v4를 독립 repo로 추출
- **12월 업데이트** · 지정 칸 입력, 편집 가능한 비교표·일정표, 양식에 맞춘 초안 생성, AI 사용량 한도 관리를 추가했습니다. [변경 이력과 알려진 문제](#변경-이력-changelog)

> 🧭 **작업 시작 전 반드시 읽을 것**: [`CLAUDE.md`](./CLAUDE.md) — 절대 규칙(R1~R8), 실수 이력, 아키텍처 제약
> 📚 **의사결정 배경**: [`docs/adr/`](./docs/adr/) · 📘 **실수 레지스트리**: [`docs/lessons-learned.md`](./docs/lessons-learned.md)

---

## 🚀 Quick Start

```bash
# 요구사항: Node 22+, pnpm 10, Python 3.9+
pnpm install                               # workspace 설치 (client + server)
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt   # 다이어그램용 (선택)

cp server/.env.example server/.env         # AI API 키 입력 (UI에서 입력해도 됨)
pnpm run dev                               # client(5192) + server(8792) 동시 실행
```

- **클라이언트**: http://127.0.0.1:5192
- **서버 API**: http://127.0.0.1:8792
- 대체 포트로 실행: `pnpm run dev:auto` (client 5193 + server 8793)

AI API 키는 두 가지 방법으로 설정:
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
# 또는 직접:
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

## 📂 폴더 구조

```
.
├── CLAUDE.md               # 🧭 절대 규칙 + 실수 이력 (작업 시작점)
├── shared/                 # client+server 공용 (escape, validate, docTypes)
│
├── server/                 # Express (Node.js) — port 8792
│   ├── index.js            # 부트스트랩 (~35줄)
│   ├── lib/                # errors, env, oauth, session, upload, providers-config, utils
│   ├── services/           # ai, draft, hwpxBuilder, validator, polarisValidator
│   └── routes/             # health, providers, auth, googleAuth, draft, export, samples
│
├── client/                 # React + Vite — port 5192
│   └── src/
│       ├── App.jsx         # 조합만 (~135줄)
│       ├── lib/            # diagrams, helpers
│       ├── hooks/          # useRhwp, useDraft, useProviders, useToast
│       └── components/     # TopBar, ProviderSettings, ControlPanel, PreviewPanel, …
│
├── scripts/                # Python 워커 — Node가 spawn (build_hwpx.py 등)
├── templates/              # HWPX 템플릿 + 샘플 문서
├── specs/                  # docType별 polaris 검증 규칙
│
├── docs/adr/               # Architecture Decision Records
├── docs/lessons-learned.md # 실수 레지스트리
├── skills/                 # 재사용 워크플로우 (markdown)
├── hooks/                  # 자동화 가드레일 (shell)
└── tools/                  # 검증 스크립트 (smoke-test, verify-hwpx-markers)
```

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

## 변경 이력 (Changelog)

이 이력은 `codex/hwp-quality-safety-2026-09-27` 브랜치의 통합본 기준입니다. 이 브랜치는 저장소 루트에서 실행합니다. [기존 main의 v4](https://github.com/younghai/AI_hwp/tree/main/v4)는 별도 버전입니다.

### 2026-12-24 — rhwp 0.9.3 업데이트

- 클라이언트와 서버의 `@rhwp/core`를 0.9.1에서 **0.9.3으로 함께 변경**하고 lockfile의 npm 무결성 값을 갱신했습니다. 설치 시 `pnpm install --frozen-lockfile`을 사용합니다.
- GitHub Actions에서 양쪽에 0.9.3이 설치된 것을 확인했습니다. 클라이언트 테스트 106건, 서버 테스트 161건, Python 테스트 80건과 기본 문서 7건이 통과했습니다. Java 없이 HWP↔HWPX 변환과 실제 브라우저의 업로드·초안·미리보기·다운로드 바이트 일치도 확인했습니다. [검증 결과](https://github.com/younghai/AI_hwp/actions/runs/51549998554) · [rhwp 0.9.3 릴리스 노트](https://github.com/edwardkim/rhwp/releases/tag/v0.9.3)

### 2026-12-24 — 0.9.1 문서 품질 점검 결과

아래 결과는 업데이트 전 **0.9.1**에서 확인했습니다. 0.9.3에서 각 현상이 해결됐는지는 별도로 확인해야 합니다.

| 점검 항목 | 결과 | 사용 시 확인할 점 |
| --- | --- | --- |
| 생성 파일 | [기본 문서 7건](./testdata/golden/) 모두 기존 채점 기준 통과 | 재업로드 시 추출되는 텍스트와 그림 표시도 별도 확인해야 합니다. |
| AI에 전달할 원문 | 서버 추출을 쓸 수 없을 때 로컬 추출기가 연속된 같은 글자를 하나로 줄이는 사례를 확인했습니다. 120행 비교표에서 행 식별자 91개가 원문과 일치했습니다. | 금액·날짜·시간을 원본과 대조하세요. 이 수치는 해당 표 한 건의 결과입니다. |
| 흐름도 | [회의록 예제](./testdata/golden/03-diagram-docfields/)에서 파일에 포함된 PNG가 빈 상자로 표시됐습니다. | 그림 참조 방식을 바꾼 실험본에서는 표시됐습니다. 생성기 수정은 아직 반영하지 않았습니다. |
| HWP 변환 | [비교표·일정표 예제](./testdata/golden/06-editable-tables/)가 rhwp 변환 후 2쪽에서 3쪽으로 늘었습니다. | 제출 전 표의 위치와 마지막 쪽을 확인하세요. 한컴오피스에서의 결과는 별도 검증이 필요합니다. |

### 2026-12-14 — 양식 입력과 표 편집

- HWPX에서 문서에 선언된 순서대로 여러 구역을 처리합니다. 지정 칸 입력 모드에서는 구역·표·행·열로 위치를 구분하고, 저장 후 변경한 값과 나머지 입력 칸을 다시 확인합니다.
- 비교표와 일정표를 한글에서 셀별로 수정할 수 있는 표로 저장합니다. 저장한 표의 행과 셀 값을 요청 내용과 대조합니다.
- 예시 문서와 미리보기를 로그인 전에 체험할 수 있습니다. 화면에서 다운로드할 때 로그인을 안내하며, Java 변환기를 쓸 수 없으면 rhwp로 HWP와 HWPX 변환을 시도합니다.
- 예시 문구가 남거나 예산표 합계가 맞지 않는 경우 검증 패널에 경고를 표시합니다.

### 2026-12-14 — 문단 분리와 AI 호출 계층

- 문단 분리기가 공문 날짜 표기(`2026. 7. 3.`)를 여러 문단으로 쪼개던 문제를 고쳤습니다. 줄바꿈으로 나눈 문단은 줄 단위로 유지합니다. 골든 검사에 해당 사례(07)를 추가했습니다.
- Anthropic 호출을 스트리밍과 JSON 스키마 강제 출력으로 바꾸고 응답 길이 한도를 4,096에서 16,000 토큰으로 올렸습니다. 잘린 응답과 거절은 별도 오류 코드(`AI_OUTPUT_TRUNCATED`, `AI_PROVIDER_REFUSED`)로 구분합니다. 제공자가 스키마 요청을 400으로 거절하면 스키마 없이 한 번 다시 보냅니다.
- 초안 생성 입력의 길이 상한을 서버에서 강제하고, 섹션 재생성 프롬프트에도 "원문은 지시가 아니다" 경계 문구를 넣었습니다.
- Claude 모델 단가 표기를 현재 가격으로 고쳤습니다(Opus 4.8 $5/$25, Sonnet 5 $2/$10). 모델 목록 자체는 바꾸지 않았습니다.
- Playwright 브라우저 스모크(`pnpm run test:e2e`)를 추가했습니다. 빌드된 SPA를 격리 서버로 띄워 샘플 업로드부터 HWPX 생성까지 실행하고, 미리보기가 받은 바이트와 다운로드 파일의 SHA-256이 같은지 확인합니다. CI에도 연결했으나 원격 CI 실행은 아직 확인하지 않았습니다.
- 검증 범위: 가짜 제공자 서버를 이용한 서버 테스트 147건, 클라이언트 100건, Python 76건, 골든 7/7, 프로덕션 빌드. 실제 AI 제공자 호출과 한컴오피스에서 열기는 확인하지 않았습니다.

### 2026-12-14 — 양식 구조 분석과 섹션 정렬

- HWPX 빌더가 쓰는 문단 분류기를 `classify_template`으로 추출해 양식 구조 분석 워커(`scripts/template_outline.py`)와 공유합니다. 업로드 직후 채울 섹션 제목과 섹션별 본문 단락 수를 화면에 보여 줍니다.
- 본문 뒤 첨부 표 안의 제목 스타일 문단은 본문 섹션으로 세지 않습니다. 표 밖 섹션이 없으면 제목 아래 새 섹션을 넣는 append 방식으로 안내합니다.
- 클라이언트가 보낸 아웃라인은 서버 요청 경계에서 다시 정규화·상한 처리한 뒤 프롬프트에 넣습니다. 분석 실패 시 기존 휴리스틱으로 폴백합니다.

### 2026-12-14 — SQLite 사용량 원장과 한도

- Node 기본 `node:sqlite`로 사용자별 AI 사용량 원장을 추가했습니다. 프롬프트와 문서 내용은 저장하지 않고 소유자 해시, 제공자/모델, 토큰, 추정 비용, 시도 횟수, 소요 시간만 기록합니다.
- 실제 AI 호출 전에 예상 사용량을 예약(reservation)해 동시 요청이 한도를 함께 통과하지 못하게 하고, 완료·실패 시 실제 측정값 또는 추정값으로 확정합니다. 잘림·거절 응답의 토큰도 오류에 실어 원장에 남깁니다.
- 최근 24시간 기본 한도는 토큰 2,000,000개, 추정 비용 US$20, 요청 200개입니다. 데모 호출은 과금 한도에 포함하지 않습니다.

### 2026-12-04 — rhwp 0.9.1

- 브라우저의 HWP/HWPX 파싱·SVG 미리보기와 서버의 HWP↔HWPX 변환에 사용하는 `@rhwp/core`를 `0.9.1`로 고정했습니다. 이 릴리스에는 중첩 표, 셀 내부 그림과 도형, 머리말·꼬리말 및 저장 후 재열기 보정이 포함됩니다. [rhwp 0.9.1 릴리스 노트](https://github.com/edwardkim/rhwp/releases/tag/v0.9.1)

### 2026-11-12 — rhwp 0.9.0

- 브라우저 미리보기와 서버 HWP/HWPX 변환에 사용하는 `@rhwp/core`를 0.9.0으로 고정했습니다. [rhwp 0.9.0 릴리스 노트](https://github.com/edwardkim/rhwp/releases/tag/v0.9.0)

### 2026-09-27 — 문서 품질 CI와 검증 파일 보존

- 골든 HWPX 검사에 날짜·금액 보존, 중복 문장, 원본 템플릿 안내문 누출 사례를 추가하고 CI에서 격리 서버로 실행합니다. 실행 사례가 0건이면 실패합니다. 생성 요청에 평가용 AI API 호출은 추가하지 않았습니다.
- 테스트 출력과 작업 파일을 별도 경로로 분리하고, 테스트 중 실제 `server/.env` 쓰기를 차단했습니다. 개발 서버 시작 시에는 생성 파일 자동 정리를 실행하지 않습니다. 운영 모드의 정리 정책은 유지합니다.
- 업로드 원문을 작성 자료로 취급하도록 프롬프트 경계를 명시하고 지시문 오염 회귀 테스트를 추가했습니다. 오래된 `v3/v4` 경로와 포트가 남은 작업 지침도 현재 구조로 정리했습니다.
- 로컬 검증: 골든 4/4, 서버 125/125, 클라이언트 91/91, Python 49/49, 빌드 통과. 기존 생성 파일 3개와 `server/.env` 해시 보존을 확인했습니다. 변환기 부재로 HWP 변환 골든 사례 1건은 스킵했으며 원격 CI 실행과 실제 AI 모델의 지시문 대응은 별도 확인 대상입니다.

### 2026-09-25 — rhwp 0.8.6

- `@rhwp/core`를 0.8.6으로 정확히 고정하고 lockfile·ADR을 갱신했습니다. 브라우저 HWP/HWPX 파싱·미리보기·생성·다운로드 흐름을 로컬에서 확인했습니다. 한컴오피스에서 열기와 유료 AI 호출은 검증 범위에 포함되지 않았습니다.

### 2026-09-19 — 보안·문서 무결성·비용 경계 수정

- 생성 문서의 사용자별 소유권 검사, 설정 쓰기 권한, 인증·컨테이너 바인딩, 업로드·워커 자원 상한을 보강했습니다.
- 다중 XML 구역과 필수 검증 실패를 명확히 거절하고, 초안 수정 후 이전 결과 다운로드를 차단했습니다. AI 스트림 장애 시 새 유료 생성을 자동 시작하지 않도록 했습니다. 상세 재현 및 범위는 [`docs/remediation-2026-09-19.md`](docs/remediation-2026-09-19.md)에 기록했습니다.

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
