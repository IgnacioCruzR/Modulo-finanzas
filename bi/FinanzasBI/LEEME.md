# FinanzasBI (Power BI)

1. Copia `compose.bi.yaml` y `vistas_bi.sql` a la raíz del repo Modulo-finanzas.
2. Levanta la base:  `docker compose -f compose.yaml -f compose.bi.yaml up -d postgres`
3. Carga los datos y las vistas:
   `Get-Content seeders_finanzas.sql | docker compose exec -T postgres psql -U finanzas -d erp_local`
   `Get-Content vistas_bi.sql | docker compose exec -T postgres psql -U finanzas -d erp_local`
4. Abre `FinanzasBI.pbip` con Power BI Desktop.
5. Inicio > Actualizar. Credenciales: pestaña "Base de datos", usuario `finanzas` y la contraseña de tu `.env`.
   Si pregunta por cifrado, acepta la conexión sin cifrar (la base es local).
6. Para otro servidor o puerto: Transformar datos > Editar parámetros (`Servidor`, `BaseDatos`).
7. Archivo > Guardar como > `.pbix` si quieres un solo archivo.
