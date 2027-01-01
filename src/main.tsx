import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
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
import {
  advanceAuthSessionEpoch,
  client,
  completePasswordChange,
  explain,
  getAuthSessionEpoch,
  isStaleSessionError,
  me,
  type AuthSessionBinding,
} from './api'
import { UI_LABELS } from './domain/labels'
import type { MemberProfile } from './domain/model'
import { isAdmin, ROLE_LABELS } from './domain/permissions'
import { isAdminRoute, navigateTo, parseRoute, ROUTE_HASH, type AppRoute } from './domain/routes'
import { APP_VERSION, APP_VERSION_LABEL } from './domain/version'
import { PasswordChangeGate } from './PasswordChangeGate'
import { DialogSuspended } from './Editor'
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

const ADMIN_REVALIDATION_BACKOFF_MS = [2000, 5000, 15000] as const
const ADMIN_FOCUS_RETRY_COOLDOWN_MS = 1000
type AdminRevalidationState = 'idle' | 'pending' | 'failed'
type AdminRevalidationTrigger = 'event' | 'manual' | 'online' | 'focus' | 'timer'

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<MemberProfile | null>(null)
  const [profileLoading, setProfileLoading] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [adminRevalidation, setAdminRevalidation] = useState<AdminRevalidationState>('idle')
  const [adminRevalidationError, setAdminRevalidationError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [route, setRoute] = useState<AppRoute>(() =>
    parseRoute(window.location.hash, window.location.pathname),
  )
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const currentUserId = user?.id ?? null
  const activeSession = useMemo<AuthSessionBinding | null>(
    () => (currentUserId ? { epoch: sessionEpoch, userId: currentUserId } : null),
    [currentUserId, sessionEpoch],
  )
  const activeUserIdRef = useRef<string | null>(null)
  const profileReqRef = useRef(0)
  const adminRevalidationRef = useRef<AdminRevalidationState>('idle')
  const adminRevalidationInFlightRef = useRef(false)
  const adminRevalidationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const adminRevalidationAttemptsRef = useRef(0)
  const lastAdminFocusRetryRef = useRef(0)
  const signingOut = useRef(false)
  const manualLoginEmailRef = useRef<string | null>(null)
  const rotatingSession = useRef(false)
  const rotatingSessionEpochRef = useRef<number | null>(null)
  const activeReauthsRef = useRef(new Set<{ userId: string; aborted: boolean }>())
  const abortedReauthTokensRef = useRef(new Set<string>())
  const accessDeniedDuringRotation = useRef(false)
  const skipProfileLoadUser = useRef<User | null>(null)
  const lastLoadedToken = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)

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

  const clearAdminRevalidationTimer = useCallback(() => {
    if (adminRevalidationTimerRef.current !== null) {
      clearTimeout(adminRevalidationTimerRef.current)
      adminRevalidationTimerRef.current = null
    }
  }, [])

  const clearAdminRevalidation = useCallback(() => {
    clearAdminRevalidationTimer()
    adminRevalidationInFlightRef.current = false
    adminRevalidationAttemptsRef.current = 0
    lastAdminFocusRetryRef.current = 0
    adminRevalidationRef.current = 'idle'
    setAdminRevalidation('idle')
    setAdminRevalidationError('')
  }, [clearAdminRevalidationTimer])

  const logout = useCallback(async () => {
    const nextEpoch = advanceAuthSessionEpoch(null)
    setSessionEpoch(nextEpoch)
    profileReqRef.current += 1
    activeUserIdRef.current = null
    clearAdminRevalidation()
    rotatingSession.current = false
    rotatingSessionEpochRef.current = null
    for (const r of activeReauthsRef.current) r.aborted = true
    skipProfileLoadUser.current = null
    lastLoadedToken.current = null
    if (signingOut.current) return
    signingOut.current = true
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
  }, [clearAdminRevalidation])

  const signOutManually = useCallback(() => {
    setError('')
    setNotice('')
    void logout()
  }, [logout])

  const scheduleAdminRevalidationRef = useRef<((trigger: AdminRevalidationTrigger) => void) | null>(
    null,
  )

  const loadProfile = useCallback(
    async (silent = false, forAdminRevalidation = false) => {
      if (!navigator.onLine) {
        if (forAdminRevalidation) {
          clearAdminRevalidationTimer()
          adminRevalidationInFlightRef.current = false
          adminRevalidationRef.current = 'failed'
          setAdminRevalidation('failed')
          setAdminRevalidationError('Offline. Reconnect to verify administrator access.')
        }
        return
      }
      const expectedEpoch = getAuthSessionEpoch()
      const expectedUserId = activeUserIdRef.current
      if (!expectedUserId || signingOut.current) return
      const binding: AuthSessionBinding = { epoch: expectedEpoch, userId: expectedUserId }
      const reqId = ++profileReqRef.current
      const trackRevalidation = forAdminRevalidation || adminRevalidationRef.current !== 'idle'
      if (trackRevalidation) {
        clearAdminRevalidationTimer()
        adminRevalidationInFlightRef.current = true
        adminRevalidationRef.current = 'pending'
        setAdminRevalidation('pending')
        setAdminRevalidationError('')
      }
      if (!silent) {
        setProfileLoading(true)
        setProfileError('')
      }
      try {
        const next = await me(binding)
        if (
          expectedEpoch !== getAuthSessionEpoch() ||
          reqId !== profileReqRef.current ||
          activeUserIdRef.current !== expectedUserId ||
          signingOut.current ||
          next.userId !== expectedUserId
        ) {
          return
        }
        setProfile((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
        setProfileError('')
        if (trackRevalidation || adminRevalidationRef.current !== 'idle') {
          clearAdminRevalidation()
        }
      } catch (err) {
        if (
          isStaleSessionError(err) ||
          expectedEpoch !== getAuthSessionEpoch() ||
          reqId !== profileReqRef.current ||
          activeUserIdRef.current !== expectedUserId ||
          signingOut.current
        ) {
          return
        }
        if (trackRevalidation) {
          adminRevalidationInFlightRef.current = false
          adminRevalidationRef.current = 'failed'
          setAdminRevalidation('failed')
          setAdminRevalidationError(explain(err))
          if (
            navigator.onLine &&
            adminRevalidationAttemptsRef.current < ADMIN_REVALIDATION_BACKOFF_MS.length
          ) {
            const delayMs = ADMIN_REVALIDATION_BACKOFF_MS[adminRevalidationAttemptsRef.current]
            adminRevalidationAttemptsRef.current += 1
            clearAdminRevalidationTimer()
            adminRevalidationTimerRef.current = setTimeout(() => {
              adminRevalidationTimerRef.current = null
              if (
                expectedEpoch !== getAuthSessionEpoch() ||
                activeUserIdRef.current !== expectedUserId ||
                signingOut.current ||
                rotatingSession.current
              ) {
                return
              }
              scheduleAdminRevalidationRef.current?.('timer')
            }, delayMs)
          }
        }
        if (!silent) setProfileError(explain(err))
      } finally {
        if (
          expectedEpoch === getAuthSessionEpoch() &&
          reqId === profileReqRef.current &&
          activeUserIdRef.current === expectedUserId
        ) {
          if (trackRevalidation) adminRevalidationInFlightRef.current = false
          setProfileLoading(false)
        }
      }
    },
    [clearAdminRevalidation, clearAdminRevalidationTimer],
  )

  const triggerAdminRevalidation = useCallback(
    (trigger: AdminRevalidationTrigger) => {
      if (!activeUserIdRef.current || signingOut.current || rotatingSession.current) return
      if (trigger === 'focus') {
        if (adminRevalidationRef.current !== 'failed' || adminRevalidationInFlightRef.current) return
        const now = Date.now()
        if (now - lastAdminFocusRetryRef.current < ADMIN_FOCUS_RETRY_COOLDOWN_MS) return
        lastAdminFocusRetryRef.current = now
      } else if (trigger === 'online') {
        if (adminRevalidationRef.current !== 'failed' || adminRevalidationInFlightRef.current) return
        adminRevalidationAttemptsRef.current = 0
      } else if (trigger === 'timer') {
        if (adminRevalidationRef.current !== 'failed' || adminRevalidationInFlightRef.current) return
      } else if (trigger === 'manual') {
        if (adminRevalidationInFlightRef.current) return
        adminRevalidationAttemptsRef.current = 0
      } else {
        // Fresh 'profile-refresh' event after an admin-permission 403 starts a bounded cycle.
        adminRevalidationAttemptsRef.current = 0
      }
      void loadProfile(true, true)
    },
    [loadProfile],
  )
  scheduleAdminRevalidationRef.current = triggerAdminRevalidation

  const refreshProfile = useCallback(() => {
    void loadProfile(true)
  }, [loadProfile])

  const handlePasswordChangeSubmit = useCallback(
    async (newPassword: string) => {
      const expectedUserId = user?.id ?? null
      const email = user?.email?.trim() ?? ''
      const startEpoch = getAuthSessionEpoch()
      if (!expectedUserId || activeUserIdRef.current !== expectedUserId || signingOut.current) {
        return
      }
      const binding: AuthSessionBinding = { epoch: startEpoch, userId: expectedUserId }
      const isSuperseded = () =>
        getAuthSessionEpoch() !== startEpoch ||
        activeUserIdRef.current !== expectedUserId ||
        signingOut.current

      const cleanupExactReauthToken = async (reauthAccessToken?: string) => {
        if (!reauthAccessToken) return
        try {
          const { data: cur } = await client!.auth.getSession()
          // Never touch or terminate any newer session (only clear our exact aborted token).
          if (
            cur.session?.access_token === reauthAccessToken &&
            cur.session?.user?.id === expectedUserId &&
            activeUserIdRef.current !== expectedUserId
          ) {
            await client!.auth.signOut({ scope: 'local' }).catch(() => {})
          }
        } catch {
          // Ignore cleanup errors on an already-cleared local session.
        }
      }

      const fallbackToManualSignIn = async () => {
        // Password was updated on the server, but automatic sign-in could not complete.
        // Clear local session state and ask the user to sign in fresh with their new password.
        if (isSuperseded()) return
        await client!.auth.signOut({ scope: 'local' }).catch(() => {})
        if (isSuperseded()) return
        const nextEpoch = advanceAuthSessionEpoch(null)
        setSessionEpoch(nextEpoch)
        profileReqRef.current += 1
        activeUserIdRef.current = null
        clearAdminRevalidation()
        lastLoadedToken.current = null
        skipProfileLoadUser.current = null
        setUser(null)
        setProfile(null)
        setProfileLoading(false)
        setProfileError('')
        setError('')
        setNotice('Password updated. Sign in with your new password.')
      }

      // Update the password on the server first. If the user explicitly signs out while
      // this request is in flight, abandon the flow so sign-out can never be reversed.
      try {
        await completePasswordChange(newPassword, binding)
      } catch (err) {
        if (isSuperseded() || isStaleSessionError(err)) return
        throw err
      }
      if (isSuperseded()) return

      rotatingSession.current = true
      rotatingSessionEpochRef.current = startEpoch
      accessDeniedDuringRotation.current = false
      let reauthAccessToken: string | undefined
      try {
        // GoTrue invalidates existing sessions when a password changes. Discard the
        // pre-change JWT locally before re-authenticating so no RPC reuses a dead session.
        if (isSuperseded()) return
        await client!.auth.signOut({ scope: 'local' }).catch(() => {})
        if (isSuperseded()) return
        lastLoadedToken.current = null
        skipProfileLoadUser.current = null
        if (email && navigator.onLine) {
          const reauthToken = { userId: expectedUserId, aborted: false }
          activeReauthsRef.current.add(reauthToken)
          try {
            const { data, error: signInError } = await client!.auth.signInWithPassword({
              email,
              password: newPassword,
            })
            reauthAccessToken = data.session?.access_token
            if (isSuperseded()) {
              if (reauthAccessToken) abortedReauthTokensRef.current.add(reauthAccessToken)
              await cleanupExactReauthToken(reauthAccessToken)
              return
            }
            if (!signInError && data.session && data.user) {
              if (data.user.id !== expectedUserId) {
                if (reauthAccessToken) abortedReauthTokensRef.current.add(reauthAccessToken)
                await cleanupExactReauthToken(reauthAccessToken)
              } else {
                const next = await me(binding)
                if (isSuperseded()) {
                  if (reauthAccessToken) abortedReauthTokensRef.current.add(reauthAccessToken)
                  await cleanupExactReauthToken(reauthAccessToken)
                  return
                }
                if (next.userId === expectedUserId) {
                  profileReqRef.current += 1
                  lastLoadedToken.current = data.session.access_token
                  skipProfileLoadUser.current = data.user
                  activeUserIdRef.current = data.user.id
                  setError('')
                  setNotice('')
                  setProfile(next)
                  setProfileError('')
                  setProfileLoading(false)
                  setUser(data.user)
                  return
                }
              }
            }
          } finally {
            activeReauthsRef.current.delete(reauthToken)
          }
        }
        if (isSuperseded()) {
          await cleanupExactReauthToken(reauthAccessToken)
          return
        }
        await fallbackToManualSignIn()
        return
      } catch (err) {
        if (isSuperseded()) {
          await cleanupExactReauthToken(reauthAccessToken)
          return
        }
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
        await fallbackToManualSignIn()
      } finally {
        if (rotatingSessionEpochRef.current === startEpoch) {
          rotatingSession.current = false
          rotatingSessionEpochRef.current = null
        }
      }
    },
    [user, clearAdminRevalidation],
  )

  useEffect(() => {
    const onOnline = () => {
      setOnline(true)
      triggerAdminRevalidation('online')
    }
    const onOffline = () => {
      setOnline(false)
      clearAdminRevalidationTimer()
    }
    const onFocusOrVisible = () => {
      if (document.hidden) return
      triggerAdminRevalidation('focus')
    }
    const denied = () => {
      if (!activeUserIdRef.current && !rotatingSession.current) return
      if (rotatingSession.current) accessDeniedDuringRotation.current = true
      setNotice('')
      setError('Access denied. Ask your administrator to check membership, then sign in again.')
      void logout()
    }
    const refreshOnRoleChange = () => {
      triggerAdminRevalidation('event')
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('focus', onFocusOrVisible)
    document.addEventListener('visibilitychange', onFocusOrVisible)
    window.addEventListener('access-denied', denied)
    window.addEventListener('profile-refresh', refreshOnRoleChange)
    const listener = client?.auth.onAuthStateChange((_, session) => {
      if (!signingOut.current && !rotatingSession.current) {
        if (session?.access_token && abortedReauthTokensRef.current.has(session.access_token)) {
          return
        }
        if (session?.access_token && session.access_token === lastLoadedToken.current) return
        const nextUser = session?.user ?? null
        const nextEmail = nextUser?.email?.trim().toLowerCase() ?? null
        if (
          nextUser &&
          manualLoginEmailRef.current !== nextEmail &&
          Array.from(activeReauthsRef.current).some(
            (r) => r.aborted && r.userId === nextUser.id,
          )
        ) {
          // Ignore late SIGNED_IN emitted by an in-flight password-change re-auth
          // that was already superseded by an explicit sign-out.
          return
        }
        const prevUserId = activeUserIdRef.current
        const nextUserId = nextUser?.id ?? null
        if (nextUserId !== prevUserId) {
          const nextEpoch = advanceAuthSessionEpoch(nextUserId)
          setSessionEpoch(nextEpoch)
          profileReqRef.current += 1
          activeUserIdRef.current = nextUserId
          clearAdminRevalidation()
          lastLoadedToken.current = null
          skipProfileLoadUser.current = null
          setProfile(null)
          setProfileError('')
          setProfileLoading(Boolean(nextUser))
          setUser(nextUser)
        } else {
          // Legitimate token rotation for the active user preserves the existing
          // session epoch and mounted workspace without treating it as a new login.
          setUser((prev) =>
            prev?.id === nextUser?.id && prev?.email === nextUser?.email ? prev : nextUser,
          )
        }
      }
    })
    return () => {
      clearAdminRevalidationTimer()
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('focus', onFocusOrVisible)
      document.removeEventListener('visibilitychange', onFocusOrVisible)
      window.removeEventListener('access-denied', denied)
      window.removeEventListener('profile-refresh', refreshOnRoleChange)
      listener?.data.subscription.unsubscribe()
    }
  }, [logout, triggerAdminRevalidation, clearAdminRevalidation, clearAdminRevalidationTimer])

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
    if (!navigator.onLine) return
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email')).trim()
    const loginEpoch = advanceAuthSessionEpoch(null)
    manualLoginEmailRef.current = email.toLowerCase()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { error } = await client!.auth.signInWithPassword({
        email,
        password: String(form.get('password')),
      })
      if (getAuthSessionEpoch() !== loginEpoch) return
      if (error) setError('Sign-in failed. Check your credentials and connection.')
    } catch {
      if (getAuthSessionEpoch() !== loginEpoch) return
      setError('Unable to connect. Try again.')
    } finally {
      manualLoginEmailRef.current = null
      if (!signingOut.current) setBusy(false)
    }
  }

  if (!user)
    return (
      <main className="welcome">
        <div className="login-stack">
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
                  <input name="email" autoComplete="email" type="email" required />
                </label>
                <label>
                  Password
                  <input name="password" type="password" autoComplete="current-password" required />
                </label>
                {notice && (
                  <p role="status" className="login-notice">
                    {notice}
                  </p>
                )}
                {error && <p role="alert">{error}</p>}
                {!online && <p role="alert">Offline. Reconnect to sign in.</p>}
                <button className="primary" disabled={busy || !online}>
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
          <p
            className="app-version app-version-login"
            aria-label={`Application version ${APP_VERSION_LABEL}`}
            data-app-version={APP_VERSION}
          >
            {APP_VERSION_LABEL}
          </p>
        </div>
      </main>
    )

  const headerName = profile?.displayName?.trim() || user.email || 'Member'
  const headerInitial = headerName[0]?.toUpperCase() ?? 'U'
  const adminAccessUnconfirmed = Boolean(
    profile && !profile.mustChangePassword && isAdmin(profile) && adminRevalidation !== 'idle',
  )
  const showAdminNav = Boolean(
    profile && !profile.mustChangePassword && isAdmin(profile) && !adminAccessUnconfirmed,
  )
  const unauthorizedAdminRoute = Boolean(
    profile && !profile.mustChangePassword && isAdminRoute(route) && !isAdmin(profile),
  )
  const suspendAdminRoute = Boolean(adminAccessUnconfirmed && isAdminRoute(route))

  return (
    <div className="app-shell">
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
      <div className="app-content">
        {profile?.mustChangePassword ? (
        <PasswordChangeGate
          displayName={profile.displayName}
          online={online}
          onSubmitPasswordChange={handlePasswordChangeSubmit}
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
      ) : profile && activeSession ? (
        isAdminRoute(route) ? (
          <>
            {suspendAdminRoute && (
              <main className="wrap">
                <section
                  className="empty card access-denied"
                  role={adminRevalidation === 'failed' ? 'alert' : 'status'}
                >
                  <ShieldAlert aria-hidden="true" />
                  <h1>
                    {adminRevalidation === 'pending'
                      ? 'Verifying administrator access'
                      : 'Administrator access verification paused'}
                  </h1>
                  <p>
                    {adminRevalidation === 'pending'
                      ? 'Confirming your administrator permissions before displaying administrative data…'
                      : adminRevalidationError ||
                        'Could not verify administrator permissions right now. Previously loaded administrative data is hidden while your session stays signed in.'}
                  </p>
                  <div className="actions">
                    {adminRevalidation === 'failed' && (
                      <button
                        type="button"
                        className="primary"
                        disabled={!online}
                        onClick={() => triggerAdminRevalidation('manual')}
                      >
                        Retry verification
                      </button>
                    )}
                    <button
                      type="button"
                      className={adminRevalidation === 'failed' ? undefined : 'primary'}
                      onClick={() => navigateTo('glossary')}
                    >
                      {UI_LABELS.returnToGlossary}
                    </button>
                  </div>
                </section>
              </main>
            )}
            <DialogSuspended.Provider value={suspendAdminRoute}>
              <div hidden={suspendAdminRoute} inert={suspendAdminRoute || undefined}>
                {route === 'admin-users' ? (
                  <UsersPage
                    key={`${user.id}:${sessionEpoch}`}
                    currentUserId={user.id}
                    session={activeSession}
                    online={online && !suspendAdminRoute}
                  />
                ) : route === 'admin-terminology-audit' ? (
                  <TerminologyAuditPage
                    key={`${user.id}:${sessionEpoch}`}
                    session={activeSession}
                    online={online && !suspendAdminRoute}
                  />
                ) : (
                  <AuditHistoryPage
                    key={`${user.id}:${sessionEpoch}`}
                    session={activeSession}
                    online={online && !suspendAdminRoute}
                  />
                )}
              </div>
            </DialogSuspended.Provider>
          </>
        ) : (
          <Workspace
            key={`${user.id}:${sessionEpoch}`}
            userId={user.id}
            session={activeSession}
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
      </div>
      <footer className="app-footer" aria-label="Application version">
        <div className="wrap app-footer-bar">
          <span className="app-version" data-app-version={APP_VERSION}>
            {APP_VERSION_LABEL}
          </span>
        </div>
      </footer>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(
  <>
    <Updates />
    <App />
  </>,
)
