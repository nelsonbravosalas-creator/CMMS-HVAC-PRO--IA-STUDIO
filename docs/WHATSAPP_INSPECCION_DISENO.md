# Inspección por WhatsApp + Editor de imágenes con cotas — Diseño técnico

**Versión:** 1.1 (piloto, corregida tras QA) · **Fecha:** 2026-12-15 · **Estado:** propuesto, con prototipo en este mismo cambio

## 0. Resumen

El inspector abre y completa un informe de inspección desde WhatsApp, sin entrar a la aplicación. Escribe al número fijo de la empresa el folio de la Orden de Servicio (OS), indica el TAG del equipo y el bot le hace preguntas una a una. Responde con texto, voz o fotos. Al final revisa un resumen y cierra la inspección en el chat. El informe queda en la aplicación, marcado con origen WhatsApp, listo para revisar, anotar fotos con cotas, firmar y finalizar.

WhatsApp es **un canal de entrada adicional** hacia el mismo backend y las mismas tablas. No sustituye la app ni cambia las reglas de cierre y firma.

## 1. Alcance

| Incluido en el piloto | Fuera del piloto (fase 2) |
|---|---|
| Webhook de Meta WhatsApp Cloud API (verificación GET y mensajes POST firmados) | Plantillas de aviso proactivo ("tienes una OS asignada") |
| Vínculo teléfono → usuario → clientes | Autogestión del vínculo por el propio usuario |
| Flujo de 5 preguntas sobre el informe HVAC existente | Plantillas de checklist configurables por cliente |
| Texto, botones, voz (transcripción) e imágenes | Video y documentos PDF |
| Confirmación obligatoria de lo dictado por voz | Firma del cliente en WhatsApp |
| Resumen, edición de una respuesta y cierre en chat | Cola asíncrona y reintentos de envío |
| Bitácora de mensajes e idempotencia | Almacenamiento de fotos en storage de objetos |
| Indicador "Origen WhatsApp" en la app | Vista de conversación completa dentro de la app |
| Editor de imágenes con cotas en la galería del informe | Medición automática por visión artificial |

## 2. Modelo de datos real que se reutiliza

Las tablas operativas (`reports`, `ordenes_servicio`) son JSONB sincronizadas (`uuid_sync`, `data`, `updated_at`, `cliente_id`); `assets` y `users` tienen columnas planas. El bot escribe en ellas con el mismo formato que la app, para que la sincronización incremental (`updated_at`) las baje a los dispositivos sin cambios en el cliente.

| Concepto de negocio | Tabla | Campos usados por el bot |
|---|---|---|
| Plan / Orden de inspección | `ordenes_servicio` | `id` (folio OS), `uuid_sync`, `estado`, `cliente_id`, `sucursal_id` |
| Equipo inspeccionado | `assets` | `tag`, `nombre`, `marca`, `modelo`, `cliente_id`, `sucursal_id` |
| Informe de inspección | `reports` | `uuid_sync`, `id` (folio `INF-BOR-…`), `cliente_id`, `sucursal_id`, `orden_servicio_uuid`, `data` |
| Usuario / inspector | `users` + `user_clientes` | `uuid_sync`, `nombre`, `activo`, clientes asignados |

### 2.1 Forma real de `reports.data` (corrección QA)

La columna `reports.data` **no** contiene directamente el checklist: guarda el registro completo tal como lo envía la app, con el contenido del informe en un segundo nivel `data`:

```jsonc
{
  "id": "INF-BOR-ABC123", "uuid_sync": "…", "cliente_id": "…",
  "sucursal_id": "<igual al sucursal_id local de la OS>", "orden_servicio_uuid": "…",
  "creado_por": "<users.uuid_sync>", "updated_at": 1765800000000,
  "data": {
    "estado": "borrador", "status": "borrador",
    "generalData": { "cliente", "sucursal", "fecha", "tecnico": "<nombre del inspector>", "tipoServicio": "Preventivo", "folio" },
    "machineData": { "tipo", "tag", "marca", "modelo", "serie", "refrigerante", "capacidad", "voltaje" },
    "circuits": [ … ], "checklist": { "0": { … } }, "observaciones": "", "galeria": [],
    "firmas": { "tecnico": "" }, "origen": "whatsapp", "whatsapp": { … }
  }
}
```

