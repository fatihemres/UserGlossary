import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { User } from '@supabase/supabase-js'
import { BookOpenText, ArrowRight, LogOut } from 'lucide-react'
import { client } from './api'
import { Workspace } from './Workspace'
import './style.css'
import { Updates } from './Updates'

type Theme = 'system' | 'dark' | 'light'
function ThemePicker() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const value = localStorage.getItem('ug-theme')
      if (value === 'light' || value === 'dark') return value
    } catch {
      /* Optional preference. */
    }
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
        try {
          localStorage.setItem('ug-theme', choice)
        } catch {
          /* Session only. */
        }
      }}
    >
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  )
}

function Brand() {
  return (
    <div className="brand">
      <span>
        <BookOpenText size={22} />
      </span>
      User Glossary
    </div>
  )
}

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [error, setError] = useState('')
  const signingOut = useRef(false)
  const [busy, setBusy] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const connection = () => setOnline(navigator.onLine)
    const denied = () => {
      setError('Access denied. Ask your administrator to check membership, then sign in again.')
      void logout()
    }
    window.addEventListener('online', connection)
    window.addEventListener('offline', connection)
    window.addEventListener('access-denied', denied)
    const listener = client?.auth.onAuthStateChange((_, session) => {
      if (!signingOut.current) setUser(session?.user ?? null)
    })
    return () => {
      window.removeEventListener('online', connection)
      window.removeEventListener('offline', connection)
      window.removeEventListener('access-denied', denied)
      listener?.data.subscription.unsubscribe()
    }
  }, [])
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!navigator.onLine) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const { error } = await client!.auth.signInWithPassword({
        email: String(form.get('email')).trim(),
        password: String(form.get('password')),
      })
      if (error) setError('Sign-in failed. Check your credentials and connection.')
    } catch {
      setError('Unable to connect. Try again.')
    } finally {
      setBusy(false)
    }
  }
  async function logout() {
    if (signingOut.current) return
    signingOut.current = true
    setUser(null)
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
                <input name="email" autoComplete="email" type="email" required />
              </label>
              <label>
                Password
                <input name="password" type="password" autoComplete="current-password" required />
              </label>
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
                Set the Supabase URL and publishable key in <code>.env.local</code>, then restart Vite.
                Follow the database and membership steps in README.md.
              </p>
            </>
          )}
        </div>
      </main>
    )
  return (
    <>
      <header>
        <div className="wrap bar">
          <Brand />
          <div className="profile">
            <span className="avatar">{user.email?.[0]?.toUpperCase()}</span>
            <span>{user.email}</span>
            <ThemePicker />
            <button className="icon" title="Sign out" onClick={logout}>
              <LogOut />
            </button>
          </div>
        </div>
      </header>
      <Workspace key={user.id} userId={user.id} />
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <>
    <Updates />
    <App />
  </>,
)
