import { Controller, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { Role } from '../../../auth/roles.enum';
import { Roles } from '../../../auth/roles.decorator';
import { ConsultaResultadoCompras } from '../eventos/recepcion-servicio.guard';
import { IdFinanzasPipe } from '../finanzas-v2.controller';
import { OrdenesComprasRestService } from './ordenes-rest.service';

@Controller('api/finanzas/integracion/compras')
@Roles(Role.ADMIN)
export class OrdenesComprasRestController {
  constructor(private readonly servicio: OrdenesComprasRestService) {}
  @Get('estado') estado() { return this.servicio.estado(); }
  @Get('ordenes') fuente() { return this.servicio.consultarFuente(); }
  @Get('ordenes/catalogo') catalogo() { return this.servicio.consultarCatalogo(); }
  @Post('sincronizar') @HttpCode(200) sincronizar() { return this.servicio.sincronizar(); }
  @Post('ordenes/:id/importar')
  async importar(@Param('id', IdFinanzasPipe) id: string, @Res({ passthrough: true }) res: { status(code: number): unknown }) {
    const r = await this.servicio.importar(id); res.status(r.creado ? 201 : 200); return r.datos;
  }
  @Get('ordenes/:id')
  @ConsultaResultadoCompras()
  resultado(@Param('id', IdFinanzasPipe) id: string) { return this.servicio.consultar(id); }
}