`machineData` se llena desde `assets` porque `validateReportParent` exige el TAG para finalizar. La sucursal se toma como `COALESCE(data->>'sucursal_id', sucursal_id, data->'data'->'generalData'->>'sucursal')` de la OS, que es lo mismo que la app compara al abrir el informe.

### 2.2 Correspondencia de preguntas con `reports.data.data`

| # | Pregunta | Destino en `reports.data` | Validación |
|---|---|---|---|
| 1 | Inspección visual general: OK / OBS / FALLA (+ detalle si no es OK) | `checklist[0] = { status, findings, photos: [] }` | Estado obligatorio; detalle obligatorio si OBS/FALLA |
| 2 | Presiones circuito 1: baja y alta (psi) | `circuits[0].pb`, `circuits[0].pa` | Dos números, 0–700 psi, baja < alta |
| 3 | Consumos compresor 1: L1, L2, L3 (A) | `circuits[0].compressors[0].r/s/t` | Tres números, 0–500 A |
| 4 | Hallazgos y observaciones | `observaciones` | Texto libre, 3–2000 caracteres |
| 5 | Fotos de evidencia (enviar y luego LISTO) | `galeria[] = { src, desc }` | Máx. 3 fotos, JPEG/PNG/WebP, máx. 160 KB c/u y 700 KB en total |

El índice `0` del checklist corresponde a "Inspección visual general", el primer ítem de `CHECKLIST_ITEMS` en `src/pages/EditorInforme.tsx`, que indexa el checklist por posición.

Además el bot agrega metadatos de trazabilidad:

```jsonc
"origen": "whatsapp",
"whatsapp": {
  "telefonoHash": "<sha256 con pepper>",
  "usuarioId": "<users.uuid_sync>",
  "iniciadoAt": "ISO-8601",
  "cerradoEnChatAt": "ISO-8601 | null",
  "requiereRevision": true,
  "respuestas": [
    { "pregunta": 2, "fuente": "voz", "transcripcion": "baja 118 alta 310", "valor": { "pb": "118", "pa": "310" }, "at": "ISO-8601" }
  ]
}
```

### 2.3 Tablas nuevas

```sql
-- Vínculo de teléfonos autorizados (lista blanca)
CREATE TABLE IF NOT EXISTS cmms_wa_contactos (
  telefono     TEXT PRIMARY KEY,          -- E.164 sin '+', ej. 56912345678
  user_id      TEXT NOT NULL,             -- users.uuid_sync
  activo       BOOLEAN NOT NULL DEFAULT true,
  created_at   BIGINT NOT NULL,
  updated_at   BIGINT NOT NULL
);

-- Estado de conversación (una sesión activa por teléfono)
CREATE TABLE IF NOT EXISTS cmms_wa_sesiones (
  telefono     TEXT PRIMARY KEY,
  estado       JSONB NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1, -- control optimista de concurrencia
  updated_at   BIGINT NOT NULL,
  expires_at   BIGINT NOT NULL,
  lock_until   BIGINT                      -- lease exclusivo por teléfono (30 s)
);

-- Bitácora e idempotencia
CREATE TABLE IF NOT EXISTS cmms_wa_mensajes (
  message_id   TEXT PRIMARY KEY,          -- wamid de Meta o id local de salida
  telefono_hash TEXT NOT NULL,
  direccion    TEXT NOT NULL CHECK (direccion IN ('in','out')),
  tipo         TEXT NOT NULL,
  cuerpo       TEXT,
  report_uuid  TEXT,
  estado       TEXT NOT NULL DEFAULT 'done', -- 'processing' | 'done'
  locked_until BIGINT,                       -- permite reprocesar si la función murió
  created_at   BIGINT NOT NULL
);
```

