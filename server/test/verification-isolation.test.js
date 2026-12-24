import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generatedDirectory, repoRoot, usageDatabasePath, workDirectory } from '../lib/paths.js'
import { writeEnvFile } from '../lib/env.js'

afterEach(() => vi.unstubAllEnvs())

describe('verification isolation', () => {
  it('routes test output away from the service generated and work directories', () => {
    expect(generatedDirectory).not.toBe(path.join(repoRoot, 'generated'))
    expect(workDirectory).not.toBe(path.join(repoRoot, '.work'))
    expect(usageDatabasePath).toBe(path.join(workDirectory, 'usage.sqlite'))
  })

  it('refuses to write the real server env file during tests', async () => {
    vi.stubEnv('SERVER_ENV_FILE', '')
    await expect(writeEnvFile({})).rejects.toThrow('Tests must use an isolated SERVER_ENV_FILE')
  })
})
