import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Param, PipeTransform, Post, Query, Req, UseGuards } from '@nestjs/common';
import { CrearCuentaCobrarDto, CrearCuentaPagarDto, CrearOperacionDto, DecisionOperacionDto, FiltrosCuentaDto, FiltrosOperacionDto } from './finanzas-v2.dto';
import { FinanzasV2Service } from './finanzas-v2.service';
import { ADMIN_PRUEBA, MockAdminGuard } from './mock-admin.guard';
import { IntegracionComprasService } from './compras/integracion-compras.service';
import { OutboxService } from './outbox/outbox.service';
import { IntegracionEcommerceService } from './ecommerce/integracion-ecommerce.service';
import { IdempotenciaService } from './idempotencia/idempotencia.service';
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
    private readonly admin: MockAdminGuard,
    private readonly compras: IntegracionComprasService,
    private readonly outbox: OutboxService,
    private readonly ecommerce: IntegracionEcommerceService,
    private readonly idempotencia: IdempotenciaService,
  ) {}

  @Get('salud')
  async salud() {
    const salud = await this.service.health();
    return {
      ...salud,
      autenticacion: this.admin.habilitado ? 'mock-local' : 'no-configurada',
      integracion_compras: (await this.compras.disponible()) ? 'activa' : 'migracion-08-pendiente',
      integracion_ecommerce: await this.ecommerce.estado(),
      outbox: this.outbox.modoPublicador,
      idempotencia: await this.idempotencia.disponible() ? 'persistente' : 'migracion-11-pendiente',
    };
  }
}

@Controller('api/finanzas')
@UseGuards(MockAdminGuard)
export class FinanzasV2Controller {
  constructor(private readonly service: FinanzasV2Service) {}
  @Get('usuario') usuario() { return ADMIN_PRUEBA; }
  @Get('cuentas-cobrar') cuentasCobrar(@Query() f: FiltrosCuentaDto) { return this.service.listarCuentas('cobrar', f); }
  @Get('cuentas-cobrar/:id') cuentaCobrar(@Param('id', IdFinanzasPipe) id: string) { return this.service.obtenerCuenta('cobrar', id); }
  @Post('cuentas-cobrar') crearCuentaCobrar(@Body() d: CrearCuentaCobrarDto) { return this.service.crearCuenta('cobrar', d); }
  @Get('cuentas-pagar') cuentasPagar(@Query() f: FiltrosCuentaDto) { return this.service.listarCuentas('pagar', f); }
  @Get('cuentas-pagar/:id') cuentaPagar(@Param('id', IdFinanzasPipe) id: string) { return this.service.obtenerCuenta('pagar', id); }
  @Post('cuentas-pagar') crearCuentaPagar(@Body() d: CrearCuentaPagarDto) { return this.service.crearCuenta('pagar', d); }
  @Get('operaciones') operaciones(@Query() f: FiltrosOperacionDto) { return this.service.listarOperaciones(f); }
  @Get('operaciones/:id') operacion(@Param('id', IdFinanzasPipe) id: string) { return this.service.obtenerOperacion(id); }
  @Post('operaciones') crearOperacion(@Body() d: CrearOperacionDto) { return this.service.crearOperacion(d); }
  @Post('operaciones/:id/decision') @HttpCode(200)
  decidir(@Param('id', IdFinanzasPipe) id: string, @Body() d: DecisionOperacionDto, @Req() req: { usuario: typeof ADMIN_PRUEBA }) {
    return this.service.decidirOperacion(id, d, req.usuario.id);
  }
  @Get('caja/saldo') saldo() { return this.service.saldo(); }
  @Get('movimientos') movimientos() { return this.service.movimientos(); }
}
