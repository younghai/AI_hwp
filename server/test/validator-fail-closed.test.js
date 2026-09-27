import { afterEach, describe, expect, it, vi } from 'vitest'


async function loadValidator({ nativeResult, polarisResult }) {
  vi.doMock('../lib/utils.js', () => ({
    runProcess: vi.fn(async () => nativeResult)
  }))
  vi.doMock('../services/polarisValidator.js', () => ({
    validateWithPolarisDvc: vi.fn(async () => polarisResult)
  }))
  vi.resetModules()
  return import('../services/validator.js')
}


describe('validateHwpx native engine contract', () => {
  afterEach(() => {
    vi.resetModules()
    vi.doUnmock('../lib/utils.js')
    vi.doUnmock('../services/polarisValidator.js')
  })

  it('fails closed when the required native validator produces no report', async () => {
    const { validateHwpx } = await loadValidator({
      nativeResult: { ok: false, stdout: '', stderr: '/private/path leaked', reason: 'exit 2' },
      polarisResult: { engine: 'polaris-dvc', available: false, reason: 'ENOENT', violations: [] }
    })

    await expect(validateHwpx('/private/document.hwpx')).rejects.toMatchObject({
      code: 'HWPX_VALIDATION_UNAVAILABLE',
      statusCode: 503,
      message: '문서 검증기를 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.'
    })
  })

  it('fails closed when native output is malformed JSON', async () => {
    const { validateHwpx } = await loadValidator({
      nativeResult: { ok: true, stdout: 'not-json', stderr: '', reason: 'exit 0' },
      polarisResult: { engine: 'polaris-dvc', available: false, reason: 'ENOENT', violations: [] }
    })

    await expect(validateHwpx('/private/document.hwpx')).rejects.toMatchObject({
      code: 'HWPX_VALIDATION_UNAVAILABLE',
      statusCode: 503
    })
  })

  it('fails closed when native JSON does not match the violation contract', async () => {
    const { validateHwpx } = await loadValidator({
      nativeResult: {
        ok: false,
        stdout: JSON.stringify({ ok: false, violations: ['not-a-violation'] }),
        stderr: '',
        reason: 'exit 1'
      },
      polarisResult: { engine: 'polaris-dvc', available: false, reason: 'ENOENT', violations: [] }
    })

    await expect(validateHwpx('/private/document.hwpx')).rejects.toMatchObject({
      code: 'HWPX_VALIDATION_UNAVAILABLE',
      statusCode: 503
    })
  })

  it('preserves valid document violations even when the validator exits 1', async () => {
    const report = {
      ok: false,
      errorCount: 1,
      warningCount: 0,
      violations: [{ axis: 'container', code: 'V12001', severity: 'error', message: '손상' }]
    }
    const { validateHwpx } = await loadValidator({
      nativeResult: { ok: false, stdout: JSON.stringify(report), stderr: '', reason: 'exit 1' },
      polarisResult: { engine: 'polaris-dvc', available: false, reason: 'ENOENT', violations: [] }
    })

    const result = await validateHwpx('/private/document.hwpx')
    expect(result).toMatchObject({ ok: false, errorCount: 1 })
    expect(result.engines[0]).toEqual({ name: 'v3-native', available: true, violationCount: 1 })
  })
})
