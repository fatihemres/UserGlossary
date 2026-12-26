import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { User } from '@supabase/supabase-js'
import {
  ArrowRight,
  BookOpenText,
  ClipboardList,
  History,
  LogOut,
  ShieldAlert,
  Users,
} from 'lucide-react'
import { client, explain, me, turnstileSiteKey } from './api'
import { UI_LABELS } from './domain/labels'
import type { MemberProfile } from './domain/model'
import { isAdmin, ROLE_LABELS } from './domain/permissions'
import { isAdminRoute, navigateTo, parseRoute, ROUTE_HASH, type AppRoute } from './domain/routes'
import { classifySignInError } from './domain/security'
import { PasswordChangeGate } from './PasswordChangeGate'
import { TurnstileWidget } from './TurnstileWidget'
import { IconButton } from './Tooltip'
import { Workspace } from './Workspace'
import { UsersPage } from './UsersPage'
import { TerminologyAuditPage } from './TerminologyAuditPage'
import { AuditHistoryPage } from './AuditHistoryPage'
import './style.css'
import { readPreference, writePreference } from './platform/storage'
import { Updates } from './Updates'

type Theme = 'system' | 'dark' | 'light'
function ThemePicker() {
  const [theme, setTheme] = useState<Theme>(() => {
    const value = readPreference('ug-theme')
    if (value === 'light' || value === 'dark') return value
    return 'system'
  })
  useEffect(() => {
    const system = matchMedia('(prefers-color-scheme: dark)')
    function apply() {
      const dark = theme === 'dark' || (theme === 'system' && system.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      document
        .querySelector('meta[name=theme-color]')
        ?.setAttribute('content', dark ? '#101923' : '#086959')
    }
    apply()
    system.addEventListener('change', apply)
    return () => system.removeEventListener('change', apply)
  }, [theme])
  return (
    <select
      aria-label="Theme"
      title="Theme"
      value={theme}
      onChange={(event) => {
        const choice = event.target.value as Theme
        setTheme(choice)
        writePreference('ug-theme', choice)
      }}
    >
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  )
}

function Brand({ clickable = false }: { clickable?: boolean }) {
  const content = (
    <>
      <span>
        <BookOpenText size={22} />
      </span>
      User Glossary
    </>
  )
  return clickable ? (
    <a href={ROUTE_HASH.glossary} className="brand brand-link">
      {content}
    </a>
  ) : (
    <div className="brand">{content}</div>
  )
}

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<MemberProfile | null>(null)
  const [profileLoading, setProfileLoading] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [route, setRoute] = useState<AppRoute>(() =>
    parseRoute(window.location.hash, window.location.pathname),
  )
  const signingOut = useRef(false)
  const rotatingSession = useRef(false)
  const accessDeniedDuringRotation = useRef(false)
  const skipProfileLoadUser = useRef<User | null>(null)
  const lastLoadedToken = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const captchaTokenRef = useRef<string | null>(null)
  const [turnstileReset, setTurnstileReset] = useState(0)

  const handleLoginTokenChange = useCallback((token: string | null) => {
    captchaTokenRef.current = token
    setCaptchaToken(token)
  }, [])

  useEffect(() => {
    const syncRoute = () => {
      setRoute(parseRoute(window.location.hash, window.location.pathname))
    }
    window.addEventListener('hashchange', syncRoute)
    window.addEventListener('popstate', syncRoute)
    return () => {
      window.removeEventListener('hashchange', syncRoute)
      window.removeEventListener('popstate', syncRoute)
    }
  }, [])

  const logout = useCallback(async () => {
    if (signingOut.current) return
    signingOut.current = true
    skipProfileLoadUser.current = null
    lastLoadedToken.current = null
    setUser(null)
    setProfile(null)
    setProfileLoading(false)
    setProfileError('')
    setBusy(true)
    try {
      const { error } = await client!.auth.signOut({ scope: 'local' })
      if (error) window.location.reload()
    } catch {
      window.location.reload()
    } finally {
      signingOut.current = false
      setBusy(false)
    }
  }, [])

  const signOutManually = useCallback(() => {
    setError('')
    setNotice('')
    void logout()
  }, [logout])

  const loadProfile = useCallback(async (silent = false) => {
    if (!navigator.onLine) return
    if (!silent) {
      setProfileLoading(true)
      setProfileError('')
    }
    try {
      const next = await me()
      setProfile((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    } catch (err) {
      if (!silent) setProfileError(explain(err))
    } finally {
      if (!silent) setProfileLoading(false)
    }
  }, [])

  const refreshProfile = useCallback(() => {
    void loadProfile(true)
  }, [loadProfile])

  const handlePasswordChangeCompleted = useCallback(
    async (newPassword: string, reauthCaptchaToken?: string | null) => {
      const email = user?.email?.trim() ?? ''
      rotatingSession.current = true
      accessDeniedDuringRotation.current = false
      try {
        // GoTrue invalidates existing sessions when a password changes. Discard the
        // pre-change JWT locally before re-authenticating so no RPC reuses a dead session.
        await client!.auth.signOut({ scope: 'local' }).catch(() => {})
        lastLoadedToken.current = null
        skipProfileLoadUser.current = null
        const canReauthWithCaptcha = !turnstileSiteKey || Boolean(reauthCaptchaToken)
        if (email && navigator.onLine && canReauthWithCaptcha) {
          const { data, error: signInError } = await client!.auth.signInWithPassword({
            email,
            password: newPassword,
            ...(reauthCaptchaToken ? { options: { captchaToken: reauthCaptchaToken } } : {}),
          })
          if (!signInError && data.session && data.user) {
            const next = await me()
            lastLoadedToken.current = data.session.access_token
            skipProfileLoadUser.current = data.user
            setError('')
            setNotice('')
            setProfile(next)
            setProfileError('')
            setProfileLoading(false)
            setUser(data.user)
            return
          }
        }
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : ''
        if (
          accessDeniedDuringRotation.current ||
          code === '42501' ||
          ['PGRST301', 'PGRST302', 'PGRST303'].includes(code)
        ) {
          return
        }
      } finally {
        rotatingSession.current = false
      }
      // Password was updated on the server, but automatic sign-in could not complete.
      // Clear local session state and ask the user to sign in fresh with their new password.
      await client!.auth.signOut({ scope: 'local' }).catch(() => {})
      lastLoadedToken.current = null
      skipProfileLoadUser.current = null
      captchaTokenRef.current = null
      setCaptchaToken(null)
      setTurnstileReset((n) => n + 1)
      setUser(null)
      setProfile(null)
      setProfileLoading(false)
      setProfileError('')
      setError('')
      setNotice('Password updated. Sign in with your new password.')
    },
    [user],
  )

  useEffect(() => {
    const connection = () => setOnline(navigator.onLine)
    const denied = () => {
      if (rotatingSession.current) accessDeniedDuringRotation.current = true
      setNotice('')
      setError('Access denied. Ask your administrator to check membership, then sign in again.')
      void logout()
    }
    window.addEventListener('online', connection)
    window.addEventListener('offline', connection)
    window.addEventListener('access-denied', denied)
    const listener = client?.auth.onAuthStateChange((_, session) => {
      if (!signingOut.current && !rotatingSession.current) {
        if (session?.access_token && session.access_token === lastLoadedToken.current) return
        const nextUser = session?.user ?? null
        setUser(nextUser)
        if (!nextUser) {
          lastLoadedToken.current = null
          skipProfileLoadUser.current = null
          setProfile(null)
          setProfileError('')
          setProfileLoading(false)
        }
      }
    })
    return () => {
      window.removeEventListener('online', connection)
      window.removeEventListener('offline', connection)
      window.removeEventListener('access-denied', denied)
      listener?.data.subscription.unsubscribe()
    }
  }, [logout])

  useEffect(() => {
    if (!user) return
    if (skipProfileLoadUser.current === user) {
      skipProfileLoadUser.current = null
      return
    }
    void loadProfile()
  }, [user, loadProfile])

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!navigator.onLine || busy) return
    const tokenForSubmit = captchaTokenRef.current
    if (turnstileSiteKey && !tokenForSubmit) {
      setError('Complete the security verification before signing in.')
      return
    }
    const form = new FormData(event.currentTarget)
    // Turnstile tokens are single-use; clear from memory immediately on submission.
    captchaTokenRef.current = null
    setCaptchaToken(null)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { error } = await client!.auth.signInWithPassword({
        email: String(form.get('email')).trim(),
        password: String(form.get('password')),
        ...(tokenForSubmit ? { options: { captchaToken: tokenForSubmit } } : {}),
      })
      if (error) {
        setError(classifySignInError(error).message)
        if (turnstileSiteKey) setTurnstileReset((n) => n + 1)
      }
    } catch {
      setError('Unable to connect. Try again.')
      if (turnstileSiteKey) setTurnstileReset((n) => n + 1)
    } finally {
      setBusy(false)
    }
  }

  if (!user)
    return (
      <main className="welcome">
        <div className="card login">
          <div className="bar">
            <Brand />
            <ThemePicker />
          </div>
          {client ? (
            <form onSubmit={login}>
              <h1>Sign in</h1>
              <p>Use the account provided by your team.</p>
              <label>
                Email
                <input name="email" autoComplete="email" type="email" required disabled={busy} />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  disabled={busy}
                />
              </label>
              {turnstileSiteKey && (
                <TurnstileWidget
                  siteKey={turnstileSiteKey}
                  action="login"
                  online={online}
                  disabled={busy}
                  resetNonce={turnstileReset}
                  onTokenChange={handleLoginTokenChange}
                />
              )}
              {notice && (
                <p role="status" className="login-notice">
                  {notice}
                </p>
              )}
              {error && <p role="alert">{error}</p>}
              {!online && <p role="alert">Offline. Reconnect to sign in.</p>}
              <button
                className="primary"
                disabled={busy || !online || (Boolean(turnstileSiteKey) && !captchaToken)}
              >
                {busy ? 'Please wait…' : 'Sign in'}
                <ArrowRight />
              </button>
            </form>
          ) : (
            <>
              <h1>Connect your glossary</h1>
              <p>
                Set the Supabase URL and publishable key in <code>.env.local</code>, then restart
                Vite. Follow the database and membership steps in README.md.
              </p>
            </>
          )}
        </div>
      </main>
    )

  const headerName = profile?.displayName?.trim() || user.email || 'Member'
  const headerInitial = headerName[0]?.toUpperCase() ?? 'U'
  const showAdminNav = Boolean(profile && !profile.mustChangePassword && isAdmin(profile))
  const unauthorizedAdminRoute = Boolean(
    profile && !profile.mustChangePassword && isAdminRoute(route) && !isAdmin(profile),
  )

  return (
    <>
      <header>
        <div className="wrap bar header-bar">
          <div className="header-left">
            <Brand clickable />
            {showAdminNav && (
              <nav className="top-nav" aria-label="Primary navigation">
                <a
                  href={ROUTE_HASH.glossary}
                  className={route === 'glossary' ? 'nav-link active' : 'nav-link'}
                  aria-current={route === 'glossary' ? 'page' : undefined}
                >
                  <BookOpenText aria-hidden="true" />
                  {UI_LABELS.glossaryNav}
                </a>
                <a
                  href={ROUTE_HASH['admin-users']}
                  className={route === 'admin-users' ? 'nav-link active' : 'nav-link'}
                  aria-current={route === 'admin-users' ? 'page' : undefined}
                >
                  <Users aria-hidden="true" />
                  {UI_LABELS.usersAdmin}
                </a>
                <a
                  href={ROUTE_HASH['admin-terminology-audit']}
                  className={route === 'admin-terminology-audit' ? 'nav-link active' : 'nav-link'}
                  aria-current={route === 'admin-terminology-audit' ? 'page' : undefined}
                >
                  <History aria-hidden="true" />
                  {UI_LABELS.terminologyAuditTab}
                </a>
                <a
                  href={ROUTE_HASH['admin-audit-history']}
                  className={route === 'admin-audit-history' ? 'nav-link active' : 'nav-link'}
                  aria-current={route === 'admin-audit-history' ? 'page' : undefined}
                >
                  <ClipboardList aria-hidden="true" />
                  {UI_LABELS.accessAuditTab}
                </a>
              </nav>
            )}
          </div>
          <div className="profile">
            <span className="avatar">{headerInitial}</span>
            <span>{headerName}</span>
            {profile && (
              <span className={`chip role-${profile.role}`}>{ROLE_LABELS[profile.role]}</span>
            )}
            <ThemePicker />
            <IconButton tooltip="Sign out" align="end" onClick={signOutManually}>
              <LogOut aria-hidden="true" />
            </IconButton>
          </div>
        </div>
      </header>
      {profile?.mustChangePassword ? (
        <PasswordChangeGate
          displayName={profile.displayName}
          online={online}
          turnstileSiteKey={turnstileSiteKey}
          onCompleted={handlePasswordChangeCompleted}
          onSignOut={signOutManually}
        />
      ) : unauthorizedAdminRoute ? (
        <main className="wrap">
          <section className="empty card access-denied" role="alert">
            <ShieldAlert aria-hidden="true" />
            <h1>{UI_LABELS.accessDeniedHeading}</h1>
            <p>{UI_LABELS.accessDeniedBody}</p>
            <button
              type="button"
              className="primary"
              onClick={() => navigateTo('glossary')}
            >
              {UI_LABELS.returnToGlossary}
            </button>
          </section>
        </main>
      ) : profile ? (
        route === 'admin-users' ? (
          <UsersPage currentUserId={user.id} online={online} />
        ) : route === 'admin-terminology-audit' ? (
          <TerminologyAuditPage online={online} />
        ) : route === 'admin-audit-history' ? (
          <AuditHistoryPage online={online} />
        ) : (
          <Workspace
            key={user.id}
            userId={user.id}
            profile={profile}
            onRefreshProfile={refreshProfile}
          />
        )
      ) : profileLoading ? (
        <main className="wrap">
          <p role="status">Loading profile…</p>
        </main>
      ) : (
        <main className="wrap">
          {profileError && <p role="alert">{profileError}</p>}
          {!online && <p role="alert">Offline. Reconnect to load your workspace.</p>}
          <button disabled={!online} onClick={() => void loadProfile()}>
            Retry
          </button>
        </main>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <>
    <Updates />
    <App />
  </>,
)
