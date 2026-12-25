import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { RotateCcw, ShieldCheck } from 'lucide-react'
import {
  resolveTurnstileWidgetSize,
  TURNSTILE_SCRIPT_LOAD_TIMEOUT_MS,
  TURNSTILE_SCRIPT_SRC,
} from './domain/security'

type TurnstileTheme = 'light' | 'dark'
export type TurnstileWidgetSize = 'compact' | 'flexible'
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

type MountedWidget = {
  id: string
  api: TurnstileApi
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

export class TurnstileScriptLoadError extends Error {
  code: 'aborted' | 'timeout' | 'load_failed'

  constructor(code: 'aborted' | 'timeout' | 'load_failed', message: string) {
    super(message)
    this.name = 'TurnstileScriptLoadError'
    this.code = code
  }
}

function isValidTurnstileApi(value: unknown): value is TurnstileApi {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<TurnstileApi>
  return (
    typeof candidate.render === 'function' &&
    typeof candidate.reset === 'function' &&
    typeof candidate.remove === 'function'
  )
}

let scriptAttemptCounter = 0

/**
 * Loads the Cloudflare Turnstile explicit-render script with a bounded timeout,
 * AbortSignal cancellation, clean DOM/handler teardown, and strict generation
 * isolation so late responses from canceled attempts can never settle or render.
 */
export function loadTurnstileScript(options: {
  signal: AbortSignal
  timeoutMs?: number
}): Promise<TurnstileApi> {
  const { signal, timeoutMs = TURNSTILE_SCRIPT_LOAD_TIMEOUT_MS } = options
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(
      new TurnstileScriptLoadError('load_failed', 'Browser environment required.'),
    )
  }
  if (signal.aborted) {
    return Promise.reject(
      new TurnstileScriptLoadError('aborted', 'Turnstile script load was canceled.'),
    )
  }
  if (isValidTurnstileApi(window.turnstile)) {
    return Promise.resolve(window.turnstile)
  }

  const attemptId = ++scriptAttemptCounter

  return new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    // Keep initial load on the canonical URL; bust in-flight Blink/MemoryCache coalescing on retries
    // so a stalled prior request cannot block a fresh retry attempt.
    script.src =
      attemptId === 1 ? TURNSTILE_SCRIPT_SRC : `${TURNSTILE_SCRIPT_SRC}&retry=${attemptId}`
    script.async = true
    script.defer = true
    script.referrerPolicy = 'no-referrer'
    script.dataset.ugTurnstile = '1'
    script.dataset.ugTurnstileAttempt = String(attemptId)

    let settled = false
    let timerId: number | null = null

    const cleanup = (removeElement: boolean) => {
      if (timerId !== null) {
        window.clearTimeout(timerId)
        timerId = null
      }
      signal.removeEventListener('abort', onAbort)
      script.onload = null
      script.onerror = null
      if (removeElement && script.parentNode) {
        script.remove()
      }
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup(true)
      reject(new TurnstileScriptLoadError('aborted', 'Turnstile script load was canceled.'))
    }

    signal.addEventListener('abort', onAbort, { once: true })

    timerId = window.setTimeout(() => {
      if (settled) return
      settled = true
      cleanup(true)
      reject(
        new TurnstileScriptLoadError(
          'timeout',
          'Security verification timed out while loading. Check your connection and retry.',
        ),
      )
    }, timeoutMs)

    script.onload = () => {
      if (settled || signal.aborted) {
        cleanup(true)
        return
      }
      settled = true
      if (isValidTurnstileApi(window.turnstile)) {
        cleanup(false)
        resolve(window.turnstile)
      } else {
        cleanup(true)
        reject(
          new TurnstileScriptLoadError(
            'load_failed',
            'Turnstile API unavailable after script load.',
          ),
        )
      }
    }

    script.onerror = () => {
      if (settled || signal.aborted) {
        cleanup(true)
        return
      }
      settled = true
      cleanup(true)
      reject(
        new TurnstileScriptLoadError(
          'load_failed',
          'Failed to load Cloudflare Turnstile script.',
        ),
      )
    }

    document.head.appendChild(script)
  })
}

