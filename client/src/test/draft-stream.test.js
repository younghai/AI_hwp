import { afterEach, describe, expect, it, vi } from 'vitest'
import { phaseLabel, streamGenerateDraft } from '../lib/draftStream.js'

function sseStream(chunks) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    }
  })
}

describe('phaseLabel', () => {
  it('formats prompt/calling/parsing/default phases with elapsed seconds', () => {
    expect(phaseLabel({ phase: 'prompt', elapsedMs: 1500 }))
      .toBe('AI 프롬프트를 구성했습니다. 응답을 기다리는 중… · 2초')
    expect(phaseLabel({ phase: 'calling', provider: 'OpenAI', attempt: 1, elapsedMs: 1500 }))
      .toBe('OpenAI가 초안을 작성하는 중입니다… · 2초')
    expect(phaseLabel({ phase: 'calling', attempt: 2, elapsedMs: 1500 }))
      .toBe('AI 응답 형식이 맞지 않아 다시 요청합니다 (2차)… · 2초')
    expect(phaseLabel({ phase: 'writing', provider: 'Anthropic Claude', sections: 0, elapsedMs: 1500 }))
      .toBe('Anthropic Claude가 초안을 작성하는 중입니다… · 2초')
    expect(phaseLabel({ phase: 'writing', provider: 'Anthropic Claude', sections: 3, elapsedMs: 4200 }))
      .toBe('Anthropic Claude가 3번째 섹션을 작성하는 중입니다… · 4초')
    expect(phaseLabel({ phase: 'parsing', elapsedMs: 1500 }))
      .toBe('AI 응답을 검증하는 중… · 2초')
    expect(phaseLabel({ phase: 'unknown', elapsedMs: 1500 }))
      .toBe('생성 중… · 2초')
  })
})

describe('streamGenerateDraft', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps the server error code on the thrown error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      body: sseStream(['event: error\ndata: {"ok":false,"code":"AI_OUTPUT_TRUNCATED","error":"잘렸습니다."}\n\n'])
    })))
    await expect(streamGenerateDraft({}, undefined)).rejects.toMatchObject({ message: '잘렸습니다.', code: 'AI_OUTPUT_TRUNCATED' })
  })

  it('parses progress and result SSE events', async () => {
    const draft = { title: 'T', sections: [{ heading: 'A', body: 'B' }] }
    const fetchMock = vi.fn(async () => ({
      ok: true,
      body: sseStream([
        'event: progress\ndata: {"phase":"prompt","elapsedMs":10}\n\n',
        `event: result\ndata: ${JSON.stringify({ ok: true, draft })}\n\n`
      ])
    }))
    vi.stubGlobal('fetch', fetchMock)
    const onPhase = vi.fn()

    await expect(streamGenerateDraft({ fileName: 'a.hwpx' }, undefined, onPhase)).resolves.toEqual(draft)

    expect(onPhase).toHaveBeenCalledWith({ phase: 'prompt', elapsedMs: 10 })
    expect(fetchMock).toHaveBeenCalledWith('/api/generate-draft/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'a.hwpx' }),
      signal: undefined
    })
  })

  it('surfaces a transport error without replaying the generation request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down') }))

    await expect(streamGenerateDraft({}, undefined, vi.fn())).rejects.toThrow('자동 재시도하지 않았습니다')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('surfaces a non-ok response without replaying the generation request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, body: sseStream([]) })))

    await expect(streamGenerateDraft({}, undefined, vi.fn())).rejects.toThrow('HTTP 503')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not replay when progress is followed by EOF without a result', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      body: sseStream(['event: progress\ndata: {"phase":"calling"}\n\n'])
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(streamGenerateDraft({}, undefined, vi.fn())).rejects.toThrow('연결이 종료됐습니다')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('throws the SSE error event message without falling back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      body: sseStream(['event: error\ndata: {"ok":false,"error":"quota exceeded"}\n\n'])
    })))

    await expect(streamGenerateDraft({}, undefined, vi.fn())).rejects.toThrow('quota exceeded')
  })
})
