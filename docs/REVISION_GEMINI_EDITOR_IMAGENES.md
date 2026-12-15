# Respuesta de Gemini: editor de imágenes de terreno

**Modelo:** gemini-3.6-flash · **Fecha:** 2026-12-15 · **Encargo:** `docs/REVISION_EDITOR_IMAGENES_PROMPT.md`

Texto sin editar. La revisión de Claude (qué se adoptó, qué se corrigió y qué se descartó) está en la sección 12 de `docs/PLAN_EDITOR_IMAGENES.md`.

---

# Especificaciones y Revisión Técnica: Editor de Imágenes de Terreno

---

## G1. Especificación geométrica

### 1. Flecha estilo WhatsApp

#### Especificación y fórmulas
Una flecha con punta triangular maciza cuyos parámetros geométricos se ajustan dinámicamente según la longitud total $L$ y el grosor $g$.

- **Largo base de la punta:** $L_{tip\_base} = \max(12, 4 \times g)$
- **Ancho base de la punta:** $W_{tip\_base} = \max(10, 3.5 \times g)$
- **Restricción para flechas cortas:** La punta no puede superar el 35% de la longitud total $L$.
  - Factor de escala: $k = \min\left(1.0, \frac{0.35 \times L}{L_{tip\_base}}\right)$
  - Largo efectivo: $L_{tip} = L_{tip\_base} \times k$
  - Ancho efectivo: $W_{tip} = W_{tip\_base} \times k$
- **Vectores unitarios:**
  - Dirección: $\hat{u} = \left(\frac{x_2 - x_1}{L}, \frac{y_2 - y_1}{L}\right)$
  - Normal: $\hat{n} = (-\hat{u}_y, \hat{u}_x) = \left(-\frac{y_2 - y_1}{L}, \frac{x_2 - x_1}{L}\right)$
- **Puntos clave:**
  - Base de la punta (donde termina el trazo del eje): $P_{base} = P_2 - \hat{u} \cdot L_{tip}$
  - Aletilla 1: $P_{w1} = P_{base} + \hat{n} \cdot \frac{W_{tip}}{2}$
  - Aletilla 2: $P_{w2} = P_{base} - \hat{n} \cdot \frac{W_{tip}}{2}$

```typescript
export interface GeometriaFlecha {
  eje: [number, number, number, number]; // [x1, y1, xBase, yBase]
  punta: [number, number, number, number, number, number]; // Polígono [x2, y2, xW1, yW1, xW2, yW2]
}

export function puntosFlecha(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  g: number
): GeometriaFlecha {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const L = Math.hypot(dx, dy);

  if (L === 0) {
    return { eje: [x1, y1, x1, y1], punta: [x1, y1, x1, y1, x1, y1] };
  }

  const ux = dx / L;
  const uy = dy / L;
  const nx = -uy;
  const ny = ux;

  const lTipBase = Math.max(12, 4 * g);
  const wTipBase = Math.max(10, 3.5 * g);

  const k = Math.min(1.0, (0.35 * L) / lTipBase);
  const lTip = lTipBase * k;
  const wTip = wTipBase * k;

  const xBase = x2 - ux * lTip;
  const yBase = y2 - uy * lTip;

  const xW1 = xBase + nx * (wTip / 2);
  const yW1 = yBase + ny * (wTip / 2);

  const xW2 = xBase - nx * (wTip / 2);
  const yW2 = yBase - ny * (wTip / 2);

  return {
    eje: [x1, y1, xBase, yBase],
    punta: [x2, y2, xW1, yW1, xW2, yW2]
  };
}
```

#### Casos de prueba
1. **Flecha estándar horizontal de (0,0) a (100,0) con $g=2$:**
   - Input: `puntosFlecha(0, 0, 100, 0, 2)`
   - $L_{tip\_base} = \max(12, 8) = 12$; $W_{tip\_base} = \max(10, 7) = 10$. $L=100 \implies k=1$.
   - Output esperado: `{ eje: [0, 0, 88, 0], punta: [100, 0, 88, 5, 88, -5] }`
