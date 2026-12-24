import { readFile, writeFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { HwpDocument, initSync } from '@rhwp/core'

const wasmUrl = new URL('./rhwp_bg.wasm', import.meta.resolve('@rhwp/core'))

async function main([inputPath, outputPath]) {
  initSync({ module: await readFile(wasmUrl) })
  if (typeof HwpDocument.prototype.exportHwp !== 'function' || typeof HwpDocument.prototype.exportHwpx !== 'function') {
    throw new Error('rhwp conversion methods are unavailable')
  }
  if (inputPath === '--probe') return

  const extension = extname(outputPath)
  if (extension !== '.hwp' && extension !== '.hwpx') throw new Error('Unsupported conversion output format')

  const document = new HwpDocument(await readFile(inputPath))
  try {
    const bytes = extension === '.hwp' ? document.exportHwp() : document.exportHwpx()
    await writeFile(outputPath, bytes, { flag: 'wx' })
  } finally {
    document.free()
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
