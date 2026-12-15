# Encargo a Gemini: editor de imágenes de terreno

Eres un ingeniero de front-end senior con experiencia en editores gráficos sobre canvas (Konva, Fabric) y en
aplicaciones móviles de terreno. Responde en español, en Markdown, con secciones exactamente G1, G2, G3 y G4.

Contexto: aplicación CMMS de climatización (React 19.2.5, Vite, Tailwind 4, Dexie, PWA sin conexión, uso principal en
teléfonos en terreno). El borrador del plan va al final. Claude ya escribió la arquitectura; a ti se te encargan estas partes:

## G1. Especificación geométrica (la parte más importante)
Para cada figura, da fórmulas exactas y una función TypeScript pura, sin dependencias, que devuelva los puntos o
segmentos a dibujar. Coordenadas en píxeles de la imagen. `g` es el grosor en píxeles.
1. **Flecha estilo WhatsApp**: punta triangular rellena cuyo tamaño crece con el grosor; en flechas cortas la punta
   se reduce para no superar una fracción del largo; el trazo termina en la base de la punta (no la atraviesa).
   Define largo de punta, ancho de punta, mínimos y máximos. Función `puntosFlecha(x1,y1,x2,y2,g)`.
2. **Nube de revisión** dentro de un rectángulo (x, y, ancho, alto): arcos convexos hacia afuera a lo largo del
   perímetro, con radio de arco dependiente del grosor y del tamaño, número entero de arcos por lado para que cierre
   sin huecos ni solapes en las esquinas. Función `trazoNube(x,y,ancho,alto,g)` que devuelva comandos de path SVG.
3. **Cota lineal** entre p1 y p2 con desfase d (perpendicular): líneas de referencia con separación y prolongación,
   línea de cota, terminaciones (flecha cerrada pequeña o trazo oblicuo de arquitectura), texto centrado y paralelo a
   la cota, legible (nunca de cabeza), con regla para cuando el texto no cabe entre las terminaciones.
   Función `geometriaCota(p1,p2,d,g,anchoTexto)`.
4. **Patrones de línea** (discontinua, punteada, eje trazo-punto) expresados como arreglo `dash` proporcional al grosor,
   con extremos redondeados; aclara cómo lograr puntos redondos con `lineCap: 'round'`.
Incluye para cada función 2 o 3 casos de prueba con valores esperados.

## G2. Comparación de bibliotecas
Verifica o corrige la elección de Konva + react-konva 19.2.7 frente a Fabric.js 7, tldraw y canvas propio:
manijas de transformación, eventos táctiles y gestos de dos dedos, serialización, exportación con pixelRatio, tamaño del
paquete, licencia y riesgos de compatibilidad con React 19.2. Señala lo que no puedas afirmar con certeza.

## G3. Interfaz táctil
Diseña la disposición de la pantalla del editor en un teléfono vertical (barra de herramientas, selector de estilo,
deshacer, guardar), los gestos (dibujar con un dedo, zoom y desplazamiento con dos dedos, selección), cómo se edita
el texto con el teclado del sistema sin que tape el lienzo, y tamaños táctiles mínimos.

## G4. Revisión crítica del borrador
Lista inconsistencias, riesgos subestimados y omisiones, con gravedad alta, media o baja y una recomendación concreta.
Sé directo; no repitas lo que el borrador ya dice bien.

---