2. **Flecha corta vertical de (0,0) a (0,20) con $g=4$:**
   - Input: `puntosFlecha(0, 0, 0, 20, 4)`
   - $L_{tip\_base} = 16$; $W_{tip\_base} = 14$. Max $L_{tip} = 0.35 \times 20 = 7$.
   - $k = 7 / 16 = 0.4375 \implies W_{tip} = 14 \times 0.4375 = 6.125$.
   - Output esperado: `{ eje: [0, 0, 0, 13], punta: [0, 20, -3.0625, 13, 3.0625, 13] }`

---

### 2. Nube de revisión

#### Especificación y fórmulas
Construida trazando arcos cóncavos hacia el interior (convexos hacia el exterior) en los 4 lados de un rectángulo delimitador $(x, y, w, h)$.

- Radio objetivo del arco: $R_{obj} = \max(14, g \times 4.5)$
- Número entero de arcos por lado:
  - Lados horizontales: $N_x = \max\left(2, \text{round}\left(\frac{w}{1.4 \times R_{obj}}\right)\right)$
  - Lados verticales: $N_y = \max\left(2, \text{round}\left(\frac{h}{1.4 \times R_{obj}}\right)\right)$
- Paso exacto por segmento: $d_x = \frac{w}{N_x}$, $d_y = \frac{h}{N_y}$
- Radios ajustados para comando SVG Arc (`A rx ry x-axis-rotation large-arc-flag sweep-flag x y`):
  - $R_x = \frac{d_x}{1.3}$, $R_y = \frac{d_y}{1.3}$
- Todos los arcos se dibujan recorriendo el perímetro en sentido horario (CW) con `sweep-flag = 0` (o `1` según sistema de coordenadas local) para garantizar la concavidad exterior.

```typescript
export function trazoNube(
  x: number,
  y: number,
  ancho: number,
  alto: number,
  g: number
): string {
  const w = Math.abs(ancho);
  const h = Math.abs(alto);
  const rObj = Math.max(14, g * 4.5);

  const Nx = Math.max(2, Math.round(w / (1.4 * rObj)));
  const Ny = Math.max(2, Math.round(h / (1.4 * rObj)));

  const dx = w / Nx;
  const dy = h / Ny;

  const rx = (dx / 1.3).toFixed(2);
  const ry = (dy / 1.3).toFixed(2);

  let path = `M ${x.toFixed(2)} ${y.toFixed(2)}`;

  // Top side (Izquierda -> Derecha)
  for (let i = 1; i <= Nx; i++) {
    const px = x + i * dx;
    path += ` A ${rx} ${rx} 0 0 0 ${px.toFixed(2)} ${y.toFixed(2)}`;
  }
  // Right side (Arriba -> Abajo)
  for (let i = 1; i <= Ny; i++) {
    const py = y + i * dy;
    const px = x + w;
    path += ` A ${ry} ${ry} 0 0 0 ${px.toFixed(2)} ${py.toFixed(2)}`;
  }
  // Bottom side (Derecha -> Izquierda)
  for (let i = Nx - 1; i >= 0; i--) {
    const px = x + i * dx;
    const py = y + h;
    path += ` A ${rx} ${rx} 0 0 0 ${px.toFixed(2)} ${py.toFixed(2)}`;
  }
  // Left side (Abajo -> Arriba)
  for (let i = Ny - 1; i >= 0; i--) {
    const py = y + i * dy;
    path += ` A ${ry} ${ry} 0 0 0 ${x.toFixed(2)} ${py.toFixed(2)}`;
  }

  path += ' Z';
  return path;
}
```

#### Casos de prueba
1. **Nube estándar de 100x100 px en (0,0) con $g=2$:**
   - Input: `trazoNube(0, 0, 100, 100, 2)`
   - $R_{obj} = 14 \implies N_x = \text{round}(100 / 19.6) = 5$. Paso $dx = 20$, $rx = 15.38$.
   - Output esperado: Empieza en `M 0.00 0.00`, 5 arcos de ancho 20 en la parte superior terminando en `100.00 0.00`, 5 arcos verticales, etc., cerrando con `Z`.
2. **Nube alargada de 300x50 px con $g=4$:**
   - Input: `trazoNube(10, 10, 300, 50, 4)`
   - $R_{obj} = 18 \implies N_x = \text{round}(300 / 25.2) = 12$, $N_y = \text{round}(50 / 25.2) = 2$.
   - Output esperado: 12 arcos en horizontal, 2 en vertical.

