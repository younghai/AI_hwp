import { describe, it, expect } from 'vitest'
import { normalizeDiagrams, normalizeSection } from '../../shared/schema.js'
import { parseSectionsPayload } from '../lib/sections.js'

describe('export content boundaries', () => {
  it.each([123, null, {}, [], undefined])('rejects a wrong-typed body instead of exporting blank: %j', (body) => {
    expect(() => normalizeSection({ heading: '제목', body }, { requireBody: false })).toThrow(/body/)
  })

  it('keeps an intentionally empty body valid', () => {
    expect(normalizeSection({ heading: '제목', body: '' }, { requireBody: false }).body).toBe('')
  })

  it('rejects 21 diagrams before rendering or silently dropping them on export', () => {
    const diagrams = Array.from({ length: 21 }, () => ({ type: 'flowchart', data: ['A'] }))
    expect(() => normalizeDiagrams(diagrams)).toThrow(/20/)
    expect(() => parseSectionsPayload('[{"heading":"제목","body":"본문"}]', JSON.stringify(diagrams))).toThrow(/20/)
  })
})
