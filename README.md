# Copaques — Cuadre Diario de Caja (Multisede)

Aplicación web contable/operativa para las **9 sedes de Copaques** (materiales para construcción). Permite importar los archivos **Documento Venta Día** del ERP (`.xls`, `.xlsx`, `.csv`) independientemente del orden o variación de columnas entre cajeros, clasificar pagos por código de forma determinista, resolver facturas de pago mixto, registrar recibos de caja, notas crédito en efectivo y consignaciones a **Celta**, arrastrar automáticamente saldos pendientes, generar el **Informe Diario de Ventas en PDF** y consolidar el seguimiento de las 9 sedes para el receptor.

> Todos los cálculos de dinero y clasificaciones de formas de pago se ejecutan exclusivamente en código TypeScript determinista con pruebas unitarias (`src/core/`). Gemini se utiliza únicamente para generar hallazgos operativos sobre cifras ya calculadas.

---

## Supuestos adoptados

1. **Arrastre de diferencias**:
   - `diferencia > 0` (**PENDIENTE**): se arrastra automáticamente como `pendiente_anterior` del siguiente día de esa sede.
   - `diferencia < 0` (**SOBRANTE**): queda marcado en rojo para revisión del receptor y no descuenta automáticamente el efectivo a consignar del día siguiente (el arrastre es `0`).
   - `diferencia === 0` (**CUADRADO**).
2. **Primer día de operación**: si una sede no tiene cuadres anteriores, `pendiente_anterior` toma el valor `initial_pending_balance` configurado por el desarrollador en Administración (por defecto `$0`). Si el desarrollador edita el saldo inicial o alguien reabre y corrige un día anterior, los saldos de los días posteriores de esa sede se recalculan en cascada automáticamente.
3. **Almacenamiento en Railway**: como el disco de Railway es efímero, tanto los archivos Excel/CSV originales del ERP como el logo configurable de Copaques se almacenan en **PostgreSQL** (`erp_import_files` y `app_settings`).
4. **PDF ligero sin navegador sin cabeza**: el informe diario en PDF se genera en memoria en el servidor con `pdfkit` (cero Chromium/Puppeteer).

---

## Roles y permisos (validados en el servidor)

- **Cajero** (1 por sede): accede únicamente a su sede asignada. Importa Excel del ERP, reparte pagos mixtos, registra recibos, notas crédito y consignaciones, comenta, cierra el día, reabre días cerrados y descarga el PDF de sus informes.
- **Receptor**: visualiza las 9 sedes y el consolidado diario. Marca cada cuadre como **Revisado** o **Devuelto con cambios** (comentario obligatorio que reabre el día para corrección), comenta, reabre días, descarga PDFs y exporta el consolidado a Excel. No crea usuarios, no elimina registros y no descarga respaldos masivos.
- **Desarrollador (oculto)**: no aparece en listas de usuarios ni pantallas visibles a otros roles. Ingresa por el login normal usando `DEV_USERNAME` y `DEV_PASSWORD`. Es el único que gestiona usuarios/claves/sedes/saldos iniciales, edita el catálogo de formas de pago, configura el logo del PDF, descarga respaldos completos o filtrados (Excel/CSV), elimina/recupera/purga registros y consulta el registro de auditoría completo.

---

## Variables de entorno

Copia `.env.example` a `.env` para ejecución local y configúralas en el panel **Variables** de Railway en producción:

| Variable | Obligatoria | Descripción |
| --- | --- | --- |
| `DATABASE_URL` | Sí (Railway/Local) | Cadena de conexión PostgreSQL inyectada automáticamente por Railway al vincular el servicio PostgreSQL. |
| `PORT` | Automática | Puerto de escucha (Railway lo inyecta; local usa `3000`). El servidor siempre escucha en `0.0.0.0`. |
| `TZ` | Recomendada | `America/Bogota` |
| `SESSION_SECRET` | Sí en producción | Secreto aleatorio para firmar tokens de sesión (`openssl rand -hex 32`). |
| `DEV_USERNAME` | Sí en producción | Usuario del desarrollador oculto. Nunca quemar en el código. |
| `DEV_PASSWORD` | Sí en producción | Contraseña del desarrollador oculto (mínimo 8 caracteres). Se guarda con hash bcrypt. |
| `GEMINI_API_KEY` | Opcional | Clave de Google Gemini para hallazgos operativos. Si no se define o falla, el sistema sigue funcionando con normalidad. |
| `GEMINI_MODEL` | Opcional | Modelo Gemini a usar (por defecto `gemini-helium`). |