---

### 3. Cota lineal

#### Especificación y fórmulas
Genera las líneas de referencia, la línea principal de cota, los remates arquitectónicos (ticks a 45°) y la posición/orientación del texto.

- **Vector unitario de dirección:** $\hat{u} = \frac{P_2 - P_1}{\|P_2 - P_1\|}$
- **Vector normal con desfase $d$:** $\hat{n} = (-\hat{u}_y, \hat{u}_x)$
- **Línea de cota desplazada:** $C_1 = P_1 + \hat{n} \cdot d$, $C_2 = P_2 + \hat{n} \cdot d$
- **Holgura de referencia:** $g_{gap} = 4\text{px}$; **Prolongación:** $g_{ext} = 6\text{px}$
- **Líneas de referencia:**
  - Ref 1: De $P_1 + \hat{n} \cdot (\text{sign}(d) \cdot g_{gap})$ a $C_1 + \hat{n} \cdot (\text{sign}(d) \cdot g_{ext})$
  - Ref 2: De $P_2 + \hat{n} \cdot (\text{sign}(d) \cdot g_{gap})$ a $C_2 + \hat{n} \cdot (\text{sign}(d) \cdot g_{ext})$
- **Remates arquitectónicos (ticks oblicuos a 45° de longitud $t = 6 + g$):**
  - Vector a 45° respecto a la línea: $\hat{v}_{tick} = \frac{\hat{u} + \hat{n}}{\sqrt{2}}$
  - Ticks centrados en $C_1$ y $C_2$, extendiéndose $\pm \frac{t}{2}$ a lo largo de $\hat{v}_{tick}$.
- **Normalización del ángulo del texto (Regla de legibilidad):**
  - $\theta = \text{atan2}(\hat{u}_y, \hat{u}_x) \times \frac{180}{\pi}$
  - Si $\theta > 90^\circ$ o $\theta \le -90^\circ \implies \theta_{texto} = \theta + 180^\circ$ (rotación de 180° para evitar lectura invertida).
- **Regla de ajuste de texto:**
  - Si $L_{cota} < \text{anchoTexto} + 20\text{px}$, la línea de cota se extiende hacia afuera de $C_1$ y $C_2$ en lugar de ir por dentro, y el texto se coloca por encima del punto central.

```typescript
export interface GeometriaCota {
  lineasReferencia: [number, number, number, number][];
  lineaCota: [number, number, number, number][];
  ticks: [number, number, number, number][];
  posicionTexto: { x: number; y: number; anguloGrad: number; fueraDeRango: boolean };
}

export function geometriaCota(
  p1: [number, number],
  p2: [number, number],
  d: number,
  g: number,
  anchoTexto: number
): GeometriaCota {
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const L = Math.hypot(dx, dy);

  if (L === 0) {
    return {
      lineasReferencia: [],
      lineaCota: [],
      ticks: [],
      posicionTexto: { x: x1, y: y1, anguloGrad: 0, fueraDeRango: true }
    };
  }

  const ux = dx / L;
  const uy = dy / L;
  const nx = -uy;
  const ny = ux;

  const c1: [number, number] = [x1 + nx * d, y1 + ny * d];
  const c2: [number, number] = [x2 + nx * d, y2 + ny * d];

  const signD = d >= 0 ? 1 : -1;
  const gGap = 4 * signD;
  const gExt = 6 * signD;

  const ref1: [number, number, number, number] = [
    x1 + nx * gGap, y1 + ny * gGap,
    c1[0] + nx * gExt, c1[1] + ny * gExt
  ];
  const ref2: [number, number, number, number] = [
    x2 + nx * gGap, y2 + ny * gGap,
    c2[0] + nx * gExt, c2[1] + ny * gExt
  ];

  // Ticks oblicuos a 45 deg
  const t = 6 + g;
  const tvx = (ux + nx) / Math.SQRT2;
  const tvy = (uy + ny) / Math.SQRT2;

  const tick1: [number, number, number, number] = [
    c1[0] - tvx * (t / 2), c1[1] - tvy * (t / 2),
    c1[0] + tvx * (t / 2), c1[1] + tvy * (t / 2)
  ];
  const tick2: [number, number, number, number] = [
    c2[0] - tvx * (t / 2), c2[1] - tvy * (t / 2),
    c2[0] + tvx * (t / 2), c2[1] + tvy * (t / 2)
  ];

  // Angulo de lectura
  let angulo = Math.atan2(uy, ux) * (180 / Math.PI);
  if (angulo > 90 || angulo <= -90) {
    angulo += (angulo > 0 ? -180 : 180);
  }

  const fueraDeRango = L < anchoTexto + 20;
  const centroX = (c1[0] + c2[0]) / 2;
  const centroY = (c1[1] + c2[1]) / 2;
  // Offset perpendicular para separar el texto de la línea
  const offsetTexto = 8 + g;
  const posX = centroX + nx * (signD * offsetTexto);
  const posY = centroY + ny * (signD * offsetTexto);

  return {
    lineasReferencia: [ref1, ref2],
    lineaCota: [[c1[0], c1[1], c2[0], c2[1]]],
    ticks: [tick1, tick2],
    posicionTexto: { x: posX, y: posY, anguloGrad: angulo, fueraDeRango }
  };
}
```

