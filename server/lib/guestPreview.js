import crypto from 'node:crypto'
import { AUTH_MODE, IS_PRODUCTION, SESSION_COOKIE } from './config.js'
import { currentUser } from './authGuard.js'
import { getSessionPreviewOwnerId } from './session.js'
import { createTtlStore } from './ttlStore.js'

const COOKIE = 'ai_hwp_guest_preview'
const MAX_AGE = 24 * 60 * 60 * 1000
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: IS_PRODUCTION, path: '/' }
const guests = createTtlStore(MAX_AGE)

export function guestPreviewOwner(req) {
  return guests.get(req.cookies?.[COOKIE])
}

export function ensureGuestPreviewOwner(req, res) {
  const current = guestPreviewOwner(req)
  if (current) return current
  const token = crypto.randomBytes(32).toString('hex')
  const ownerId = `guest:${crypto.randomUUID()}`
  if (!guests.set(token, ownerId)) return null
  res.cookie(COOKIE, token, { ...cookieOptions, maxAge: MAX_AGE })
  return ownerId
}

export function prepareGuestPreview(req, res, next) {
  req.user = currentUser(req)
  if (AUTH_MODE === 'protected' && !req.user) {
    req.previewOwnerId = ensureGuestPreviewOwner(req, res)
    if (!req.previewOwnerId) {
      return res.status(503).json({ ok: false, error: '체험 세션이 가득 찼습니다. 잠시 후 다시 시도해 주세요.' })
    }
  }
  return next()
}

export function sessionPreviewOwner(req) {
  return getSessionPreviewOwnerId(req.cookies?.[SESSION_COOKIE])
}

export function clearGuestPreview(req, res) {
  const token = req.cookies?.[COOKIE]
  if (!token) return
  guests.delete(token)
  res.clearCookie(COOKIE, cookieOptions)
}
