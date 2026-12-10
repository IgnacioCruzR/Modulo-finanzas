import { Controller, Get, Param, Post, Res } from '@nestjs/common';
import { Role } from '../../../auth/roles.enum';
import { Roles } from '../../../auth/roles.decorator';
import { IdFinanzasPipe } from '../finanzas-v2.controller';
import { IntegracionRrhhService } from './rrhh.service';

@Controller('api/finanzas/integracion/rrhh')
@Roles(Role.ADMIN)
export class IntegracionRrhhController {
  constructor(private readonly servicio:IntegracionRrhhService) {}
  @Get('estado') estado() {return this.servicio.estado();}
  @Get('liquidaciones') fuente() {return this.servicio.consultarFuente();}
  @Post('sincronizar') sincronizar() {return this.servicio.sincronizar();}
  @Post('liquidaciones/:id/importar') async importar(@Param('id',IdFinanzasPipe) id:string,
    @Res({passthrough:true}) res:{status(code:number):unknown}) {
    const resultado=await this.servicio.importar(id); res.status(resultado.creado?201:200); return resultado.datos;
  }
  @Get('liquidaciones/:id/resultado') resultado(@Param('id',IdFinanzasPipe) id:string) {return this.servicio.consultar(id);}
}