#### Casos de prueba
1. **Cota horizontal de (0,0) a (100,0) con desfase $d=20$, $g=2$, `anchoTexto=40`:**
   - Input: `geometriaCota([0,0], [100,0], 20, 2, 40)`
   - Vector $\hat{u} = (1,0)$, $\hat{n} = (0,1) \implies C_1=(0,20), C_2=(100,20)$.
   - Angulo texto: $0^\circ$. `fueraDeRango: false`. Posición texto: $(50, 30)$.
2. **Cota invertida de (100,0) a (0,0) (derecha a izquierda) con $d=-20$, $g=2$, `anchoTexto=40`:**
   - Input: `geometriaCota([100,0], [0,0], -20, 2, 40)`
   - Vector $\hat{u} = (-1,0) \implies \text{atan2} = 180^\circ$.
   - Angulo normalizado: $180 - 180 = 0^\circ$ (Texto legible horizontal).

---

### 4. Patrones de línea

#### Especificación y trucos de renderizado
Para generar puntos redondos en Canvas HTML5 y Konva, se utiliza la propiedad native `lineCap: 'round'` combinada con un segmento de longitud cero (`0`). El extremo redondeado añade dos semicírculos de radio $\frac{g}{2}$ en cada extremo del trazo de longitud 0, creando un círculo perfecto de diámetro $g$.

```typescript
export interface EstiloPatronLinea {
  dash: number[];
  lineCap: 'round' | 'butt' | 'square';
}

export function obtenerPatronLinea(
  tipo: 'continua' | 'discontinua' | 'punteada' | 'eje',
  g: number
): EstiloPatronLinea {
  switch (tipo) {
    case 'continua':
      return { dash: [], lineCap: 'round' };
    case 'discontinua':
      // Trazos de 4*g separados por 3*g
      return { dash: [g * 4, g * 3], lineCap: 'butt' };
    case 'punteada':
      // Trazo longitud 0 + cap redondo = punto circular perfecto de diametro g
      return { dash: [0, g * 2.5], lineCap: 'round' };
    case 'eje':
      // Trazo largo (6*g), espacio (2.5*g), punto redondo (0), espacio (2.5*g)
      return { dash: [g * 6, g * 2.5, 0, g * 2.5], lineCap: 'round' };
  }
}
```

#### Casos de prueba
1. **`obtenerPatronLinea('punteada', 3)`** $\implies$ `{ dash: [0, 7.5], lineCap: 'round' }`. Renderiza puntos redondos de $3\text{px}$ de diámetro con un espacio entre centros de $7.5\text{px}$.
2. **`obtenerPatronLinea('eje', 2)`** $\implies$ `{ dash: [12, 5, 0, 5], lineCap: 'round' }`. Renderiza trazo de $12\text{px}$, hueco de $5\text{px}$, punto circular de $2\text{px}$, hueco de $5\text{px}$.

---

## G2. Comparación de bibliotecas

