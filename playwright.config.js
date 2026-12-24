import { defineConfig } from '@playwright/test'

const PORT = process.env.E2E_PORT || '8796'
const baseURL = `http://127.0.0.1:${PORT}`

// 브라우저 스모크: 빌드된 SPA 를 격리 서버(e2e/serve.mjs)로 띄워 실제 Chromium 에서
// 업로드 → 초안 → HWPX 생성 → 미리보기를 한 번 돈다. 실행: `pnpm run test:e2e`
export default defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.js',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  outputDir: './e2e/.results',
  webServer: {
    command: 'node e2e/serve.mjs',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000
  }
})
