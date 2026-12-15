# Plan: editor de imágenes de terreno

**Estado:** propuesta para aprobación · 2026-12-15
**Rama:** `claude/nice-babbage-9fzse9` (no se toca `main`)
**Reparto del trabajo:** Claude escribió la arquitectura, el modelo de datos, la integración, las fases y las pruebas.
Gemini escribió las especificaciones geométricas, la comparación de bibliotecas, la propuesta de interfaz táctil y una
revisión crítica (`docs/REVISION_GEMINI_EDITOR_IMAGENES.md`). La sección 12 dice qué se tomó de Gemini y qué no.

---

## 1. Objetivo

Que cualquier foto o plano de la aplicación se pueda editar en el teléfono o en el escritorio antes de guardarlo:

| Pedido | Herramienta |
|--------|-------------|
| Cortar | Recorte libre y con proporciones fijas (1:1, 4:3, 16:9) |
| Rotar | 90° a izquierda y derecha, y enderezar entre −45° y +45° |
| Insertar cotas | Cota lineal con líneas de referencia, terminaciones y texto |
| Dibujar círculos y cuadrados | Elipse o círculo; rectángulo o cuadrado |
| Nube | Nube de revisión, como en los planos |
| Flechas de tamaño dinámico | Flecha estilo WhatsApp: la punta crece con el grosor y se acorta en flechas cortas |
| Insertar texto | Texto con fondo opcional para leerse sobre cualquier foto |
| Tipos de línea | Continua, discontinua, punteada y de eje (trazo y punto) |
| Grosores | Cuatro grosores relativos al tamaño de la imagen |
| Colores | Paleta de alto contraste y color libre |

Además, aunque no se pidió, el editor necesita **seleccionar, mover, redimensionar y borrar**, más **deshacer y rehacer**.
Sin eso las herramientas de dibujo no sirven.

## 2. Lo que hay hoy en la aplicación

| Flujo | Archivo | Cómo trata la foto |
|-------|---------|--------------------|
| Galería del informe | `src/pages/EditorInforme.tsx` (`addImageToGallery`) | Guarda la foto **a tamaño completo** como data URL, sin comprimir |
| Galería de la orden de servicio | `src/pages/EditorOrdenServicio.tsx` | Igual que el informe |
| Evidencia del ticket | `src/components/modals/TicketForm.tsx` (`handleImageCapture`) | Reduce a 1200 px y agrega marca de agua |
| Foto del equipo | `src/components/modals/CreateAssetModal.tsx` | Cámara del teléfono |
| Planos y evidencia de la ITO | Diseño (plan maestro, R11) | Capa transparente de marcas; el plano no se modifica |

No existe ningún editor ni biblioteca de dibujo. Las fotos viajan como data URL dentro del JSON de cada registro.

## 3. Decisiones de arquitectura

### 3.1 Edición no destructiva

El editor guarda tres cosas:

1. **La imagen original**, sin tocar.
2. **Un documento de edición** en JSON: recorte, rotación y la lista de figuras con sus estilos.
3. **Una imagen final** ya dibujada (JPEG), que es la que usan el informe, el PDF y la vista previa.

Así se puede volver a editar una foto, se cumple la regla R11 de la ITO (el plano original no se modifica) y el PDF no
tiene que dibujar nada. El costo es guardar dos imágenes por foto editada (ver decisión D2).

**Límite que manda:** la sincronización rechaza cualquier envío de más de **1 MiB** (`server/vercel/handlers/sync.ts`,
línea 392, y `server.ts`, línea 2211). Las fotos viajan como data URL dentro del registro, así que:

- la **imagen final** debe quedar en torno a **300 KB** (JPEG, lado mayor de hasta 1600 px, calidad 0,8);
- el **original** no puede viajar dentro del JSON del registro. Solo se guarda donde exista un canal de evidencia
  aparte (la subida por partes prevista para la ITO en el plan maestro). Mientras no exista, el original queda solo en el
  dispositivo o no se guarda (decisión D2).

### 3.2 Biblioteca: Konva con `react-konva`

