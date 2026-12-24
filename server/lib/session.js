import crypto from 'crypto'
import { createTtlStore } from './ttlStore.js'

const SESSION_TTL_MS = 24 * 60 * 60 * 1000
const MAX_SESSIONS = 10_000
const sessions = createTtlStore(SESSION_TTL_MS, { maxEntries: MAX_SESSIONS })

export function createSession(user, { previewOwnerId = null } = {}) {
  const sid = crypto.randomBytes(32).toString('hex')
  return sessions.set(sid, { user, previewOwnerId }) ? sid : null
}

export function getSession(sid) {
  return sessions.get(sid)?.user ?? null
}

export function getSessionPreviewOwnerId(sid) {
  return sessions.get(sid)?.previewOwnerId ?? null
}

export function destroySession(sid) {
  if (sid) sessions.delete(sid)
}