En la bitácora se guarda el hash del teléfono, no el número. El número en claro solo vive en `cmms_wa_contactos` y `cmms_wa_sesiones` (es la clave para responder).

## 3. Máquina de estados de la conversación

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> ESPERA_TAG: folio OS válido y abierto
  IDLE --> IDLE: folio inválido / AYUDA
  ESPERA_TAG --> PREGUNTA: TAG válido en cliente y sucursal de la OS (crea informe borrador)
  PREGUNTA --> CONFIRMA_VOZ: respuesta por audio
  CONFIRMA_VOZ --> PREGUNTA: NO (repetir)
  CONFIRMA_VOZ --> PREGUNTA: SI (guarda y avanza)
  PREGUNTA --> PREGUNTA: texto válido (guarda y avanza)
  PREGUNTA --> RESUMEN: tras pregunta 5 (LISTO)
  RESUMEN --> PREGUNTA: EDITAR n (vuelve a resumen al terminar)
  RESUMEN --> IDLE: CERRAR (informe queda "cerrado en chat")
  PREGUNTA --> IDLE: CANCELAR (informe queda en borrador)
  ESPERA_TAG --> IDLE: CANCELAR
```

**Comandos globales** (en cualquier estado): `AYUDA`, `ESTADO`, `CANCELAR`. En el resumen: `EDITAR 1..5` y `CERRAR`.

**Expiración:** una sesión sin actividad por 12 h vence. El informe ya creado queda en borrador y se puede retomar escribiendo de nuevo el folio de la OS y el mismo TAG: el bot reanuda el informe borrador de ese equipo creado por WhatsApp en esa OS, en vez de crear otro.

## 4. Contrato del webhook

### 4.1 `GET /api/whatsapp` — verificación de Meta

- Parámetros: `hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`.
- Responde `200` con `hub.challenge` en texto plano si `hub.verify_token` coincide con `WHATSAPP_VERIFY_TOKEN` (comparación de tiempo constante). En otro caso `403`.

### 4.2 `POST /api/whatsapp` — mensajes entrantes

1. Valida `X-Hub-Signature-256 = sha256=HMAC(WHATSAPP_APP_SECRET, raw_body)` en tiempo constante. Si falla: `401`, sin procesar.
2. Rechaza cuerpos > 1 MB (`413`).
3. Recorre `entry[].changes[].value.messages[]`. Ignora `statuses` (confirmaciones de entrega).
4. Ordena los mensajes del lote por `timestamp` (Meta no garantiza el orden) y descarta los de más de 24 h.
5. Límite por teléfono: 30 mensajes por minuto (`consumeRateLimit`), **antes** de cualquier otra consulta.
6. **Idempotencia con lease:** el mensaje se reclama con `estado='processing'` y `locked_until = ahora + 60 s`. Solo se marca `done` al terminar. Si la función muere a mitad, el lease vence y el reintento de Meta lo vuelve a procesar.
7. Busca el teléfono en `cmms_wa_contactos` (activo) y el usuario activo. Si no existe: **silencio** (evita enumeración de números y costos) y solo se registra el hash.
8. **Serialización por teléfono:** toma un lease de 90 s (cubre el peor caso de una nota de voz: metadata + descarga + IA) identificado por un token; solo quien lo tomó puede liberarlo o guardar la sesión sobre `cmms_wa_sesiones` (un álbum de fotos llega como varios webhooks simultáneos). Reintenta 8 veces cada 400 ms; si no lo obtiene, libera el mensaje y responde `503` para que Meta reintente el lote.
9. Normaliza la entrada (texto, botón, audio, imagen) y la pasa al motor de conversación.
10. Guarda la sesión, libera el lease, envía las respuestas en secuencia por la Graph API y responde `200`.

Un error transitorio de base de datos o red **antes** de procesar libera el mensaje y responde `503` (Meta reintenta). Si un mensaje del lote se difiere, el lote se corta ahí para no desordenar la conversación. Un error interno del motor durante el procesamiento no reintenta (evita bucles): marca el mensaje `done`, registra el error y avisa "No pude procesar tu mensaje, intenta de nuevo".

**Cuerpo crudo para la firma:** en Express, `express.json({ verify })` guarda `req.rawBody` solo para `/api/whatsapp*`. En Vercel, el handler lee el stream sin tocar `req.body` (el parseo de `@vercel/node` es perezoso). Esto debe verificarse en un despliegue Preview antes del piloto.

### 4.3 `GET|POST /api/whatsapp/contacts` — administración de la lista blanca

Requiere sesión de la app con rol `administrador` (global en este sistema) y origen confiable (anti-CSRF). `GET` lista los vínculos; `POST { telefono, userId, activo }` crea o actualiza uno. El usuario debe existir, estar activo y no eliminado. Cada cambio queda en `audit_logs` (solo los 4 últimos dígitos del teléfono).

**Enrutamiento:** para respetar el límite de funciones de Vercel y la regla del proyecto (6 funciones agrupadas por dominio, verificada por `tests/security-regression.test.mjs`), `/api/whatsapp` y `/api/whatsapp/contacts` se reescriben a `api/communications.ts?handler=whatsapp|whatsapp-contacts`. La lógica vive en `server/whatsapp/`.

### 4.4 Variables de entorno

| Variable | Uso |
|---|---|
| `WHATSAPP_VERIFY_TOKEN` | Token de verificación del webhook (aleatorio, ≥ 32 caracteres) |
| `WHATSAPP_APP_SECRET` | Secreto de la app de Meta para validar la firma |
| `WHATSAPP_ACCESS_TOKEN` | Token del sistema para enviar mensajes y descargar media |
| `WHATSAPP_PHONE_NUMBER_ID` | ID del número fijo emisor |
| `WHATSAPP_GRAPH_VERSION` | Opcional, por defecto `v21.0` |
| `GEMINI_API_KEY` | Ya existe. Transcripción de voz y extracción de valores |
| `WHATSAPP_AI_MODEL` | Opcional, por defecto `gemini-2.0-flash` (el mismo que usa el OCR actual) |

Sin `WHATSAPP_APP_SECRET` el endpoint responde `503`: nunca se aceptan mensajes sin firma. Solo en desarrollo local (`NODE_ENV` distinto de `production`) se puede desactivar con `WHATSAPP_ALLOW_UNSIGNED=1`.

## 5. Voz y extracción de valores

1. Audio entrante (`audio/ogg; codecs=opus`, máx. 16 MB según Meta; el piloto acepta hasta 5 MB ≈ 5 min).
2. Descarga: el `media-id` debe ser numérico; `GET /{media-id}` → URL temporal → descarga con el token. La URL se valida con `new URL()`: `https`, puerto 443, sin credenciales y host exacto o subdominio de `fbcdn.net`, `whatsapp.net`, `fbsbx.com` o `facebook.com`. Sin seguir redirecciones (el token nunca va a otro host), con timeout de 10 s, tope de bytes leído en streaming (no se confía en `Content-Length`) y verificación del tipo real por los primeros bytes, también para audio.
3. Transcripción con Gemini (audio en línea, instrucción: transcribir literal en español de Chile, sin interpretar).
4. Extracción: **primero un parser determinista** (números con coma o punto, palabras clave "baja/alta", "L1/L2/L3", "ok/observación/falla"). Solo si no alcanza, se pide a Gemini un JSON estricto y se vuelve a validar con las mismas reglas.
5. **Siempre** se muestra al inspector lo entendido y se pide `SI` / `NO` antes de guardar una respuesta que vino por voz.
6. Se guarda la transcripción, el valor final y la fuente en `data.whatsapp.respuestas` para auditoría. El audio original no se almacena en el piloto (ver §9, decisión D-4).

Si Gemini no está disponible (sin clave, cuota o error), el bot responde: "No pude transcribir el audio, por favor escríbelo". El flujo por texto nunca depende de la IA.

## 6. Fotos

- Imagen entrante → descarga por el mismo mecanismo seguro → validación de tipo real por cabecera de bytes (JPEG/PNG/WebP) y tamaño (≤ 5 MB).
- Se guarda en `galeria` como data-URL (igual que hoy en la app) con `desc` = pie de foto de WhatsApp o "Evidencia WhatsApp".
- **Corrección QA:** el push de la app rechaza solicitudes de más de 1 MiB y el informe completo viaja en un solo registro. Por eso el piloto acepta **máx. 3 fotos, 160 KB cada una y 700 KB de galería en total** (3 × 160 KB en base64 ≈ 660 KB), verificado de forma atómica en el `UPDATE`. Las fotos HD de WhatsApp superan ese peso: el bot pide reenviarlas en calidad estándar.
- Fase 2: mover a storage de objetos con URL firmada, como describe §7.6 de `REGLAS_DE_NEGOCIO.md`.

## 7. Cierre y reglas de negocio

- **CERRAR en el chat** deja el informe con `data.estado = "borrador"`, `data.whatsapp.cerradoEnChatAt` con fecha y `requiereRevision = true`. El bot entrega el folio y un enlace a la app.
- La **finalización formal** (firma del técnico, folio definitivo `INF-AA-…`) sigue en la app, porque `canCloseOrder` exige informes finalizados y la OS exige firmas de técnico y cliente.
- El bot **no** abre ni modifica OS cerradas o firmadas, ni informes ya finalizados.
- El TAG debe pertenecer al mismo `cliente_id` y `sucursal_id` de la OS.
- El usuario debe tener asignado el cliente de la OS (`user_clientes`; el administrador es global) y permiso `canWriteResource(perfil, 'reports', 'insert')`, la misma regla del servidor (excluye `cliente` y `visita`).
- OS que admiten informes del bot: `abierto`, `en_progreso`, `completado`. Se revalida en **cada** escritura (respuesta, foto, cierre), por si la OS se cerró durante la conversación.
- Al guardar desde la app se conservan `origen` y `whatsapp`; al finalizar, `requiereRevision` pasa a `false`.

## 8. Cambios en la aplicación

1. **Insignia "Origen WhatsApp · pendiente de revisión"** en el editor de informe cuando `data.origen === "whatsapp"` y `requiereRevision`. Al finalizar en la app se limpia `requiereRevision`.
2. **Editor de imágenes con cotas** (§10) en la galería del informe.

## 9. Decisiones y riesgos

| ID | Decisión / riesgo | Resolución |
|---|---|---|
| D-1 | Proveedor | Meta WhatsApp Cloud API directo: sin intermediario, menor costo. Twilio queda como alternativa si se necesita soporte comercial. |
| D-2 | Procesamiento síncrono en la función | Aceptado para el piloto (timeouts de 15 s a Gemini y 10 s a Graph). Meta reintenta y la idempotencia evita duplicados. Fase 2: cola con `waitUntil` o worker. |
| D-3 | Estado al cerrar en chat | `borrador` + `cerradoEnChatAt` (§7). Mantiene el valor legal de la firma en la app. |
| D-4 | Audio original | No se guarda en el piloto (privacidad y tamaño). Se guarda la transcripción confirmada. |
| D-5 | Ventana de 24 h de Meta | El inspector siempre inicia la conversación, así que no se necesitan plantillas en el piloto. |
| R-1 | Sin cobertura en obra | WhatsApp encola en el teléfono y entrega al recuperar señal. Se descartan mensajes de más de 24 h. La app offline sigue siendo la contingencia. |
| R-2 | Suplantación con teléfono ajeno | Lista blanca, usuario activo, bitácora. Fase 2: PIN para CERRAR. |
| R-3 | Mensajes concurrentes (álbum de fotos) | Control de versión en la sesión, con un reintento. Las fotos se agregan con operación atómica sobre el JSON del informe. |
| R-4 | Interpretación errónea de voz | Confirmación obligatoria y validación de rangos. |
| R-5 | Datos personales en un tercero (Meta, Google) | Informar a los clientes. Minimizar lo que se envía a la IA: solo el audio, sin datos del cliente. |
| R-6 | Tamaño del JSONB por fotos en base64 | Límite de 6 fotos y 5 MB. Migrar a storage en fase 2. |
| R-7 | Límite de funciones de Vercel (plan Hobby: 12) | Sin función nueva: se despacha desde `api/communications.ts` (se mantienen 6). `maxDuration` de 60 s para esa función. |
| R-8 | Escritura simultánea app ↔ bot | La sincronización es LWW por `updated_at` sin merge por campo. Si el inspector edita en la app un informe mientras responde por WhatsApp, gana la última escritura. Regla operativa del piloto: no abrir en la app un informe mientras se está capturando por WhatsApp. Fase 2: merge por ruta JSON. |
| R-9 | Pull limitado a 200 filas por tabla | Riesgo previo del sistema (no lo introduce el bot): el cursor `lastSync` usa el reloj del cliente. Documentado; el bot siempre escribe `updated_at` creciente. |

## 10. Editor de imágenes con cotas

### 10.1 Funciones

| Herramienta | Comportamiento |
|---|---|
| Cota | Línea con extremos y etiqueta de longitud. Con calibración muestra la medida en mm/cm/m; sin calibración muestra el texto que escriba el usuario. |
| Calibrar | El usuario traza una línea sobre un objeto de medida conocida e ingresa su largo real. Se calcula la escala (unidades por píxel de la imagen original). |
| Flecha | Línea con punta. |
| Círculo | Elipse inscrita en el rectángulo arrastrado. |
| Rectángulo | Marco. |
| Texto | Etiqueta con fondo para legibilidad. |
| Color y grosor | 5 colores de alto contraste y 3 grosores. |
| Deshacer / Rehacer / Borrar todo | Historial en memoria. |

### 10.2 Reglas

- **La foto original nunca se sobrescribe.** Se guarda `srcOriginal` (original), `anotaciones` (JSON vectorial en coordenadas de la imagen original, con versión de esquema) y `src` (imagen aplanada para PDF y vista).
- Volver a abrir el editor carga el original y las anotaciones: todo sigue editable.
- Las coordenadas se guardan en píxeles de la imagen original, independientes del tamaño de pantalla.
- La imagen aplanada se exporta como JPEG 0,8 con lado mayor de máx. 1600 px, para no exceder el límite de 1 MiB del push. Guardar original y aplanada duplica el peso de esa foto: conviene anotar pocas fotos por informe hasta migrar a storage de objetos.
- La medida calibrada solo es válida si el objeto de referencia está en el mismo plano y a la misma distancia que lo medido. El editor muestra esta advertencia al calibrar y las cotas indican "≈".
- Funciona con mouse, lápiz y dedo (Pointer Events), sin dependencias nuevas (Canvas 2D nativo).
- Solo lectura si el informe está finalizado o la OS cerrada.

### 10.3 Esquema de anotaciones

```ts
interface ImageAnnotations {
  version: 1;
  width: number;  height: number;          // tamaño de la imagen original
  scale?: { unitsPerPx: number; unit: 'mm' | 'cm' | 'm' };
  shapes: Array<
    | { id: string; type: 'dimension'; x1: number; y1: number; x2: number; y2: number; color: string; stroke: number; label?: string }
    | { id: string; type: 'arrow' | 'rect' | 'ellipse'; x1: number; y1: number; x2: number; y2: number; color: string; stroke: number }
    | { id: string; type: 'text'; x1: number; y1: number; text: string; color: string; stroke: number }
  >;
}
```

## 11. Plan de pruebas

| Tipo | Casos |
|---|---|
| Unitarias del motor (`tests/whatsapp-engine.test.ts`) | Flujo feliz completo; folio inexistente; OS cerrada; TAG de otra sucursal; respuesta inválida y reintento; voz con SI y con NO; EDITAR n desde resumen; CANCELAR; comandos AYUDA/ESTADO; máximo de fotos; expiración de sesión; reanudar informe borrador |
| Unitarias del parser | Números con coma decimal, "ciento dieciocho" (no soportado → pide repetir), unidades, orden L1/L2/L3, presiones invertidas |
| Unitarias de seguridad | Firma HMAC válida/ inválida/ ausente; verify token; URL de media fuera de lista blanca; tipo de imagen falso |
| Unitarias del editor | Cálculo de escala y longitud; conversión de coordenadas pantalla ↔ imagen; serialización |
| Integración (manual) | Número de prueba de Meta → webhook en preview de Vercel → informe visible en la app tras sincronizar |
| Campo | 1 cliente, 2 inspectores, 2 semanas: tiempo por inspección, % respuestas corregidas, errores de voz |

## 12. Puesta en marcha del piloto

1. Crear app en Meta for Developers, producto WhatsApp, número de prueba.
2. Configurar variables (§4.4) en Vercel (Preview primero).
3. Desplegar; registrar webhook `https://<dominio>/api/whatsapp`, suscribir el campo `messages`.
4. Vincular teléfonos de inspectores con `POST /api/whatsapp/contacts` (sesión de administrador).
5. Prueba de humo: escribir `AYUDA` al número.
6. Pasar a número productivo verificado de la empresa.

