import { Transform, Type } from 'class-transformer';
import {
  IsDateString, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsPositive, IsString, Matches, Max, MaxLength, Min,
  registerDecorator, ValidationOptions,
} from 'class-validator';
import { DESTINATARIOS, METODOS_PAGO, TIPOS_DTE } from '../contratos/integracion-compras.contrato';
import { esRutValido, normalizarRut } from './rut';

const MAX_MONTO = 9999999999999.99;
const MAX_MONTO_ENTERO = 9999999999999;
const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;
export const PATRON_REFERENCIA = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

function EsRut(opciones?: ValidationOptions) {
  return (objeto: object, propiedad: string) => registerDecorator({
    name: 'esRut', target: objeto.constructor, propertyName: propiedad, options: opciones,
    validator: { validate: esRutValido, defaultMessage: () => 'rut_proveedor debe ser un RUT válido con dígito verificador.' },
  });
}

/** Contrato de recepción de facturas validadas por Compras. Ver contratos/integracion-compras.contrato.ts. */
export class RecibirFacturaValidadaDto {
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_factura_compras!: number;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_oc!: number;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_proveedor!: number;
  @Transform(({ value }) => normalizarRut(value)) @IsString() @MaxLength(12) @EsRut()
  rut_proveedor!: string;
  @IsOptional() @IsIn(TIPOS_DTE) tipo_dte?: 33 | 34;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) folio!: number;
  // Los documentos tributarios en CLP no tienen decimales.
  @IsInt() @Min(0) @Max(MAX_MONTO_ENTERO) monto_neto!: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_MONTO_ENTERO) monto_exento?: number;
  @IsInt() @Min(0) @Max(MAX_MONTO_ENTERO) monto_iva!: number;
  @IsInt() @IsPositive() @Max(MAX_MONTO_ENTERO) monto_total!: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) fecha_emision!: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) fecha_vencimiento?: string;
  // Instante con zona horaria explícita (Z u offset) para evitar ambigüedad.
  @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/, { message: 'fecha_validacion debe incluir zona horaria.' })
  fecha_validacion!: string;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_validador!: number;
}

/** Contrato de solicitud de pago de una factura recibida. */
export class SolicitudPagoComprasDto {
  @Transform(trim) @IsString() @Matches(PATRON_REFERENCIA, { message: 'referencia_externa: 1-64 caracteres [A-Za-z0-9._:-], inicia con alfanumérico.' })
  referencia_externa!: string;
  @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_factura_compras!: number;
  @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() @Max(MAX_MONTO) monto!: number;
  @IsOptional() @IsIn(METODOS_PAGO) metodo_pago?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) descripcion?: string;
  @IsOptional() @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) id_solicitante?: number;
}

export class FiltrosFacturaDto {
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) orden_compra?: number;
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() @Max(Number.MAX_SAFE_INTEGER) proveedor?: number;
}

export class FiltrosEventosDto {
  @IsIn(DESTINATARIOS) destinatario!: string;
  /** Devuelve eventos con secuencia mayor a este cursor. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) desde_secuencia?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limite?: number;
}
