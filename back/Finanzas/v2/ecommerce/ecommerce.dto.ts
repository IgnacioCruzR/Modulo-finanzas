import { Transform, Type } from 'class-transformer';
import {
  IsIn, IsInt, IsISO8601, IsNotEmpty, IsObject, IsOptional, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, ValidateNested,
} from 'class-validator';
import { PATRON_REFERENCIA } from '../compras/compras.dto';
import {
  ESTADOS_AUTORIZACION, ESTADOS_PAGO_ECOMMERCE, METODOS_PAGO_ECOMMERCE, TIPO_EVENTO_COBRO, VERSION_CONTRATO_ECOMMERCE,
  type EstadoPagoEcommerce, type MetodoPagoEcommerce,
} from '../contratos/integracion-ecommerce.contrato';

const MAX_MONTO_ENTERO = 9999999999999;
const CON_ZONA = /(Z|[+-]\d{2}:\d{2})$/;
const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;
/** Mensaje de estado_pago inválido: el filtro de errores lo reconoce para asignar ESTADO_PAGO_NO_CONFIRMADO. */
export const MENSAJE_ESTADO_PAGO = 'Solo se reciben pagos con estado_pago = pagada.';

/** Datos del cobro confirmado. Ver contratos/integracion-ecommerce.contrato.ts. */
export class CobroConfirmadoDatosDto {
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_venta!: number;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_pedido!: number;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_cliente!: number;
  @Transform(trim) @IsString() @Matches(PATRON_REFERENCIA, { message: 'id_pago: 1-64 caracteres [A-Za-z0-9._:-], inicia con alfanumérico.' })
  id_pago!: string;
  // CLP no tiene decimales.
  @IsInt() @IsPositive() @Max(MAX_MONTO_ENTERO) monto_total!: number;
  @IsIn(METODOS_PAGO_ECOMMERCE, { message: 'metodo_pago debe ser tarjeta o transferencia.' }) metodo_pago!: MetodoPagoEcommerce;
  @IsIn(ESTADOS_PAGO_ECOMMERCE, { message: MENSAJE_ESTADO_PAGO }) estado_pago!: EstadoPagoEcommerce;
  @IsISO8601({ strict: true }) @Matches(CON_ZONA, { message: 'fecha_confirmacion debe incluir zona horaria.' })
  fecha_confirmacion!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) referencia_transaccion!: string;
}

/** Sobre del evento cobro.confirmado. Los campos desconocidos se rechazan (ValidationPipe global). */
export class EventoCobroConfirmadoDto {
  @IsUUID() id_evento!: string;
  @IsIn([TIPO_EVENTO_COBRO], { message: `tipo debe ser ${TIPO_EVENTO_COBRO}.` }) tipo!: string;
  @IsIn([VERSION_CONTRATO_ECOMMERCE], { message: `version debe ser ${VERSION_CONTRATO_ECOMMERCE}.` }) version!: number;
  @IsISO8601({ strict: true }) @Matches(CON_ZONA, { message: 'fecha debe incluir zona horaria.' }) fecha!: string;
  @IsIn(['ecommerce'], { message: 'fuente debe ser ecommerce.' }) fuente!: string;
  @IsObject() @ValidateNested() @Type(() => CobroConfirmadoDatosDto) datos!: CobroConfirmadoDatosDto;
}

/** Filtros de la bandeja GET /cobros-ecommerce. */
export class FiltrosCobroDto {
  @IsOptional() @IsIn(ESTADOS_AUTORIZACION) estado?: string;
  @IsOptional() @IsIn(METODOS_PAGO_ECOMMERCE) metodo_pago?: string;
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) venta?: number;
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) pedido?: number;
}