## 13. Registro de QA

### 13.1 QA del plan (revisor independiente, modelo Sonnet)

| # | Hallazgo | Severidad | Resolución |
|---|---|---|---|
| 1 | `reports.data` es el registro completo envuelto, no el contenido directo | Alta | Corregido (§2.1) y aplicado en `store.ts` |
| 2 | Faltaban `machineData` y `generalData` (el TAG es obligatorio para finalizar) | Alta | El bot los llena desde `assets` y el usuario |
| 3 | Fotos base64 superan el límite de 1 MiB del push | Alta | 3 fotos, 160 KB c/u, 700 KB en total (§6) |
| 4 | Pull limitado a 200 filas y cursor con reloj del cliente | Alta (previo) | Documentado como R-9; fuera del alcance del piloto |
| 5 | Sobrescritura LWW app ↔ bot | Alta | Documentado como R-8 con regla operativa |
| 6 | La idempotencia "insertar antes de procesar" perdía mensajes | Alta | Lease `processing`/`done` con vencimiento (§4.2) |
| 7 | Cuerpo crudo para HMAC en Express y Vercel | Alta | `verify` en Express; stream en Vercel (§4.2) |
| 8 | SSRF y fuga del token en descarga de media | Alta | Validación completa de URL, sin redirecciones, tope en streaming (§5) |
| 9 | Lista de roles duplicada | Media | Se usa `canWriteResource` |
| 10 | Estados reales de la OS | Media | `abierto`, `en_progreso`, `completado` (§7) |
| 11 | Folio OS ambiguo entre clientes | Media | Búsqueda acotada a los clientes del usuario; si hay más de una coincidencia, no se elige |
| 13 | Tablas nuevas fuera del bootstrap | Media | `ensureWhatsAppSchema` en `bootstrap.ts` y en el handler |
| 14 | Duración de la función | Media | `maxDuration: 60` |
| 15 | Respuesta a números no autorizados | Media | Silencio + rate limit previo |
| 16 | §4.3 contradictorio (el administrador es global) | Media | Corregido |
| 17–20 | Índices, prompt injection, casos borde, `updated_at` | Baja | Validación de la salida de IA con el parser; revalidación de la OS en cada escritura; `updated_at` siempre creciente |

