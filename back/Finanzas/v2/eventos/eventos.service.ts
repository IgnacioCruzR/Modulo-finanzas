import { BadRequestException, Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { CATALOGO_EVENTOS_ERP } from '../contratos/eventos-erp.catalogo';
import { PROCESADOR_EVENTOS_ERP, type ContextoEmisorEvento, type ProcesadorEventosErp, type SobreEventoEntrante } from './eventos-receptor.port';
import { exigirPermisoServicio } from './recepcion-servicio.guard';

@Injectable()
export class EventosService {
  constructor(@Optional() @Inject(PROCESADOR_EVENTOS_ERP) private readonly procesador?: ProcesadorEventosErp) {}

  recibir(evento: SobreEventoEntrante, emisor: ContextoEmisorEvento) {
    exigirPermisoServicio(evento, emisor);
    const soportado = CATALOGO_EVENTOS_ERP.entrada.some(entrada =>
      entrada.fuente === evento.fuente && entrada.tipo === evento.tipo && entrada.version === evento.version);
    if (!soportado) {
      throw new BadRequestException({
        statusCode: 400, codigo: 'EVENTO_NO_SOPORTADO', message: 'La combinación de fuente, tipo y versión no está en el catálogo de entrada.',
      });
    }
    if (!this.procesador) {
      throw new ServiceUnavailableException({
        statusCode: 503, codigo: 'PROCESADOR_NO_DISPONIBLE', message: 'La recepción requiere un procesador configurado.',
      });
    }
    return this.procesador.procesar(evento, emisor);
  }
}
