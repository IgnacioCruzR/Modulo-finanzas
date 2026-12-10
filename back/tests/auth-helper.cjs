// Usa el login real contra la API efímera; no deshabilita guards ni firma tokens a mano.
exports.crearFetchAutenticado = base => {
  const nativeFetch = global.fetch;
  const origen = new URL(base).origin;
  let token;
  return async (url, init = {}) => {
    const destino = new URL(url, base);
    if (destino.origin !== origen) return nativeFetch(url, init);
    token ??= nativeFetch(origen + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin123!' }),
    }).then(async r => {
      if (!r.ok) throw new Error('Falló el login del administrador en la API efímera.');
      return (await r.json()).access_token;
    });
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + await token);
    return nativeFetch(destino, { ...init, headers });
  };
};
