/** Unlock Web Audio from a tap, then play short cues. Mute is a no-op. */

let context: AudioContext | null = null

function audioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (context == null) context = new Ctor()
  return context
}

/** Call from a click or tap so later beeps are allowed to play. */
export function unlockRampAudio(): void {
  const ctx = audioContext()
  if (ctx == null) return
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
}

export function playRampBeep(kind: 'tick' | 'step' = 'tick'): void {
  const ctx = audioContext()
  if (ctx == null) return
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
  const now = ctx.currentTime
  const oscillator = ctx.createOscillator()
  const gain = ctx.createGain()
  oscillator.type = 'sine'
  oscillator.frequency.value = kind === 'step' ? 880 : 660
  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.exponentialRampToValueAtTime(kind === 'step' ? 0.09 : 0.06, now + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + (kind === 'step' ? 0.18 : 0.09))
  oscillator.connect(gain)
  gain.connect(ctx.destination)
  oscillator.start(now)
  oscillator.stop(now + 0.2)
}
