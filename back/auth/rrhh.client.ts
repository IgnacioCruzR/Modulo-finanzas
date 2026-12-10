import { ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from './roles.enum';

export class RrhhClient {
  constructor(private readonly config: ConfigService) {}

  get habilitado() {
    return Boolean(this.config.get<string>('RRHH_API_URL'));
  }

  async verificarSesion(token: string) {
    const acceso = await this.consultarConSesion('/auth/modules/finanzas/access', token);
    if (acceso.moduleId !== 'finanzas' || acceso.allowed !== true) throw this.noDisponible();

    // El tablero devuelve la cuenta y sus roles actuales bajo el mismo JWT del portal.
    const tablero = await this.consultarConSesion('/hr/dashboard', token);
    const cuenta = tablero.account as { source?: unknown; id?: unknown; employeeId?: unknown; username?: unknown; role?: unknown; roles?: unknown } | undefined;
    if (cuenta?.source !== 'db' || typeof cuenta.id !== 'number' || !Number.isSafeInteger(cuenta.id)
      || cuenta.id < 1 || cuenta.employeeId !== cuenta.id || typeof cuenta.username !== 'string' || !cuenta.username) {
      throw new UnauthorizedException('Vuelve al portal LESGO, cierra sesión e inicia con el correo y la contraseña de una cuenta de empleado activa con acceso a Finanzas.');
    }
    const roles = Array.isArray(cuenta.roles) && cuenta.roles.length ? cuenta.roles : [cuenta.role];
    return {
      id: cuenta.id,
      sub: cuenta.id,
      username: cuenta.username,
      email: cuenta.username,
      role: roles.includes('JEFE_FINANZAS') ? Role.ADMIN : Role.CAJERO,
      origen: 'rrhh' as const,
    };
  }

  async puedeAutorizarSistema(id: string): Promise<boolean> {
    const clave = this.config.get<string>('RRHH_MODULE_API_KEY');
    if (!clave) throw new ServiceUnavailableException('Falta la credencial para verificar al autorizador de sistema en RRHH.');
    const rol = 'JEFE_FINANZAS';
    const respuesta = await this.consultar(`/hr/modules/finanzas/employees/${encodeURIComponent(id)}/eligibility?requiredRole=${rol}`, {
      'X-Caller-Module': 'finanzas',
      'X-Module-API-Key': clave,
    });
    const permiso = await this.leerRespuesta(respuesta);
    if (permiso.moduleId !== 'finanzas' || String(permiso.employeeId) !== id || permiso.requiredRole !== rol
      || typeof permiso.allowed !== 'boolean') throw this.noDisponible();
    return permiso.allowed;
  }

  private async consultarConSesion(ruta: string, token: string): Promise<Record<string, unknown>> {
    const respuesta = await this.consultar(ruta, { Authorization: `Bearer ${token}` });
    if (respuesta.status === 401) throw new UnauthorizedException('Sesión de RRHH inválida o expirada.');
    if (respuesta.status === 403) throw new ForbiddenException('La cuenta de RRHH no tiene acceso a Finanzas.');
    return this.leerRespuesta(respuesta);
  }

  private async consultar(ruta: string, headers: Record<string, string>): Promise<Response> {
    try {
      const base = this.config.getOrThrow<string>('RRHH_API_URL').replace(/\/+$/, '');
      const url = new URL(`${base}${ruta}`);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw this.noDisponible();
      return await fetch(url, {
        headers: { Accept: 'application/json', ...headers },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw this.noDisponible();
    }
  }

  private async leerRespuesta(respuesta: Response): Promise<Record<string, unknown>> {
    if (respuesta.status !== 200) {
      void respuesta.body?.cancel().catch(() => undefined);
      throw this.noDisponible();
    }
    const datos: unknown = await respuesta.json().catch(() => null);
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) throw this.noDisponible();
    return datos as Record<string, unknown>;
  }

  private noDisponible() {
    return new ServiceUnavailableException('No se pudo verificar la identidad o los permisos con RRHH.');
  }
}
