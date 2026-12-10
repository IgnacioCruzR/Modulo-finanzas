const sessionKey = 'lesgo-finanzas-token';
const listeners = new Set<() => void>();

export function receiveFinanceToken() {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  if (!hash.has('token')) return;

  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  const token = hash.get('token');
  if (token) sessionStorage.setItem(sessionKey, token);
  else clearFinanceToken();
}

export function financeToken() {
  return typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(sessionKey);
}

export function clearFinanceToken() {
  sessionStorage.removeItem(sessionKey);
  listeners.forEach(listener => listener());
}

export function subscribeFinanceToken(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
