import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
// Tabla de 09_integracion_ecommerce.sql. synchronize=false: el DDL es la fuente de verdad
// (restricciones y disparadores). BIGINT se mapea a string.

@Entity({ schema: 'finanzas', name: 'cobro_ecommerce' })
export class CobroEcommerce {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' }) id_cobro!: string;
  @Column('bigint', { unique: true }) id_solicitud!: string;
  @Column('bigint') id_venta!: string;
  @Column('bigint') id_pedido!: string;
  @Column('bigint') id_cliente!: string;
  @Column('varchar', { length: 20 }) metodo_pago!: string;
  @Column('varchar', { length: 100 }) referencia_transaccion!: string;
  @Column('timestamptz') fecha_confirmacion!: Date;
  @Column('uuid', { unique: true }) id_evento_origen!: string;
  @Column('timestamptz') fecha_recepcion!: Date;
}

export const ENTIDADES_ECOMMERCE = [CobroEcommerce];
