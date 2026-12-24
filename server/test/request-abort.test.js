import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { requestAbortSignal } from '../lib/requestAbort.js'

describe('request cancellation lifecycle', () => {
  it('aborts accepted work when a response disconnects', () => {
    const req = new EventEmitter()
    const res = new EventEmitter()
    const signal = requestAbortSignal(req, res)
    res.emit('close')
    expect(signal.aborted).toBe(true)
    expect(req.listenerCount('aborted')).toBe(0)
  })
  it('does not abort a completed response or retain listeners', () => {
    const req = new EventEmitter()
    const res = new EventEmitter()
    const signal = requestAbortSignal(req, res)
    res.writableFinished = true
    res.emit('finish')
    res.emit('close')
    expect(signal.aborted).toBe(false)
    expect(res.listenerCount('close')).toBe(0)
  })
  it('catches requests already aborted before work begins', () => {
    const req = new EventEmitter()
    req.aborted = true
    expect(requestAbortSignal(req, new EventEmitter()).aborted).toBe(true)
  })
})
