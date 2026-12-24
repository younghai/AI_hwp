import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { parse as parseDotenv } from 'dotenv'
import { AI_PROVIDERS, knownEnvKeys } from './providers-config.js'

const __filename = fileURLToPath(import.meta.url)
const serverDir = path.resolve(path.dirname(__filename), '..')

export function parseEnvFile(text) {
  return new Map(Object.entries(parseDotenv(text || '')))
}

const MAX_ENV_VALUE_LENGTH = 8192
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u

export function validateEnvValue(value) {
  if (typeof value !== 'string') throw new TypeError('환경 설정 값은 문자열이어야 합니다.')
  if (value.length > MAX_ENV_VALUE_LENGTH) throw new TypeError(`환경 설정 값은 ${MAX_ENV_VALUE_LENGTH}자를 초과할 수 없습니다.`)
  if (CONTROL_CHARACTER.test(value)) throw new TypeError('환경 설정 값에 제어 문자를 포함할 수 없습니다.')
  return value
}

export function serializeEnvValue(value) {
  const validated = validateEnvValue(value)
  if (validated.includes('`')) throw new TypeError('환경 설정 값에 백틱을 포함할 수 없습니다.')
  return `\`${validated}\``
}

export function parseSettingsOverrides(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('환경 설정은 객체여야 합니다.')
  }
  const allowedKeys = knownEnvKeys()
  const parsed = {}
  for (const [key, value] of Object.entries(input)) {
    if (!allowedKeys.has(key)) throw new TypeError(`허용되지 않은 환경 설정 키입니다: ${key}`)
    parsed[key] = validateEnvValue(value)
  }
  return parsed
}

// Serialize .env writes: read→merge→write is not atomic, so concurrent callers
// (e.g. /api/settings + an OAuth callback) could lose updates or half-write the
// file. A promise chain guarantees one write runs at a time (review BE-03).
let writeQueue = Promise.resolve()

export function writeEnvFile(overrides = {}) {
  writeQueue = writeQueue.then(() => writeEnvFileUnsafe(overrides), () => writeEnvFileUnsafe(overrides))
  return writeQueue
}

async function writeEnvFileUnsafe(overrides = {}) {
  const realEnvPath = path.join(serverDir, '.env')
  const envPath = process.env.SERVER_ENV_FILE || realEnvPath
  if (!path.isAbsolute(envPath)) throw new Error('SERVER_ENV_FILE must be an absolute path')
  if (process.env.NODE_ENV === 'test' && path.resolve(envPath) === realEnvPath) {
    throw new Error('Tests must use an isolated SERVER_ENV_FILE')
  }
  let existing = ''
  try {
    existing = await fs.readFile(envPath, 'utf-8')
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  const merged = parseEnvFile(existing)
  for (const [key, value] of Object.entries(overrides)) {
    merged.set(key, value ?? '')
  }
  const declaredKeys = knownEnvKeys()
  for (const key of declaredKeys) {
    if (!merged.has(key)) merged.set(key, process.env[key] || '')
  }
  const formatLine = (key) => `${key}=${serializeEnvValue(String(merged.get(key) ?? ''))}`
  const lines = [
    '# AI Provider API Keys',
    ...Object.values(AI_PROVIDERS).map((p) => p.envKey).filter(Boolean).map(formatLine),
    '',
    '# OAuth Client Credentials',
    ...Object.values(AI_PROVIDERS).flatMap((p) =>
      p.oauth ? [formatLine(p.oauth.clientIdEnv), formatLine(p.oauth.clientSecretEnv)] : []
    ),
    formatLine('OAUTH_REDIRECT_BASE')
  ]
  const extras = [...merged.keys()].filter((k) => !declaredKeys.has(k))
  if (extras.length) {
    lines.push('', '# User-defined')
    extras.forEach((k) => lines.push(formatLine(k)))
  }
  lines.push('')
  // Atomic replace: write to a temp file then rename, so a crash mid-write can
  // never leave a truncated/corrupt .env (review BE-03).
  const tmpPath = `${envPath}.${process.pid}.tmp`
  await fs.writeFile(tmpPath, lines.join('\n'), { encoding: 'utf-8', mode: 0o600 })
  await fs.rename(tmpPath, envPath)
}
