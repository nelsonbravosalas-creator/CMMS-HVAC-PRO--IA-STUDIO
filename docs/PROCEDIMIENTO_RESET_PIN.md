# Procedimiento de reset de PIN — CMMS HVAC PRO

Los PIN se guardan sólo como hash Argon2 (`users.pin_hash`). No se pueden
recuperar: sólo se reemplazan. Todo PIN es de **exactamente 6 dígitos**
(`server/vercel/security.ts` → `isValidCredential`).

No escriba PIN reales en este archivo, en commits, issues ni chats.

## Elegir el caso

| Situación | Caso |
|---|---|
| Hay al menos un administrador que puede entrar | A — reset desde la app |
| Nadie puede entrar como administrador en producción | B — bootstrap de administrador |
| El usuario conoce su PIN y quiere cambiarlo | C — autoservicio |
| Ambiente local / pruebas | D — usuarios demo |
| "Correo o PIN incorrecto" con el PIN correcto tras varios intentos | E — desbloqueo por rate limit |

---

## Caso A — Un administrador resetea el PIN de otro usuario

1. Iniciar sesión como administrador.
2. Ir a **Usuarios**, abrir el usuario y escribir un PIN de 6 dígitos en **Nuevo PIN (opcional)**.
3. Guardar. El servidor guarda el hash (`server/vercel/handlers/users.ts`,
   `pin_hash = COALESCE(EXCLUDED.pin_hash, users.pin_hash)`); si el campo queda vacío, el PIN anterior se mantiene.
4. Entregar el PIN al usuario por un canal distinto al correo (teléfono o en persona) y pedirle que lo cambie (Caso C).

## Caso B — Recuperar acceso de administrador en producción (bootstrap)

Lógica: `scripts/db/parametric-seed.ts`. Sólo actúa cuando `VERCEL=1` o
`NODE_ENV=production`. Si el correo ya existe, **reemplaza su PIN**, lo deja
activo como `administrador`, borra sus asignaciones de cliente, cambia su nombre a
"Administrador QA", marca `requiere_cambio_pin = true` y revoca sus sesiones.

Requisitos: correo real (no `@cmms.local`) y PIN de 6 dígitos.

### B.1 — Desde la máquina del responsable (sin login)

**Verificación previa obligatoria.** `db:bootstrap` ejecuta `resetApplicationData`
(TRUNCATE de todas las tablas operacionales) si la base no tiene registrada la
migración `2026-07-24-fresh-start-v1`, y borra informes sin OS si falta
`2026-08-05-order-reports-v1`. En el SQL Editor de Neon (producción):

```sql
SELECT id FROM cmms_one_shot_migrations ORDER BY id;
```

Deben aparecer **ambos** IDs. Si falta cualquiera, **no continuar**.

Ejecutar desde la raíz del repo, en una terminal propia. Los valores se escriben
en la terminal; no se guardan en archivos versionados.

```bash
export DATABASE_URL='<cadena postgres de Neon de producción>'
export NODE_ENV=production
export CMMS_BOOTSTRAP_ADMIN_EMAIL='<correo real del administrador>'
read -s -p "PIN 6 dígitos: " CMMS_BOOTSTRAP_ADMIN_PIN; echo; export CMMS_BOOTSTRAP_ADMIN_PIN
npm run db:bootstrap
unset CMMS_BOOTSTRAP_ADMIN_PIN CMMS_BOOTSTRAP_ADMIN_EMAIL DATABASE_URL
```

Resultado esperado: `Database bootstrap completed.`

> `db:bootstrap` también aplica migraciones de esquema idempotentes y desactiva
> las cuentas `@cmms.local`. Hacer un respaldo de Neon (branch o snapshot) antes de correrlo.

### B.2 — Vía Vercel (requiere un administrador que ya pueda entrar)

1. Vercel → Project → Settings → Environment Variables (Production): definir
   `CMMS_BOOTSTRAP_ADMIN_EMAIL` y `CMMS_BOOTSTRAP_ADMIN_PIN`.
2. Redeploy para que tomen efecto.
3. Con sesión de administrador, `POST /api/init-db` (máximo 3 por hora).

### B.3 — Cierre obligatorio

1. Entrar con el correo y PIN del bootstrap; la app pedirá cambiar el PIN.
2. Cambiarlo (Caso C).
3. **Borrar** `CMMS_BOOTSTRAP_ADMIN_PIN` (y `CMMS_BOOTSTRAP_ADMIN_EMAIL`) de Vercel y redeployar.
   Si quedan, cada bootstrap posterior vuelve a imponer ese PIN.
4. Volver a poner nombre y clientes del usuario en **Usuarios** si era una cuenta ya existente.

## Caso C — El usuario cambia su propio PIN

**Biometría → Cambio de PIN / Clave**: PIN actual, PIN nuevo (6 dígitos, distinto)
y confirmación. El servidor (`api/auth.ts`, acción `change-pin`) revoca todas las
sesiones y exige volver a entrar.

## Caso D — Usuarios demo en local

Sólo fuera de Vercel/producción. En `.env` local (no versionado):

```
CMMS_ENABLE_DEMO_USERS=true
CMMS_DEMO_PIN=<6 dígitos>
```

Después levantar el servidor (`server.ts` aplica el seed al iniciar) o correr
`npm run db:bootstrap` contra la base local. Los seis usuarios
`admin|supervisor|tecnico|contratista|cliente|visita@cmms.local` quedan con ese PIN.

## Caso E — Desbloqueo por rate limit

Límites de login (`api/auth.ts`): 5 intentos por correo+IP cada 15 min, 20 por IP
cada 15 min, 30 por correo por hora. Mientras dura el bloqueo, también el PIN
correcto falla.

- Opción simple: esperar a que expire la ventana (15 min o 1 h).
- Opción inmediata (SQL en Neon, borra todos los contadores de login):

```sql
DELETE FROM cmms_rate_limits WHERE key LIKE 'auth-%';
```

## Verificación

- Login con el PIN nuevo responde 200 y entra a la app.
- Consulta SQL: `SELECT correo, perfil, activo, pin IS NULL AS sin_pin_plano FROM users WHERE LOWER(correo) = LOWER('<correo>');`
  → `activo = true`, `sin_pin_plano = true`.
- En `audit_logs` aparece `auth.login` con `success` o `auth.credential_changed`.
