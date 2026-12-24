// E2E 전용 서버 기동. 실제 server/.env·generated/ 를 건드리지 않고, API 키 없이
// (데모 제공자만) 뜬다 — 스모크 테스트가 유료 AI 호출을 하지 않게 한다.
// 서버는 client/dist 가 있으면 빌드된 SPA 를 같은 포트에서 서빙하므로, 운영과 같은
// 번들·CSP 헤더 아래에서 rhwp WASM 로딩까지 확인할 수 있다.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (!fs.existsSync(path.join(repoRoot, 'client', 'dist', 'index.html'))) {
  console.error('client/dist 가 없습니다. 먼저 `pnpm -C client build` 를 실행하세요.')
  process.exit(1)
}

const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwp-e2e-'))
const emptyEnv = path.join(runDir, '.env')
fs.writeFileSync(emptyEnv, '')

for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'KIMI_API_KEY', 'XAI_API_KEY']) delete process.env[key]
Object.assign(process.env, {
  NODE_ENV: 'test',
  AUTH_MODE: 'local',
  HOST: '127.0.0.1',
  PORT: process.env.E2E_PORT || '8796',
  GENERATED_DIR: path.join(runDir, 'generated'),
  WORK_DIR: path.join(runDir, 'work'),
  SERVER_ENV_FILE: emptyEnv,
  DOTENV_CONFIG_PATH: emptyEnv
})

await import('../server/index.js')
