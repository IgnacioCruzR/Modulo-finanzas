export const RECEPCION_SERVICIO = Symbol('recepcion-servicio');
export type CanalRecepcion = 'erp' | 'crm';
export type AccesoServicio = CanalRecepcion | 'resultado-compras';
