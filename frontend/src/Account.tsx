import { useEffect, useState, type ReactNode, type FormEvent } from 'react'
import { api, ApiError, SESSION_EXPIRED } from './api'
import { supabase } from './auth'
import { PrivacyPolicy } from './PrivacyPolicy'
import { PolicyConsent, acceptCurrentPolicy } from './PolicyConsent'
import './Account.css'

type User = { id: string; email: string }

// What the signed-in shell needs to show the account and sign out (at the bottom of the sidebar).
export type AccountInfo = { email: string; busy: boolean; signOut: () => void }

const RETURNING_KEY = 'adaptai-returning'

export function Account({ children, dark, onToggleTheme }: { children: (account: AccountInfo) => ReactNode; dark: boolean; onToggleTheme: () => void }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [register, setRegister] = useState(false)
  // C05: someone who never signed in on this browser gets a sentence on what AdaptAI is,
  // not "Welcome back".
  const [returning, setReturning] = useState(() => { try { return window.localStorage.getItem(RETURNING_KEY) === '1' } catch { return false } })
  // C52: when the server says the session ended, go back to sign-in at once (the chat keeps
  // the unsent message) instead of staying in an app that can no longer load anything.
  useEffect(() => {
    const expired = () => setUser(current => {
      // Round 3 (P11): mention the kept message only when there is one. The chat saves it on
      // the same event, so look once that listener has run.
      if (current) window.setTimeout(() => {
        let kept = false
        try { kept = Boolean(window.sessionStorage.getItem('adaptai-unsent-draft')) } catch { /* Storage may be disabled. */ }
        setNotice(kept ? 'Your session expired. Sign in again; your unsent message is kept.' : 'Your session expired. Sign in again.')
      }, 0)
      return null
    })
    window.addEventListener(SESSION_EXPIRED, expired)
    return () => window.removeEventListener(SESSION_EXPIRED, expired)
  }, [])
  useEffect(() => {
    if (!user) return
    setReturning(true)
    try { window.localStorage.setItem(RETURNING_KEY, '1') } catch { /* Storage may be disabled. */ }
  }, [user])
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [notice, setNotice] = useState(() => {
    // C22: after an account deletion the page reloads; say what happened once.
    try {
      if (window.sessionStorage.getItem('adaptai-account-deleted') !== '1') return ''
      window.sessionStorage.removeItem('adaptai-account-deleted')
      return 'Your account and its data were deleted.'
    } catch { return '' }
  })
  const [needsLink, setNeedsLink] = useState(false)
  // C51: a server failure while loading the account is not a sign-out.
  const [unreachable, setUnreachable] = useState(false)
  const [recovery, setRecovery] = useState(false)
  const [showPolicy, setShowPolicy] = useState(false)
  const [accepted, setAccepted] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let generation = 0
    const syncUser = async () => {
      const current = ++generation
      try {
        const account = await api<User>('auth/me', undefined, controller.signal)
        if (!controller.signal.aborted && current === generation) { setUser(account); setNeedsLink(false) }
      } catch (failure) {
        if (!controller.signal.aborted && current === generation) {
          setUser(null)
          const serverDown = !(failure instanceof ApiError) || failure.status === 0 || failure.status >= 500
          if (serverDown) setUnreachable(true)
          else if (failure instanceof ApiError && failure.detail === 'account_link_required') {
            setNeedsLink(true); setError(failure.message)
          } else if (!(failure instanceof ApiError && failure.status === 401)) {
            setError(failure instanceof Error ? failure.message : 'Could not load your account.')
          }
        }
      } finally { if (!controller.signal.aborted && current === generation) setLoading(false) }
    }
    if (!supabase) { void syncUser(); return () => controller.abort() }
    // Avoid calling Supabase methods inside its auth callback (the SDK holds a lock).
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (controller.signal.aborted) return
      if (event === 'PASSWORD_RECOVERY') { setRecovery(true); setUser(null); setLoading(false); return }
      if (!session) { ++generation; setUser(null); setNeedsLink(false); setLoading(false); return }
      setEmail(session.user.email ?? '')
      setTimeout(() => { if (!controller.signal.aborted) void syncUser() }, 0)
    })
    return () => { controller.abort(); subscription.unsubscribe() }
  }, [])
  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true); setError('')
    try {
      if (supabase) {
        if (needsLink) {
          setUser(await api<User>('auth/link-legacy', { email, password })); setNeedsLink(false)
        } else if (recovery) {
          const { error } = await supabase.auth.updateUser({ password })
          if (error) throw error
          setRecovery(false); setUser(await api<User>('auth/me'))
        } else if (register) {
          const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin } })
          if (error) throw error
          if (data.session) { const account = await api<User>('auth/me'); if (accepted) await acceptCurrentPolicy().catch(() => undefined); setUser(account) }
          else { setNotice('Check your email to confirm your account, then sign in.'); setRegister(false) }
        } else {
          const { error } = await supabase.auth.signInWithPassword({ email, password })
          if (error) throw error
          setUser(await api<User>('auth/me'))
        }
        setPassword(''); return
      }
      const account = await api<User>(register ? 'auth/register' : 'auth/login', { email, password })
      if (register && accepted) await acceptCurrentPolicy().catch(() => undefined) // the acceptance screen asks again if this fails
      setUser(account)
      setPassword('')
    } catch (failure) {
      if (failure instanceof ApiError && failure.detail === 'account_link_required') { setNeedsLink(true); setPassword('') }
      setError(failure instanceof Error ? failure.message : 'Sign in failed')
    }
    finally { setBusy(false) }
  }
  async function logout() {
    setBusy(true); setError('')
    try {
      if (supabase) { const { error } = await supabase.auth.signOut(); if (error) throw error }
      else await api('auth/logout', {})
      setUser(null); setNeedsLink(false); setRecovery(false)
    }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Sign out failed') }
    finally { setBusy(false) }
  }
  async function resetPassword() {
    if (!supabase) return
    if (!email) { setError('Enter your email address first.'); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin })
      if (error) throw error
      setNotice('If an account exists, a password reset link will be sent to your email.')
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not send reset email.') }
    finally { setBusy(false) }
  }
  if (!user && showPolicy) return <div className="auth-shell">
    <header className="auth-header">
      <div className="auth-brand"><span className="brand-mark" aria-hidden="true">✦</span>AdaptAI</div>
      <button type="button" className="button button-secondary" onClick={onToggleTheme}>{dark ? 'Light mode' : 'Dark mode'}</button>
    </header>
    <PrivacyPolicy onBack={() => setShowPolicy(false)} backLabel="Back to sign in" />
  </div>
  if (loading || !user) return <div className="auth-shell">
    <header className="auth-header">
      <div className="auth-brand"><span className="brand-mark" aria-hidden="true">✦</span>AdaptAI</div>
      <button type="button" className="button button-secondary" onClick={onToggleTheme}>{dark ? 'Light mode' : 'Dark mode'}</button>
    </header>
    <main className="auth-main">
      {loading ? <p role="status">Loading your account…</p> : unreachable ? <section className="card auth-card" aria-labelledby="account-title" data-account-unreachable="">
        <div className="auth-symbol" aria-hidden="true">✦</div>
        <h1 id="account-title">AdaptAI is not responding right now.</h1>
        <p className="auth-description" role="alert">You have not been signed out. Try again in a moment; if it was asleep, the server can take up to a minute to start.</p>
        <button type="button" className="button button-primary auth-submit" onClick={() => window.location.reload()}>Try again</button>
        <button type="button" className="button button-ghost" onClick={() => { setUnreachable(false); void logout() }}>Sign out</button>
      </section> : <section className="card auth-card" aria-labelledby="account-title">
        <div className="auth-symbol" aria-hidden="true">✦</div>
        <p className="eyebrow">Your workspace for better AI choices</p>
        <h1 id="account-title">{needsLink ? 'Keep your existing history' : recovery ? 'Choose a new password' : register ? 'Create your account' : returning ? 'Welcome back.' : 'Pick the right AI model for each task.'}</h1>
        <p className="auth-description" data-auth-description="">{register ? 'Keep your sessions, context and model choices together in one place.' : returning ? 'Sign in to pick up where you left off.' : 'AdaptAI checks how complete your request is, recommends one of your models, explains why, and lets you send the task in its chat. New here? Create a free account below.'}</p>
        <form onSubmit={submit} className="account-form" aria-busy={busy}>
          <label htmlFor="account-email">Email address</label>
          <input id="account-email" type="email" required maxLength={254} autoComplete="username" placeholder="you@example.com" disabled={busy || needsLink || recovery} value={email} onChange={event => setEmail(event.target.value)} />
          <div className="password-label"><label htmlFor="account-password">Password</label><button type="button" aria-controls="account-password" aria-pressed={showPassword} disabled={busy} onClick={() => setShowPassword(!showPassword)}>{showPassword ? 'Hide' : 'Show'}</button></div>
          <input id="account-password" type={showPassword ? 'text' : 'password'} required minLength={12} maxLength={128} aria-describedby="password-hint" autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? 'Choose a password' : 'Enter your password'} disabled={busy} value={password} onChange={event => setPassword(event.target.value)} />
          <p id="password-hint" className="auth-hint">{needsLink ? 'Enter the password used in AdaptAI before the Supabase migration.' : 'Use 12–128 characters.'}</p>
          {register && !needsLink && !recovery && <label className="auth-consent"><input id="account-policy" type="checkbox" required checked={accepted} disabled={busy} onChange={event => setAccepted(event.target.checked)} /><span>I have read the <button type="button" className="auth-policy-link" onClick={() => setShowPolicy(true)}>Privacy Policy</button> and I am at least 16 years old.</span></label>}
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert" className="api-error">{error}</p>}
          <button className="button button-primary auth-submit" disabled={busy}>{busy ? 'Please wait…' : needsLink ? 'Link my history' : recovery ? 'Save password' : register ? 'Create account' : 'Sign in'}<span aria-hidden="true">→</span></button>
        </form>
        {supabase && !register && !needsLink && !recovery && <button type="button" className="button button-ghost" disabled={busy} onClick={resetPassword}>Forgot password?</button>}
        {needsLink || recovery ? <button type="button" className="button button-ghost" disabled={busy} onClick={logout}>Cancel and sign out</button> : <div className="auth-switch"><span>{register ? 'Already have an account?' : 'New to AdaptAI?'}</span><button type="button" className={register || returning ? undefined : 'button button-secondary'} disabled={busy} onClick={() => { setRegister(!register); setError(''); setNotice(''); setPassword(''); setShowPassword(false) }}>{register ? 'Sign in' : 'Create an account'}</button></div>}
        <p className="auth-storage-note">Your preferences and model choices are saved to your account. Read our <button type="button" className="auth-policy-link" onClick={() => setShowPolicy(true)}>Privacy Policy</button>.</p>
      </section>}
    </main>
    <p className="auth-footer">Clearer choices. Better AI judgement. · <button type="button" className="auth-policy-link" onClick={() => setShowPolicy(true)}>Privacy</button></p>
  </div>
  // Keyed by user, so nothing of one account's state survives into the next.
  return <div className="app-shell" key={user.id}>
    {error && <p role="alert" className="api-error account-error">{error}</p>}
    <PolicyConsent onSignOut={() => void logout()}>{children({ email: user.email, busy, signOut: () => void logout() })}</PolicyConsent>
  </div>
}
