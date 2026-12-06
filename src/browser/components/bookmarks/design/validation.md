# Validación del administrador nativo de marcadores

Fecha: 2026-12-05. Cambios mantenidos en `src/`; navegador actualizado mediante `npm run import` y `mach build faster`. Los perfiles usados son temporales y contienen datos de prueba.

## Funcionamiento y accesibilidad

Cuatro suites headless completadas. 285 aserciones correctas, 1 comprobación auxiliar marcada como TODO por el harness y cero resultados inesperados.

| Suite                                     | Aserciones correctas | TODO del harness | Inesperados |
| ----------------------------------------- | -------------------: | ---------------: | ----------: |
| `browser_bookmarks.js`                    |                   47 |                0 |           0 |
| `browser_bookmarks_organization.js`       |                   62 |                1 |           0 |
| `browser_bookmarks_presentation.js`       |                  163 |                0 |           0 |
| `browser_bookmarks_search_performance.js` |                   13 |                0 |           0 |

El TODO corresponde al comprobador automático de clics cuando el control queda en el fondo de un diálogo modal:

- handleEvent() was unable to perform a11y checks on hidden node: id: tag-selection, tagName: BUTTON, className:

La cobertura incluye operaciones nativas, importación y exportación, paginación, etiquetas y filtros, restauración de preferencias, aislamiento de ventanas privadas, cese de consultas con la página oculta o cerrada, selección, edición y cambios externos. Se recorren con Tab los controles de las 60 filas de prueba, también fuera de la primera pantalla. Se verifica estabilidad de la barra de desplazamiento, foco y selección de texto al cambiar de presentación, borradores al desaparecer su fila, campos de solo lectura al guardar, cancelación y reapertura rápida de confirmaciones, ventanas estrechas y movimiento reducido.

Las capturas `assets/bookmarks-index-editor.png` y `assets/bookmarks-collections.png` proceden del `about:bookmarks` real con un perfil temporal. Los iconos genéricos corresponden a ese perfil sin historial de navegación.

## Rendimiento de la presentación

Referencia: interfaz anterior del commit `88a4dbb2694b8828b5582f6e2dd492971eec913c`. Cinco muestras por interfaz, orden alternado, 20.000 marcadores, primera página de 100 registros y ventana de 1346 × 662. Movimiento normal habilitado en ambas vistas. Sync, blocker y workspaces están desactivados mediante las preferencias del manifiesto de pruebas.

Las dos interfaces se ejecutan con el mismo módulo `about:midori-bookmarks-benchmark`, principal de sistema y protocolo `resource:`. Ambas copias se sitúan en el directorio temporal; solo se reescriben las rutas de los recursos y se permite `resource:` en la directiva de estilos de sus CSP. El backend de Places es compartido y no se sustituye por datos simulados. Se verificó que las copias generadas por `prepare-comparison.mjs` coinciden byte a byte con las utilizadas en la medición.

`openingMs` termina al prepararse la primera página del DOM. `documentReadyMs` utiliza el origen temporal del documento y excluye parte de la creación de la pestaña. `firstFrameMs` añade dos llamadas consecutivas a `requestAnimationFrame` después de preparar los resultados para incluir un ciclo de renderizado. Esta última métrica no es FCP, FPS ni INP.

| Métrica, mediana                                  | Interfaz anterior |    Índice |   Cambio |
| ------------------------------------------------- | ----------------: | --------: | -------: |
| Pestaña y DOM preparado (ms)                      |             368,9 |     349,0 |  -5,39 % |
| Documento preparado desde su origen temporal (ms) |             347,1 |     323,9 |  -6,70 % |
| Pestaña y fotograma con resultados (ms)           |             407,8 |     394,2 |  -3,34 % |
| Elementos del DOM                                 |              1132 |       780 | -31,10 % |
| Memoria del documento (bytes)                     |         2.005.912 | 1.991.144 |  -0,74 % |

El DOM se reduce un 31,1 %. La mediana hasta el fotograma con resultados baja un 3,3 % en esta ejecución. La diferencia de memoria del documento es inferior al 1 % y está dentro de la variación observada: se considera estable y no acredita ahorro de RAM del proceso. La medición se realizó con otras aplicaciones y compilaciones activas; cinco muestras de un equipo no permiten garantizar porcentajes para otros equipos ni atribuir a esta página cambios en el rendimiento global del navegador.

