import { Body, Controller, Headers, Post, Res, UnsupportedMediaTypeException, UseGuards } from '@nestjs/common';
import { MockAdminGuard } from '../mock-admin.guard';
import { validarSobreEvento } from './eventos.dto';
import { RUTA_RECEPCION_EVENTOS } from './eventos-http';
import { EventosService } from './eventos.service';

interface RespuestaHttp { status(code: number): unknown }

const JSON_UTF8 = /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i;

@Controller(RUTA_RECEPCION_EVENTOS)
@UseGuards(MockAdminGuard)
export class EventosController {
  constructor(private readonly eventos: EventosService) {}

  @Post()
  async recibir(
    @Headers('content-type') tipoContenido: string | undefined,
    @Body() cuerpo: unknown,
    @Res({ passthrough: true }) respuesta: RespuestaHttp,
  ) {
    if (!JSON_UTF8.test(tipoContenido?.trim() ?? '')) throw new UnsupportedMediaTypeException();
    const evento = validarSobreEvento(cuerpo);
    // El guard permite el acceso de prueba. La identidad del servicio deberá venir de SCRUM-43.
    const { creado, resultado } = await this.eventos.recibir(evento, { modo: 'local' });
    respuesta.status(creado ? 201 : 200);
    return { id_evento: evento.id_evento, resultado };
  }
}
