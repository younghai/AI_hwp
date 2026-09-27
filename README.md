# AI HWP — HWP 템플릿 기반 AI 문서 생성 서비스

HWP/HWPX 템플릿을 업로드하고 목차·내용을 입력하면, **기존 템플릿 양식을 그대로 유지한 채** AI가 회의록·사업계획서·제안서·공문서 등의 본문을 생성해 HWPX로 내려받는 로컬 서비스입니다.

- **미리보기 = 다운로드 파일** (바이트 동일성 보장)
- localhost에서 독립 실행 — 외부 경로 의존 없음 (`scripts/`, `templates/` 내장)
- 원본: [younghai/AI_hwp](https://github.com/younghai/AI_hwp) 의 v4를 독립 repo로 추출
- 최근 보안·rhwp·문서 품질 변경은 [변경 이력](#변경-이력-changelog)에서 날짜별로 확인할 수 있습니다.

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
- 자동 로그인 모드: `pnpm run dev:auto` (client 5193 + server 8793)

AI API 키는 두 가지 방법으로 설정:
1. `server/.env` 파일에 직접 입력 (`ANTHROPIC_API_KEY` 등 — 서버 재시작 필요)
2. 로컬 모드에서 UI 우측 상단 **프로바이더 설정**에 입력 → `server/.env`에 저장. protected 모드의 공용 키는 배포 환경에서만 관리합니다.

> 💡 **API 키 없이도 전체 흐름을 체험할 수 있습니다.** 키가 없으면 "데모" 프로바이더가 자동 선택되어 예시 초안을 생성합니다(실제 AI 아님). 실제 AI 생성만 키가 필요합니다. 편집 중인 초안은 자동 저장되어 새로고침해도 복구할 수 있습니다.

### 🔐 외부 배포 (protected 모드)

로컬 기본값은 `AUTH_MODE=local`(인증 없음, 단일 사용자용)입니다. 외부/팀에 공개하려면 `server/.env`에서 아래를 설정하세요 (자세한 항목은 [`server/.env.example`](server/.env.example) 참고):

```bash
AUTH_MODE=protected          # 상태 변경·비용·다운로드 라우트에 Google 로그인 세션 강제
NODE_ENV=production          # mock 로그인 비활성 + 쿠키 secure(HTTPS)
GOOGLE_CLIENT_ID=...         # protected 모드는 Google OAuth 필요
GOOGLE_CLIENT_SECRET=...
```

protected 모드에서는 인증 게이트·rate limit·helmet·산출물 격리·zip/XXE 방어가 활성화됩니다. HTTPS 프록시 뒤에서 운영하세요.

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
- **rhwp 로컬 파싱** — 첫 페이지 SVG 렌더, 본문 텍스트 추출 (브라우저 내 WASM, 파일이 외부로 나가지 않음)
- **문서 타입** — 보고서 / 제안서 / 회의록 / 공문서 / 기본 문서 (타입별 목차 템플릿 제공)
- **AI 초안 생성** — Anthropic Claude / OpenAI / Kimi / xAI (API 키 저장 + OAuth 지원)
- **다이어그램 자동 삽입** — flowchart / timeline / comparison (cairo 설치 시 PNG로 임베드)
- **HWPX 내보내기** — 양식 유지 + AI 본문 치환 + 구조 검증(validation) 후 다운로드

### 다이어그램 사전 요건 (선택)

브라우저의 PNG 변환이 실패하면 서버가 `libcairo`를 이용해 재시도합니다. 양쪽 변환이 모두 실패하면 도형을 조용히 생략하지 않고 생성을 중단합니다. 다이어그램은 문서당 최대 20개입니다.

```bash
brew install cairo          # macOS (서버가 /opt/homebrew/lib 을 자동 탐색)
apt-get install libcairo2   # Debian/Ubuntu
```

### 문서 생성과 오류 처리

- 현재 양식 편집은 XML 구역이 하나인 HWPX를 지원합니다. 다중 구역 또는 구역 선언이 일치하지 않는 템플릿은 명확한 오류로 거절해 뒤쪽 원본 내용이 남지 않게 합니다. 구역 수는 페이지 수와 다릅니다.
- 초안을 수정하면 이전 결과의 다운로드·변환을 비활성화합니다. 수정한 내용으로 다시 생성한 뒤 다운로드하세요.
- 필수 검증기를 실행할 수 없거나 문서 오류가 발견되면 완료로 표시하지 않습니다. Polaris는 선택적 검증기입니다.
- AI 스트림 연결이 끊겨도 새 유료 생성을 자동 실행하지 않습니다. 파싱/스키마 복구는 최대 1회이며, 제공자 오류는 자동 재시도하지 않습니다.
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
| HWPX 마커 검증 | `python3 tools/verify-hwpx-markers.py <hwpx_path> MARKER1 ...` |
| 격리 골든 문서 품질 검사 | `bash scripts/run-golden-isolated.sh` |
| 클라이언트 프로덕션 빌드 | `pnpm -C client build` |
| 서버 syntax 체크 | `cd server && for f in index.js lib/*.js services/*.js routes/*.js; do node --check "$f"; done` |

## 변경 이력 (Changelog)

이 이력은 `codex/hwp-quality-safety-2026-09-27` 브랜치의 통합본 기준입니다. 기존 `AI_hwp/main`과는 Git 이력이 달라 아직 `main`에 병합되지 않았습니다.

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

- 문서 파싱/렌더링: [`@rhwp/core`](https://www.npmjs.com/package/@rhwp/core) (`0.8.6` exact pin — R2 규칙)
- HWPX 빌더: [`scripts/build_hwpx.py`](./scripts/build_hwpx.py) (repo 내장)

## ⚖️ 라이선스

이 저장소는 [MIT License](./LICENSE)로 배포됩니다.

Docker 이미지에 번들되는 HWP→HWPX 변환기 [vsdn/hwpConverter](https://github.com/vsdn/hwpConverter)는
**Apache-2.0**이며 별도 고지를 따릅니다 — [`NOTICE`](./NOTICE) 및 이미지 내
`vendor/hwpconverter/LICENSE-hwpConverter` 참조 (repo에는 소스가 포함되지 않고 빌드 시 지정 커밋을 받아옵니다).