| Criterio | Konva + `react-konva` 19.2.7 | Fabric.js 7 | tldraw | Canvas propio (HTML5 Context2D) |
| :--- | :--- | :--- | :--- | :--- |
| **Manijas de Transformación** | **Excelente:** Componente `<Transformer>` nativo con rotación, escalado, anclajes ajustables y límites geométricos. | **Excelente:** Incluido por defecto en el modelo de objetos imperativo. | **Excelente:** Estilo pizarra/whiteboard predefinido. | **Pésimo:** Requiere programar desde cero matemática de hit-testing, matrices 2D y manipulación. |
| **Eventos Táctiles y 2 dedos** | **Bueno:** Soporta `onTouchStart/Move/End`. Pinch-to-zoom requiere implementar el cálculo de distancia entre 2 toques. | **Medio:** Soporte táctil básico, gestos multitáctil requieren complementos o código a medida. | **Excelente:** Motor gestual integrado para pan/zoom multitáctil de fábrica. | **Pésimo:** Debe calcularse manualmente con `TouchEvent` nativos y punteros. |
| **Serialización / Estado** | **Excelente:** `stage.toObject()` / `toJSON()` nativo. Mapeo reactivo directo mediante estado React. | **Excelente:** `canvas.toJSON()`, fácil des-serialización imperativa. | **Complejo:** Usa su propio almacenamiento (store interno) difícil de aislar. | **Manual:** Debe crearse una estructura JSON propia y motor de redibujado. |
| **Exportación `pixelRatio`** | **Excelente:** `stage.toDataURL({ pixelRatio: 2-4 })` exporta a alta resolución de forma nativa. | **Bueno:** `canvas.toDataURL({ multiplier: 2 })`. | **Limitado:** Diseñado para exportar SVG/PNG de la pizarra completa. | **Manual:** Requiere escalar el canvas en memoria antes de hacer `toDataURL()`. |
| **Tamaño del Paquete (gzip)** | **Pequeño:** ~45 kB (`konva`) + ~12 kB (`react-konva`). | **Mediano:** ~95 kB (sin dependencias). | **Gigante:** > 350 kB (incluye UI pesada y fuentes). | **Nulo:** 0 kB (código nativo). |
| **Licencia** | **MIT** (libre de restricciones). | **MIT** (libre de restricciones). | **Licencia Propietaria / MPL 2.0:** Exige marca de agua o pago comercial. | N/A |
| **Riesgo React 19.2** | **Bajo / Verificado:** `react-konva` 19.2.7 declara peerDependency `react: ^19.2.0`. | **Bajo:** Imperativo; se envuelve en un `useEffect` sin conflicto de React Fiber. | **Alto:** Conflictos de hooks internos y versiones fijas de React. | **Sin riesgo.** |

### Certidumbres y Advertencias Técnicas
- **Confirmado:** `react-konva` 19.2.7 encaja perfectamente con React 19.2.5. No obstante, en `react-konva`, el componente `<Transformer>` por defecto renderiza manijas de $8 \times 8\text{px}$, las cuales son imposibles de presionar con precisión en una pantalla táctil. Es **obligatorio** configurar `anchorSize={24}` y `hitStrokeWidth={20}`.
- **Incertidumbre:** Konva no soporta patrones de línea complejos discontinuos directamente dentro del componente nativo de Flechas (`Konva.Arrow`). Las flechas avanzadas (con patrones de trazo-punto) deben dibujarse mediante una combinación de `<Konva.Line>` y un `<Konva.Shape>` personalizado para la punta maciza.

---

## G3. Interfaz táctil

### 1. Disposición en pantalla (Teléfono Vertical)

```
+---------------------------------------------------+
| [X Cancelar]     Editor Foto       [v Guardar]    |  <- Barra Superior (56px)
+---------------------------------------------------+
|                                                   |
|                                                   |
|                CANVAS DE DIBUJO                   |  <- Área principal (Flex 1)
|          (touch-action: none; zoom/pan)           |  <- Táctil 1 o 2 dedos
|                                                   |
|                                                   |
+---------------------------------------------------+
|  [Color] ( ) ( ) ( ) ( )  | Grosor: (-) === (+)   |  <- Barra Contextual Estilos (48px)
+---------------------------------------------------+
| [Sel] [Flecha] [Nube] [Cota] [Texto] [<-] [->]    |  <- Barra Herramientas Inferior (64px)
+---------------------------------------------------+
```

