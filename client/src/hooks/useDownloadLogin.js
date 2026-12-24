import { useEffect, useState } from 'react'

export function useDownloadLogin({ user, outputUrl }) {
  const [pending, setPending] = useState(null)

  useEffect(() => {
    if (!user || !pending) return
    setPending(null)
    if (pending.url === outputUrl) void pending.download()
  }, [user, pending, outputUrl])

  function requestDownload(download) {
    if (user) return download()
    setPending({ download, url: outputUrl })
  }

  return {
    requestDownload,
    showLogin: !user && Boolean(pending && pending.url === outputUrl),
    dismissLogin: () => setPending(null)
  }
}
