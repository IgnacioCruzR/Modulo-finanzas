import { Body, Controller, Get, Param, Post, Query, Res, UseFilters } from '@nestjs/common';
import { Role } from '../../../auth/roles.enum';
import { Roles } from '../../../auth/roles.decorator';
import type { Resultado } from '../compras/integracion-compras.service';
import { EventoCobroConfirmadoDto, FiltrosCobroDto } from './ecommerce.dto';
import { ErroresCobroFilter } from './errores-cobro';
import { IntegracionEcommerceService } from './integracion-ecommerce.service';

/** Subconjunto de la respuesta de Express que se usa para elegir 200/201. */
interface RespuestaHttp { status(code: number): unknown }
function responder<T>(res: RespuestaHttp, r: Resultado<T>): T {
  res.status(r.creado ? 201 : 200); // 201 la primera vez, 200 en un reenvío idempotente
  return r.datos;
}

// La autenticación servicio-a-servicio está pendiente del acuerdo con RRHH;
// por ahora estas rutas usan el mismo guard que el resto de la API.
// La decisión sobre transferencias usa POST /operaciones/:id/decision (FinanzasV2Controller).
// ErroresCobroFilter: todo error de estas rutas (incluidos guard y ValidationPipe) lleva `codigo`.
@Controller('api/finanzas')
@Roles(Role.ADMIN)
@UseFilters(ErroresCobroFilter)
export class IntegracionEcommerceController {
  constructor(private readonly ecommerce: IntegracionEcommerceService) {}

  @Post('integracion/ecommerce/cobros')
  async recibirCobro(@Body() e: EventoCobroConfirmadoDto, @Res({ passthrough: true }) res: RespuestaHttp) {
    return responder(res, await this.ecommerce.recibirCobro(e));
  }

  @Get('integracion/ecommerce/cobros/:idPago')
  cobro(@Param('idPago') idPago: string) { return this.ecommerce.consultarCobro(idPago); }

  @Get('cobros-ecommerce')
  cobros(@Query() f: FiltrosCobroDto) { return this.ecommerce.listarCobros(f); }
}
