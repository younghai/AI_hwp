import crypto from 'crypto'
import { createTtlStore } from './ttlStore.js'

const SESSION_TTL_MS = 24 * 60 * 60 * 1000
const MAX_SESSIONS = 10_000
const sessions = createTtlStore(SESSION_TTL_MS, { maxEntries: MAX_SESSIONS })

export function createSession(user) {
  const sid = crypto.randomBytes(32).toString('hex')
  return sessions.set(sid, user) ? sid : null
}

export function getSession(sid) {
  return sid ? sessions.get(sid) : null
}

export function destroySession(sid) {
  if (sid) sessions.delete(sid)
}
