import crypto from 'crypto'
import fs from 'fs/promises'
import path from 'path'

import { AUTH_MODE } from './config.js'
import { generatedDirectory, workDirectory } from './paths.js'

const METADATA_VERSION = 1
const METADATA_DIRECTORY = path.join(workDirectory, 'artifacts')
const ALLOWED_EXTENSIONS = new Set(['.hwpx', '.hwp'])
const HISTORY_SCAN_CONCURRENCY = 8
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/

function isArtifactFileName(fileName) {
  return typeof fileName === 'string' &&
    fileName.length > 0 &&
    path.basename(fileName) === fileName &&
    !CONTROL_CHARACTERS.test(fileName) &&
    Buffer.byteLength(fileName, 'utf8') <= 255 &&
    ALLOWED_EXTENSIONS.has(path.extname(fileName).toLowerCase())
}

function isArtifactKind(kind, fileName) {
  const extension = path.extname(fileName).toLowerCase()
  return (kind === 'generated-hwpx' && extension === '.hwpx') ||
    (kind === 'converted-hwp' && extension === '.hwp')
}

export function artifactOwnerId(user) {
  if (AUTH_MODE === 'local') return 'local'
  return typeof user?.id === 'string' && user.id.trim() ? user.id.trim() : null
}

export function artifactMetadataPath(fileName) {
  const digest = crypto.createHash('sha256').update(String(fileName)).digest('hex')
  return path.join(METADATA_DIRECTORY, `${digest}.json`)
}

async function existingArtifact(fileName) {
  if (!isArtifactFileName(fileName)) return null
  const filePath = path.join(generatedDirectory, fileName)
  try {
    const stat = await fs.lstat(filePath)
    if (!stat.isFile()) return null
    return { fileName, filePath, stat }
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function readArtifactMetadata(fileName) {
  try {
    const parsed = JSON.parse(await fs.readFile(artifactMetadataPath(fileName), 'utf8'))
    if (
      parsed?.version !== METADATA_VERSION ||
      parsed.fileName !== fileName ||
      typeof parsed.ownerId !== 'string' ||
      !parsed.ownerId ||
      !isArtifactKind(parsed.kind, parsed.fileName) ||
      typeof parsed.createdAt !== 'string' ||
      Number.isNaN(Date.parse(parsed.createdAt))
    ) {
      return null
    }
    return parsed
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

export async function registerArtifact({ fileName, ownerId, kind }) {
  const artifact = await existingArtifact(fileName)
  if (!artifact) throw new Error('Generated artifact does not exist or has an unsupported type.')
  if (typeof ownerId !== 'string' || !ownerId) throw new Error('Artifact owner is required.')
  if (!isArtifactKind(kind, fileName)) throw new Error('Artifact kind does not match its file type.')

  const metadata = {
    version: METADATA_VERSION,
    fileName,
    ownerId,
    kind,
    createdAt: new Date(artifact.stat.mtimeMs).toISOString()
  }
  await fs.mkdir(METADATA_DIRECTORY, { recursive: true, mode: 0o700 })
  const destination = artifactMetadataPath(fileName)
  const temporary = `${destination}.${crypto.randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, `${JSON.stringify(metadata)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await fs.rename(temporary, destination)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {})
  }
  return metadata
}

export async function removeArtifactMetadata(fileName) {
  await fs.rm(artifactMetadataPath(fileName), { force: true })
}

export async function authorizeArtifact(fileName, user, previewOwnerId = null) {
  const artifact = await existingArtifact(fileName)
  if (!artifact) return null
  if (AUTH_MODE === 'local') return { ...artifact, metadata: await readArtifactMetadata(fileName) }

  const ownerId = artifactOwnerId(user)
  if (!ownerId) return null
  const metadata = await readArtifactMetadata(fileName)
  if (!metadata || (metadata.ownerId !== ownerId && metadata.ownerId !== previewOwnerId)) return null
  return { ...artifact, metadata }
}

export async function authorizeGuestPreview(fileName, ownerId) {
  if (!ownerId) return null
  const artifact = await existingArtifact(fileName)
  if (!artifact) return null
  const metadata = await readArtifactMetadata(fileName)
  if (metadata?.kind !== 'generated-hwpx' || metadata.ownerId !== ownerId) return null
  return { ...artifact, metadata }
}

export async function listAuthorizedArtifacts(user, { limit = 20, extension = null, previewOwnerId = null } = {}) {
  let names
  try {
    names = await fs.readdir(generatedDirectory)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }

  const normalizedExtension = typeof extension === 'string' ? extension.toLowerCase() : null
  const candidates = names.filter((name) =>
    isArtifactFileName(name) && (!normalizedExtension || path.extname(name).toLowerCase() === normalizedExtension)
  )
  const authorized = []
  for (let offset = 0; offset < candidates.length; offset += HISTORY_SCAN_CONCURRENCY) {
    const batch = candidates.slice(offset, offset + HISTORY_SCAN_CONCURRENCY)
    const results = await Promise.all(batch.map((name) => authorizeArtifact(name, user, previewOwnerId)))
    authorized.push(...results.filter(Boolean))
  }

  return authorized
    .sort((left, right) => right.stat.mtimeMs - left.stat.mtimeMs)
    .slice(0, limit)
}
