function isIos(): boolean {
  if (typeof navigator === 'undefined') return false
  return (
    /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

function isAbort(err: unknown): boolean {
  return err != null && typeof err === 'object' && 'name' in err && err.name === 'AbortError'
}

/**
 * Save a file. Desktop uses the download attribute. iOS and Bluefy often ignore
 * it, so those browsers try the share sheet and then open the blob URL.
 */
export async function saveBlob(filename: string, blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob)
  const ios = isIos()
  if (!ios && triggerDownload(url, filename)) {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500)
    return
  }

  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' })
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean }
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: filename })
      URL.revokeObjectURL(url)
      return
    } catch (err) {
      if (isAbort(err)) {
        URL.revokeObjectURL(url)
        return
      }
    }
  }

  if (ios) {
    const opened = window.open(url, '_blank', 'noopener')
    if (opened) {
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
      return
    }
  }

  triggerDownload(url, filename)
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function triggerDownload(url: string, filename: string): boolean {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  return true
}
