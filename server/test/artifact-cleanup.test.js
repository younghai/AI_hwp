import { it, expect } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { sweepGenerated } from '../lib/cleanup.js'

it('removes ownership metadata only after deleting the expired synthetic document', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hwp-metadata-cleanup-'))
  const removed = []
  const file = path.join(dir, 'expired.hwpx')
  try {
    await fs.writeFile(file, 'synthetic')
    await fs.utimes(file, new Date(0), new Date(0))
    await sweepGenerated(dir, {
      now: Date.now(),
      onRemoved: async (name) => {
        await expect(fs.access(path.join(dir, name))).rejects.toHaveProperty('code', 'ENOENT')
        removed.push(name)
      }
    })
    expect(removed).toEqual(['expired.hwpx'])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