La memoria procede de los informes por ventana tras la minimización de memoria de Gecko. Cada muestra utiliza una URI con identificador propio para excluir documentos anteriores. Antes de cada apertura, los informes de los documentos anteriores de la comparativa sumaron cero bytes. El JSON conserva también RSS y desgloses; RSS no se usa como prueba de reducción de memoria de esta función.

Se excluyen del informe las comparaciones preliminares con distintas direcciones, protocolos o ubicaciones de recursos, la ejecución ampliada interrumpida y las copias con trazas de diagnóstico. No se introduce instrumentación en el código del producto. No se conserva `content-visibility`: no aportó una reducción de memoria demostrada en las pruebas realizadas.

## Búsqueda y filtros

Misma base nativa, 20.000 marcadores y 11 muestras por caso. Valores en milisegundos; las lecturas son independientes de la preparación de la interfaz.

| Caso             |    p50 |    p95 |
| ---------------- | -----: | -----: |
| common           |  16.94 |  57.84 |
| rare             | 113.03 | 170.69 |
| missing          | 114.07 | 144.44 |
| tag              | 121.22 | 151.36 |
| refinement       |   2.72 |   3.93 |
| empty-refinement |   0.02 |   0.10 |
| domain           |  10.20 |  19.03 |
| combined         |   4.38 |  10.38 |

La actualización del DOM desde la entrada de texto incluye la espera de agrupación de pulsaciones de 160 ms, o 40 ms al refinar candidatos. En esta ejecución estuvo entre 101.3 y 452.1 ms, con carga concurrente en el equipo. No mide el instante de presentación de los píxeles. La búsqueda nativa y sus algoritmos se conservan; cambiar entre Índice y Colecciones no hace otra consulta a Places. Las pruebas verifican cero consultas adicionales en reposo, con la pestaña oculta o después de cerrarla.

## Importación y comprobaciones estáticas

`npm run import` y `mach build faster` finalizaron correctamente. La integridad Rust verificó 880 paquetes resueltos y 379 checksums de archivos de Midori. Los archivos de diseño y las capturas no se incluyen en `browser.jar`.

ESLint de los módulos del producto y el preparador, Prettier de los archivos modificados y `git diff --check` finalizaron correctamente. No se ejecutó CI remota ni una compilación completa de C++/Rust para estos cambios de interfaz.

## Repetición de la comparación

Desde la raíz del repositorio:

```sh
node src/browser/components/bookmarks/test/prepare-comparison.mjs --baseline 88a4dbb2694b8828b5582f6e2dd492971eec913c
npm run import
```

El preparador imprime las rutas `baseline` y `current` de nuevas copias temporales. Pasarlas a las variables correspondientes. Las rutas de esta ejecución fueron:

```text
baseline: /tmp/midori-bookmarks-ui-8bgnhV/baseline
current: /tmp/midori-bookmarks-ui-8bgnhV/current
```

Con el motor local compilado, desde `engine`, usando esas rutas:

```sh
mkdir -p /tmp/midori-bookmarks-native/artifacts
MOZ_HEADLESS=1 MIDORI_BOOKMARK_BENCHMARK_MODE=compare-ui MIDORI_BOOKMARK_BENCHMARK_SAMPLES=5 MIDORI_BOOKMARK_MEMORY_DETAILS=1 MIDORI_BOOKMARK_BASELINE_UI=/tmp/midori-bookmarks-ui-8bgnhV/baseline MIDORI_BOOKMARK_CURRENT_UI=/tmp/midori-bookmarks-ui-8bgnhV/current bash ../scripts/with-mach-python.sh python3 ./mach mochitest --headless --log-raw /tmp/midori-bookmarks-native/artifacts/repeat-comparison.jsonl browser/components/bookmarks/test/browser/browser_bookmarks_performance.js > /tmp/midori-bookmarks-native/artifacts/repeat-comparison.log 2>&1
```

Los registros completos de esta ejecución y `report.json` están en `/tmp/midori-bookmarks-native/artifacts/`. Las cuatro suites funcionales se registraron en `native-functional.log` y `native-functional-raw.jsonl`; la comparación final, en `fair-comparison.log` y `fair-comparison-raw.jsonl`.

## Alcance de la entrega

Índice y Colecciones funcionan en el administrador nativo y conservan sus operaciones. El almacenamiento de papelera persistente, descripciones, miniaturas personalizadas y revisión de duplicados sigue pendiente según `architecture.md`; los prototipos de diseño no se conectan al perfil real.
