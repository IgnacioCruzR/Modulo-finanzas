# Backend - Finanzas

Modelo central de seis tablas. Contratos y configuración en [API activa](Finanzas/v2/README.md).
Aprobar ejecuta en una transacción; sin cuotas ni nóminas. Los modelos siguientes son históricos.

## Documentación del modelo anterior (referencia)

El contenido siguiente se conserva para el trabajo previo del equipo. Sus
entidades y rutas no se registran en la API v2 y su Compose no se usa con la base
actual. Para arrancar Finanzas usa el Compose de la raíz. [Guía de Docker Compose](../database/local/USO_LOCAL.md#base-compartida-del-profesor-neon)
No ejecutar los scripts de creación históricos sobre la base v2.


## 1. Requisitos

| Herramienta | Para qué | Versión sugerida |
|---|---|---|
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | Opción A (API + PostgreSQL en contenedores) | Última estable |
| [Node.js](https://nodejs.org/) | Opción B (ejecutar sin Docker) | 20 LTS o superior |
| Git | Clonar el repositorio | — |
| [DBeaver](https://dbeaver.io/) o pgAdmin | Opcional, para ver las tablas | — |

## 2. Estructura del backend del proyecto

```
back/
├── Finanzas/
│    ├── dto/
│    │    └── finanzas.dto.ts        # Validación de los datos de entrada
│    ├── sql/
│    │    └── schema_datos.sql      # Crea esquema, tablas y datos iniciales
│    ├── finanzas.entities.ts   # Entidades (Cliente, MetodoPago, Factura, Pago)
│    ├── finanzas.controller.ts # Rutas HTTP
│    ├── finanzas.service.ts    # Lógica de negocio y acceso a datos
│    └── finanzas.module.ts
├── main.ts                    # Arranque: CORS y validación global
├── app.module.ts              # Módulo raíz y conexión TypeORM a PostgreSQL
├── Dockerfile                     # Imagen de la API
└── README.md
```

## 3. Variables de entorno

La configuración se lee desde un archivo `.env` en la raíz del proyecto. **Este archivo contiene credenciales: nunca se sube a Git** (verifica que `.env` esté en el `.gitignore`).



## 4.Conexión a la base de datos

Sirve para desarrollar con recarga automática o para conectarse a la **base de datos de AWS** del curso.

1. Instala dependencias:
   ```bash
   npm install
   ```
2. Completa tu `.env` con los datos de conexión (host, usuario, contraseña, esquema asignado). Para AWS usa `DB_SSL=true`.
3. Asegúrate de que el esquema y las tablas existan.
4. Inicia la API:
   ```bash
   npm run start:dev      # desarrollo, con recarga automática
   # o bien:
   npm run build && npm run start:prod
   ```

```env
DB_HOST=localhost
DB_PORT=5432
DB_NAME=#####
DB_USER=#####
DB_PASSWORD=#####
DB_SCHEMA=finanzas
DB_SSL=true
```
> **Nota de seguridad:** no subas `.env` al repositorio ni compartas credenciales por chats públicos. Cada integrante debe crear su propio `.env` local a partir de `.env.example`.

## Registro de egresos del modelo anterior

La API expone `GET /payments/obligations`, `GET /payments/summary`, `GET /payments`,
`GET /payments/:id` y `POST /payments`. El POST requiere el encabezado
`Idempotency-Key` (UUID) y registra el movimiento, el pago y el saldo dentro de una
transacción PostgreSQL. Estas rutas usan tablas nuevas y separadas de las facturas
de clientes existentes.

Antes de activar `VITE_PAYMENTS_MODE=api` en el frontend, revisa y aplica
manualmente `database/migrations/20261023_outgoing_payments.sql` en el esquema
`finanzas`, y carga obligaciones reales desde Compras o Recursos Humanos. La
migración no se ejecuta al iniciar la API y no incorpora datos ficticios.

Las rutas financieras están protegidas con JWT y control de roles. `POST /auth/login`
permanece público y los usuarios de prueba se crean automáticamente si la tabla
`finanzas.usuario_seguridad` está vacía. En producción configure `JWT_SECRET`
y no utilice las claves ni credenciales de desarrollo.
