# Revisión de Gemini: prototipo del editor de imágenes

**Modelo:** gemini-3.6-flash · **Fecha:** 2026-12-15 · **Archivo revisado:** `docs/PROTOTIPO_EDITOR_IMAGENES.html`

Gemini revisó el código en busca de errores; Claude verificó cada hallazgo contra el código y las pruebas del navegador
antes de aplicarlo. Gemini tuvo dos respuestas «alta demanda» (503) y una respuesta cortada por longitud; se le pidió
una segunda pasada sin repetir lo ya revisado.

## Veredicto por hallazgo

| # | Hallazgo de Gemini | Veredicto | Acción |
|---|--------------------|-----------|--------|
| 1 | La cota fuera de rango usa `nx` en la coordenada Y | **Falso.** El código ya usa `ny` | Ninguna |
| 2 | Salto de zoom al soltar y volver a poner un dedo | **Falso en lo principal:** el gesto se recalcula al volver a apoyar. **Real en parte:** un asa arrastrada quedaba a medias al iniciar el gesto de dos dedos | Se deshace también el arrastre de asas |
| 3 | La URL de la copia no se libera al cerrar tocando fuera | Real, gravedad baja (no «alta») | Se libera siempre al cerrar la hoja |
| 4 | `roundRect` no existe en Safari anterior a 16 y deja el lienzo en blanco | Real | Alternativa con rectángulo |
| 5 | Deshacer mientras se edita un texto deja una referencia vieja | Real | Deshacer y rehacer cierran la edición de texto |
| 6 | Safari de iPhone deja la página corrida tras el teclado | Plausible, no comprobado en un iPhone | `scrollTo(0, 0)` al cerrar el texto |
| 7 | No se puede volver a elegir la misma foto | Real | Se limpia el campo de archivo |
| 8 | Con proporción fija, el recorte puede salirse de la foto | Real (en altura) | Se limita la posición del marco |

## Errores que encontró Claude en sus pruebas (no los vio Gemini)

| Error | Corrección |
|-------|------------|
| Los paneles ocultos (`hidden`) tapaban la pantalla porque el CSS les daba `display:flex` | Regla `[hidden]{display:none!important}` |
| Tocar «Borrar» deseleccionaba la figura antes de borrarla | El lienzo ignora los toques sobre los botones flotantes |

## Pruebas en el navegador (Chromium, emulación de Pixel 7)

13 de 13: flecha, cuadro, nube y círculo; cota con campo de medida; texto con campo fijo arriba; cambio de color,
grosor y línea; deshacer 4 pasos y rehacer; botón Borrar junto a la figura; girar 90°, enderezar 5° y recortar 1:1;
nombre sugerido `ITO-0001.003.CLI.12.26_R00_OBS-04_ed1.jpg`; imagen final de 128 KB (bajo el tope de 1 MiB); la
siguiente copia propone `ed2`; sin desborde horizontal; sin errores de consola.

**No probado:** Safari de iPhone, gestos reales de dos dedos y teclado real del teléfono.
