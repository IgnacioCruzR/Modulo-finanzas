import { BadRequestException, Body, Controller, Get, Header, HttpCode, Injectable, Param, PipeTransform, Post, Query, Req, Res } from '@nestjs/common';
import { CrearCuentaCobrarDto, CrearCuentaPagarDto, CrearOperacionDto, DecisionOperacionDto, FiltrosCuentaDto, FiltrosDashboardDto, FiltrosOperacionDto } from './finanzas-v2.dto';
import { FinanzasV2Service } from './finanzas-v2.service';
import { Public } from '../../auth/public.decorator';
import { Role } from '../../auth/roles.enum';
import { ExtractJwt } from 'passport-jwt';
import { Roles } from '../../auth/roles.decorator';
import { IntegracionComprasService } from './compras/integracion-compras.service';
import { OutboxService } from './outbox/outbox.service';
import { IntegracionEcommerceService } from './ecommerce/integracion-ecommerce.service';
import { IdempotenciaService } from './idempotencia/idempotencia.service';
import { SolicitudPostventaDto } from './postventa/postventa.dto';
type SolicitudFinanzas = { user: { id: number; origen?: 'rrhh' }; headers: { authorization?: string } };
const tokenDeRrhh = (req: SolicitudFinanzas) => req.user.origen === 'rrhh' ? ExtractJwt.fromAuthHeaderAsBearerToken()(req) : null;
@Injectable()
export class IdFinanzasPipe implements PipeTransform<string, string> {
  transform(value: string) {
    if (!/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) throw new BadRequestException('El identificador debe ser un entero positivo válido.');
    return value;
  }
}
@Controller('api/finanzas')
export class FinanzasSaludController {
  constructor(
    private readonly service: FinanzasV2Service,
    private readonly compras: IntegracionComprasService,
    private readonly outbox: OutboxService,
    private readonly ecommerce: IntegracionEcommerceService,
    private readonly idempotencia: IdempotenciaService,
  ) {}

  @Public()
  @Get('salud')
  async salud() {
    const salud = await this.service.health();
    return {
      ...salud,
      autenticacion: 'jwt',
      integracion_compras: (await this.compras.disponible()) ? 'activa' : 'migracion-08-pendiente',
      integracion_ecommerce: await this.ecommerce.estado(),
      outbox: this.outbox.modoPublicador,
      idempotencia: await this.idempotencia.disponible() ? 'persistente' : 'migracion-13-pendiente',
    };
  }
}

@Controller('api/finanzas')
export class FinanzasV2Controller {
  constructor(private readonly service: FinanzasV2Service) {}
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('sesion') sesion(@Req() req: { user: { id: number; username: string; role: Role } }) {
    const { id, username, role } = req.user;
    return { id, username, role };
  }
  @Roles(Role.ADMIN)
  @Get('usuario') usuario(@Req() req: { user: { id: number; username: string; email: string; role: Role } }) { return req.user; }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('cuentas-cobrar') cuentasCobrar(@Query() f: FiltrosCuentaDto) { return this.service.listarCuentas('cobrar', f); }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('cuentas-cobrar/:id') cuentaCobrar(@Param('id', IdFinanzasPipe) id: string) { return this.service.obtenerCuenta('cobrar', id); }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Post('cuentas-cobrar') crearCuentaCobrar(@Body() d: CrearCuentaCobrarDto) { return this.service.crearCuenta('cobrar', d); }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('cuentas-pagar') cuentasPagar(@Query() f: FiltrosCuentaDto) { return this.service.listarCuentas('pagar', f); }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('cuentas-pagar/:id') cuentaPagar(@Param('id', IdFinanzasPipe) id: string) { return this.service.obtenerCuenta('pagar', id); }
  @Roles(Role.ADMIN)
  @Post('cuentas-pagar') crearCuentaPagar(@Body() d: CrearCuentaPagarDto) { return this.service.crearCuenta('pagar', d); }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('operaciones') operaciones(@Query() f: FiltrosOperacionDto) { return this.service.listarOperaciones(f); }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('operaciones/:id') operacion(@Param('id', IdFinanzasPipe) id: string) { return this.service.obtenerOperacion(id); }
  @Roles(Role.ADMIN)
  @Get('operaciones/:id/revision-reembolso')
  @Header('Cache-Control', 'no-store')
  revisarReembolso(@Param('id', IdFinanzasPipe) id: string, @Req() req: SolicitudFinanzas) {
    return this.service.revisarReembolso(id, tokenDeRrhh(req));
  }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Post('operaciones')
  async crearOperacion(@Body() d: CrearOperacionDto, @Res({ passthrough: true }) res: { status(code: number): unknown }) {
    const { creado, datos } = await this.service.crearOperacion(d);
    res.status(creado ? 201 : 200);
    return datos;
  }
  @Roles(Role.ADMIN)
  @Post('integracion/postventa/reembolsos')
  async recibirReembolsoPostventa(@Body() d: SolicitudPostventaDto, @Res({ passthrough: true }) res: { status(code: number): unknown }) {
    const { creado, datos } = await this.service.recibirReembolsoPostventa(d);
    res.status(creado ? 201 : 200);
    return datos;
  }
  @Roles(Role.ADMIN)
  @Post('operaciones/:id/decision') @HttpCode(200)
  decidir(@Param('id', IdFinanzasPipe) id: string, @Body() d: DecisionOperacionDto, @Req() req: SolicitudFinanzas) {
    return this.service.decidirOperacion(id, d, req.user.id, req.user.origen === 'rrhh', tokenDeRrhh(req));
  }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('caja/saldo') saldo() { return this.service.saldo(); }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('dashboard') dashboard(@Query() filtro: FiltrosDashboardDto) { return this.service.resumenDashboard(Number(filtro.meses ?? 12)); }
  @Roles(Role.ADMIN, Role.CAJERO)
  @Get('movimientos') movimientos() { return this.service.movimientos(); }
}
