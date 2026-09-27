import { describe, expect, it, vi } from 'vitest'

const { save, resolveRaster, svgToJpegDataUrl } = vi.hoisted(() => {
  let resolveRaster
  return {
    save: vi.fn(),
    resolveRaster: (value) => resolveRaster(value),
    svgToJpegDataUrl: vi.fn(() => new Promise((resolve) => { resolveRaster = resolve }))
  }
})

vi.mock('jspdf', () => ({
  jsPDF: vi.fn(function MockPdf() {
    return { addPage: vi.fn(), addImage: vi.fn(), save }
  })
}))

vi.mock('../lib/rasterize.js', () => ({
  svgNaturalSize: vi.fn(() => ({ width: 100, height: 200 })),
  svgToJpegDataUrl
}))

import { buildPdfFromSvgs } from '../lib/pdf.js'

describe('PDF revision cancellation', () => {
  it('does not save after the draft invalidates during rasterization', async () => {
    const controller = new AbortController()
    const output = buildPdfFromSvgs(['<svg></svg>'], 'old.hwpx', { signal: controller.signal })
    await vi.waitFor(() => expect(svgToJpegDataUrl).toHaveBeenCalled())

    controller.abort()
    resolveRaster('data:image/jpeg;base64,AA==')

    await expect(output).resolves.toBe(false)
    expect(save).not.toHaveBeenCalled()
  })
})
