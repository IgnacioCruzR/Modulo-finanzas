# Autenticación de servicios para recepción ERP y CRM

Finanzas reconoce el módulo a partir de su `X-Api-Key`. La clave otorga acceso al receptor y a los contratos de entrada de ese módulo. La fuente declarada en el cuerpo debe coincidir con la identidad obtenida de la clave.

| Variable privada en Finanzas | Fuente | Receptor | Tipos y versiones permitidos |
| --- | --- | --- | --- |
| `ERP_API_KEY_COMPRAS` | `compras` | `POST /api/finanzas/integracion/eventos` | `factura.validada` v1, `pago.solicitado` v1 |
| `ERP_API_KEY_ECOMMERCE` | `ecommerce` | `POST /api/finanzas/integracion/eventos` | `cobro.confirmado` v1 |
| `ERP_API_KEY_POSTVENTA` | `postventa` | `POST /api/finanzas/integracion/eventos` | `reembolso.solicitado` v1 |
| `ERP_API_KEY_CRM` | `crm` | `POST /api/finanzas/integracion/crm/seguimientos` | `seguimiento.creado`, versión externa `"1.0"` |

## Configuración local

Genera una clave distinta por módulo. Ejecuta este comando una vez por cada clave que necesites.

```powershell
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
```

Guarda cada valor en el `.env` privado de Finanzas y comparte con cada módulo únicamente su propia clave para que la use como `X-Api-Key`. Las claves admiten entre 32 y 128 caracteres de `A-Z`, `a-z`, `0-9`, guion o guion bajo. Una variable vacía deja inhabilitada la credencial de ese módulo. Si se repite una clave en dos variables, esa clave se rechaza. `.env.example` contiene solo los nombres y `.env` queda fuera de Git.

Cuando uses `scripts/Iniciar-Presentacion.ps1`, copia estas variables a `.env.presentacion`, que es el archivo que carga ese Compose. Reinicia la API al cambiar las claves. Los módulos deben enviar los cuerpos JSON definidos por el receptor correspondiente. [Eventos ERP](GUIA_INTEGRACION_EVENTOS_ERP.md) · [CRM](CONTRATO_INTEGRACION_CRM.md)

## Permisos y respuestas

- Una clave inválida, malformada o asignada a más de un módulo devuelve `401`, incluso si el pedido también trae un JWT válido.
- Un módulo autenticado que intente usar otro receptor o representar otra fuente recibe `403`. En el receptor ERP, un tipo o versión fuera de sus permisos también recibe `403`. CRM valida su contrato externo y responde `400` si sus campos son incompatibles.
- Las decisiones financieras y las demás rutas de usuario siguen usando JWT y roles. En cobros con tarjeta, la regla existente de Finanzas verifica por separado al autorizador de sistema.
- El modo simulado requiere JWT de usuario `ADMIN`, `MOCK_AUTH_ENABLED=true`, `APP_ENV=local` o `test`, y PostgreSQL local con `DB_NAME=erp_local`. Usa `MOCK_AUTH_ENABLED=false` para probar la autenticación de módulos.
