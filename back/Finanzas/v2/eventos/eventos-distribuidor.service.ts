import { BadRequestException, ForbiddenException, HttpException, Injectable, Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { EntityManager } from 'typeorm';
import { RecibirFacturaValidadaDto, SolicitudPagoComprasDto } from '../compras/compras.dto';
import { IntegracionComprasService, type Resultado } from '../compras/integracion-compras.service';
import { TIPO_EVENTO_FACTURA_VALIDADA, TIPO_EVENTO_SOLICITUD_PAGO, VERSION_CONTRATO } from '../contratos/integracion-compras.contrato';
import { TIPO_EVENTO_COBRO, VERSION_CONTRATO_ECOMMERCE } from '../contratos/integracion-ecommerce.contrato';
import { TIPO_EVENTO_REEMBOLSO, VERSION_EVENTO_REEMBOLSO } from '../contratos/integracion-postventa.contrato';
import { CobroConfirmadoDatosDto } from '../ecommerce/ecommerce.dto';
import { codigoValidacion, ErrorCobroException } from '../ecommerce/errores-cobro';
import { IntegracionEcommerceService } from '../ecommerce/integracion-ecommerce.service';
import { conErroresDb } from '../errores-db';
import { CrearOperacionDto } from '../finanzas-v2.dto';
import { FinanzasV2Service } from '../finanzas-v2.service';
import { EventoInboxService } from './evento-inbox.service';
import { EventosLocalGuard } from './eventos-local.guard';
import type { ContextoEmisorEvento, ProcesadorEventosErp, SobreEventoEntrante } from './eventos-receptor.port';
import { exigirPermisoServicio } from './recepcion-servicio.guard';

type Manejador = (evento: SobreEventoEntrante) => Promise<Resultado<unknown>>;

function validarDatos<T extends object>(clase: new () => T, datos: Record<string, unknown>): T {
  const campos = new clase();
  // Comprueba el JSON antes de que class-transformer pueda descartar claves especiales.
  if (Object.keys(datos).some(campo => !Object.hasOwn(campos, campo))) {
    throw new BadRequestException('datos contiene propiedades ajenas al contrato.');
  }
  const dto = plainToInstance(clase, datos);
  const errores = validateSync(dto, { whitelist: true, forbidNonWhitelisted: true });
  if (errores.length) throw new BadRequestException(errores.flatMap(e => Object.values(e.constraints ?? {})));
  return dto;
}

@Injectable()
export class EventosDistribuidorService implements ProcesadorEventosErp {
  private readonly logger = new Logger(EventosDistribuidorService.name);
  private readonly manejadores = new Map<string, Manejador>([
    [`ecommerce/${TIPO_EVENTO_COBRO}/${VERSION_CONTRATO_ECOMMERCE}`, evento => this.cobro(evento)],
    [`compras/${TIPO_EVENTO_FACTURA_VALIDADA}/${VERSION_CONTRATO}`, evento => this.factura(evento)],
    [`compras/${TIPO_EVENTO_SOLICITUD_PAGO}/${VERSION_CONTRATO}`, evento => this.pago(evento)],
    [`postventa/${TIPO_EVENTO_REEMBOLSO}/${VERSION_EVENTO_REEMBOLSO}`, evento => this.reembolso(evento)],
  ]);

  constructor(
    private readonly ecommerce: IntegracionEcommerceService,
    private readonly compras: IntegracionComprasService,
    private readonly inbox: EventoInboxService,
    private readonly guardLocal: EventosLocalGuard,
    private readonly finanzas: FinanzasV2Service,
  ) {}

  async procesar(evento: SobreEventoEntrante, emisor: ContextoEmisorEvento) {
    if (emisor.modo === 'local' && !this.guardLocal.habilitado) throw new ForbiddenException({
      statusCode: 403, codigo: 'FUENTE_NO_AUTORIZADA', message: 'El contexto del emisor no autoriza esta fuente.',
    });
    exigirPermisoServicio(evento, emisor);

    const clave = `${evento.fuente}/${evento.tipo}/${evento.version}`;
    const manejar = this.manejadores.get(clave);
    if (!manejar) throw new BadRequestException({
      statusCode: 400, codigo: 'EVENTO_NO_SOPORTADO', message: 'La combinación de fuente, tipo y versión no tiene un contrato de entrada.',
    });
    const { creado, datos } = await manejar(evento);
    return { creado, resultado: datos };
  }

  private cobro(evento: SobreEventoEntrante) {
    let datos: CobroConfirmadoDatosDto;
    try {
      datos = validarDatos(CobroConfirmadoDatosDto, evento.datos);
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      const respuesta = error.getResponse() as { message: string | string[] };
      const codigo = codigoValidacion(respuesta.message);
      throw new ErrorCobroException(400, codigo, [respuesta.message].flat().join(' '));
    }
    return this.ecommerce.recibirCobro({ ...evento, datos }, true);
  }

  private factura(evento: SobreEventoEntrante) {
    const datos = validarDatos(RecibirFacturaValidadaDto, evento.datos);
    return this.registrarConInbox(evento, datos, String(datos.id_factura_compras), m => this.compras.recibirFactura(datos, m));
  }

  private pago(evento: SobreEventoEntrante) {
    const datos = validarDatos(SolicitudPagoComprasDto, evento.datos);
    return this.registrarConInbox(evento, datos, datos.referencia_externa, m => this.compras.solicitarPago(datos, m));
  }

  private reembolso(evento: SobreEventoEntrante) {
    const datos = validarDatos(CrearOperacionDto, evento.datos);
    if (datos.id_reembolso == null || Object.hasOwn(evento.datos, 'id_cxc') || Object.hasOwn(evento.datos, 'id_cxp')) {
      throw new BadRequestException('El reembolso requiere exclusivamente id_reembolso como origen.');
    }
    const solicitud = { ...datos, id_reembolso: datos.id_reembolso };
    return this.registrarConInbox(evento, datos, String(datos.id_reembolso), m => this.finanzas.registrarReembolso(solicitud, m));
  }

  private async registrarConInbox<T>(evento: SobreEventoEntrante, datos: object, referencia: string,
    aplicar: (m: EntityManager) => Promise<Resultado<T>>): Promise<Resultado<T>> {
    try {
      return await conErroresDb(this.logger, () => this.inbox.registrar({ ...evento, datos }, referencia, aplicar));
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      const statusCode = error.getStatus();
      const respuesta = error.getResponse();
      if (typeof respuesta === 'object' && 'codigo' in respuesta) throw error;
      const codigos: Partial<Record<number, string>> = {
        400: 'DATOS_INVALIDOS', 404: 'REFERENCIA_NO_ENCONTRADA', 409: 'CONFLICTO', 503: 'REFERENCIA_NO_VERIFICABLE',
      };
      const codigo = codigos[statusCode];
      if (!codigo) throw error;
      throw new HttpException({ statusCode, codigo, message: error.message }, statusCode);
    }
  }
}
