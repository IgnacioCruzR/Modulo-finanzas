import { IsDateString, IsIn, IsInt, IsPositive, IsString, Matches, Max, MaxLength } from 'class-validator';
import { ESTADO_PENDIENTE_POSTVENTA, PATRON_MONTO_POSTVENTA } from '../contratos/integracion-postventa.contrato';

export class SolicitudPostventaDto {
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER)
  id!: number;

  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER)
  id_venta!: number;

  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER)
  id_pedido!: number;

  @IsString() @Matches(PATRON_MONTO_POSTVENTA, { message: 'monto debe ser un importe entero positivo en CLP.' })
  monto!: string;

  @IsIn([ESTADO_PENDIENTE_POSTVENTA])
  estado!: typeof ESTADO_PENDIENTE_POSTVENTA;

  @IsString() @MaxLength(2000) @Matches(/\S/)
  motivo!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/)
  @IsDateString({ strict: true, strictSeparator: true })
  fecha_solicitud!: string;
}
