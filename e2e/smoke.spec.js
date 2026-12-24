import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const venvPython = path.join(repoRoot, '.venv', 'bin', 'python3')
const python = fs.existsSync(venvPython) ? venvPython : 'python3'

const TITLE = 'E2E스모크 제목 7391'
const BODY_DATE = '2026. 7. 3. 14:00에 E2E스모크 회의를 개최하였다.'

// 한 번의 흐름으로 CLAUDE.md 의 절대 원칙(미리보기 == 다운로드)과 과거 사고 유형
// (rhwp WASM 로딩 실패, CSP 위반, 생성본 렌더 실패)을 실제 브라우저에서 확인한다.
test('샘플 업로드 → 데모 초안 → 편집 → HWPX 생성 → 미리보기가 다운로드 파일과 같다', async ({ page, request }, testInfo) => {
  const problems = []
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console.error: ${message.text()}`)
  })
  const generatedResponses = []
  page.on('response', (response) => {
    if (new URL(response.url()).pathname.startsWith('/generated/')) generatedResponses.push(response)
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'HWP/HWPX 문서를 업로드하면 시작합니다' })).toBeVisible()

  // 1) 샘플 양식을 불러오면 브라우저의 rhwp(WASM)가 파싱해 첫 페이지를 그린다.
  await page.getByRole('button', { name: /보고서 기본 양식/ }).click()
  await expect(page.locator('.parsed-document-stage svg')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('채울 섹션 5개')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('본문 단락 10개 공간')).toBeVisible()

  // 2) API 키가 없으므로 데모 제공자로 초안을 만든다 (네트워크 AI 호출 없음).
  const generate = page.getByRole('button', { name: '데모로 초안 생성' })
  await expect(generate).toBeEnabled({ timeout: 30_000 })
  await generate.click()
  const build = page.getByRole('button', { name: '이 초안으로 HWPX 생성' })
  await expect(build).toBeEnabled({ timeout: 30_000 })
  await expect(page.locator('.editable-section')).not.toHaveCount(0)

  // 3) 제목과 첫 섹션 본문을 고친다. 본문에는 공문 날짜 표기를 넣는다.
  await page.getByPlaceholder('문서 제목').fill(TITLE)
  await page.getByLabel('섹션 1 본문').fill(BODY_DATE)

  // 4) HWPX 를 생성하면 서버가 만든 파일을 rhwp 가 다시 렌더링한다.
  await build.click()
  await expect(page.locator('.build-success-badge')).toBeVisible({ timeout: 60_000 })
  const pages = page.locator('.built-page svg')
  await expect(pages.first()).toBeVisible()
  const previewText = (await page.locator('.built-preview').evaluate((node) => node.textContent)).replace(/\s+/g, '')
  expect(previewText).toContain(TITLE.replace(/\s+/g, ''))
  expect(previewText).toContain(BODY_DATE.replace(/\s+/g, ''))

  // 5) 미리보기가 받아 그린 바이트와 다운로드 URL 의 바이트가 같고, 그 파일 안에
  //    편집한 내용이 들어 있다. 날짜는 한 문단으로 남아야 한다.
  const downloadLabel = await page.locator('.download-link').textContent()
  const fileName = downloadLabel.replace(/\s*다운로드\s*$/, '').trim()
  expect(fileName).toMatch(/\.hwpx$/)
  const previewFetch = generatedResponses.find((response) => decodeURIComponent(new URL(response.url()).pathname).endsWith(fileName))
  expect(previewFetch, '미리보기가 생성 파일을 받아 렌더링해야 한다').toBeTruthy()
  const previewBytes = await previewFetch.body()
  const download = await request.get(`/generated/${encodeURIComponent(fileName)}`)
  expect(download.ok()).toBe(true)
  const downloadBytes = await download.body()
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
  expect(sha256(previewBytes)).toBe(sha256(downloadBytes))
  expect(downloadBytes.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004')

  const savedPath = testInfo.outputPath('smoke.hwpx')
  fs.writeFileSync(savedPath, downloadBytes)
  const verified = execFileSync(python, [path.join(repoRoot, 'tools', 'verify-hwpx-markers.py'), savedPath, TITLE, BODY_DATE], { encoding: 'utf8' })
  expect(verified).toContain('all 2 markers present')

  // 6) 검증 패널이 떴고, 브라우저 콘솔에 오류가 없다.
  await expect(page.getByRole('region', { name: 'HWPX 검증 결과' })).toBeVisible()
  expect(problems, problems.join('\n')).toEqual([])
})