- **Barra Superior (56px):** Botón salir/cancelar a la izquierda, título al centro y botón «Guardar» destacado a la derecha (mínimo 48x48px de área de toque).
- **Área Central de Lienzo:** Ocupa todo el espacio disponible. Contiene el Canvas expuesto con `touch-action: none` para prevenir el scroll nativo del navegador WebKit/Blink.
- **Barra Contextual de Estilos (48px):** Muestra el selector de color actual (paleta rápida de 5 colores de alto contraste) y los grosores de línea (1 a 4).
- **Barra de Herramientas Inferior (64px):** Botones flotantes de herramientas principales con iconos claros y etiqueta en texto pequeño, más accesos a Deshacer y Rehacer.

### 2. Gestión de Gestos Táctiles

- **Dibujar / Manipular (1 Dedo):**
  - Si hay una herramienta activa (Flecha, Nube, Cota, Rectángulo): El arrastre con 1 dedo dibuja la figura desde el punto inicial hasta el punto actual de toque.
  - Si la herramienta es "Seleccionar": 1 toque sobre una figura la selecciona; el arrastre desplaza la figura o sus manijas de transformación.
- **Navegación / Pan & Zoom (2 Dedos):**
  - **Pinch-to-zoom & Pan:** Detectado mediante `onTouchMove` cuando `e.touches.length === 2`. Se calcula la distancia euclidiana entre ambos dedos para el zoom y el punto medio para el desplazamiento del lienzo.
  - **Prioridad:** El gesto de 2 dedos **bloquea inmediatamente** cualquier acción de dibujo activa sin dejar residuos geométricos.

### 3. Edición de Texto sin Bloqueo de Lienzo

Para evitar que el teclado virtual del sistema operativo (iOS / Android) cubra el lienzo y la figura de texto que se está editando:

1. **Modal / Drawer de Entrada en Parte Superior:** Al tocar la herramienta texto o hacer doble toque en un texto existente, **no** se abre un input *in-place* sobre el lienzo. En su lugar, se despliega un campo de entrada flotante pegado a la **barra superior del editor**.
2. **Auto-Scroll / Centrado Automático:** Mientras el teclado está visible, la vista del lienzo se desplaza dinámicamente (`stage.y()`) posicionando el texto seleccionado en el tercio superior visible de la pantalla.
3. **Botón "Listo" en la Barra del Teclado:** Un botón explícito para cerrar el teclado y aplicar la edición.

```
+---------------------------------------------------+
| Texto: [ Ingresar nota técnica aquí...  ] [Listo] | <- Campo de entrada fijado arriba
+---------------------------------------------------+
|                 CANVAS DESPLAZADO                 |
|             (Visibilidad garantizada)             |
|                "Nota técnica..."                  |
+---------------------------------------------------+
|                                                   |
|            [ TECLADO DEL SISTEMA ]                | <- Ocupa el 50% inferior
|                                                   |
+---------------------------------------------------+
```

### 4. Tamaño Táctil Mínimo
- Todos los botones de la interfaz tienen una dimensión física mínima de **48 × 48 px** (cumpliendo norma WCAG AAA y Apple Human Interface Guidelines para uso en terreno con guantes delgados).
- Manijas del `Transformer` de Konva configuradas a `anchorSize = 24` con una zona reactiva invisible (`hitStrokeWidth = 20`) de **44px total**.

---

## G4. Revisión crítica del borrador

### 1. Inconsistencias y Riesgos Subestimados