| Opción | Licencia | Encaje |
|--------|----------|--------|
| **Konva + react-konva** | MIT | Lienzo con capas, `Transformer` para mover, escalar y rotar con manijas, eventos táctiles, serialización y exportación con `pixelRatio`. **Elegida.** |
| Fabric.js | MIT | Igual de capaz; su modelo de objetos es imperativo y encaja peor con React |
| tldraw | Licencia propia (no MIT) | Pizarra completa, pesada; su licencia exige marca o licencia comercial. Descartada |
| Lienzo propio | — | Habría que escribir manijas, selección y gestos. Demasiado trabajo |

**Restricción de versión verificada:** la aplicación usa React 19.2.5. `react-konva` 19.3.x exige React 19.3, así que
se fija **`react-konva` 19.2.7** (acepta React ^19.2.0) con `konva` 10.x. El editor se carga bajo demanda
(`lazy`) para no engordar el arranque.

### 3.3 Componente único

Un solo componente, `EditorImagen`, en pantalla completa:

```ts
interface ResultadoEdicion {
  original: Blob;            // o data URL, según el flujo
  edicion: DocumentoEdicion; // JSON versionado
  final: Blob;               // JPEG dibujado, lado mayor ≤ 1600 px, ~300 KB
}
<EditorImagen fuente={archivoOUrl} edicionPrevia={doc?} modo="foto" | "plano" onGuardar onCancelar />
```

- **Modo foto:** las cotas llevan texto manual (una foto tiene perspectiva; medir en píxeles sería falso).
- **Modo plano:** permite calibrar la escala con una medida conocida y las cotas calculan su valor.

### 3.4 Documento de edición (versionado)

```ts
interface DocumentoEdicion {
  version: 1;
  base: { ancho: number; alto: number };          // tamaño de trabajo de la imagen original
  recorte?: { x: number; y: number; ancho: number; alto: number };
  rotacion: 0 | 90 | 180 | 270;
  enderezar: number;                               // grados, −45 a 45
  escala?: { mmPorPx: number };                    // solo modo plano
  figuras: Figura[];
}
type Figura =
  | { tipo: 'flecha' | 'linea'; puntos: [number, number, number, number]; estilo: Estilo }
  | { tipo: 'rectangulo' | 'elipse' | 'nube'; x: number; y: number; ancho: number; alto: number; rot: number; estilo: Estilo }
  | { tipo: 'texto'; x: number; y: number; texto: string; tamano: number; fondo: boolean; estilo: Estilo }
  | { tipo: 'cota'; p1: [number, number]; p2: [number, number]; desfase: number; texto?: string; estilo: Estilo };
interface Estilo { color: string; grosor: 1 | 2 | 3 | 4; linea: 'continua' | 'discontinua' | 'punteada' | 'eje' }
```

**Sistema de coordenadas:** las figuras se guardan en las coordenadas de la **imagen original**, antes de recortar y
rotar. El recorte y la rotación son una transformación que se aplica al conjunto imagen y figuras al mostrar y al
exportar. Así, recortar o rotar de nuevo después de dibujar no obliga a recalcular ninguna figura, y lo que queda fuera
del recorte simplemente no se ve. El toque del usuario se convierte a coordenadas de la imagen con la transformación
inversa (`getRelativePointerPosition` del grupo en Konva). Una figura nueva recibe la rotación contraria a la de la
vista, para que se vea derecha en pantalla.

**Grosores:** el nivel (1 a 4) se convierte a píxeles con `g = nivel × max(2, round(ladoMayor / 600))`. En una imagen
de 1600 px da 3, 6, 9 y 12 px; en una de 1200 px da 2, 4, 6 y 8 px.

**Texto:** fuente del sistema (`system-ui, -apple-system, sans-serif`), que está disponible sin conexión y no cambia al
exportar.

### 3.5 Límites para teléfonos

- Imagen de trabajo con lado mayor de hasta **2048 px** (iOS limita el área de un lienzo; una foto de 12 MP no cabe).
  Se mide en un iPhone real en la fase E1; si falla, se baja a 1600 px.
- Imagen final en JPEG calidad 0,8, lado mayor de hasta 1600 px, objetivo 300 KB (límite de sincronización de 1 MiB).
- Al cerrar el editor se liberan las URL de objeto y las imágenes cargadas.
- Hasta **100 figuras** por imagen y **50 pasos** de deshacer.
- Todo ocurre en el dispositivo y funciona sin conexión. No hay cambios de servidor ni funciones nuevas de Vercel.

## 4. Herramientas

