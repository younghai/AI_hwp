import path from 'path'
import fs from 'fs/promises'
import { logger } from './logger.js'
import { GENERATED_MAX_BYTES, GENERATED_TTL_MS } from './config.js'
import { removeArtifactMetadata } from './artifacts.js'

const SWEEP_INTERVAL_MS = 60 * 60 * 1000  // hourly

// Prune the generated/ directory so a long-running deployment doesn't grow the
// disk without bound (review BE-09). Deletes files older than TTL, then, if the
// directory is still over the size cap, deletes oldest-first until under it.
export async function sweepGenerated(dir, { now, onRemoved = async () => {} }) {
  let names
  try {
    names = await fs.readdir(dir)
  } catch (err) {
    if (err.code === 'ENOENT') return { removed: 0 }
    throw err
  }

  const entries = []
  for (const name of names) {
    try {
      const stat = await fs.stat(path.join(dir, name))
      if (stat.isFile()) entries.push({ name, size: stat.size, mtimeMs: stat.mtimeMs })
    } catch { /* raced deletion — ignore */ }
  }

  let removed = 0
  const removeEntry = async (entry) => {
    await fs.unlink(path.join(dir, entry.name))
    await onRemoved(entry.name)
    removed += 1
  }
  const survivors = []
  for (const entry of entries) {
    if (now - entry.mtimeMs > GENERATED_TTL_MS) {
      await removeEntry(entry)
    } else {
      survivors.push(entry)
    }
  }

  // Size cap: delete oldest survivors until under the cap.
  let total = survivors.reduce((sum, e) => sum + e.size, 0)
  if (total > GENERATED_MAX_BYTES) {
    survivors.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const entry of survivors) {
      if (total <= GENERATED_MAX_BYTES) break
      await removeEntry(entry)
      total -= entry.size
    }
  }

  return { removed }
}

// Start the recurring sweep. Caller passes a clock so the sweep is testable and
// so the startup pass runs immediately. Timer is unref'd so it never blocks exit.
export function startGeneratedCleanup(dir) {
  const run = () => sweepGenerated(dir, { now: Date.now(), onRemoved: removeArtifactMetadata })
    .then((r) => { if (r.removed) logger.info({ removed: r.removed }, 'generated sweep') })
    .catch((err) => logger.error({ err: err.message }, 'generated sweep failed'))
  run()
  const timer = setInterval(run, SWEEP_INTERVAL_MS)
  timer.unref?.()
  return timer
}
