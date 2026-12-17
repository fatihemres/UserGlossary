import { useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { User } from '@supabase/supabase-js'
import { BookOpenText, ArrowRight, LogOut } from 'lucide-react'
import { client } from './api'
import { Workspace } from './Workspace'
import './style.css'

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
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const listener = client?.auth.onAuthStateChange((_, session) => setUser(session?.user ?? null))
    return () => listener?.data.subscription.unsubscribe()
  }, [])
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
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
    setUser(null)
    setBusy(true)
    try {
      const { error } = await client!.auth.signOut({ scope: 'local' })
      if (error) window.location.reload()
    } catch {
      window.location.reload()
    } finally {
      setBusy(false)
    }
  }
  if (!user)
    return (
      <main className="welcome">
        <div className="card login">
          <Brand />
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
              <button className="primary" disabled={busy}>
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
            <span className="avatar">{user.email?.[0].toUpperCase()}</span>
            <span>{user.email}</span>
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
createRoot(document.getElementById('root')!).render(<App />)
