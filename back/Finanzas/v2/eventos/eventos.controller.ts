import { Body, Controller, Headers, Post, Req, Res, UnsupportedMediaTypeException } from '@nestjs/common';
import { validarSobreEvento } from './eventos.dto';
import { JSON_UTF8, RUTA_RECEPCION_EVENTOS } from './eventos-http';
import { EventosService } from './eventos.service';
import { RecepcionServicio, type SolicitudRecepcion } from './recepcion-servicio.guard';

interface RespuestaHttp { status(code: number): unknown }

@Controller(RUTA_RECEPCION_EVENTOS)
@RecepcionServicio('erp')
export class EventosController {
  constructor(private readonly eventos: EventosService) {}

  @Post()
  async recibir(
    @Headers('content-type') tipoContenido: string | undefined,
    @Body() cuerpo: unknown,
    @Req() solicitud: SolicitudRecepcion,
    @Res({ passthrough: true }) respuesta: RespuestaHttp,
  ) {
    if (!JSON_UTF8.test(tipoContenido?.trim() ?? '')) throw new UnsupportedMediaTypeException();
    const evento = validarSobreEvento(cuerpo);
    const { creado, resultado } = await this.eventos.recibir(evento, solicitud.emisorEvento);
    respuesta.status(creado ? 201 : 200);
    return { id_evento: evento.id_evento, resultado };
  }
}
