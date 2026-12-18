import { useEffect, useState } from 'react'

export function Updates() {
  const [waiting, setWaiting] = useState<ServiceWorker>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    let registration: ServiceWorkerRegistration | undefined
    let stopped = false
    function track() {
      const worker = registration?.installing
      if (!worker) return
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) setWaiting(worker)
        if (worker.state === 'redundant' && !registration?.active) setFailed(true)
      })
    }
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (stopped) return
        registration = reg
        if (reg.waiting) setWaiting(reg.waiting)
        track()
        reg.addEventListener('updatefound', track)
      })
      .catch(() => setFailed(true))
    return () => {
      stopped = true
      registration?.removeEventListener('updatefound', track)
    }
  }, [])
  if (failed)
    return (
      <div className="updates" role="status">
        Offline shell unavailable. Reload online to retry.
      </div>
    )
  if (!waiting) return null
  return (
    <div className="updates bar" role="status">
      Update available. Save your work in all tabs first. Reloading requires sign-in.
      <button
        onClick={() => {
          if (waiting.state === 'activated') return location.reload()
          navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), {
            once: true,
          })
          waiting.postMessage('activate-update')
        }}
      >
        Update and reload
      </button>
    </div>
  )
}
