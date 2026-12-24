import multer from 'multer'

import { MAX_MULTIPART_REQUESTS } from './config.js'

let activeParsers = 0
const requestBuffers = new WeakMap()

function uploadError(message, code, statusCode) {
  const error = new Error(message)
  error.code = code
  error.statusCode = statusCode
  return error
}

class BoundedMemoryStorage {
  constructor(fileLimits) {
    this.fileLimits = fileLimits
  }

  _handleFile(req, file, callback) {
    const maxBytes = this.fileLimits.get(file.fieldname)
    const chunks = []
    let size = 0
    let finished = false
    const holder = { result: null }
    const buffers = requestBuffers.get(req) || new Set()
    requestBuffers.set(req, buffers)

    const cancel = (error) => {
      chunks.length = 0
      if (holder.result) holder.result.buffer = Buffer.alloc(0)
      if (!file.stream.destroyed) file.stream.destroy(error)
    }
    buffers.add(cancel)

    const finish = (error, result) => {
      if (finished) return
      finished = true
      if (result) holder.result = result
      callback(error, result)
    }
    file.stream.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        file.stream.resume()
        finish(uploadError('업로드 파일이 허용 크기를 초과했습니다.', 'MULTIPART_FILE_TOO_LARGE', 413))
        return
      }
      chunks.push(chunk)
    })
    file.stream.on('error', (error) => finish(error))
    file.stream.on('end', () => {
      const buffer = Buffer.concat(chunks)
      chunks.length = 0
      finish(null, { buffer, size })
    })
  }

  _removeFile(_req, file, callback) {
    delete file.buffer
    callback(null)
  }
}

function cancelRequestBuffers(req, error) {
  for (const cancel of requestBuffers.get(req) || []) cancel(error)
  requestBuffers.delete(req)
}

function sendUploadError(res, error) {
  const status = error?.statusCode
    || (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
  const code = error?.code === 'LIMIT_FILE_SIZE' ? 'MULTIPART_FILE_TOO_LARGE' : error?.code || 'MULTIPART_INVALID'
  const message = status === 413
    ? '업로드 데이터가 허용 크기를 초과했습니다.'
    : error?.message || '파일 업로드에 실패했습니다.'
  res.status(status).json({ ok: false, code, error: message })
}

export function createBoundedMultipart({
  fileFields,
  totalBytes,
  maxFields = 10,
  maxFieldBytes = 1024 * 1024,
  maxFieldArrayIndex = 0,
  maxConcurrent = MAX_MULTIPART_REQUESTS,
  singleField
}) {
  const fileLimits = new Map(fileFields.map(({ name, maxBytes }) => [name, maxBytes]))
  const maxFiles = fileFields.reduce((total, { maxCount }) => total + maxCount, 0)
  const largestFile = Math.max(...fileFields.map(({ maxBytes }) => maxBytes))
  const parser = multer({
    storage: new BoundedMemoryStorage(fileLimits),
    limits: {
      fileSize: largestFile,
      files: maxFiles,
      fields: maxFields,
      // Busboy emits partsLimit at equality, including the final accepted part.
      // The individual files/fields limits still enforce the exact counts.
      parts: maxFiles + maxFields + 1,
      fieldSize: maxFieldBytes,
      fieldArrayIndexLimit: maxFieldArrayIndex
    }
  }).fields(fileFields.map(({ name, maxCount }) => ({ name, maxCount })))

  return (req, res, next) => {
    if (activeParsers >= maxConcurrent) {
      return res.status(503).json({
        ok: false,
        code: 'MULTIPART_BUSY',
        error: '업로드 서버가 혼잡합니다. 잠시 후 다시 시도해 주세요.'
      })
    }
    const contentLength = Number(req.headers['content-length'])
    if (Number.isFinite(contentLength) && contentLength > totalBytes) {
      return res.status(413).json({
        ok: false,
        code: 'MULTIPART_TOO_LARGE',
        error: '업로드 데이터가 허용 크기를 초과했습니다.'
      })
    }

    activeParsers += 1
    let rawBytes = 0
    let parseSettled = false
    let released = false
    const release = () => {
      if (released) return
      released = true
      req.removeListener('aborted', onAborted)
      res.removeListener('finish', release)
      res.removeListener('close', onResponseClose)
      requestBuffers.delete(req)
      activeParsers = Math.max(0, activeParsers - 1)
    }
    const finish = (error, proceed = true) => {
      if (parseSettled) return
      parseSettled = true
      req.removeListener('data', countBytes)
      if (error) {
        cancelRequestBuffers(req, error)
        return sendUploadError(res, error)
      }
      if (!proceed) return
      if (singleField) {
        req.file = req.files?.[singleField]?.[0]
        delete req.files
      }
      next()
    }
    const countBytes = (chunk) => {
      rawBytes += chunk.length
      if (rawBytes <= totalBytes || parseSettled) return
      const error = uploadError('업로드 데이터가 허용 크기를 초과했습니다.', 'MULTIPART_TOO_LARGE', 413)
      cancelRequestBuffers(req, error)
      req.unpipe()
      req.resume()
      finish(error)
    }
    const onAborted = () => {
      cancelRequestBuffers(req, uploadError('업로드가 취소되었습니다.', 'MULTIPART_ABORTED', 400))
      finish(null, false)
      release()
    }
    const onResponseClose = () => {
      if (!res.writableFinished) {
        cancelRequestBuffers(req, uploadError('업로드가 취소되었습니다.', 'MULTIPART_ABORTED', 400))
      }
      release()
    }
    req.prependListener('data', countBytes)
    req.once('aborted', onAborted)
    res.once('finish', release)
    res.once('close', onResponseClose)
    parser(req, res, finish)
  }
}
