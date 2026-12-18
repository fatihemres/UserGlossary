import { useEffect, useState } from 'react'

export function Updates() {
  const [waiting, setWaiting] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    let registration: ServiceWorkerRegistration | undefined
    let stopped = false
    function track() {
      const worker = registration?.installing
      if (!worker) return
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) setWaiting(true)
        if (worker.state === 'redundant' && !registration?.active) setFailed(true)
      })
    }
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (stopped) return
        registration = reg
        if (reg.waiting) setWaiting(true)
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
      Update available. Save your work, close all tabs and app windows for User Glossary, then reopen and
      sign in.
    </div>
  )
}
