import { ServiceUnavailableException } from '@nestjs/common';
import { AdaptadorReferencia, FalloReferencia, ResultadoReferencia } from './adaptador-referencia';

export class PuenteHttp implements AdaptadorReferencia {
  constructor(private readonly base: string, private readonly timeoutMs: number, private readonly apiKey?: string) {}

  async consultar(id: string): Promise<ResultadoReferencia> {
    const respuesta = await this.obtener(id);
    if (typeof respuesta === 'string') return respuesta;
    if (respuesta.id !== id || typeof respuesta.habilitada !== 'boolean') {
      throw new ServiceUnavailableException('Respuesta externa incompatible con el contrato.');
    }
    return respuesta.habilitada ? 'valida' : 'no_habilitada';
  }

  protected async obtener(id: string): Promise<Record<string, unknown> | FalloReferencia> {
    const url = URL.parse(this.base);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new ServiceUnavailableException('URL de integración inválida.');
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/${encodeURIComponent(id)}`;

    let respuesta: Response;
    try {
      respuesta = await fetch(url, {
        headers: { Accept: 'application/json', ...(this.apiKey ? { 'X-Api-Key': this.apiKey } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ServiceUnavailableException('El módulo externo no está disponible.');
    }

    if (respuesta.status !== 200) {
      void respuesta.body?.cancel().catch(() => undefined);
      if (respuesta.status === 400) return 'invalida';
      if (respuesta.status === 404) return 'inexistente';
      if (respuesta.status === 409) return 'no_habilitada';
      throw new ServiceUnavailableException('El módulo externo no pudo validar la referencia.');
    }

    const tipo = respuesta.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (tipo !== 'application/json') {
      void respuesta.body?.cancel().catch(() => undefined);
      throw new ServiceUnavailableException('Respuesta externa incompatible con el contrato.');
    }
    const body: unknown = await respuesta.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ServiceUnavailableException('Respuesta externa incompatible con el contrato.');
    }
    return body as Record<string, unknown>;
  }
}
