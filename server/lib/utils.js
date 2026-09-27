import { spawn } from 'child_process'
import { createHttpError } from './errors.js'
import {
  MAX_WORKER_OUTPUT_BYTES,
  MAX_WORKER_QUEUE,
  MAX_WORKER_QUEUE_WAIT_MS,
  MAX_WORKER_SPAWNS
} from './config.js'

// Bound concurrent worker spawns so a burst of exports can't fork-bomb the box
// (each export spawns build_hwpx + validators). Default = cores-2, min 2, and
// overridable via MAX_WORKER_SPAWNS. See review BE-19.
export function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/\.hwpx$/i, '')
    .replace(/[^a-z0-9가-힣]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

const SIGKILL_GRACE_MS = 5000

function abortError() {
  const error = new Error('요청이 취소되었습니다.')
  error.name = 'AbortError'
  error.code = 'ABORT_ERR'
  return error
}

function capacityError(message, code) {
  const error = createHttpError(message, 503)
  error.code = code
  return error
}

export function createProcessRunner({
  maxSpawns = MAX_WORKER_SPAWNS,
  maxQueued = MAX_WORKER_QUEUE,
  queueWaitMs = MAX_WORKER_QUEUE_WAIT_MS,
  killGraceMs = SIGKILL_GRACE_MS
} = {}) {
  let activeSpawns = 0
  const spawnQueue = []
  const children = new Set()

  function drainQueue() {
    while (activeSpawns < maxSpawns && spawnQueue.length > 0) {
      const entry = spawnQueue.shift()
      if (entry.settled) continue
      entry.settled = true
      clearTimeout(entry.timer)
      entry.signal?.removeEventListener('abort', entry.onAbort)
      activeSpawns += 1
      entry.resolve(releaseSpawnSlot)
    }
  }

  function releaseSpawnSlot() {
    activeSpawns = Math.max(0, activeSpawns - 1)
    drainQueue()
  }

  function acquireSpawnSlot(signal, waitMs) {
    if (signal?.aborted) return Promise.reject(abortError())
    if (activeSpawns < maxSpawns) {
      activeSpawns += 1
      return Promise.resolve(releaseSpawnSlot)
    }
    if (spawnQueue.length >= maxQueued) {
      return Promise.reject(capacityError('작업 서버가 혼잡합니다. 잠시 후 다시 시도해 주세요.', 'WORKER_BUSY'))
    }

    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, signal, settled: false, timer: null, onAbort: null }
      const rejectEntry = (error) => {
        if (entry.settled) return
        entry.settled = true
        clearTimeout(entry.timer)
        signal?.removeEventListener('abort', entry.onAbort)
        const index = spawnQueue.indexOf(entry)
        if (index >= 0) spawnQueue.splice(index, 1)
        reject(error)
      }
      entry.onAbort = () => rejectEntry(abortError())
      entry.timer = setTimeout(() => rejectEntry(capacityError(
        '작업 대기 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.',
        'WORKER_QUEUE_TIMEOUT'
      )), waitMs)
      signal?.addEventListener('abort', entry.onAbort, { once: true })
      spawnQueue.push(entry)
    })
  }

  async function runProcess(command, args, cwd, {
    timeoutMs = 60000,
    env,
    exactEnv,
    maxOutputBytes = MAX_WORKER_OUTPUT_BYTES,
    signal,
    queueTimeoutMs = queueWaitMs
  } = {}) {
    const release = await acquireSpawnSlot(signal, queueTimeoutMs)
    if (signal?.aborted) {
      release()
      throw abortError()
    }

    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(command, args, {
          cwd,
          env: exactEnv ?? (env ? { ...process.env, ...env } : undefined)
        })
        children.add(child)
      } catch (err) {
        release()
        resolve({ ok: false, stdout: '', stderr: `프로세스를 시작할 수 없습니다: ${err.message}`, reason: 'spawn failed' })
        return
      }

      let stdout = Buffer.alloc(0)
      let stderr = Buffer.alloc(0)
      let processError = null
      let killTimer = null
      let terminationReason = null
      let capturedOutputBytes = 0

      const terminate = (reason) => {
        if (terminationReason) return
        terminationReason = reason
        try { child.kill('SIGTERM') } catch {}
        killTimer = setTimeout(() => {
          try { child.kill('SIGKILL') } catch {}
        }, killGraceMs)
        killTimer.unref?.()
      }

      const timer = setTimeout(() => terminate('timeout'), timeoutMs)
      timer.unref?.()
      const onAbort = () => terminate('aborted')
      signal?.addEventListener('abort', onAbort, { once: true })

      child.on('error', (err) => { processError = err })

      const append = (current, chunk) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        const remaining = Math.max(0, maxOutputBytes - capturedOutputBytes)
        if (bytes.length > remaining) terminate('output limit exceeded')
        const accepted = bytes.subarray(0, remaining)
        capturedOutputBytes += accepted.length
        return accepted.length > 0 ? Buffer.concat([current, accepted]) : current
      }
      child.stdout?.on('data', (chunk) => { stdout = append(stdout, chunk) })
      child.stderr?.on('data', (chunk) => { stderr = append(stderr, chunk) })

      child.on('close', (code, childSignal) => {
        clearTimeout(timer)
        if (killTimer) clearTimeout(killTimer)
        signal?.removeEventListener('abort', onAbort)
        children.delete(child)
        release()

        const stdoutText = stdout.toString().trim()
        const stderrText = stderr.toString().trim()
        if (terminationReason === 'aborted') {
          reject(abortError())
          return
        }
        resolve({
          ok: code === 0 && !terminationReason && !processError,
          stdout: stdoutText,
          stderr: processError
            ? `프로세스 실행 실패: ${processError.message}`
            : stderrText || stdoutText,
          reason: processError
            ? 'process error'
            : terminationReason || `exit ${code}${childSignal ? ` signal ${childSignal}` : ''}`
        })
      })
    })
  }

  async function close() {
    for (const entry of spawnQueue.splice(0)) {
      if (entry.settled) continue
      entry.settled = true
      clearTimeout(entry.timer)
      entry.signal?.removeEventListener('abort', entry.onAbort)
      entry.reject(abortError())
    }
    const closing = [...children].map((child) => new Promise((resolve) => {
      child.once('close', resolve)
      try { child.kill('SIGKILL') } catch { resolve() }
    }))
    await Promise.all(closing)
  }

  return { runProcess, close }
}

const defaultProcessRunner = createProcessRunner()

// 옵션 (P3-b: hwpConvert 의 수제 spawn 상태기계를 흡수하며 확장):
// - env: process.env 위에 병합(기존 계약).
// - exactEnv: 병합 없이 그대로 전달 — 자식 env 화이트리스트가 필요한 호출자용.
// - maxOutputBytes: 초과분은 버리고 SIGTERM — 폭주 출력이 메모리를 채우지 못하게.
// 결과에 reason('timeout' | 'output limit exceeded' | 'exit N' …)을 포함한다.
export function runProcess(command, args, cwd, options) {
  return defaultProcessRunner.runProcess(command, args, cwd, options)
}
