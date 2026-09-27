export function requestAbortSignal(req, res) {
  const controller = new AbortController()
  const cleanup = () => {
    req.removeListener?.('aborted', abort)
    res.removeListener?.('close', onClose)
    res.removeListener?.('finish', cleanup)
  }
  const abort = () => {
    controller.abort(new DOMException('요청이 취소되었습니다.', 'AbortError'))
    cleanup()
  }
  const onClose = () => {
    if (!res.writableFinished) abort()
    else cleanup()
  }
  req.once?.('aborted', abort)
  res.once?.('close', onClose)
  res.once?.('finish', cleanup)
  if (req.aborted || (res.destroyed && !res.writableFinished)) abort()
  return controller.signal
}
