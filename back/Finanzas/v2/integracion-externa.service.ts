import { BadRequestException, ConflictException, HttpException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ReembolsoPostventa } from './contratos/integracion-postventa.contrato';
import { RecursoExterno } from './integraciones/adaptador-referencia';
import { ADAPTADORES_REFERENCIAS, AdaptadoresReferencias, modoIntegracion } from './integraciones/adaptadores';

@Injectable()
export class IntegracionExternaService {
  constructor(
    private readonly config: ConfigService,
    @Inject(ADAPTADORES_REFERENCIAS) private readonly adaptadores: AdaptadoresReferencias,
  ) {}

  get modo() { return modoIntegracion(this.config); }

  tieneAdaptador(recurso: RecursoExterno): boolean { return this.adaptadores[recurso].configurado !== false; }

  private normalizarId(id: string | number): string {
    const valor = String(id);
    if ((typeof id === 'number' && !Number.isSafeInteger(id))
      || !/^[1-9]\d{0,18}$/.test(valor) || BigInt(valor) > 9223372036854775807n) {
      throw new BadRequestException('Referencia externa inválida.');
    }
    return valor;
  }

  async validar(recurso: RecursoExterno, id: string | number): Promise<void> {
    const resultado = await this.adaptadores[recurso].consultar(this.normalizarId(id));
    switch (resultado) {
      case 'valida': return;
      case 'invalida': throw new BadRequestException('Referencia externa inválida.');
      case 'inexistente': throw new BadRequestException('La referencia externa no existe.');
      case 'no_habilitada': throw new ConflictException('La referencia externa no está habilitada para esta operación.');
      default: throw new ServiceUnavailableException('Respuesta externa incompatible con el contrato.');
    }
  }

  async obtenerReembolso(id: string | number): Promise<ReembolsoPostventa> {
    const valor = this.normalizarId(id);
    const adaptador = this.adaptadores.reembolso;
    try {
      if (!adaptador.consultarDetalle) throw new ServiceUnavailableException();
      const resultado = await adaptador.consultarDetalle(valor);
      if (resultado === 'invalida') throw new HttpException({
        statusCode: 400, codigo: 'REFERENCIA_REEMBOLSO_INVALIDA', message: 'Postventa rechazó la referencia del reembolso.',
      }, 400);
      if (resultado === 'inexistente') throw new HttpException({
        statusCode: 404, codigo: 'REEMBOLSO_NO_ENCONTRADO', message: 'La solicitud no existe en Postventa.',
      }, 404);
      if (resultado === 'no_habilitada') throw new ConflictException({
        statusCode: 409, codigo: 'REEMBOLSO_NO_PENDIENTE', message: 'La solicitud debe estar Pendiente en Postventa.',
      });
      return resultado;
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      throw new ServiceUnavailableException({
        statusCode: 503, codigo: 'REEMBOLSO_NO_VERIFICABLE', message: 'No se pudo verificar la solicitud con Postventa.',
      });
    }
  }
}