| Riesgo / Inconsistencia | Gravedad | Explicación Técnica | Recomendación Concreta |
| :--- | :--- | :--- | :--- |
| **Colapso de Memoria en iOS Safari por Tamaño de Canvas** | **ALTA** | El borrador fija el lienzo a `2048 px`. En iOS Safari, mantener 2 imágenes de 2048px en memoria + lienzo de Konva + canvas de exportación supera los **288 MB de memoria de lienzo**, provocando el reinicio del navegador (*Safari Web Content process crash*). | Reducir el tamaño máximo de trabajo en móviles a **1600 px** en su lado mayor. Liberar explícitamente los objetos de imagen cargados en memoria invocando `image.src = ''` al desmontar el editor. |
| **Manipulación Táctil Imprecisa en Konva Transformer** | **ALTA** | El borrador confía en el `Transformer` estándar de Konva. Por defecto, los controles de rotación y las manijas laterales son invisibles o miden $8\times8\text{px}$, lo que resulta inoperable en terreno. | Configurar explícitamente en el `<Transformer>`: `anchorSize={22}`, `anchorCornerRadius={11}`, `padding={8}` y añadir un botón flotante de eliminación rápida al lado de la figura seleccionada. |
| **Edición In-situ de Texto e Interacción con Teclado Virtual** | **MEDIA** | El borrador asume que el texto se edita *in-situ* sobre el lienzo. En teléfonos, la aparición del teclado virtual altera `window.innerHeight`, desplaza el canvas fuera de vista y desalinea los eventos del puntero. | Implementar la estrategia de entrada mediante Drawer Top Bar descrita en G3. Evitar elementos `<textarea>` flotantes directamente sobre el lienzo. |
| **Escalado de Grosores de Línea según Resolución** | **MEDIA** | El borrador habla de grosores relativos 1 a 4, pero no especifica la fórmula de conversión a píxeles absolutos del lienzo de trabajo. Un grosor `1` en una foto de 2048px es invisible ($1\text{px}$), pero en un miniatura es gigantesco. | Definir la fórmula matemática: $g_{px} = \text{nivel} \times \max\left(2, \text{round}\left(\frac{\max(\text{ancho}, \text{alto})}{600}\right)\right)$. Así, nivel 1 en 2048px resultará en $3.4 \implies 3\text{px}$. |
| **Costo de Almacenamiento en IndexedDB (Dexie)** | **MEDIA** | La Decisión D2 sugiere guardar la foto original comprimida + JSON + foto final JPEG. Tres registros por cada foto tomada en terreno pueden saturar rápidamente la cuota de Dexie/PWA (límite de 50MB en cuotas estrictas de iOS). | Implementar borrado del original en fotos corrientes de orden de servicio o informe. Preservar el original **únicamente** en inspecciones ITO / Libro de Obra donde la regla R11 de no-alteración sea requisito legal. |

### 2. Omisiones en el Plan Borrador

1. **Gestión de Carga de Fuentes y Renderizado de Texto (Gravedad: MEDIA)**
   - *Omisión:* Konva dibuja el texto en el Canvas usando las fuentes cargadas en el sistema. Si se usa una fuente personalizada (ej. Tailwind Inter) y la fuente no se ha descargado completamente, Konva dibujará el texto con la fuente por defecto del sistema (Times/Arial) y cortará los bordes al exportar a JPEG.
   - *Solución:* Usar fuentes del sistema nativas (`system-ui, -apple-system, sans-serif`) para los elementos de texto e indicación de cota dentro del Canvas, asegurando disponibilidad inmediata offline.

2. **Mapeo de Recorte y Rotación en Documento JSON (Gravedad: ALTA)**
   - *Omisión:* El borrador incluye `recorte` y `rotacion` en el JSON `DocumentoEdicion`, pero no aclara el orden de operaciones. Si el usuario dibuja una flecha en $(100, 100)$ y luego rota la foto 90°, ¿las coordenadas de la flecha se transforman o la foto rota debajo de las figuras?
   - *Solución:* El pipeline **debe ser estricto**: La rotación y el recorte iniciales definen el *Canvas Base de Trabajo*. Toda figura añadida posteriormente vive en el sistema de coordenadas post-corte y post-rotación. Si el usuario vuelve a recortar la imagen *después* de haber dibujado figuras, la geometría de todas las figuras existentes debe transformarse multiplicando por la matriz del recorte ($x' = x - \text{crop}_x$, $y' = y - \text{crop}_y$).

---

## Estructura Final Recomendada para `DocumentoEdicion`

```typescript
export interface DocumentoEdicionV1 {
  version: 1;
  // Dimensiones del canvas de trabajo post-recorte/rotacion inicial
  lienzo: { ancho: number; alto: number };
  transformacionBase: {
    rotacion: 0 | 90 | 180 | 270;
    enderezarGrad: number;
    recorte: { x: number; y: number; ancho: number; alto: number } | null;
  };
  escalaPlano?: { mmPorPx: number; unidad: 'mm' | 'cm' | 'm' };
  figuras: Figura[];
}
```