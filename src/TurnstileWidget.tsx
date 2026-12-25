import { useEffect, useId, useRef, useState } from 'react'
import { RotateCcw, ShieldCheck } from 'lucide-react'
import { TURNSTILE_SCRIPT_SRC } from './domain/security'

type TurnstileTheme = 'light' | 'dark'
export type TurnstileStatus = 'loading' | 'ready' | 'verified' | 'expired' | 'error' | 'offline'

type TurnstileRenderOptions = {
  sitekey: string
  action?: string
  theme?: TurnstileTheme
  size?: 'normal' | 'compact' | 'flexible'
  appearance?: 'always' | 'execute' | 'interaction-only'
  'refresh-expired'?: 'auto' | 'manual' | 'never'
  callback?: (token: string) => void
  'expired-callback'?: () => void
  'error-callback'?: (errorCode?: string) => void
  'timeout-callback'?: () => void
}

type TurnstileApi = {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string
  reset: (widgetId?: string) => void
  remove: (widgetId?: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let scriptLoadPromise: Promise<TurnstileApi> | null = null

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Browser environment required.'))
  }
  if (window.turnstile && typeof window.turnstile.render === 'function') {
    return Promise.resolve(window.turnstile)
  }
  if (scriptLoadPromise) return scriptLoadPromise

  scriptLoadPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-ug-turnstile="1"]')
    if (existing) existing.remove()

    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT_SRC
    script.async = true
    script.defer = true
    script.referrerPolicy = 'no-referrer'
    script.dataset.ugTurnstile = '1'
    script.onload = () => {
      if (window.turnstile && typeof window.turnstile.render === 'function') {
        resolve(window.turnstile)
      } else {
        scriptLoadPromise = null
        script.remove()
        reject(new Error('Turnstile API unavailable after script load.'))
      }
    }
    script.onerror = () => {
      scriptLoadPromise = null
      script.remove()
      reject(new Error('Failed to load Cloudflare Turnstile script.'))
    }
    document.head.appendChild(script)
  })
  return scriptLoadPromise
}

function activeDocumentTheme(): TurnstileTheme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

function activeWidgetSize(): 'compact' | 'flexible' {
  return typeof window !== 'undefined' && window.innerWidth < 380 ? 'compact' : 'flexible'
}

type Props = {
  siteKey: string
  action: 'login' | 'password_change_reauth'
  online: boolean
  disabled?: boolean
  resetNonce: number
  onTokenChange: (token: string | null) => void
  onStatusChange?: (status: TurnstileStatus) => void
}

/**
 * Managed-mode Cloudflare Turnstile widget for authentication boundaries.
 * - Keeps tokens strictly in memory (never written to storage, caches, or logs).
 * - Syncs Light/Dark theme dynamically with the app theme.
 * - Handles expired tokens, failed/timed-out challenges, offline state, and explicit retry.
 */
