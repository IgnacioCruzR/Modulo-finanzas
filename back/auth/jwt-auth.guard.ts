import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { ExtractJwt } from 'passport-jwt';
import { IS_PUBLIC_KEY } from './public.decorator';
import { RECEPCION_SERVICIO, type AccesoServicio } from './recepcion-servicio.metadata';
import { RrhhClient } from './rrhh.client';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  private readonly rrhh: RrhhClient;

  constructor(private readonly reflector: Reflector, config: ConfigService) {
    super();
    this.rrhh = new RrhhClient(config);
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    const accesoServicio = this.reflector.getAllAndOverride<AccesoServicio>(RECEPCION_SERVICIO, [
      context.getHandler(), context.getClass(),
    ]);
    // En las rutas anotadas, el guard de servicio verifica la clave y su alcance.
    if (accesoServicio && context.switchToHttp().getRequest().headers['x-api-key'] !== undefined) return true;
    return this.rrhh.habilitado ? this.autenticarConRrhh(context) : super.canActivate(context);
  }

  private async autenticarConRrhh(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const token = ExtractJwt.fromAuthHeaderAsBearerToken()(request);
    if (!token) throw new UnauthorizedException('Se requiere una sesión de RRHH.');

    request.user = await this.rrhh.verificarSesion(token);
    return true;
  }
}
