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

CRM se autentica con su `X-Api-Key`. El modo simulado de desarrollo y pruebas admite el JWT de un usuario `ADMIN` en un entorno expresamente habilitado. [Configuración de autenticación](AUTENTICACION_SERVICIOS_ERP.md)

| HTTP | Resultado |
| --- | --- |
| `201` | Notificación creada. Devuelve `id_evento` y `resultado` con `id_seguimiento_crm` y `fecha_recepcion`. |
| `200` | Reenvío equivalente. Devuelve el resultado del seguimiento original. |
| `400` | `FORMATO_INVALIDO` por JSON, campos o valores ajenos al contrato. |
| `401` | `NO_AUTENTICADO` por credencial ausente o inválida. |
| `403` | `NO_AUTORIZADO` por un servicio ajeno a CRM o por el modo simulado sin permisos. |
| `409` | `ID_EVENTO_REUTILIZADO` o `ID_SEGUIMIENTO_CRM_REUTILIZADO` por contenido incompatible. |
| `413` / `415` | Cuerpo demasiado grande o tipo de contenido no admitido. |
| `503` | `INBOX_NO_DISPONIBLE` o `CRM_NO_DISPONIBLE` si falta una migración. |

El Inbox deduplica el UUID por fuente y compara el instante de emisión y los datos. Un UUID distinto con el mismo `idSeguimientoCrm` y el mismo `payload` conserva una sola notificación, incluso si cambia el instante de emisión. La recepción y la notificación se confirman en la misma transacción. `accionRequerida` se muestra en la campana de Finanzas para revisión humana.

## Consulta y lectura en Finanzas

Las rutas internas requieren el JWT de la sesión activa de Finanzas con rol `ADMIN`. En la presentación se reutiliza la sesión de RRHH iniciada en LESGO.

| Método y ruta | Respuesta |
| --- | --- |
| `GET /api/finanzas/notificaciones/crm` | `200` con `{ notificaciones, siguiente, consulta_crm_no_disponible }`. Devuelve hasta 20 registros en orden descendente de ID. Pasa `siguiente` como `?antes_de=` para continuar. |
| `GET /api/finanzas/notificaciones/crm/{idSeguimientoCrm}` | `200` con el seguimiento o `404` si el ID es inexistente. |
| `POST /api/finanzas/notificaciones/crm/{idSeguimientoCrm}/lectura` | `200` con el seguimiento y su primera fecha de lectura para ese usuario o `404` si el ID es inexistente. |

Configura `CRM_SEGUIMIENTOS_BASE_URL` en Finanzas, por ejemplo `http://crm-api:3000` en la red del ERP. Al abrir la campana Finanzas consulta `GET /api/seguimientos` con la sesión del portal. CRM aplica sus propios permisos a esa sesión. Si la consulta falla, Finanzas sigue mostrando los eventos recibidos y distingue su último estado guardado del estado vigente.

Los seguimientos se combinan por ID. `estado_vigente` indica que `datos` se consultó en CRM. Un seguimiento consultado que todavía no tiene evento recibido lleva `id_evento`, `fecha_evento` y `fecha_recepcion` en `null`. La marca `leido_en` aplica a los eventos recibidos y se registra por usuario. Los datos del evento original se conservan para detectar reenvíos y conflictos.

La persistencia usa las tablas de Finanzas y requiere la migración `15_seguimientos_crm.sql` tras la `11_evento_inbox.sql`. [Arranque y migraciones locales](../database/local/USO_LOCAL.md)
