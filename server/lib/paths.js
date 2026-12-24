import path from 'path'
import os from 'os'
import { existsSync } from 'fs'
import { fileURLToPath } from 'url'

// 저장소 경로의 단일 출처 (SPEC-P3-a). 과거 v3Root/v4Root/repoRoot 세 이름으로
// 파일마다 재계산되던 repo 루트와, 서비스(hwpxBuilder)에서 export 되어 레이어를
// 역전시키던 generatedDirectory 를 여기로 모은다.
const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const repoRoot = path.resolve(__dirname, '..', '..')
export const scriptsDir = path.join(repoRoot, 'scripts')
const testRoot = path.join(os.tmpdir(), `hwp-demo-test-${process.pid}`)
function outputDirectory(envKey, fallback) {
  const configured = process.env[envKey]
  if (!configured) return fallback
  if (!path.isAbsolute(configured)) throw new Error(`${envKey} must be an absolute path`)
  return configured
}
// 생성된 HWPX 가 서빙되는 공개 디렉토리(/generated 정적 마운트 + 이력 목록).
export const generatedDirectory = outputDirectory('GENERATED_DIR', process.env.NODE_ENV === 'test'
  ? path.join(testRoot, 'generated')
  : path.join(repoRoot, 'generated'))
// 업로드 원본·중간 JSON 용 비공개 작업 디렉토리(절대 서빙되지 않음).
export const workDirectory = outputDirectory('WORK_DIR', process.env.NODE_ENV === 'test'
  ? path.join(testRoot, 'work')
  : path.join(repoRoot, '.work'))

function resolveUsageDatabasePath() {
  const configured = process.env.USAGE_DB_PATH
  if (configured === ':memory:') return configured
  if (!configured) return path.join(workDirectory, 'usage.sqlite')
  if (!path.isAbsolute(configured)) throw new Error('USAGE_DB_PATH must be an absolute path or :memory:')
  return configured
}

// AI 사용량 원장(SQLite). 원문·프롬프트는 저장하지 않고 소유자 해시와 토큰/비용만 남긴다.
export const usageDatabasePath = resolveUsageDatabasePath()

// 프로젝트 venv 가 있으면 그 파이썬을, 없으면 시스템 python3 를 쓴다.
// (빌더는 venv-인식이었지만 validator 는 'python3' 하드코딩 — 같은 저장소의
// 워커를 서로 다른 인터프리터로 실행하던 드리프트의 해소점.)
const venvPython = path.join(repoRoot, '.venv', 'bin', 'python3')
export const pythonCmd = existsSync(venvPython) ? venvPython : 'python3'