export function TurnstileWidget({
  siteKey,
  action,
  online,
  disabled = false,
  resetNonce,
  onTokenChange,
  onStatusChange,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const widgetIdRef = useRef<string | null>(null)
  const onTokenChangeRef = useRef(onTokenChange)
  const onStatusChangeRef = useRef(onStatusChange)
  const [theme, setTheme] = useState<TurnstileTheme>(() => activeDocumentTheme())
  const [status, setStatus] = useState<TurnstileStatus>(() => (online ? 'loading' : 'offline'))
  const [message, setMessage] = useState('')
  const [reloadNonce, setReloadNonce] = useState(0)
  const headingId = useId()

  onTokenChangeRef.current = onTokenChange
  onStatusChangeRef.current = onStatusChange

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(activeDocumentTheme())
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    onStatusChangeRef.current?.(status)
  }, [status])

  useEffect(() => {
    if (!online) {
      onTokenChangeRef.current(null)
      setStatus('offline')
      setMessage('')
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current)
        } catch {
          // Ignore teardown errors if the widget was already detached.
        }
        widgetIdRef.current = null
      }
      return
    }

    let cancelled = false
    onTokenChangeRef.current(null)
    setStatus('loading')
    setMessage('')

    void loadTurnstileScript()
      .then((api) => {
        if (cancelled || !containerRef.current) return
        if (widgetIdRef.current) {
          try {
            api.remove(widgetIdRef.current)
          } catch {
            // Ignore cleanup errors.
          }
          widgetIdRef.current = null
        }
        containerRef.current.replaceChildren()
        const id = api.render(containerRef.current, {
          sitekey: siteKey,
          action,
          theme,
          size: activeWidgetSize(),
          appearance: 'always',
          'refresh-expired': 'manual',
          callback: (token: string) => {
            if (cancelled) return
            const clean = typeof token === 'string' ? token.trim() : ''
            if (!clean) {
              onTokenChangeRef.current(null)
              setStatus('error')
              setMessage('Security verification returned an empty token. Retry the check.')
              return
            }
            onTokenChangeRef.current(clean)
            setStatus('verified')
            setMessage('')
          },
          'expired-callback': () => {
            if (cancelled) return
            onTokenChangeRef.current(null)
            setStatus('expired')
            setMessage('Security check expired. Complete the verification below and try again.')
          },
          'timeout-callback': () => {
            if (cancelled) return
            onTokenChangeRef.current(null)
            setStatus('expired')
            setMessage('Security check timed out. Retry the verification and try again.')
          },
          'error-callback': () => {
            if (cancelled) return
            onTokenChangeRef.current(null)
            setStatus('error')
            setMessage(
              'Security verification could not be completed. Retry the check or verify your connection.',
            )
          },
        })
        widgetIdRef.current = id
        setStatus((prev) => (prev === 'loading' ? 'ready' : prev))
      })
      .catch(() => {
        if (cancelled) return
        onTokenChangeRef.current(null)
        setStatus('error')
        setMessage(
          'Security verification could not load. Check your network connection and retry.',
        )
      })

    return () => {
      cancelled = true
      onTokenChangeRef.current(null)
      const activeId = widgetIdRef.current
      widgetIdRef.current = null
      if (activeId && window.turnstile) {
        try {
          window.turnstile.remove(activeId)
        } catch {
          // Ignore teardown errors during unmount.
        }
      }
    }
  }, [siteKey, action, theme, online, reloadNonce])

  const lastResetRef = useRef(resetNonce)
  useEffect(() => {
    if (resetNonce === lastResetRef.current) return
    lastResetRef.current = resetNonce
    onTokenChangeRef.current(null)
    if (!online) return
    const activeId = widgetIdRef.current
    if (activeId && window.turnstile) {
      try {
        setStatus('ready')
        setMessage('')
        window.turnstile.reset(activeId)
        return
      } catch {
        // Fall back to full re-render below if reset failed.
      }
    }
    setReloadNonce((n) => n + 1)
  }, [resetNonce, online])

  function retry() {
    if (!online || disabled) return
    onTokenChangeRef.current(null)
    const activeId = widgetIdRef.current
    if (activeId && window.turnstile) {
      try {
        setStatus('ready')
        setMessage('')
        window.turnstile.reset(activeId)
        return
      } catch {
        // Fall back to clean re-mount if Turnstile script/widget failed.
      }
    }
    setReloadNonce((n) => n + 1)
  }

  return (
    <section
      className="turnstile-block"
      aria-labelledby={headingId}
      data-turnstile-status={status}
    >
      <div className="turnstile-head">
        <span id={headingId} className="turnstile-label">
          <ShieldCheck aria-hidden="true" />
          Security verification
        </span>
        {status === 'verified' && (
          <span className="turnstile-badge" role="status">
            Verified
          </span>
        )}
      </div>
      <div
        ref={containerRef}
        className="turnstile-slot"
        aria-busy={status === 'loading'}
      />
      {status === 'loading' && (
        <small className="field-hint" role="status">
          Loading security verification…
        </small>
      )}
      {status === 'offline' && (
        <small className="field-hint">
          Security verification requires an active connection.
        </small>
      )}
      {(status === 'expired' || status === 'error') && (
        <div className="turnstile-recovery">
          <p role="alert">{message}</p>
          <button
            type="button"
            className="turnstile-retry"
            disabled={disabled || !online}
            onClick={retry}
          >
            <RotateCcw aria-hidden="true" />
            Retry verification
          </button>
        </div>
      )}
    </section>
  )
}
