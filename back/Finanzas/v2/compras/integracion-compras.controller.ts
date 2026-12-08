import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { Role } from '../../../auth/roles.enum';
import { Roles } from '../../../auth/roles.decorator';
import { IdFinanzasPipe } from '../finanzas-v2.controller';
import { OutboxService } from '../outbox/outbox.service';
import { FiltrosEventosDto, FiltrosFacturaDto, RecibirFacturaValidadaDto, SolicitudPagoComprasDto } from './compras.dto';
import { IntegracionComprasService, Resultado } from './integracion-compras.service';

/** Subconjunto de la respuesta de Express que se usa para elegir 200/201. */
interface RespuestaHttp { status(code: number): unknown }
function responder<T>(res: RespuestaHttp, r: Resultado<T>): T {
  res.status(r.creado ? 201 : 200); // 201 la primera vez, 200 en un reenvío idempotente
  return r.datos;
}

// La autenticación servicio-a-servicio está pendiente del acuerdo con RRHH;
// por ahora estas rutas usan el mismo guard que el resto de la API.
@Controller('api/finanzas')
@Roles(Role.ADMIN)
export class IntegracionComprasController {
  constructor(private readonly compras: IntegracionComprasService, private readonly outbox: OutboxService) {}

  @Post('integracion/compras/facturas-validadas')
  async recibirFactura(@Body() d: RecibirFacturaValidadaDto, @Res({ passthrough: true }) res: RespuestaHttp) {
    return responder(res, await this.compras.recibirFactura(d));
  }

  @Get('integracion/compras/facturas-validadas/:idFacturaCompras')
  factura(@Param('idFacturaCompras', IdFinanzasPipe) id: string) { return this.compras.obtenerFacturaCompras(id); }

  @Post('integracion/compras/solicitudes-pago')
  async solicitarPago(@Body() d: SolicitudPagoComprasDto, @Res({ passthrough: true }) res: RespuestaHttp) {
    return responder(res, await this.compras.solicitarPago(d));
  }

  @Get('integracion/compras/solicitudes-pago/:referencia')
  solicitud(@Param('referencia') referencia: string) { return this.compras.consultarSolicitud(referencia); }

  @Get('facturas-proveedor')
  facturas(@Query() f: FiltrosFacturaDto) { return this.compras.listarFacturas(f); }

  @Get('eventos')
  eventos(@Query() f: FiltrosEventosDto) { return this.outbox.listar(f); }

  @Get('eventos/resumen')
  resumenEventos() { return this.outbox.resumen(); }

  @Post('eventos/:idEvento/reintentar') @HttpCode(200)
  reintentar(@Param('idEvento', new ParseUUIDPipe()) id: string) { return this.outbox.reintentar(id); }
}
