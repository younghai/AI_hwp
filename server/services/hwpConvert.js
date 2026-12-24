import crypto from 'crypto'
import { existsSync } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { spawnSync } from 'child_process'
import { logger } from '../lib/logger.js'
import { JAVA_BIN } from '../lib/config.js'
import { repoRoot } from '../lib/paths.js'
import { runProcess } from '../lib/utils.js'

const vendorDir = path.join(repoRoot, 'vendor', 'hwpconverter')
const converterJar = path.join(vendorDir, 'hwpConverter.jar')
const converterLibGlob = path.join(vendorDir, 'lib', '*')
const CONVERTER_CLASS = 'kr.n.nframe.newfeature.HwpConverterCli'
const JAVA_ARGS = ['-Xmx512m', '-cp', [converterJar, converterLibGlob].join(path.delimiter), CONVERTER_CLASS]
const RHWP_ARGS = ['--wasm-max-mem-pages=8192', '--max-old-space-size=128', path.join(repoRoot, 'server/services/rhwpConvertWorker.js')]
const STDERR_SNIPPET_BYTES = 1200
const MAX_OUTPUT_BYTES = 64 * 1024
const CONVERTER_TIMEOUT_MS = 60000
const CHILD_ENV_KEYS = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'JAVA_HOME', 'TMPDIR']

function stderrSnippet(stderr) {
  return String(stderr || '').slice(0, STDERR_SNIPPET_BYTES)
}

function converterEnv() {
  const env = {}
  for (const key of CHILD_ENV_KEYS) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

function probeBackend(command, args, showsUsage = false) {
  const result = spawnSync(command, args, {
    cwd: repoRoot, env: converterEnv(), encoding: 'utf8', timeout: 5000, maxBuffer: MAX_OUTPUT_BYTES
  })
  const usage = `${result.stdout || ''}\n${result.stderr || ''}`.includes('hwpConverter <input')
  if (!result.error && (result.status === 0 || (showsUsage && result.status !== null && usage))) {
    return { available: true }
  }
  return { available: false, reason: result.error?.message || stderrSnippet(result.stderr) || `exit ${result.status}` }
}

// Invoking the class without inputs checks whether Java can load it, without opening a document.
const java = existsSync(converterJar)
  ? probeBackend(JAVA_BIN, JAVA_ARGS, true)
  : { available: false, reason: 'hwpConverter.jar not found' }
const rhwp = probeBackend(process.execPath, [...RHWP_ARGS, '--probe'])
const javaBackend = { name: 'java', command: JAVA_BIN, args: JAVA_ARGS }
const rhwpBackend = { name: 'rhwp', command: process.execPath, args: RHWP_ARGS }
const conversionBackends = [
  ...(java.available ? [javaBackend] : []),
  ...(rhwp.available ? [rhwpBackend] : [])
]
let availabilityLogged = false

export function isHwpConverterAvailable() {
  if (!availabilityLogged) {
    availabilityLogged = true
    if (!java.available) logger.warn({ reason: java.reason }, 'Java HWP converter unavailable')
    if (!rhwp.available) logger.warn({ reason: rhwp.reason }, 'rhwp HWP converter unavailable')
    if (conversionBackends.length) logger.info({ backend: conversionBackends[0].name }, 'hwp converter available')
  }
  return conversionBackends.length > 0
}

export function isMarkdownExtractorAvailable() {
  return java.available
}

async function runConverter(backend, inputPath, outputPath, label, signal, timeoutMs = CONVERTER_TIMEOUT_MS) {
  try {
    await fs.mkdir(path.dirname(outputPath), { recursive: true })
    const result = await runProcess(
      backend.command,
      [...backend.args, inputPath, outputPath],
      repoRoot,
      { timeoutMs, maxOutputBytes: MAX_OUTPUT_BYTES, exactEnv: converterEnv(), signal }
    )
    if (result.ok && (await fs.stat(outputPath)).size > 0) return outputPath
    logger.warn({ backend: backend.name, reason: result.reason, stderr: stderrSnippet(result.stderr) }, label)
  } catch (err) {
    await fs.unlink(outputPath).catch(() => {})
    if (err?.name === 'AbortError' || err?.statusCode === 503) throw err
    logger.warn({ backend: backend.name, err: err?.message }, label)
    return null
  }
  await fs.unlink(outputPath).catch(() => {})
  return null
}

async function convertDocument(inputPath, outDir, extension, { signal } = {}) {
  if (!isHwpConverterAvailable()) return null
  const outputPath = path.join(outDir, `${crypto.randomUUID()}.${extension}`)
  const deadline = Date.now() + CONVERTER_TIMEOUT_MS
  for (const backend of conversionBackends) {
    const timeoutMs = deadline - Date.now()
    if (timeoutMs <= 0) return null
    const converted = await runConverter(backend, inputPath, outputPath, `HWP conversion to ${extension} failed`, signal, timeoutMs)
    if (converted) return converted
  }
  return null
}

export function convertHwpToHwpx(inputHwpPath, outDir, options) {
  return convertDocument(inputHwpPath, outDir, 'hwpx', options)
}

export function convertHwpxToHwp(inputHwpxPath, outDir, options) {
  return convertDocument(inputHwpxPath, outDir, 'hwp', options)
}

export async function extractMarkdown(inputPath, outDir, { signal } = {}) {
  if (!isMarkdownExtractorAvailable()) return null
  const outputPath = path.join(outDir, `${crypto.randomUUID()}.md`)
  return runConverter(javaBackend, inputPath, outputPath, 'hwp markdown extract failed', signal)
}
