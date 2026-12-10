# Seguimientos administrativos de CRM

## Recepción

`POST /api/finanzas/integracion/crm/seguimientos` recibe `application/json` en UTF-8.

```json
{
  "id": "c0892d8b-c480-4940-936d-fa3db8b7a465",
  "source": "crm",
  "type": "seguimiento.creado",
  "occurredAt": "2026-11-29T21:55:00.000Z",
  "version": "1.0",
  "payload": {
    "idSeguimientoCrm": 17,
    "idInteraccion": 18,
    "idCliente": 1,
    "idEmpleado": 1,
    "fechaProgramada": "2026-11-30",
    "accionRequerida": "Coordinar con Finanzas",
    "estado": "pendiente"
  }
}
```

Todos los campos son obligatorios. `id` es un UUID, `occurredAt` es una fecha ISO 8601 con zona horaria y precisión de hasta milisegundos, y `fechaProgramada` es una fecha `YYYY-MM-DD`. Los cuatro identificadores del `payload` son enteros positivos seguros de JSON. `accionRequerida` y `estado` se conservan como texto y admiten hasta 2000 y 50 caracteres, respectivamente. El adaptador mapea `version` a la revisión ERP `1` y `estado` a `estado_crm`.

La rama usa JWT de usuario. La recepción exige rol `ADMIN` y el guard local existente, que requiere `APP_ENV=local` o `test`, `DB_NAME=erp_local`, un host de base local y `MOCK_AUTH_ENABLED=true`. El flag habilita la ruta de integración local y el JWT sigue siendo obligatorio. La autenticación entre servicios queda pendiente de la identidad ERP.

| HTTP | Resultado |
| --- | --- |
| `201` | Notificación creada. Devuelve `id_evento` y `resultado` con `id_seguimiento_crm` y `fecha_recepcion`. |
| `200` | Reenvío equivalente. Devuelve el resultado del seguimiento original. |
| `400` | `FORMATO_INVALIDO` por JSON, campos o valores ajenos al contrato. |
| `401` | `NO_AUTENTICADO` por JWT ausente o inválido. |
| `403` | `NO_AUTORIZADO` por rol insuficiente o entorno no habilitado. |
| `409` | `ID_EVENTO_REUTILIZADO` o `ID_SEGUIMIENTO_CRM_REUTILIZADO` por contenido incompatible. |
| `413` / `415` | Cuerpo demasiado grande o tipo de contenido no admitido. |
| `503` | `INBOX_NO_DISPONIBLE` o `CRM_NO_DISPONIBLE` si falta una migración. |

El Inbox deduplica el UUID por fuente y compara el instante de emisión y los datos. Un UUID distinto con el mismo `idSeguimientoCrm` y el mismo `payload` conserva una sola notificación, incluso si cambia el instante de emisión. La recepción y la notificación se confirman en la misma transacción. `accionRequerida` se muestra en la campana de Finanzas para revisión humana.

## Consulta y lectura en Finanzas

Las rutas internas requieren el JWT de la sesión activa de Finanzas con rol `ADMIN`. En la presentación se reutiliza la sesión de RRHH iniciada en LESGO.

| Método y ruta | Respuesta |
| --- | --- |
| `GET /api/finanzas/notificaciones/crm` | `200` con `{ notificaciones, siguiente }`. Devuelve hasta 20 registros en orden descendente de ID. Pasa `siguiente` como `?antes_de=` para continuar. |
| `GET /api/finanzas/notificaciones/crm/{idSeguimientoCrm}` | `200` con el seguimiento o `404` si el ID es inexistente. |
| `POST /api/finanzas/notificaciones/crm/{idSeguimientoCrm}/lectura` | `200` con el seguimiento y su primera fecha de lectura para ese usuario o `404` si el ID es inexistente. |

Cada notificación incluye `id_evento`, `fecha_evento`, `fecha_recepcion`, `datos` y `leido_en`. `datos.estado_crm` conserva lo recibido. `leido_en` empieza en `null` y se registra por usuario con el identificador de su JWT.

La persistencia usa las tablas de Finanzas y requiere la migración `15_seguimientos_crm.sql` tras la `11_evento_inbox.sql`. [Arranque y migraciones locales](../database/local/USO_LOCAL.md)
