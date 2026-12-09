# Módulo Finanzas
React + TypeScript + Vite, NestJS + TypeORM y PostgreSQL 17.

## Modelo activo
Seis tablas internas en el esquema `finanzas`: `cuenta_cobrar`, `cuenta_pagar`,
`operacion_financiera`, `autorizacion_financiera`, `movimiento_financiero` y
`cuenta_financiera`. Sin cuotas ni nóminas. Una aprobación ejecuta inmediatamente
la operación dentro de una transacción; un rechazo no mueve caja.
La migración incremental 08 agrega tres tablas de integración: `factura_proveedor`,
`solicitud_pago` y `evento_outbox`.

- [Modelo y migración](docs/MODELO_CENTRAL.md)
- [API y contratos](back/Finanzas/v2/README.md)
- [Estándar y catálogo de eventos ERP](docs/CONTRATO_EVENTOS_ERP.md)
- [Guía de integración de eventos ERP](docs/GUIA_INTEGRACION_EVENTOS_ERP.md)
- [Auditoría y evidencia de US13](docs/AUDITORIA_US13.md)
- [Contrato de integración con Compras](docs/CONTRATO_INTEGRACION_COMPRAS.md): facturas
  validadas, solicitudes y resultados de pago, notificaciones (Outbox) y migración 08.
- [Arranque local](database/local/USO_LOCAL.md)

## Docker

Desde la raíz, ejecuta el script para levantar la API, el frontend y PostgreSQL local de Finanzas. RRHH se inicia desde su propio repositorio. [Configuración local](database/local/USO_LOCAL.md#presentación-con-rrhh)

```powershell
.\scripts\Iniciar-Presentacion.ps1
```

Frontend en `http://localhost:5179` y API en `http://localhost:5179/api/finanzas`.

La API usa JWT y roles de usuario. El receptor común de eventos y los fixtures se habilitan en el entorno local autorizado.
Dashboard, reportes y configuración conservan sus demostraciones. Gestión de caja
usa la API y PostgreSQL.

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