| Herramienta | Comportamiento |
|-------------|----------------|
| Seleccionar | Toca una figura para elegirla; manijas para mover, escalar y rotar; papelera para borrar |
| Cortar | Marco con manijas y proporción elegible; se aplica al confirmar y se puede deshacer |
| Rotar | Botones de 90°; deslizador para enderezar |
| Flecha | Arrastrar de la cola a la punta; ver sección 5.1 |
| Línea | Igual que la flecha, sin punta |
| Rectángulo / cuadrado | Arrastrar; con Mayús o el candado de proporción queda cuadrado |
| Elipse / círculo | Igual, con candado para círculo |
| Nube | Arrastrar un rectángulo; el borde se dibuja con arcos (sección 5.2) |
| Texto | Tocar donde va; teclado del sistema; fondo opcional |
| Cota | Arrastrar entre dos puntos; luego deslizar para separar la línea de cota (sección 5.3) |
| Estilo | Color, grosor y tipo de línea; se aplican a la figura elegida o a la próxima |
| Deshacer / rehacer | Botones y Ctrl+Z / Ctrl+Mayús+Z |

## 5. Especificaciones geométricas

Las escribió Gemini (G1 en `docs/REVISION_GEMINI_EDITOR_IMAGENES.md`) y las revisó Claude. Las correcciones están
marcadas. Cada fórmula será una función pura en `src/lib/editorImagen/geometria.ts`, con sus pruebas.

### 5.1 Flecha estilo WhatsApp (adoptada)

- Largo de punta `max(12, 4g)` y ancho `max(10, 3,5g)`.
- En flechas cortas la punta se reduce para no pasar del 35 % del largo: `k = min(1, 0,35·L / largoPunta)`.
- El trazo termina en la base de la punta; la punta es un triángulo relleno aparte. No se usa `Konva.Arrow`, porque
  aplicaría el patrón de línea también a la punta.
- Casos de prueba de Gemini verificados a mano: (0,0)→(100,0), g=2 da base en x=88 y aletas en y=±5; (0,0)→(0,20),
  g=4 da base en y=13 y semiancho 3,0625.

### 5.2 Nube de revisión (adoptada con corrección)

- Radio objetivo `max(14, 4,5g)`; número entero de arcos por lado `max(2, round(lado / (1,4·R)))`; radio de cada arco
  `paso / 1,3`; recorrido en sentido horario.
- **Corrección:** Gemini usó `sweep-flag = 0`, que dibuja los arcos **hacia adentro**. Comprobado en Chromium: con 0 la
  caja de la nube de 100×100 mide exactamente 100×100; con `sweep-flag = 1` mide 107×107, con los arcos hacia afuera.
  Se usa **1**.
- La nube sobresale de su rectángulo alrededor de un 18 % del paso de arco; las manijas usan la caja real.

### 5.3 Cota (adoptada con correcciones)

- Línea de cota desplazada `d` en la perpendicular; líneas de referencia con separación desde el objeto y prolongación
  más allá de la cota; terminaciones de trazo oblicuo a 45° de largo `6 + g`; texto centrado, paralelo y nunca de cabeza
  (se suma 180° si el ángulo pasa de ±90°).
- **Corrección 1:** Gemini fijó la separación (4 px), la prolongación (6 px) y el desfase del texto (8 px) en píxeles
  absolutos. Se escalan con el grosor: separación `2g`, prolongación `3g`, desfase del texto `4g`.
- **Corrección 2:** su función calcula `fueraDeRango` cuando el texto no cabe, pero no cambia la geometría, al revés de su
  propia especificación. Cuando no cabe, la línea de cota se prolonga hacia afuera de las terminaciones y el texto va al
  costado de la segunda terminación.
- Se agrega una segunda terminación a elección: flecha cerrada pequeña (dibujo mecánico) en lugar del trazo oblicuo.

### 5.4 Tipos de línea (adoptados)

| Tipo | Patrón (`dash`) | Extremo |
|------|-----------------|---------|
| Continua | sin patrón | redondo |
| Discontinua | `[4g, 3g]` | plano |
| Punteada | `[0, 2,5g]` | redondo (cada trazo de largo 0 se dibuja como un punto) |
| Eje | `[6g, 2,5g, 0, 2,5g]` | redondo |

