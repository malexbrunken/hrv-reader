import { useEffect, useState } from 'react'

/** Holds a screen wake lock while `active`, and asks for it again when the page returns. */
export function useScreenWakeLock(active: boolean): { supported: boolean; held: boolean } {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator
  const [held, setHeld] = useState(false)

  useEffect(() => {
    if (!active || !supported) {
      setHeld(false)
      return
    }

    let sentinel: WakeLockSentinel | null = null
    let cancelled = false

    const acquire = () => {
      const request = navigator.wakeLock?.request('screen')
      if (request == null) {
        setHeld(false)
        return
      }
      void request.then(
        (next) => {
          if (cancelled) {
            void next.release().catch(() => undefined)
            return
          }
          sentinel = next
          setHeld(true)
          next.addEventListener('release', () => {
            if (!cancelled && sentinel === next) setHeld(false)
          })
        },
        () => {
          if (!cancelled) setHeld(false)
        },
      )
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') acquire()
    }

    acquire()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
      setHeld(false)
      const current = sentinel
      sentinel = null
      if (current != null) void current.release().catch(() => undefined)
    }
  }, [active, supported])

  return { supported, held }
}
