# Módulo Finanzas
React + TypeScript + Vite, NestJS + TypeORM y PostgreSQL 17.

## Modelo activo
Seis tablas centrales en el esquema `finanzas`: `cuenta_cobrar`, `cuenta_pagar`,
`operacion_financiera`, `autorizacion_financiera`, `movimiento_financiero` y
`cuenta_financiera`. Las liquidaciones de RRHH se enlazan con operaciones del modelo central. Una aprobación ejecuta la operación dentro de una transacción. Un rechazo deja la caja intacta.
La migración incremental 08 agrega tres tablas de integración: `factura_proveedor`,
`solicitud_pago` y `evento_outbox`.

- [Modelo y migración](docs/MODELO_CENTRAL.md)
- [Persistencia e idempotencia de US14](docs/IDEMPOTENCIA_US14.md) con la migración 13, las claves y las pruebas de reinicio.
- [API y contratos](back/Finanzas/v2/README.md)
- [Estándar y catálogo de eventos ERP](docs/CONTRATO_EVENTOS_ERP.md)
- [Guía de integración de eventos ERP](docs/GUIA_INTEGRACION_EVENTOS_ERP.md)
- [Auditoría y evidencia de US13](docs/AUDITORIA_US13.md)
- [Integración RRHH en Docker local](docs/INTEGRACION_RRHH_LOCAL.md): configuración, pruebas con Compose separados y diagnóstico.
- [Propuesta provisional con RRHH](docs/PROPUESTA_INTEGRACION_RRHH.md): decisiones de Finanzas, contrato y pendientes; no habilita remuneraciones.
- Las liquidaciones usan `14_integracion_rrhh.sql` y se verifican con `scripts/Test-Rrhh.ps1`. La devolución de resultados usa `RRHH_RESULTADOS_ENABLED` y `OUTBOX_PUBLICADOR_ENABLED`.
- [Contrato de integración con Compras](docs/CONTRATO_INTEGRACION_COMPRAS.md): facturas
  validadas, solicitudes y resultados de pago, notificaciones (Outbox) y migración 08.
- [MVP Compras REST](docs/INTEGRACION_COMPRAS_REST.md): OC seleccionadas, pago completo sin factura, migración 15 y pruebas aisladas con ambos backends reales. Deshabilitado para datos reales hasta acordar el alcance histórico y los montos definitivos.
- [Arranque local](database/local/USO_LOCAL.md)

## Docker

Desde la raíz, ejecuta el script para levantar la API, el frontend y PostgreSQL local de Finanzas. RRHH se inicia desde su propio repositorio. [Configuración local](database/local/USO_LOCAL.md#presentación-con-rrhh)

```powershell
.\scripts\Iniciar-Presentacion.ps1
```

Frontend en `http://localhost:5179` y API en `http://localhost:5179/api/finanzas`.
La API también se publica directamente en `http://localhost:3007/api/finanzas`
(puerto de Finanzas, grupo 7). Dentro de Docker el proceso conserva el puerto 3000.

La API usa JWT y roles de usuario. El receptor común de eventos y los fixtures se habilitan en el entorno local autorizado.
El dashboard y la gestión de caja consultan los movimientos registrados en PostgreSQL. Reportes y configuración presentan datos de demostración.

## Pruebas
```powershell
npm run test:integraciones --prefix back
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ModeloCentral.ps1
```
La suite crea su propia red interna y PostgreSQL efímero, sin puertos publicados,
y los elimina al finalizar. No modifica el volumen del proyecto.

## Estructura
- `front/`: interfaz y cliente HTTP.
- `back/Finanzas/v2/`: módulo activo; se conserva el nombre de carpeta por compatibilidad.
- `database/local/sql/`: historial SQL, migración y seeds.
- `scripts/`: verificación aislada.
Los módulos antiguos de `back/Finanzas/` no se registran en AppModule.