### 13.2 QA del código — backend (revisor independiente, modelo Sonnet)

| # | Hallazgo | Severidad | Resolución |
|---|---|---|---|
| 1 | Error transitorio de BD tras reclamar el mensaje lo dejaba en `processing` con respuesta 200 (mensaje perdido) | Media | Se libera el mensaje y se responde 503 |
| 2 | Un mensaje diferido se reintentaba después de los siguientes (orden roto) | Media | El lote se corta en el primer diferido |
| 3 | Lease de 30 s menor que el peor caso; liberación incondicional | Media | Lease de 90 s con token; guardar/liberar solo con el token propio; aviso al usuario si la sesión cambió |
| 4 | Reasignar un teléfono conservaba la sesión del usuario anterior (otro cliente) | Media | Se borra la sesión en cada cambio del vínculo y se revalida el cliente en cada escritura |
| 5 | Confirmación por voz ("sí, correcto") no se reconocía y podía guardarse como observación | Media | `parseConfirmation` para texto y audio en la confirmación |
| 6 | Informe eliminado dejaba al usuario en un error repetido | Baja | Se trata como no editable y se reinicia la sesión |
| 7 | Criterio de borrador distinto entre lecturas y escrituras (`offline_draft`) | Baja | Unificado: editable salvo finalizado/firmado/bloqueado |
| 8 | Tope por foto incoherente con el total de la galería | Baja | 160 KB por foto |
| 9 | Sin salida visible al equivocar la OS; "hola" se buscaba como folio | Baja | Mensaje con CANCELAR; un folio sin prefijo debe tener dígitos |
| 10 | Con detalle pendiente, un botón de estado se guardaba como hallazgo | Baja | El nuevo estado reemplaza al anterior |
| 11 | Reacciones generaban respuestas innecesarias | Baja | Se ignoran sin responder |
| 12 | LWW con la app | Baja | Ya documentado como R-8 |

