import { useState, type FormEvent } from 'react';
import { setSession } from '../../shared/services/api/session';
import { LesgoBrand } from '../../shared/layout/LesgoBrand';
import './LoginPage.css';

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/auth/login', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
      const data = await response.json();
      if (!response.ok) throw new Error(response.status === 401 ? 'Usuario o contraseña incorrectos.' : 'No se pudo iniciar sesión.');
      setSession(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo conectar con el servidor.');
    } finally { setBusy(false); }
  }
  return <main className="login-page">
    <form className="login-card" onSubmit={submit}>
      <div className="login-brand"><span className="brand"><LesgoBrand /></span></div>
      <h1>Iniciar sesión</h1>
      <p>Ingresa con tu cuenta del módulo.</p>
      <label htmlFor="username">Usuario o correo</label>
      <input id="username" autoComplete="username" required value={username} onChange={e => setUsername(e.target.value)} />
      <label htmlFor="password">Contraseña</label>
      <input id="password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
      {error && <p className="login-error" role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? 'Ingresando…' : 'Ingresar'}</button>
    </form>
  </main>;
}
