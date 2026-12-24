import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { USAGE_LIMITS } from './config.js'
import { createHttpError } from './errors.js'
import { usageDatabasePath } from './paths.js'

// SQLite 기반 AI 사용량 원장. 프롬프트·원문·파일명은 저장하지 않고 소유자 해시와
// 제공자/모델/토큰/비용만 남긴다. 호출 전에 reserve() 로 예상 사용량을 먼저 잡아
// 동시 요청이 한도를 함께 통과하는 경합을 막고, 완료 시 finalize() 가 실제값으로 바꾼다.
export const USAGE_WINDOW_MS = 24 * 60 * 60 * 1000
const USAGE_RETENTION_DAYS = 90
const OPERATIONS = new Set(['ai_draft', 'section_regenerate'])
const STATUSES = new Set(['reserved', 'success', 'failed'])

function ownerHash(ownerKey) {
  return crypto.createHash('sha256').update(String(ownerKey || 'local')).digest('hex')
}

function nonNegativeInt(value, fallback = 0) {
  const number = Math.floor(Number(value))
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

function nonNegativeNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

function normalizeLimits(limits = {}) {
  const pick = (value, fallback) => (
    value === undefined ? fallback : nonNegativeNumber(value, fallback)
  )
  return {
    tokens: pick(limits.tokens, USAGE_LIMITS.tokens),
    costUsd: pick(limits.costUsd, USAGE_LIMITS.costUsd),
    requests: Math.floor(pick(limits.requests, USAGE_LIMITS.requests))
  }
}

function money(value) {
  return Math.round(nonNegativeNumber(value) * 1_000_000) / 1_000_000
}

function remaining(limit, used) {
  return limit > 0 ? Math.max(0, limit - used) : null
}

function quotaExceededError(summary, dimension) {
  const error = createHttpError(
    '최근 24시간 AI 사용량 한도에 도달했습니다. 잠시 후 다시 시도하거나 관리자에게 한도 조정을 요청해 주세요.',
    429
  )
  error.code = 'USAGE_LIMIT_EXCEEDED'
  error.limitDimension = dimension
  error.quota = summary
  return error
}

export function createUsageStore(dbPath = usageDatabasePath, { now = () => new Date() } = {}) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_hash TEXT NOT NULL,
        operation TEXT NOT NULL,
        provider_key TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL,
        billable INTEGER NOT NULL DEFAULT 1,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 1,
        usage_complete INTEGER NOT NULL DEFAULT 1,
        elapsed_ms INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_owner_created
        ON usage_events(owner_hash, created_at);
      CREATE INDEX IF NOT EXISTS idx_usage_created
        ON usage_events(created_at);
      PRAGMA user_version = 1;
    `)
  } catch (error) {
    db.close()
    throw error
  }

  const insertStmt = db.prepare(`
    INSERT INTO usage_events (
      owner_hash, operation, provider_key, model, status, billable,
      input_tokens, output_tokens, estimated_cost_usd, attempts,
      usage_complete, elapsed_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const finalizeStmt = db.prepare(`
    UPDATE usage_events
    SET status = ?,
        input_tokens = ?,
        output_tokens = ?,
        estimated_cost_usd = ?,
        attempts = COALESCE(?, attempts),
        usage_complete = COALESCE(?, usage_complete),
        elapsed_ms = COALESCE(?, elapsed_ms)
    WHERE id = ?
  `)
  const summaryStmt = db.prepare(`
    SELECT
      COUNT(*) AS total_requests,
      COALESCE(SUM(billable), 0) AS billable_requests,
      COALESCE(SUM(CASE WHEN billable = 1 THEN input_tokens ELSE 0 END), 0) AS input_tokens,
      COALESCE(SUM(CASE WHEN billable = 1 THEN output_tokens ELSE 0 END), 0) AS output_tokens,
      COALESCE(SUM(CASE WHEN billable = 1 THEN estimated_cost_usd ELSE 0 END), 0) AS cost_usd
    FROM usage_events
    WHERE owner_hash = ? AND created_at >= ? AND created_at <= ?
  `)
  const pruneStmt = db.prepare('DELETE FROM usage_events WHERE created_at < ?')

  function normalizeEvent(event = {}, { defaultStatus = 'success' } = {}) {
    const operation = OPERATIONS.has(event.operation) ? event.operation : 'ai_draft'
    const status = STATUSES.has(event.status) ? event.status : defaultStatus
    const created = event.createdAt ? new Date(event.createdAt) : now()
    return {
      ownerKey: event.ownerKey || 'local',
      operation,
      providerKey: String(event.providerKey || 'unknown').slice(0, 100),
      model: String(event.model || 'unknown').slice(0, 200),
      status,
      billable: event.billable === false ? 0 : 1,
      inputTokens: nonNegativeInt(event.inputTokens),
      outputTokens: nonNegativeInt(event.outputTokens),
      estimatedCostUsd: money(event.estimatedCostUsd),
      attempts: event.attempts === undefined ? null : Math.max(1, nonNegativeInt(event.attempts, 1)),
      usageComplete: event.usageComplete === undefined
        ? null
        : (event.usageComplete ? 1 : 0),
      elapsedMs: event.elapsedMs === undefined || event.elapsedMs === null
        ? null
        : nonNegativeInt(event.elapsedMs),
      createdAt: (Number.isNaN(created.getTime()) ? now() : created).toISOString()
    }
  }

  function insertEvent(event) {
    const result = insertStmt.run(
      ownerHash(event.ownerKey),
      event.operation,
      event.providerKey,
      event.model,
      event.status,
      event.billable,
      event.inputTokens,
      event.outputTokens,
      event.estimatedCostUsd,
      event.attempts ?? 1,
      event.usageComplete ?? 1,
      event.elapsedMs,
      event.createdAt
    )
    return Number(result.lastInsertRowid)
  }

  function prune({ at = now(), retentionDays = USAGE_RETENTION_DAYS } = {}) {
    const cutoff = new Date(at.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString()
    return Number(pruneStmt.run(cutoff).changes)
  }

  function getSummary(ownerKey, { at = now(), limits } = {}) {
    const normalizedLimits = normalizeLimits(limits)
    const current = at instanceof Date ? at : new Date(at)
    const since = new Date(current.getTime() - USAGE_WINDOW_MS)
    const row = summaryStmt.get(
      ownerHash(ownerKey),
      since.toISOString(),
      current.toISOString()
    )
    const requests = Number(row?.billable_requests || 0)
    const inputTokens = Number(row?.input_tokens || 0)
    const outputTokens = Number(row?.output_tokens || 0)
    const totalTokens = inputTokens + outputTokens
    const costUsd = money(row?.cost_usd || 0)
    return {
      windowHours: 24,
      since: since.toISOString(),
      until: current.toISOString(),
      requests,
      totalRequests: Number(row?.total_requests || 0),
      inputTokens,
      outputTokens,
      totalTokens,
      costUsd,
      limits: normalizedLimits,
      remaining: {
        tokens: remaining(normalizedLimits.tokens, totalTokens),
        costUsd: normalizedLimits.costUsd > 0 ? money(remaining(normalizedLimits.costUsd, costUsd)) : null,
        requests: remaining(normalizedLimits.requests, requests)
      },
      exceeded: Boolean(
        (normalizedLimits.tokens > 0 && totalTokens >= normalizedLimits.tokens)
        || (normalizedLimits.costUsd > 0 && costUsd >= normalizedLimits.costUsd)
        || (normalizedLimits.requests > 0 && requests >= normalizedLimits.requests)
      )
    }
  }

  function record(event) {
    const normalized = normalizeEvent(event)
    return insertEvent(normalized)
  }

  function reserve(event, { limits, at = now() } = {}) {
    const normalized = normalizeEvent(event, { defaultStatus: 'reserved' })
    const normalizedLimits = normalizeLimits(limits)
    let inTransaction = false
    try {
      db.exec('BEGIN IMMEDIATE')
      inTransaction = true
      const summary = getSummary(normalized.ownerKey, { at, limits: normalizedLimits })
      const projectedTokens = summary.totalTokens + normalized.inputTokens + normalized.outputTokens
      const projectedCost = money(summary.costUsd + normalized.estimatedCostUsd)
      const projectedRequests = summary.requests + 1
      const dimension = normalizedLimits.tokens > 0 && projectedTokens > normalizedLimits.tokens
        ? 'tokens'
        : normalizedLimits.costUsd > 0 && projectedCost > normalizedLimits.costUsd
          ? 'costUsd'
          : normalizedLimits.requests > 0 && projectedRequests > normalizedLimits.requests
            ? 'requests'
            : null
      if (dimension) throw quotaExceededError(summary, dimension)
      const id = insertEvent(normalized)
      db.exec('COMMIT')
      inTransaction = false
      return { id, summary }
    } catch (error) {
      if (inTransaction) {
        try { db.exec('ROLLBACK') } catch { /* already rolled back */ }
      }
      throw error
    }
  }

  function finalize(id, event = {}) {
    const status = event.status === 'failed' ? 'failed' : 'success'
    const result = finalizeStmt.run(
      status,
      nonNegativeInt(event.inputTokens),
      nonNegativeInt(event.outputTokens),
      money(event.estimatedCostUsd),
      event.attempts === undefined ? null : Math.max(1, nonNegativeInt(event.attempts, 1)),
      event.usageComplete === undefined ? null : (event.usageComplete ? 1 : 0),
      event.elapsedMs === undefined || event.elapsedMs === null ? null : nonNegativeInt(event.elapsedMs),
      Number(id)
    )
    return Number(result.changes) === 1
  }

  prune()
  return {
    record,
    reserve,
    finalize,
    prune,
    getSummary,
    assertWithinQuota(ownerKey, options = {}) {
      return getSummary(ownerKey, options)
    },
    close() { db.close() }
  }
}

export const usageStore = createUsageStore()
