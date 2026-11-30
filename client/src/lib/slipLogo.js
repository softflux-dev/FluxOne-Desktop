import { useEffect, useState } from 'react'

// Slip logo: JPG/PNG/WebP (the only upload formats) redrawn on a canvas as a small PNG data URL.
// html-to-image / jsPDF then never touch a cross-origin image, and the last logo is cached in
// localStorage so receipts still print with the logo while the POS is offline.
const CACHE_KEY = 'fluxone.slipLogo'

function readCache(url) {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null')
    return cached?.url === url ? cached.dataUrl : null
  } catch {
    return null
  }
}

async function toPngDataUrl(url, maxPx = 320) {
  const response = await fetch(url, { mode: 'cors' })
  if (!response.ok) throw new Error('logo fetch failed')
  const bitmap = await createImageBitmap(await response.blob())
  const scale = Math.min(1, maxPx / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close?.()
  return canvas.toDataURL('image/png')
}

export function useSlipLogo(url) {
  const [fetched, setFetched] = useState({ url: null, dataUrl: null })
  const cached = url ? readCache(url) : null

  useEffect(() => {
    if (!url || readCache(url)) return undefined
    let cancelled = false
    toPngDataUrl(url)
      .then((png) => {
        if (cancelled) return
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ url, dataUrl: png }))
        } catch {
          /* storage full / blocked — logo still shows this session */
        }
        setFetched({ url, dataUrl: png })
      })
      .catch(() => {}) // offline or unreadable: print without a logo
    return () => {
      cancelled = true
    }
  }, [url])

  if (!url) return null
  return cached || (fetched.url === url ? fetched.dataUrl : null)
}
