import { useCallback, useRef, useState, type FormEvent } from 'react'
import { KeyRound } from 'lucide-react'
import { completePasswordChange, explain } from './api'
import { UI_LABELS } from './domain/labels'
import { validatePasswordStrength } from './domain/permissions'
import { TurnstileWidget } from './TurnstileWidget'

type Props = {
  displayName: string
  online: boolean
  turnstileSiteKey?: string | null
  onCompleted: (newPassword: string, reauthCaptchaToken?: string | null) => Promise<void> | void
  onSignOut: () => void
}

export function PasswordChangeGate({
  displayName,
  online,
  turnstileSiteKey = null,
  onCompleted,
  onSignOut,
}: Props) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const captchaTokenRef = useRef<string | null>(null)
  const [turnstileReset, setTurnstileReset] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const handleTokenChange = useCallback((token: string | null) => {
    captchaTokenRef.current = token
    setCaptchaToken(token)
  }, [])

  const strengthError = password ? validatePasswordStrength(password) : null
  const mismatch = confirm.length > 0 && password !== confirm
  const captchaRequired = Boolean(turnstileSiteKey)
  const invalid =
    !password ||
    !confirm ||
    Boolean(strengthError) ||
    password !== confirm ||
    (captchaRequired && !captchaToken)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !online || !navigator.onLine || invalid) return
    setBusy(true)
    setError('')
    const nextPassword = password

    // Phase 1: Update password via /functions/v1/admin-users (does NOT consume Turnstile token).
    try {
      await completePasswordChange(nextPassword)
    } catch (err) {
      setError(explain(err))
      // Preserve an unused, still-valid token so the user can retry immediately;
      // only reset Turnstile if the token expired or failed while Phase 1 was in flight.
      if (captchaRequired && !captchaTokenRef.current) {
        setTurnstileReset((n) => n + 1)
      }
      setBusy(false)
      return
    }

    // Phase 2: Password is updated on the server. Read the LIVE token ref (never a stale
    // pre-await closure) so a token that expired during Phase 1 is never sent to GoTrue.
    const liveToken = captchaRequired ? captchaTokenRef.current : null
    // Single-use token is now handed off for consumption; clear from memory immediately.
    captchaTokenRef.current = null
    setCaptchaToken(null)
    setPassword('')
    setConfirm('')
    try {
      await onCompleted(nextPassword, liveToken)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="welcome">
      <div className="card login password-gate">
        <div className="gate-head">
          <KeyRound aria-hidden="true" />
          <h1>{UI_LABELS.passwordChangeHeading}</h1>
        </div>
        <p>
          {displayName ? `Welcome, ${displayName}. ` : ''}
          {UI_LABELS.passwordChangePrompt}
        </p>
        <form onSubmit={submit}>
          <label>
            New password
            <input
              type="password"
              autoComplete="new-password"
              required
              disabled={busy}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <small className="field-hint">
            Use at least 6 characters (up to 72 UTF-8 bytes; non-ASCII characters count as more than
            1 byte).
          </small>
          {strengthError && <p role="alert">{strengthError}</p>}
          <label>
            Confirm new password
            <input
              type="password"
              autoComplete="new-password"
              required
              disabled={busy}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </label>
          {mismatch && <p role="alert">Passwords do not match.</p>}
          {turnstileSiteKey && (
            <TurnstileWidget
              siteKey={turnstileSiteKey}
              action="password_change_reauth"
              online={online}
              disabled={busy}
              resetNonce={turnstileReset}
              onTokenChange={handleTokenChange}
            />
          )}
          {error && <p role="alert">{error}</p>}
          {!online && <p role="alert">Offline. Reconnect to set your password.</p>}
          <div className="gate-actions">
            <button type="button" disabled={busy} onClick={onSignOut}>
              Sign out
            </button>
            <button className="primary" disabled={busy || !online || invalid}>
              {busy ? 'Updating…' : 'Set new password'}
            </button>
          </div>
        </form>
      </div>
    </main>
  )
}
