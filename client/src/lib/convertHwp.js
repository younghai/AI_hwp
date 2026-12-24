export async function requestHwpConversion(fileName, { signal } = {}) {
  try {
    const options = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ fileName })
    }
    if (signal) options.signal = signal
    const res = await fetch('/api/convert-hwp', options)
    if (!res.ok) return null
    return await res.json()
  } catch (error) {
    if (error.name === 'AbortError') throw error
    return null
  }
}