function activeDocumentTheme(): TurnstileTheme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

function measureSlotSize(el: HTMLElement | null): TurnstileWidgetSize {
  const rectWidth = el?.getBoundingClientRect().width ?? 0
  const fallbackWidth = el?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0)
  return resolveTurnstileWidgetSize(rectWidth > 0 ? rectWidth : fallbackWidth)
}

type Props = {
  siteKey: string
  action: 'login' | 'password_change_reauth'
  online: boolean
  disabled?: boolean
  resetNonce: number
  scriptLoadTimeoutMs?: number
  onTokenChange: (token: string | null) => void
  onStatusChange?: (status: TurnstileStatus) => void
}

/**
 * Managed-mode Cloudflare Turnstile widget for authentication boundaries.
 * - Keeps tokens strictly in memory (never written to storage, caches, or logs).
 * - Syncs Light/Dark theme dynamically with the app theme.
 * - Uses ResizeObserver on the actual widget container to switch between compact (<300px)
 *   and flexible (>=300px) modes without clipping or losing parent form drafts.
 * - Retains the exact Turnstile API instance that created each widget for reset and removal,
 *   isolates delayed script execution, and safely remounts if ownership becomes inconsistent.
 */
export function TurnstileWidget({
  siteKey,
  action,
  online,
  disabled = false,
  resetNonce,
  scriptLoadTimeoutMs = TURNSTILE_SCRIPT_LOAD_TIMEOUT_MS,
  onTokenChange,
  onStatusChange,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mountedWidgetRef = useRef<MountedWidget | null>(null)
  const onTokenChangeRef = useRef(onTokenChange)
  const onStatusChangeRef = useRef(onStatusChange)
  const [theme, setTheme] = useState<TurnstileTheme>(() => activeDocumentTheme())
  const [widgetSize, setWidgetSize] = useState<TurnstileWidgetSize | null>(null)
  const [status, setStatus] = useState<TurnstileStatus>(() => (online ? 'loading' : 'offline'))
  const [message, setMessage] = useState('')
  const [reloadNonce, setReloadNonce] = useState(0)
  const headingId = useId()

  onTokenChangeRef.current = onTokenChange
  onStatusChangeRef.current = onStatusChange

  const removeMountedWidget = useCallback(() => {
    const mounted = mountedWidgetRef.current
    mountedWidgetRef.current = null
    if (mounted) {
      try {
        mounted.api.remove(mounted.id)
      } catch {
        // Ignore teardown errors if the provider already detached the widget.
      }
    }
    containerRef.current?.replaceChildren()
  }, [])

  const resetOrRemount = useCallback(() => {
    onTokenChangeRef.current(null)
    if (!online) return
    const mounted = mountedWidgetRef.current
    const container = containerRef.current
    const ownershipConsistent =
      mounted !== null &&
      isValidTurnstileApi(mounted.api) &&
      mounted.api === window.turnstile &&
      Boolean(container && container.childElementCount > 0)

    if (mounted && ownershipConsistent) {
      try {
        setStatus('ready')
        setMessage('')
        mounted.api.reset(mounted.id)
        return
      } catch {
        // Fall through to safe creator-owned teardown and clean remount.
      }
    }

    // Widget ownership is inconsistent (e.g., delayed script replaced window.turnstile),
    // container DOM was cleared, or reset failed: remove via exact creator API and remount.
    removeMountedWidget()
    setStatus('loading')
    setMessage('')
    setReloadNonce((n) => n + 1)
  }, [online, removeMountedWidget])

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

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return

    const syncSize = (widthOverride?: number) => {
      const next =
        typeof widthOverride === 'number' && widthOverride > 0
          ? resolveTurnstileWidgetSize(widthOverride)
          : measureSlotSize(el)
      setWidgetSize((prev) => (prev === next ? prev : next))
    }

    syncSize()

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1]
        if (!entry) return
        const inlineBox = Array.isArray(entry.contentBoxSize)
          ? entry.contentBoxSize[0]?.inlineSize
          : (entry.contentBoxSize as unknown as { inlineSize?: number } | undefined)?.inlineSize
        const width =
          typeof inlineBox === 'number' && inlineBox > 0 ? inlineBox : entry.contentRect.width
        syncSize(width)
      })
      ro.observe(el)
    }

    const onViewportChange = () => syncSize()
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('orientationchange', onViewportChange)

    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('orientationchange', onViewportChange)
    }
  }, [])

  useEffect(() => {
    onStatusChangeRef.current?.(status)
  }, [status])

  useEffect(() => {
    if (!online) {
      onTokenChangeRef.current(null)
      setStatus('offline')
      setMessage('')
      removeMountedWidget()
      return
    }
    if (!widgetSize) return

    const controller = new AbortController()
    let cancelled = false
    onTokenChangeRef.current(null)
    setStatus('loading')
    setMessage('')

    void loadTurnstileScript({
      signal: controller.signal,
      timeoutMs: scriptLoadTimeoutMs,
    })
      .then((api) => {
        if (cancelled || controller.signal.aborted || !containerRef.current) return
        removeMountedWidget()
        let renderedId: string | null = null
        const isActiveWidget = () =>
          !cancelled &&
          (renderedId === null ||
            (mountedWidgetRef.current?.id === renderedId &&
              mountedWidgetRef.current?.api === api))

        const id = api.render(containerRef.current, {
          sitekey: siteKey,
          action,
          theme,
          size: widgetSize,
          appearance: 'always',
          'refresh-expired': 'manual',
          callback: (token: string) => {
            if (!isActiveWidget()) return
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
            if (!isActiveWidget()) return
            onTokenChangeRef.current(null)
            setStatus('expired')
            setMessage('Security check expired. Complete the verification below and try again.')
          },
          'timeout-callback': () => {
            if (!isActiveWidget()) return
            onTokenChangeRef.current(null)
            setStatus('expired')
            setMessage('Security check timed out. Retry the verification and try again.')
          },
          'error-callback': () => {
            if (!isActiveWidget()) return
            onTokenChangeRef.current(null)
            setStatus('error')
            setMessage(
              'Security verification could not be completed. Retry the check or verify your connection.',
            )
          },
        })
        if (typeof id !== 'string' || !id) {
          throw new TurnstileScriptLoadError(
            'load_failed',
            'Turnstile widget failed to initialize.',
          )
        }
        renderedId = id
        mountedWidgetRef.current = { id, api }
        setStatus((prev) => (prev === 'loading' ? 'ready' : prev))
      })
      .catch((err) => {
        if (cancelled || controller.signal.aborted) return
        removeMountedWidget()
        onTokenChangeRef.current(null)
        setStatus('error')
        const timedOut =
          err instanceof TurnstileScriptLoadError && err.code === 'timeout'
        setMessage(
          timedOut
            ? 'Security verification timed out while loading. Check your connection and retry.'
            : 'Security verification could not load. Check your network connection and retry.',
        )
      })

    return () => {
      cancelled = true
      controller.abort()
      onTokenChangeRef.current(null)
      removeMountedWidget()
    }
  }, [
    siteKey,
    action,
    theme,
    widgetSize,
    online,
    reloadNonce,
    scriptLoadTimeoutMs,
    removeMountedWidget,
  ])

  const lastResetRef = useRef(resetNonce)
  useEffect(() => {
    if (resetNonce === lastResetRef.current) return
    lastResetRef.current = resetNonce
    resetOrRemount()
  }, [resetNonce, resetOrRemount])

  function retry() {
    if (!online || disabled) return
    resetOrRemount()
  }

  return (
    <section
      className="turnstile-block"
      aria-labelledby={headingId}
      data-turnstile-status={status}
      data-turnstile-size={widgetSize ?? 'flexible'}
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
        data-turnstile-size={widgetSize ?? 'flexible'}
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
