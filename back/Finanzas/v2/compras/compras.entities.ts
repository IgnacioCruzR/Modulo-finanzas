import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
// Tablas de 08_integracion_compras.sql. synchronize=false: el DDL es la fuente de verdad
// (restricciones, FK compuesta y disparadores). BIGINT y NUMERIC se mapean a string.

@Entity({ schema: 'finanzas', name: 'factura_proveedor' })
export class FacturaProveedor {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' }) id_factura!: string;
  @Column('bigint', { unique: true }) id_factura_compras!: string;
  @Column('bigint') id_cxp!: string;
  @Column('bigint') id_oc!: string;
  @Column('bigint') id_proveedor!: string;
  @Column('varchar', { length: 10 }) rut_proveedor!: string;
  @Column('smallint', { default: 33 }) tipo_dte!: number;
  @Column('bigint') folio!: string;
  @Column('numeric', { precision: 15, scale: 2 }) monto_neto!: string;
  @Column('numeric', { precision: 15, scale: 2, default: 0 }) monto_exento!: string;
  @Column('numeric', { precision: 15, scale: 2 }) monto_iva!: string;
  @Column('numeric', { precision: 15, scale: 2 }) monto_total!: string;
  @Column('char', { length: 3, default: 'CLP' }) moneda!: string;
  @Column('date') fecha_emision!: string;
  @Column('date', { nullable: true }) fecha_vencimiento!: string | null;
  @Column('timestamptz') fecha_validacion!: Date;
  @Column('bigint') id_validador!: string;
  @Column('timestamptz') fecha_recepcion!: Date;
}

@Entity({ schema: 'finanzas', name: 'solicitud_pago' })
export class SolicitudPago {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' }) id_solicitud!: string;
  @Column('bigint', { unique: true }) id_operacion!: string;
  @Column('varchar', { length: 20 }) modulo_origen!: string;
  @Column('varchar', { length: 64 }) referencia_externa!: string;
  @Column('bigint', { nullable: true }) id_factura!: string | null;
  @Column('bigint', { nullable: true }) id_solicitante!: string | null;
  @Column('timestamptz') fecha_registro!: Date;
}

@Entity({ schema: 'finanzas', name: 'evento_outbox' })
export class EventoOutbox {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' }) secuencia!: string;
  @Column('uuid', { unique: true }) id_evento!: string;
  @Column('varchar', { length: 40 }) tipo_evento!: string;
  @Column('smallint', { default: 1 }) version!: number;
  @Column('varchar', { length: 40, default: 'operacion_financiera' }) agregado_tipo!: string;
  @Column('bigint') agregado_id!: string;
  @Column('varchar', { length: 20 }) destinatario!: string;
  @Column('jsonb') payload!: Record<string, unknown>;
  @Column('varchar', { length: 12, default: 'pendiente' }) estado!: string;
  @Column('integer', { default: 0 }) intentos!: number;
  @Column('timestamptz') proximo_intento!: Date;
  @Column('uuid', { nullable: true }) reserva_token!: string | null;
  @Column('timestamptz', { nullable: true }) reserva_vence_en!: Date | null;
  @Column('text', { nullable: true }) ultimo_error!: string | null;
  @Column('timestamptz') fecha_creacion!: Date;
  @Column('timestamptz', { nullable: true }) fecha_publicacion!: Date | null;
}

export const ENTIDADES_INTEGRACION = [FacturaProveedor, SolicitudPago, EventoOutbox];
