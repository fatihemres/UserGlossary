import { useEffect, useRef, useState, type FormEvent } from 'react'
import { KeyRound } from 'lucide-react'
import { explain } from './api'
import { UI_LABELS } from './domain/labels'
import { validatePasswordStrength } from './domain/permissions'

type Props = {
  displayName: string
  online: boolean
  onSubmitPasswordChange: (newPassword: string) => Promise<void>
  onSignOut: () => void
}

export function PasswordChangeGate({
  displayName,
  online,
  onSubmitPasswordChange,
  onSignOut,
}: Props) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const strengthError = password ? validatePasswordStrength(password) : null
  const mismatch = confirm.length > 0 && password !== confirm
  const invalid = !password || !confirm || Boolean(strengthError) || password !== confirm

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !online || !navigator.onLine || invalid) return
    setBusy(true)
    setError('')
    const nextPassword = password
    try {
      await onSubmitPasswordChange(nextPassword)
      if (!mountedRef.current) return
      setPassword('')
      setConfirm('')
    } catch (err) {
      if (!mountedRef.current) return
      setError(explain(err))
    } finally {
      if (mountedRef.current) setBusy(false)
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
