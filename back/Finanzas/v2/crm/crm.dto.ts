import { BadRequestException } from '@nestjs/common';
import { Equals, IsISO8601, IsInt, IsObject, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, NotContains, isObject, validateSync } from 'class-validator';
import type { EventoErp } from '../contratos/evento-erp.contrato';

export const PERMISO_SEGUIMIENTO_CRM = { fuente: 'crm', tipo: 'seguimiento.creado', version: 1 } as const;

class SeguimientoCrmDto {
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) idSeguimientoCrm!: number;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) idInteraccion!: number;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) idCliente!: number;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) idEmpleado!: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) fechaProgramada!: string;
  @IsString() @Matches(/\S/) @NotContains('\0') @MaxLength(2000) accionRequerida!: string;
  @IsString() @Matches(/\S/) @NotContains('\0') @MaxLength(50) estado!: string;
}

class EventoCrmDto {
  @IsUUID() id!: string;
  @Equals(PERMISO_SEGUIMIENTO_CRM.fuente) source!: typeof PERMISO_SEGUIMIENTO_CRM.fuente;
  @Equals(PERMISO_SEGUIMIENTO_CRM.tipo) type!: typeof PERMISO_SEGUIMIENTO_CRM.tipo;
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/)
  @IsISO8601({ strict: true, strictSeparator: true }) occurredAt!: string;
  @Equals('1.0') version!: '1.0';
  @IsObject() payload!: Record<string, unknown>;
}

function validarDto<T extends object>(dto: T, cuerpo: unknown): T {
  if (!isObject(cuerpo) || Object.keys(cuerpo).some(campo => !Object.hasOwn(dto, campo))) {
    throw new BadRequestException();
  }
  Object.assign(dto, cuerpo);
  if (validateSync(dto).length) throw new BadRequestException();
  return dto;
}

export interface DatosSeguimientoCrm {
  id_seguimiento_crm: number;
  id_interaccion: number;
  id_cliente: number;
  id_empleado: number;
  fecha_programada: string;
  accion_requerida: string;
  estado_crm: string;
}

export type EventoSeguimientoCrm = EventoErp<
  typeof PERMISO_SEGUIMIENTO_CRM.fuente, typeof PERMISO_SEGUIMIENTO_CRM.tipo, typeof PERMISO_SEGUIMIENTO_CRM.version, DatosSeguimientoCrm
>;

export function adaptarEventoCrm(cuerpo: unknown): EventoSeguimientoCrm {
  const evento = validarDto(new EventoCrmDto(), cuerpo);
  return {
    id_evento: evento.id.toLowerCase(),
    ...PERMISO_SEGUIMIENTO_CRM,
    fecha: new Date(evento.occurredAt).toISOString(),
    datos: adaptarDatosSeguimiento(evento.payload),
  };
}

export function adaptarDatosSeguimiento(cuerpo: unknown): DatosSeguimientoCrm {
  const datos = validarDto(new SeguimientoCrmDto(), cuerpo);
  return {
    id_seguimiento_crm: datos.idSeguimientoCrm,
    id_interaccion: datos.idInteraccion,
    id_cliente: datos.idCliente,
    id_empleado: datos.idEmpleado,
    fecha_programada: datos.fechaProgramada,
    accion_requerida: datos.accionRequerida,
    estado_crm: datos.estado,
  };
}