### 13.3 QA del código — editor de cotas (revisor independiente, modelo Haiku, con prueba real en Chromium)

| # | Hallazgo | Severidad | Resolución |
|---|---|---|---|
| 1 | Multitouch: un segundo dedo alteraba la cota en curso | Media | Se sigue un solo puntero (`pointerId`); verificado en navegador |
| 2 | Guardar con un formulario de cota abierto descartaba la cota sin aviso | Media | Guardar deshabilitado mientras hay una cota pendiente |
| 3 | "1.200" al calibrar se leía como 1,2 (escala 1000 veces errónea) | Media | `parseRealLength`: se rechaza el separador de miles ambiguo |
| 4 | Cerrar (X o Escape) descartaba cambios sin preguntar | Media | Confirmación "Descartar / Seguir editando" |
| 5 | Re-render completo en cada movimiento | Media | El buffer del canvas solo se redimensiona si cambia el tamaño |
| 6 | Canvas sin tope de altura fuera del layout de la app | Baja | Contenedor con `overflow-hidden` y canvas absoluto |
| 7 | PNG con transparencia quedaba negro al exportar a JPEG | Baja | Fondo blanco antes de dibujar |
| 8 | Comentario de 1 MiB | Baja | Correcto: es el límite del push `/api/sync`, no el de `express.json` |
| 9 | Foco al abrir el diálogo | Baja | El diálogo recibe el foco al abrirse |

Verificación en navegador (Playwright + Chromium, componente real): 47 comprobaciones pasan, entre ellas coordenadas exactas con DPR 1 y 2, escala calibrada, exportación a 1600 px, original intacto, re-edición sin duplicar, redimensionado de ventana, solo lectura, Guardar deshabilitado con una cota pendiente, confirmación al cerrar y rechazo de "1.200". Prueba multitouch: la cota queda de (100,100) a (300,311), como corresponde.