Comprobado en Chromium que el trazo de largo 0 con extremo redondo dibuja puntos. **Falta comprobarlo en Safari de
iPhone y en Firefox**; si alguno no los dibuja, la punteada se dibuja como círculos sueltos.

## 6. Integración

| Orden | Flujo | Cambio |
|-------|-------|--------|
| 1 | Galería del informe | Botón «Editar» en cada foto; al tomar una foto, abrir el editor con la opción «Guardar sin editar» |
| 2 | Galería de la orden de servicio | Igual |
| 3 | Evidencia del ticket | Abrir el editor antes de la marca de agua; la marca se aplica sobre la imagen final |
| 4 | Foto del equipo | Igual que el ticket |
| 5 | Planos y evidencia de la ITO (Fase 2 del plan maestro) | Modo plano; la edición es la «capa transparente» de R11 |
| 6 | Adjuntos del Libro de Obra | Igual que la ITO |

Todos los flujos reciben `ResultadoEdicion` y deciden qué guardar según la decisión D2.

### 6.1 Pantalla en el teléfono (de la propuesta de Gemini, G3)

- Barra superior: Cancelar, título y Guardar.
- Lienzo al centro con `touch-action: none`: un dedo dibuja o mueve; dos dedos hacen zoom y desplazan, y cancelan el
  trazo en curso sin dejar restos.
- Barra de estilo: color, grosor y tipo de línea de la figura elegida o de la próxima.
- Barra de herramientas inferior, con desplazamiento lateral porque son 11 herramientas, más deshacer y rehacer.
- Texto: el campo de escritura aparece fijo bajo la barra superior, no encima del lienzo, para que el teclado del
  teléfono no lo tape; el lienzo se desplaza para dejar el texto a la vista. Botón «Listo» para aplicar.
- Toques de al menos 48 × 48 px; manijas del `Transformer` de Konva con `anchorSize` 22 a 24 y área de toque ampliada;
  botón de borrar junto a la figura elegida.
- Paleta: rojo, amarillo, verde, azul, naranja, magenta, blanco y negro, más color libre. Gemini propuso cinco colores;
  se dejan ocho porque el pedido incluye colores y en terreno sirven el blanco y el negro sobre fondos claros u oscuros.

## 7. Fases

| Fase | Contenido | Tamaño |
|------|-----------|--------|
| E0 | Decisiones D1 a D4, prototipo HTML clicable para validar en un teléfono | Pequeño |
| E1 | Núcleo: lienzo, seleccionar y transformar, deshacer y rehacer, estilos, línea, flecha, rectángulo, elipse, texto, exportación | Mediano |
| E2 | Recorte y rotación no destructivos | Pequeño |
| E3 | Nube y cota (con calibración en modo plano) | Mediano |
| E4 | Integración en informe, orden de servicio, ticket y equipo | Mediano |
| E5 | Integración en ITO y Libro de Obra, al construir la Fase 2 del plan maestro | Pequeño |

## 8. Pruebas

- **Unitarias (`tsx --test`):** geometría de la flecha, de la nube y de la cota; patrones de línea; transformación de
  recorte y rotación de coordenadas; ida y vuelta del documento de edición (serializar y leer da lo mismo).
- **Navegador (Playwright, emulando un teléfono):** abrir una foto, dibujar cada figura, deshacer, recortar, rotar y
  guardar; comprobar el tamaño de la imagen final y que no haya errores de consola.
- **Manual en teléfonos reales:** un Android de gama media y un iPhone, con una foto de 12 MP.

## 9. Riesgos

| Riesgo | Mitigación |
|--------|------------|
| Memoria del teléfono con fotos grandes | Imagen de trabajo ≤ 2048 px; liberar URLs de objetos al cerrar |
| Límite de 1 MiB por sincronización | Imagen final de ~300 KB; el original nunca va en el JSON del registro (D2) |
| **Riesgo existente, a verificar:** la galería del informe y de la orden de servicio guarda la foto a tamaño completo; una foto de 12 MP como data URL supera 1 MiB por sí sola | El editor la reduce al guardar; conviene además reducir toda foto que entre a la galería, se edite o no |
| Doble almacenamiento (original + final) en Neon | Decisión D2 |
| Cotas con valor falso sobre fotos con perspectiva | Texto manual en modo foto; cálculo solo en modo plano calibrado |
| Puntos de la línea punteada en Safari o Firefox | Probarlo en E1; alternativa con círculos sueltos |
| Teclado del teléfono que tapa el texto en edición | Campo de texto bajo la barra superior (6.1) |
| Gestos del navegador (zoom, desplazamiento) que compiten con el dibujo | `touch-action: none` en el lienzo; zoom con dos dedos dentro del editor |
| Tamaño del paquete | Carga bajo demanda del editor |
| `react-konva` y una futura subida de React | Fijar la versión; revisar al subir React a 19.3 |