---

## Ejecución local

Requisitos: **Node.js >= 20** y **PostgreSQL 14+**.

```bash
# 1. Instalar dependencias
npm install

# 2. Configurar variables de entorno
cp .env.example .env
# Edita .env con tu DATABASE_URL, SESSION_SECRET, DEV_USERNAME y DEV_PASSWORD

# 3. Ejecutar pruebas unitarias (importación, mixtos, clasificación y casos reales)
npm test

# 4. Iniciar en modo desarrollo (Express + Vite en un solo puerto 3000)
npm run dev
```

Al iniciar con `DATABASE_URL`, el servidor ejecuta automáticamente las migraciones idempotentes de PostgreSQL (`src/db/autoMigrate.ts`) y al primer acceso crea el seed de las **9 sedes** (`Sika Center Llanogrande`, `Rionegro` y `Sede 3`…`Sede 9`) y el catálogo base (`99`, `98`, `97`, `96-2`, `96-4`).

---

## Despliegue paso a paso en Railway

1. **Crear proyecto en Railway**:
   - Ingresa a [railway.app](https://railway.app) → **New Project** → **Deploy from GitHub repo** y selecciona este repositorio.
2. **Agregar PostgreSQL**:
   - Dentro del mismo proyecto haz clic en **+ New** → **Database** → **Add PostgreSQL**.
3. **Vincular `DATABASE_URL`**:
   - En el servicio de la app web → pestaña **Variables** → añade `DATABASE_URL` referenciando `${{Postgres.DATABASE_URL}}`.
4. **Configurar variables de entorno**:
   - Agrega en **Variables**:
     - `NODE_ENV=production`
     - `TZ=America/Bogota`
     - `SESSION_SECRET=<cadena aleatoria de 64 caracteres hex>`
     - `DEV_USERNAME=<usuario desarrollador>`
     - `DEV_PASSWORD=<clave segura desarrollador>`
     - `GEMINI_API_KEY=<tu clave de Gemini>` *(opcional)*
     - `GEMINI_MODEL=gemini-helium` *(opcional)*
5. **Comandos de compilación y arranque**:
   - **Build Command**: `npm run build`
   - **Start Command**: `npm start`
   - **Healthcheck Path**: `/health`
6. **Primer ingreso y configuración**:
   - Abre la URL pública generada por Railway, inicia sesión con `DEV_USERNAME` / `DEV_PASSWORD`.
   - Ve a **Administración → Sedes y saldos** para ajustar nombres de las Sedes 3 a 9, bodegas del ERP y saldos pendientes iniciales.
   - Ve a **Administración → Usuarios** para crear el usuario del **Receptor** y el **Cajero** de cada sede.

---

## Lista de verificación de despliegue en Railway

- [ ] Servicio **PostgreSQL** aprovisionado y conectado vía `DATABASE_URL`.
- [ ] Variables `SESSION_SECRET`, `DEV_USERNAME`, `DEV_PASSWORD`, `TZ=America/Bogota` y `NODE_ENV=production` configuradas únicamente en Railway (nunca en el repositorio).
- [ ] `npm test` ejecutado y en verde (casos reales de Rionegro, Llanogrande y facturas mixtas).
- [ ] `npm run build` compila `dist/` sin errores de TypeScript.
- [ ] Endpoint `GET /health` responde HTTP `200` con `{"status":"ok"}`.
- [ ] Servidor escucha en `process.env.PORT` y `0.0.0.0`.
- [ ] Migraciones automáticas ejecutadas al iniciar y 9 sedes creadas en PostgreSQL.
- [ ] Login probado con desarrollador oculto, creación de cajero y receptor verificada, y comprobación de que el desarrollador no aparece en ninguna lista visible a otros roles.
- [ ] Importación de `.xls`, `.xlsx` y `.csv` verificada junto con la descarga de **Informe Diario PDF** y **Consolidado Excel**.
- [ ] Verificado que si `GEMINI_API_KEY` está vacía o falla, el cuadre de caja y el cierre continúan operando sin bloqueos.
