import { ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Role } from './roles.enum';

type RolesRrhh = { role?: unknown; roles?: unknown };

function rolesVigentes(cuenta: RolesRrhh): unknown[] {
  return Array.isArray(cuenta.roles) && cuenta.roles.length ? cuenta.roles : [cuenta.role];
}

export class RrhhClient {
  private readonly jwt = new JwtService();

  constructor(private readonly config: ConfigService) {}

  get habilitado() {
    return Boolean(this.config.get<string>('RRHH_API_URL'));
  }

  async verificarSesion(token: string) {
    const secreto = this.config.get<string>('JWT_SECRET');
    if (!secreto) throw this.noDisponible();
    const sesionInvalida = () => new UnauthorizedException('Sesión de RRHH inválida o expirada.');
    let payload: { sub?: unknown; employeeId?: unknown; source?: unknown; iat?: unknown; exp?: unknown };
    try {
      payload = await this.jwt.verifyAsync(token, { secret: secreto, algorithms: ['HS256'], maxAge: '8h' });
    } catch {
      throw sesionInvalida();
    }
    const { sub, employeeId, source, iat, exp } = payload;
    if (typeof sub !== 'number' || !Number.isSafeInteger(sub) || sub < 1 || employeeId !== sub
      || source !== 'db' || !Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) {
      throw sesionInvalida();
    }

    const acceso = await this.consultarConSesion('/auth/modules/finanzas/access', token);
    if (acceso.moduleId !== 'finanzas' || acceso.allowed !== true) throw this.noDisponible();

    // El tablero devuelve la cuenta y sus roles actuales bajo el mismo JWT del portal.
    const tablero = await this.consultarConSesion('/hr/dashboard', token);
    const cuenta = tablero.account as (RolesRrhh & {
      source?: unknown; id?: unknown; employeeId?: unknown; username?: unknown; inactive?: boolean;
    }) | undefined;
    if (cuenta?.source !== 'db' || cuenta.id !== sub || cuenta.employeeId !== sub
      || typeof cuenta.username !== 'string' || !cuenta.username || cuenta.inactive === true) {
      throw new UnauthorizedException('Vuelve al portal LESGO, cierra sesión e inicia con el correo y la contraseña de una cuenta de empleado activa con acceso a Finanzas.');
    }
    let roles = rolesVigentes(cuenta);
    // RRHH puede devolver inactive=false para el Administrador aunque su cuenta esté inactiva.
    // Las versiones anteriores que omiten inactive rechazan las cuentas inactivas al verificar el JWT.
    if (roles.includes('Administrador') && cuenta.inactive === false) {
      roles = await this.rolesAdministradorActivo(sub, token);
    }
    return {
      id: sub,
      sub,
      username: cuenta.username,
      email: cuenta.username,
      role: roles.some(rol => rol === 'Administrador' || rol === 'JEFE_FINANZAS') ? Role.ADMIN : Role.CAJERO,
      origen: 'rrhh' as const,
    };
  }

  private async rolesAdministradorActivo(id: number, token: string): Promise<unknown[]> {
    const usuarios = await this.leerJson(await this.respuestaDeSesion('/hr/users', token));
    if (!Array.isArray(usuarios)) throw this.noDisponible();
    const usuario = usuarios.find(item => item?.id === id) as (RolesRrhh & {
      status?: unknown; employeeStatus?: unknown;
    }) | undefined;
    if (usuario?.status !== 'activo' || usuario.employeeStatus !== 'activo') {
      throw new UnauthorizedException('La cuenta o el empleado de RRHH está inactivo.');
    }
    return rolesVigentes(usuario);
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
    return this.leerRespuesta(await this.respuestaDeSesion(ruta, token));
  }

  private async respuestaDeSesion(ruta: string, token: string): Promise<Response> {
    const respuesta = await this.consultar(ruta, { Authorization: `Bearer ${token}` });
    if (respuesta.status === 401) throw new UnauthorizedException('Sesión de RRHH inválida o expirada.');
    if (respuesta.status === 403) throw new ForbiddenException('La cuenta de RRHH no tiene acceso a Finanzas.');
    return respuesta;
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
    const datos = await this.leerJson(respuesta);
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) throw this.noDisponible();
    return datos as Record<string, unknown>;
  }

  private async leerJson(respuesta: Response): Promise<unknown> {
    if (respuesta.status !== 200) {
      void respuesta.body?.cancel().catch(() => undefined);
      throw this.noDisponible();
    }
    return respuesta.json().catch(() => null);
  }

  private noDisponible() {
    return new ServiceUnavailableException('No se pudo verificar la identidad o los permisos con RRHH.');
  }
}