## 10. Decisiones abiertas

| # | Pregunta | Recomendación |
|---|----------|---------------|
| D1 | ¿Se abre el editor siempre al tomar una foto, o solo con «Editar»? | Solo con «Editar»; el flujo de terreno debe seguir siendo de un toque |
| D2 | ¿Se guarda la imagen original además de la editada? | Solo en ITO y Libro de Obra, y solo cuando exista la subida de evidencia por partes; en informes, órdenes y tickets se guarda solo la imagen final y el documento de edición |
| D3 | ¿Se permite dibujo a mano alzada? | No en la primera versión; no se pidió |
| D4 | ¿Las cotas calculan la medida? | Solo en modo plano con escala calibrada |

## 11. Fuera de alcance

Filtros de color, desenfoque de rostros o patentes, capas múltiples, edición colaborativa simultánea y edición de PDF.

## 12. Revisión de Gemini

Encargo: `docs/REVISION_EDITOR_IMAGENES_PROMPT.md`. Respuesta sin editar: `docs/REVISION_GEMINI_EDITOR_IMAGENES.md`
(gemini-3.6-flash, 8.305 tokens de salida).

### Adoptado

| Punto | Dónde quedó |
|-------|-------------|
| Geometría de la flecha | 5.1 |
| Patrones de línea con trazo de largo 0 y extremo redondo | 5.4 |
| Fórmula de grosor según el tamaño de la imagen | 3.4 |
| Texto en un campo fijo bajo la barra superior | 6.1 |
| Manijas grandes en el `Transformer` y botón de borrar junto a la figura | 6.1 |
| Fuentes del sistema en el lienzo | 3.4 |
| Ordenar recorte, rotación y figuras de forma explícita | 3.4, con otra solución (abajo) |
| Konva antes que Fabric, tldraw o lienzo propio | 3.2 (coincidía con el borrador) |

### Corregido

| Punto de Gemini | Problema | Corrección |
|-----------------|----------|------------|
| Nube con `sweep-flag = 0` | Arcos hacia adentro; comprobado en Chromium | `sweep-flag = 1` (5.2) |
| Cota con medidas fijas en píxeles | Se ven mal en imágenes grandes o pequeñas | Medidas proporcionales al grosor (5.3) |
| Cota que no cabe | Se marca pero no se dibuja distinto | Se prolonga hacia afuera (5.3) |
| Figuras en coordenadas posteriores al recorte, recalculadas en cada nuevo recorte | Pierde lo que queda fuera y acumula errores | Figuras en coordenadas de la imagen original y recorte como transformación (3.4) |

### Descartado o rebajado

| Punto de Gemini | Motivo |
|-----------------|--------|
| Bajar la imagen de trabajo a 1600 px porque iOS «supera 288 MB» | Una imagen de 2048 × 2048 ocupa unos 16 MB; varios lienzos no llegan a ese límite. No se descarta el riesgo: se mide en un iPhone real en E1 |
| Cuota de 50 MB de IndexedDB en iOS | Dato desactualizado; el límite real que manda aquí es el de 1 MiB por sincronización, que Gemini no vio |
| Licencia de tldraw «MPL 2.0» | Incorrecto: npm declara una licencia propia («SEE LICENSE IN LICENSE.md»). No cambia la decisión |
| Tamaños de paquete (45 kB, 95 kB, más de 350 kB) | No verificados; se medirán con el build real |
| Paleta de cinco colores | Se dejan ocho más color libre (6.1) |

### Lo que Gemini no vio

- El límite de **1 MiB por sincronización** y su efecto en el tamaño de la imagen final y en dónde guardar el original.
- Que la galería del informe ya guarda fotos a tamaño completo (riesgo existente, sección 9).
- Que `react-konva` 19.3 exige React 19.3; Gemini confirmó la 19.2.7 porque el borrador ya la indicaba.
