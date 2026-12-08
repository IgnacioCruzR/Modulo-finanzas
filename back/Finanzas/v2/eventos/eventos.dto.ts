import { BadRequestException } from '@nestjs/common';
import { IsInt, IsISO8601, IsNotEmpty, IsObject, IsPositive, IsString, IsUUID, Matches, Max, isObject, validateSync } from 'class-validator';
import type { SobreEventoEntrante } from './eventos-receptor.port';

export class EventoErpDto implements SobreEventoEntrante {
  @IsUUID() id_evento!: string;
  @IsString() @IsNotEmpty() tipo!: string;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) version!: number;
  @IsISO8601({ strict: true, strictSeparator: true }) @Matches(/T.+(?:Z|[+-]\d{2}:\d{2})$/) fecha!: string;
  @IsString() @IsNotEmpty() fuente!: string;
  @IsObject() datos!: Record<string, unknown>;
}

export function validarSobreEvento(cuerpo: unknown): EventoErpDto {
  const evento = new EventoErpDto();
  // La lista de campos propios del DTO se aplica al JSON antes de copiarlo.
  if (!isObject(cuerpo) || Object.keys(cuerpo).some(campo => !Object.hasOwn(evento, campo))) {
    throw new BadRequestException();
  }
  Object.assign(evento, cuerpo);
  if (validateSync(evento).length > 0) throw new BadRequestException();
  return evento;
}
