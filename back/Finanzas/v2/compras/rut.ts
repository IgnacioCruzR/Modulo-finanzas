// Utilidades de RUT chileno, sin dependencias para poder probarlas aisladas.

/** Quita puntos y espacios y pasa el DV a mayúscula: " 76.086.428-k " → "76086428-K". */
export function normalizarRut(valor: unknown): unknown {
  if (typeof valor !== 'string') return valor;
  return valor.replace(/[.\s]/g, '').toUpperCase();
}

/** Dígito verificador por módulo 11. */
export function digitoVerificador(cuerpo: string): string {
  let suma = 0;
  let factor = 2;
  for (let i = cuerpo.length - 1; i >= 0; i--) {
    suma += Number(cuerpo[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const resto = 11 - (suma % 11);
  return resto === 11 ? '0' : resto === 10 ? 'K' : String(resto);
}

/** Valida un RUT ya normalizado: 1 a 8 dígitos sin cero inicial, guion y DV correcto. */
export function esRutValido(rut: unknown): boolean {
  if (typeof rut !== 'string') return false;
  const m = /^([1-9]\d{0,7})-([\dK])$/.exec(rut);
  return !!m && digitoVerificador(m[1]) === m[2];
}
