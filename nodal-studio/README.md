# Nodal Studio

Extensión Manifest V3 para Chrome, Edge, Brave, Opera y Firefox, ligera y sin dependencias, para admins y developers de Salesforce.

Panel con 4 pestañas (Objects, Users, Shortcuts, Org), Show API Names, Show All Data, Data Export (SOQL), Data Import (CSV y Excel), Bulk Jobs, Anonymous Apex, Debug Logs, Org Limits, Options y, opcionales en la barra del panel, REST Explorer, Schema Explorer y Jobs.

## Estructura

```
nodal-studio/
├── manifest.json               MV3 · cookies, storage, unlimitedStorage, notifications · options_ui (fuente única de los dos paquetes)
├── background.js               Service worker: sesión, contexto, objetos, usuarios, org, preferencias por org
├── icons/
│   ├── nodal-studio.svg        Logo maestro: un rayo y un panel lateral
│   └── icon16/32/48/128.png    Exportados del SVG (fondo transparente)
├── tools/
│   ├── build.ps1               Genera los paquetes de Chromium y de Firefox en ..\dist y borra los .zip de otras versiones
│   └── verify.ps1              Verificación rápida del código, el manifiesto, los íconos y los paquetes
├── content/
│   ├── api-names.js            Show API Names (inyección en la página)
│   └── content.js              Disparador lateral, panel de 4 pestañas y favicon por org (Shadow DOM)
├── lib/
│   ├── browser-compat.js       NodalCompat: diferencias entre navegadores (API, cookies, notificaciones, portapapeles, audio)
│   ├── storage-safe.js         Escrituras seguras: bloqueo entre pestañas, copia automática y errores visibles
│   ├── retry.js                Peticiones con tiempo máximo, cancelación y reintentos controlados
│   ├── data-worker.js          Web Worker de datos (lo usan Data Export, Data Import y Jobs)
│   ├── query-table.js          En el worker: filas de una consulta grande, filtro, orden y exportación
│   ├── import-job.js           En el worker: lectura de archivos, estado por fila, lotes y cargas de Bulk
│   ├── import-values.js        Conversión de valores de Data Import (fechas, números, booleanos, lookups)
│   ├── spreadsheet.js          En el worker: tipo de archivo de Excel y conversión de cada celda
│   ├── xlsx-reader.js          En el worker: libros .xlsx / .xlsm (ZIP + XML)
│   ├── xls-reader.js           En el worker: libros .xls (Excel 95 a 2003)
│   ├── html-table.js           En el worker: informes de Salesforce exportados como .xls (HTML)
│   ├── markup.js               Lectura incremental de XML y HTML
│   ├── split-export.js         En el worker: CSV repartido en archivos por filas o por tamaño
│   ├── split-download.js       Descarga de un query job por lotes, elección de la división y lista de archivos
│   ├── job-store.js            Jobs lanzados desde Nodal Studio, avisos ya dados y división preferida
│   ├── finish-alert.js         Aviso coordinado al terminar una consulta o un job
│   ├── sound.js                Tonos con Web Audio y audio propio
│   ├── sound-panel.js          Ajustes del sonido (Options y campana)
│   ├── date-format.js          Formato corto de fechas (página y worker)
│   ├── date-prefs.js           Preferencia y ajustes de las fechas
│   ├── popover.js              Panel flotante anclado a un botón
│   ├── block-store.js          Filas por bloques en IndexedDB y archivos escritos por partes
│   ├── delimited.js            Lectura y escritura incremental de CSV / TSV
│   ├── dataset.js              Comunicación de la página con el worker y caché de las filas visibles
│   ├── virtual-table.js        Tabla que sólo dibuja las filas visibles
│   ├── job-progress.js         Barra de progreso con registros, lotes, tiempo y Cancelar
│   ├── record-id.js            Validación de Ids y conversión a 18 caracteres
│   ├── settings.js             nodal.settings y nodal.orgs (pestaña, barra, API Version, tema, escala, fuente del editor, color por org)
│   ├── icons.js                Íconos SVG (set Lucide, trazo uniforme)
│   ├── appearance.js           NodalAppearance: temas, escala y fuentes del editor (páginas y panel)
│   ├── theme-mode.js           Aplica el tema, la escala y la fuente del editor antes de pintar
│   ├── notify.js               Servicio único de notificaciones: toasts, tarjeta y escritorio
│   ├── apex-store.js           Saved Scripts, recientes y editor en curso de Anonymous Apex
│   ├── json-view.js            Visor JSON colapsable
│   ├── apex-log.js             Resaltado Apex y análisis de Debug Logs (filtros, límites)
│   ├── soql.js                 Resaltado, formateo y autocompletado SOQL
│   ├── query-store.js          Saved Queries, historial y tags
│   ├── session.js              Mapeo de la cookie "sid" entre dominios de la org
│   ├── salesforce-api.js       Núcleo REST / Tooling / Composite / Bulk / SOAP
│   ├── ui.js                   DOM, CSV/TSV, portapapeles, barra superior (reexporta toast)
│   ├── select-menu.js          Menú desplegable estilizado sobre un <select> nativo (Copy IDs)
│   ├── themes.css              Los nueve temas: un bloque de tokens de color por tema
│   ├── theme.css               Sistema de diseño v5: medidas y componentes, con la fuente del sistema
│   ├── editor-font.css         Fuente de los editores de Query y Apex (solo la cargan esas dos páginas)
│   └── fonts/                  Fuentes del editor, sin modificar (woff2)
└── pages/
    ├── show-all.html/.js
    ├── query-editor.html/.js   Data Export
    ├── query-results.js        Tabla de resultados: orden, filtro, edición inline, Copy IDs, exportación
    ├── query-large.js          Resultados grandes (en el worker, de sólo lectura)
    ├── query-delete.js         Eliminar los registros de los resultados: confirmación, lotes, progreso y resumen
    ├── data-import.html/.js    Insert / Update / Upsert / Delete
    ├── jobs.html/.js           Bulk Jobs: monitor, detalle, abortar y descargas
    ├── rest-console.html/.js   REST Explorer (oculto en la barra por defecto)
    ├── apex.html/.js           Anonymous Apex y Saved Scripts
    ├── logs.html/.js           Debug Logs y Trace Flag
    ├── schema.html/.js         Schema / Object Explorer (oculto en la barra por defecto)
    ├── limits.html/.js         Org Limits
    └── options.html/.js        Options
```

## Instalación (modo desarrollador)

1. Abre `chrome://extensions` y activa **Modo de desarrollador**.
2. Pulsa **Cargar descomprimida** y elige la carpeta `nodal-studio` (si ya estaba cargada, pulsa ↻).
3. Recarga la pestaña de Salesforce.

En Edge, Brave y Opera los pasos son los mismos (`edge://extensions`, `brave://extensions`, `opera://extensions`).

## Paquetes por navegador

```powershell
powershell -ExecutionPolicy Bypass -File nodal-studio\tools\build.ps1
```

Crea en `dist\` las carpetas `chromium` y `firefox` y un `.zip` de cada una, con `LICENSE` y `THIRD-PARTY-NOTICES.md` incluidos. `manifest.json` es la única fuente: el script obtiene de él el manifiesto de Firefox (`background.scripts`, `browser_specific_settings.gecko`), porque ningún manifiesto único sirve para todas las versiones.

Después de generar los paquetes, `tools\verify.ps1` comprueba el código, el manifiesto, los íconos y que `dist\` coincida con la fuente (no modifica nada y termina con código 1 si algo falla):

```powershell
powershell -ExecutionPolicy Bypass -File nodal-studio\tools\verify.ps1
```

| Navegador | Mínimo | Cómo cargarlo |
|---|---|---|
| Chrome, Edge, Brave, Opera | Chromium 128 | La carpeta `nodal-studio` o `dist\chromium` |
| Firefox | 128 | `about:debugging` › Este Firefox › Cargar complemento temporal › `dist\firefox\manifest.json` |

- **Firefox**: si no concediste el acceso a los sitios de Salesforce al instalar, pulsa el icono de Nodal Studio. Las sesiones de cada contenedor y ventana privada no se mezclan. Firefox no permite notificaciones silenciosas desde una extensión.
- **Incógnito en Chromium** (`"incognito": "split"`): cada ventana usa sólo su propia sesión.

## Temas, escala y apariencia

La estética, las paletas y las fuentes son las de Lightning Live Studio, con CSS propio y sin recursos externos. Los colores son tokens de `lib/themes.css` y los componentes están en `lib/theme.css`, que usan por igual las páginas y el panel.

Reglas de estilo, para que se vea igual en Chromium y Firefox:

- No se usa `backdrop-filter`, `:has()`, `color-mix()`, `:is()`, nesting, degradados ni transiciones. La única animación es el indicador de carga, y se detiene si el sistema pide menos movimiento.
- **Tarjetas** planas con borde de 1 px y radio de 3 px. `--shadow` se reserva a lo que flota (menús, diálogos, avisos y el panel), que usa el fondo `--raised`.
- **Botones, campos y listas** miden 28 px (`--control`). Variantes: neutral (`btn`), brand (`btn-primary`), success, destructive (`btn-destructive` en confirmaciones, `btn-destructive-text` en barras) y sólo ícono (`btn-icon`).
- **Tablas**: solo divisores horizontales, sin cebra; el divisor de columna aparece con el cursor sobre la cabecera.
- El foco es un contorno de 2 px (`--focus`) y, en los campos, el borde de marca con `--focus-ring`.
- El panel vive en un Shadow DOM cerrado y bloquea lo que podría heredar de Salesforce. Las etiquetas de *Show API Names* llevan prefijo `nodal-` y un reset local.

| Token | Uso |
|---|---|
| `--primary` / `--primary-dark` · `--primary-solid` / `--on-primary` | Enlaces y texto de botones / al pasar el cursor · fondo de botones brand e interruptores / su texto |
| `--success-…` · `--error-…` · `--warn-…` | Estados correctos · errores, Producción y acciones destructivas · avisos |
| `--bg` / `--surface` / `--raised` / `--field` | Fondo, tarjetas, elementos flotantes y campos |
| `--row-hover` / `--primary-weak` / `--draft` | Bajo el cursor / seleccionado / celda con un cambio sin guardar |
| `--border` / `--border-soft` / `--border-strong` | Tarjetas / divisores / campos y botones |
| `--text` / `--text-2` / `--muted` | Texto principal, etiquetas y secundario |
| `--syn-…` | Colores del código: SOQL, Apex y JSON |

**Temas**: Options › Panel › **Tema** (`nodal.settings.theme`). Oscuros: Tokyo Night, Dracula, One Dark Pro, Catppuccin Mocha, GitHub Dark y Monokai Pro. Claros: Tokyo Light, GitHub Light y Catppuccin Latte. `auto` alterna Tokyo Night y Tokyo Light con el sistema. Los valores `light` y `dark` de versiones anteriores se leen como Tokyo Light y Tokyo Night. Todos los textos llegan a un contraste de 4,5:1.

**Escala**: Options › Panel › **Escala de la interfaz** (`nodal.settings.scale`), del 75 al 150 % en pasos de 5, con 110 % de forma predeterminada. `--zoom` alimenta la propiedad CSS `zoom` en `<html>` y en el host del panel. Al escribir estilos o posiciones:

- Usa `calc(100 * var(--vh))` y `--vw` en lugar de `100vh` y `vw`, que también se amplían.
- Usa `:root[data-narrow~="…"]` en lugar de `@media (max-width: …)`, que no tiene en cuenta la escala. Los puntos de corte están en `lib/theme-mode.js`.
- Divide entre `pageZoom()` (`lib/ui.js`) lo que midan `getBoundingClientRect()`, `innerWidth` o el puntero antes de usarlo como posición CSS.

Las páginas aplican el tema, la escala y la fuente del editor antes del primer pintado con `lib/theme-mode.js`, que guarda una copia en `localStorage` (`nodal.theme`, `nodal.scale` y `nodal.editorFont`).

**Fuente del editor (Query / Apex)**: Options › Panel (`nodal.settings.editorFont`): `jetbrains-mono` (predeterminada), `fira-code`, `cascadia-code` o `system`. Solo afecta a `.qe-editor .qe-layer`, es decir, al editor SOQL de Data Export y al de código de Anonymous Apex. El resto, incluidas las tablas, los logs y los visores de JSON, usa la fuente del sistema (`--font`): no declares fuentes monoespaciadas en `theme.css`.

**Íconos**: set [Lucide](https://lucide.dev) (licencia ISC) en `lib/icons.js`, trazo 1.75 redondeado, `currentColor`. Los nombres de las claves no cambian (`data-icon="…"`, `NodalIcons.svg("…")`).

## Disparador lateral

- Pestaña de 18 × 48 px pegada al borde derecho, de fondo sólido y con un chevron `<` en el color de acento.
- Hover: crece 4 px, opacidad 100 %, borde de acento y tooltip `Nodal Studio [Ctrl+Alt+I]`.
- **Arrastre vertical**: distingue arrastre (≥ 4 px) de clic y guarda la posición en `chrome.storage.local` (`nodal.trigger.top`). Con el teclado: `Alt+↑` / `Alt+↓`.
- **`Ctrl+Alt+I`** (`Ctrl+Option+I` en macOS) abre y cierra el panel; también el icono de la barra de Chrome.

## Panel

Cabecera con el logo, **Nodal Studio**, un punto con el color de la org (si tiene favicon personalizado), el dominio y ×. Cuatro pestañas con `Alt+1…4` o clic; se abre en la pestaña elegida en Options.

| Pestaña | Contenido |
|---|---|
| **Objects** | Buscador por nombre, etiqueta, API Name, **prefijo de 3 caracteres** o **Record Id de 15/18**. Cada resultado salta en 1 clic a **Show All Data** (último registro modificado), **Fields**, **Object Manager**, **Record Types**, **List View** y **Export SOQL**. Sin búsqueda: contexto de la página (objeto, Id, creado, editado) y **Show all data** (`a`), **Show API Names** (`p`) y **New &lt;Objeto&gt;** (`n`). |
| **Users** | Buscador por nombre, username o email (sin texto: usuarios activos recientes). **Login As**, **Detail**, **Profile**, **Perm Sets** y **PS Groups** desplegables con enlaces a Setup. |
| **Shortcuts** | Buscador de páginas de Setup: Flows, Apex Classes, Apex Triggers, Debug Logs, Profiles, Permission Sets, Custom Metadata Types, Custom Labels, Scheduled Jobs, Apex Jobs, Deployment Status, Object Manager, Named Credentials, Company Information, Sandboxes y más. ↑↓ y Enter. |
| **Org** | Org ID (copiable), instancia, entorno (Production / Sandbox / Developer / Scratch), dominio, **API Version** por org, **color y etiqueta del favicon** y enlaces a Org Limits, Company Information y Options. |

**Barra de herramientas**: Export, Import, Apex, Logs, Limits y Options como tiles con íconos lineales Lucide de 20 px, micro-etiqueta y tooltip. REST, Schema y Jobs se activan en Options. Desde un objeto, registro o List View, **Export** abre Data Export con la precarga de SOQL ofrecida.

**Favicon por org**: el color y la etiqueta (1–3 caracteres) sustituyen el favicon de Salesforce en vivo, se mantienen al navegar y se restauran al quitar el color.

## Show API Names

- **Lightning:** usa el atributo `data-target-selection-name="sfdc:RecordField.Objeto.Campo"` para el nombre exacto y, como respaldo, empareja las etiquetas visibles con el describe del objeto (incluye variantes como *Account Owner* → `OwnerId`).
- **Classic:** empareja las celdas `labelCol` con el describe.
- Recorre shadow roots abiertos y vuelve a anotar cuando Lightning cambia el DOM.
- Clic en un API Name → se copia. Al desactivarlo se eliminan los badges sin recargar.

## Show All Data

- Todos los campos del registro con **Etiqueta, API Name (clic para copiar), Tipo y Valor**.
- **Filtro por Label, API Name, Valor o todo** (`/` enfoca el filtro), **Ocultar vacíos**, **Solo editables**, orden por columna.
- Cada campo enlaza a su **definición en Setup** (FieldDefinition → Object Manager).
- **Edición inline** vía REST (doble clic o el lápiz; **Guardar** / **Cancelar** en el pie) con errores de validación por campo. En producción, guardar y clonar avisan y piden confirmación.
- **Clone Record**: crea un registro nuevo con los campos creables con valor (sin Id, únicos, autonuméricos, calculados ni compuestos), previa confirmación, y abre el clon.
- Lookups con el nombre del padre, **vista JSON**, enlaces a Fields, Record Types, Object Manager y Data Export. Soporta registros de la Tooling API.

## Data Export

- **Vista única**: una sola consulta en curso, guardada sola en `chrome.storage.local` (`nodal.qe.current`) y recuperada al volver a abrir Data Export. Para alternar entre consultas se usan el **Historial** y las **Saved Queries**.
- **Precarga inteligente**: al abrir desde un registro (`WHERE Id = …`), una List View (la SOQL real de la vista) o un objeto (Id, campo nombre y campos habituales), una barra ofrece **Cargar SOQL** (Ctrl+Z recupera la consulta anterior). Con el editor vacío, o desde *Export SOQL* del panel, se carga directamente.
- **Cabecera de resultados fija** (`position: sticky; top: 0`): Copy IDs, Copy Excel / CSV / JSON, descargas, filtro, contador de filas y tiempo de ejecución quedan siempre a la vista encima de la tabla, que se desplaza por dentro con la fila de columnas fija.
- **Columnas**: clic en la cabecera para ordenar; se arrastra su borde derecho para cambiar el ancho.
- **Cambios pendientes**: las celdas modificadas quedan en color crema y un pie con **Guardar** / **Cancelar** aparece sólo mientras haya cambios. Los atajos y la ayuda de edición están en el botón **?**.
- **Sin selección por fila**: todas las acciones trabajan sobre las filas visibles con el filtro actual. La tabla es virtual: sólo dibuja las filas que se ven, con cualquier número de registros.
- **Bulk API 2.0** (interruptor junto a Query All y Tooling API): crea un job de consulta, muestra su estado y descarga los resultados por lotes con `Sforce-Locator`. No admite `GROUP BY`, `COUNT()` y otros agregados, `OFFSET`, `TYPEOF` ni subconsultas de hijos: se avisa antes de crear el job. Tampoco admite direcciones (`BillingAddress`), geolocalizaciones ni `FIELDS()`: en ese caso un botón los cambia por sus campos (`BillingStreet`, `BillingCity`…) y ejecuta la consulta. Cancelar aborta el job en Salesforce; si ya se estaban descargando los resultados, se conservan los recibidos.
- **Enviar a Jobs**: crea el mismo job (respeta **Query All**) sin esperar por él. El editor queda libre y se puede cerrar la pestaña: el seguimiento y la descarga están en **Jobs**. También quedan registradas ahí las consultas ejecutadas con el interruptor Bulk API 2.0.
- **Resultados grandes** (Bulk, o REST desde 50.000 filas): viven en un Web Worker con IndexedDB y son de sólo lectura. El filtro, el orden, el CSV y el JSON se calculan en el worker. Límites: 100.000 filas al copiar al portapapeles (la descarga no tiene límite) y 3 millones al ordenar por una columna de texto.
- **Copy IDs**: 1 clic copia los IDs únicos (sin vacíos ni null, deduplicados a 18) de las filas visibles con el filtro activo. Formatos: `'a', 'b'` (predeterminado), `('a', 'b')`, uno por línea o CSV sin comillas; selector de columna cuando hay varias (Id, OwnerId…). Toast "✓ 42 IDs únicos copiados".
- Celdas de ID con **copiar**, **abrir en Salesforce** y **Show All Data**.
- **Query All**, **Tooling API**, `Ctrl/Cmd+Enter`, **Stop** (AbortController, o Esc) y barra de progreso con registros, lotes y tiempo.
- **Autocompletado** de objetos, campos, relaciones padre e hijas, funciones y cláusulas (↑ ↓, Tab/Enter, Esc).
- **Exportación**: Copy Excel (TSV), Copy CSV, Copy JSON, Download CSV (UTF-8 con BOM), Download JSON y Copy IDs. Con resultados grandes, **CSV en partes…** reparte las filas visibles en varios archivos (ver *Bulk Jobs*).
- **Delete**: aparece cuando la consulta devuelve la columna `Id` del objeto principal y no es de agregación. Elimina los registros de las filas visibles (filtro actual, Ids deduplicados) tras una confirmación con el objeto, el número exacto y el aviso de la Papelera de reciclaje; desde 11 registros, y siempre en producción, hay que escribir el nombre del objeto. Método: REST sObject Collections (lotes de 200, `allOrNone=false`) o Bulk API 2.0 (propuesto desde 2.000 registros, con un job por cada 250.000); Tooling API registro a registro. Progreso en vivo con **Detener** (REST termina el lote en curso; Bulk aborta el job). Al terminar, resumen con eliminados, errores (Id + mensaje de Salesforce, **Copiar errores** en TSV) y sin procesar; las filas eliminadas salen de la tabla, las fallidas quedan marcadas con "!" y **Volver a ejecutar la consulta** la refresca.
- **Historial** buscable sin duplicados seguidos y **Saved Queries** con tags (guardar, cargar, renombrar, eliminar).
- **Tabla**: filtro "Mostrando X de Y", orden por columna, relaciones padre aplanadas, subconsultas en visor JSON, tiempo en ms y edición inline: `Enter` guarda en la fila y `Ctrl/Cmd+Enter` aplica el valor a todas las filas visibles; se guardan con sObject Collections (en producción, previa confirmación).
- **Fechas cortas**: el botón de la barra de resultados muestra las fechas con hora como `DD/MM/YYYY HH:mm`, `YYYY-MM-DD HH:mm:ss` o solo la fecha, en hora local o UTC (menú contiguo). El cambio vale solo para esa página: al volver a abrirla o recargarla se usa el formato predeterminado, que se elige en Options. Se aplica a la tabla, a Copy Excel / CSV / JSON, a las descargas y, con el formato de Options, a los resultados que se bajan desde Jobs (salvo Fallidos y Sin procesar, que quedan en ISO para volver a importarlos). El valor original se conserva: aparece al pasar el cursor, decide el orden y al editar se envía siempre ISO 8601. El filtro busca en ambas formas. Desactivado, todo queda en el ISO original.
- **Aviso al terminar**: tarjeta en la esquina inferior derecha, sonido, notificación del sistema con la pestaña en segundo plano y título de la pestaña, todos con el mismo umbral (Options › Notificaciones). La campana cambia el sonido solo en esa página: al volver a abrirla o recargarla se usan los ajustes de Options.

## Data Import

Cuatro tarjetas: **Configure Import**, **Field Mapping**, barra de acciones y tabla de resultados.

- **Configure Import**: API Type (**REST** con sObject Collections, **Tooling** con un registro por llamada, **Bulk API 2.0**), Action (**Insert, Update, Upsert, Delete**), Object con validación en vivo (lupa ↓ con la lista del Global Describe; un nombre que no existe muestra *Unknown object* en rojo y bloquea Run), Data (pegar desde Excel/CSV, o **Cargar archivo** / arrastrar un `.csv`, `.tsv`, `.xlsx`, `.xlsm` o `.xls`; el texto se lee por partes en UTF-8, UTF-16 o Windows-1252), **Batch size** (1–200, REST), **Threads** (1–10, llamadas en paralelo), formato de fecha y *Vacías = null*.
- **Excel**: se abre la primera hoja visible con datos y, si hay varias, un selector permite cambiar. La lectura es local, en el worker y sin librerías externas. El tipo se reconoce por el contenido: Excel 2007 o posterior, Excel 95 a 2003 e informes de Salesforce exportados como `.xls`. Las fechas pasan a ISO, los números llegan exactos (sin depender de **Decimales**), los ceros a la izquierda de formatos como `00000` se conservan y de las fórmulas se usa el último resultado guardado. Los libros con contraseña y los `.xlsb` no se admiten: se avisa.
- **Custom Headers**: una cabecera por línea (`Nombre: valor`); ↓ abre sugerencias (`Sforce-Auto-Assign`, `Sforce-Duplicate-Rule-Header`, `Sforce-Mru`, `Sforce-Call-Options`). Se envían en cada llamada de REST, Tooling y Bulk. Cabeceras inválidas o reservadas (Authorization, Cookie…) bloquean la ejecución.
- **Detección automática del objeto al pegar**: por la columna `_` / `attributes.type` (formato de Salesforce Inspector) o por el **prefijo de 3 caracteres** de la columna Id (o de cualquier columna con valores de Id), cruzado con el `keyPrefix` del Global Describe de datos y de Tooling. Si el objeto es de Tooling cambia el API Type. El Describe se lanza al momento y el mapeo aparece sin más pasos.
- **Field Mapping**: cada columna se empareja por API name o etiqueta. Verde = campo válido, azul = clave (Id / External Id) o lookup por External Id (`Account.Codigo__c`, `Owner.Username`), rojo = desconocido / no editable / duplicado, gris = ignorada. Cada fila tiene un selector para reasignar o ignorar; **Skip all unknown fields** ignora de una vez todas las rojas.
- **Barra de acciones**: **Run &lt;Action&gt;** (deshabilitado sin datos u objeto válido), **Cancel Queued** (vacía la cola; en Bulk aborta el job), **Retry Failed** (reenvía sólo las filas fallidas). Tras cancelar o cortarse el envío, **Run** ofrece continuar sólo con las filas pendientes. También **Copy (Excel format) | Copy (CSV)**; filtros **Queued / Processing / Succeeded / Failed** con contadores en vivo; **Copy Options** (columnas de resultado, datos originales, sólo filas visibles, copiar Ids, descargar CSV).
- **Resultados**: estado, Id devuelto y mensaje exacto de Salesforce por fila (código, mensaje y campos), filtrable con los checkboxes.
- **Bulk API 2.0**: divide los datos en cargas de hasta 200.000 filas o 50 MB (Salesforce admite unos 100 MB de texto por job) y procesa un job por carga, uno detrás de otro. En cada uno sube el CSV, cierra con `UploadComplete`, sigue su estado y empareja `successfulResults` / `failedResults` / `unprocessedrecords` con cada fila original. Si se corta la subida, aborta ese job y repite la carga con otro (hasta 3 intentos); no hay duplicados porque Salesforce no procesa un job sin `UploadComplete`.
- **Conversión de valores**: fechas `DD/MM/AAAA` o `MM/DD/AAAA` (detectado en Auto) y números de serie de Excel a ISO; fecha-hora local a UTC; números `1.234,56` y `1,234.56` según **Decimales** (en Auto, si toda la columna es ambigua, como `1,234`, pide elegir el formato antes de enviar); booleanos `sí/true/1/x`; multipicklist con `;` o `,`. Celda vacía = se ignora (o `null` con el interruptor); `#N/A` borra el valor.
- Un número, una fecha o un booleano que no se reconoce **no se envía**: la fila queda en Failed con el motivo.
- **Sin confirmar**: filas enviadas sin recibir respuesta. Cuentan en Failed, y *Retry Failed* pregunta antes de reenviarlas para no duplicar registros.
- Aviso de **campos obligatorios** sin columna en Insert/Upsert. Confirmación con el nombre de la org y el entorno; en **producción, Delete exige escribir el nombre del objeto**.

## Bulk Jobs

Monitor de los jobs de Bulk API 2.0 de la org (`/jobs/query` y `/jobs/ingest`), también los creados con otras herramientas que el usuario pueda ver.

- **Lista** del más reciente al más antiguo: Job ID, tipo, objeto, operación, estado, registros procesados y fallidos, inicio, fin y tiempo total. Filtros por tipo, estado (**InProgress** incluye los que están abiertos o en cola), texto y **Desde Nodal Studio**. Salesforce no incluye los contadores en el listado, así que se pide el detalle de los jobs que se muestran (de 50 en 50).
- **Seguimiento automático** mientras haya jobs en curso: cada 3 s si avanzan y hasta cada 30 s si no cambian o la pestaña está oculta. Los jobs abiertos hace más de una hora sin cerrar no se siguen. Al completarse o fallar: los mismos avisos que en Data Export, una sola vez aunque haya varias pestañas de Nodal Studio. Para avisar tiene que quedar abierta Jobs o la pestaña de Export que lo lanzó; si no, se indica al volver a Jobs.
- **Detalle** con el error de Salesforce, los tiempos de proceso y la consulta (si se lanzó desde Nodal Studio). **Abortar** pide confirmación.
- **Descargas**: `successfulResults`, `failedResults` y `unprocessedRecords` de los jobs de ingesta, y los resultados de los query jobs completados. Salesforce los conserva 7 días.
- **División automática** de los query jobs: cada 100.000, 250.000, 500.000 o 1.000.000 de filas, en partes de 25, 50 o 100 MB, o un único archivo. Cada parte repite los encabezados, ningún registro se corta entre dos archivos y el BOM de UTF-8 es opcional. Nombres: `Account_20261222_part01.csv` (sin `_partNN` si sólo hay un archivo).
- Los resultados se piden por lotes (`Sforce-Locator` y `maxRecords`) y pasan al disco en el worker: en memoria no hay más de dos lotes. La barra muestra registros, MB y parte; **Cancelar** corta la petición en curso y conserva las partes ya completas.

## REST Console

- **GET, POST, PUT, PATCH y DELETE** sobre `/services/data/vXX.X/…`, `/tooling/…` y `/services/apexrest/…`. Las rutas relativas se resuelven contra la versión de la org.
- **Sugerencias** al enfocar la URL (o `↓`): endpoints comunes con el objeto y el registro del contexto, `/sobjects/<Objeto>` mientras escribes y las 20 peticiones recientes (se guardan el método y la ruta, nunca el body). Los `{marcadores}` se seleccionan para reemplazarlos.
- **Body JSON** con validación en vivo (línea y columna del error), **Formatear** y bloqueo del envío si no es válido.
- **Respuesta**: estado, tiempo, tamaño y tipo; árbol colapsable (**Expandir / Colapsar**) o texto; cabeceras; copiar y descargar. Las rutas `/services/data/…` de la respuesta se abren con un clic.
- DELETE pide confirmación; en producción también cualquier método distinto de GET. `Ctrl+Enter` envía.

## Anonymous Apex

- Editor con resaltado, `Tab` / `Shift+Tab` para indentar, `Ctrl+Enter` ejecuta y nivel de log Apex (Finest…Error). El código, el script abierto y el nivel se recuperan al volver (`nodal.apex.current`).
- **Saved Scripts**: **Guardar** (`Ctrl/Cmd+S`) actualiza en 1 clic el script abierto (la cabecera indica *● Modificado* si el código cambió) o pide nombre (obligatorio) y etiqueta corta (opcional); **Guardar como…** (`Ctrl/Cmd+Shift+S`) crea una copia.
- **Panel lateral Scripts** (`Ctrl/Cmd+O`): pestañas **Guardados** y **Recientes**, búsqueda instantánea por nombre, etiqueta o código, y por script **Cargar**, **Renombrar**, **Duplicar** y **Eliminar** (el segundo clic confirma). Recientes guarda las últimas 20 ejecuciones sin duplicados, cargables o guardables como script.
- **En producción pide confirmación** antes de cada ejecución (también si no se pudo comprobar el tipo de org).
- Se ejecuta por la API SOAP con *DebuggingHeader*: el **log vuelve en la misma respuesta, sin Trace Flag**. Si la org tiene SOAP deshabilitado se usa Tooling REST y, si hay Trace Flag, el último ApexLog. Tras un corte de red **no** se repite la ejecución: el código podría haberse ejecutado ya.
- **Compilación / ejecución** con insignias; los errores de compilación y las excepciones llevan el cursor a la línea.
- **Salida USER_DEBUG** por defecto, con filtros de un clic (Todo · USER_DEBUG · EXCEPTION · FATAL_ERROR · Errores · SOQL · DML), búsqueda resaltada, copiar y descargar.
- **Métricas de límites** (SOQL, DML, CPU, heap, filas, callouts) con barras.

## Debug Logs

- Logs recientes (200) con hora, operación, estado, tamaño, duración y usuario; **Sólo mis logs**, filtro de texto, **Auto (10 s)** y navegación con `j` / `k`.
- **Visor** del log seleccionado con filtros de un clic (**EXCEPTION**, **FATAL_ERROR**, USER_DEBUG, Errores, SOQL, DML; se abre en el más relevante), búsqueda libre, límites, copiar, descargar y enlace a Salesforce.
- **Borrar selección** o **Borrar todos / filtrados** (con confirmación).
- **Trace Flag de 30 min en 1 clic** (vía Tooling API; también 15 min, 1 h o 4 h) con el nivel de depuración `Nodal`; muestra si hay uno activo y hasta cuándo, y permite renovarlo.

## Schema Explorer

- Lista de objetos con búsqueda por nombre, etiqueta o **prefijo** (`001`), filtro Estándar / Custom / Custom Settings y objetos de la **Tooling API**.
- Cabecera: etiqueta, API name, prefijo, número de campos y relaciones, permisos (createable, queryable…) y enlaces a **Fields, Record Types, Object Manager, Data Export** (con todos los campos), **Describe en REST** y **Data Import**.
- **Campos**: etiqueta, API name (clic para copiar), tipo con longitud/precisión, referencias (clic para saltar al objeto), obligatorio, único, External Id, **fórmula**, ayuda y **valores de picklist** (el valor por defecto resaltado, dependencias). Filtro por texto, tipo y sólo custom.
- **Relaciones hijas** (nombre para subconsultas, objeto hijo navegable, campo, cascade delete) y **Record Types** (Id, DeveloperName, disponible, por defecto).
- Copiar cualquier tabla en formato Excel. El objeto abierto queda en la URL.

## Org Limits

- Tarjetas de **Daily API Requests, Data Storage, File Storage, Async Apex** y otros límites diarios, en verde, ámbar (≥ 70 %) o rojo (≥ 90 %).
- Tabla completa ordenada por % de uso, con los sublímites por aplicación debajo de su límite, filtro, **Sólo con consumo** y copia en formato Excel.

## Sesión

`lib/session.js` toma la cookie `sid` del dominio visible, extrae el Id de la org y busca la cookie de esa misma org en *My Domain*:

| Dominio visible | Dominio de API |
|---|---|
| `org.lightning.force.com` | `org.my.salesforce.com` |
| `org--dev.sandbox.lightning.force.com` | `org--dev.sandbox.my.salesforce.com` |
| `org.develop.my.salesforce-setup.com` | `org.develop.my.salesforce.com` |
| `org--c.vf.force.com` | `org.my.salesforce.com` |

Permisos: `cookies` (leer `sid`), `storage` y `unlimitedStorage` (preferencias, consultas y scripts guardados, caché de describe) y `notifications` (avisos de escritorio configurables en Options).

El token nunca llega al content script: el panel pide al service worker sólo operaciones concretas (`context`, `objects`, `users`, `userAccess`, `orgInfo`, `fields`, `GET` bajo `/services/data`, y `setOrgPrefs` para el color, la etiqueta y la versión de API locales) de la org de su propia pestaña. Las páginas de la extensión usan el token en la cabecera `Authorization` y nunca lo guardan en `storage`.

## Núcleo `lib/salesforce-api.js`

| Área | Métodos |
|---|---|
| Transporte | `request`, `send` (sin excepción, para la REST Console), `url` |
| Consultas | `query` (paginación automática), `queryPage`, `queryMore`, `queryPath` |
| Describe | `describeGlobal` (caché de sesión por usuario, 30 min), `describe`, `sobjectForId`, `clearDescribeCache` |
| Registros | `getRecord`, `createRecord`, `updateRecord`, `deleteRecord` |
| Colecciones | `collectionBatch`, `collection` (lotes de 200; admiten cabeceras `Sforce-*`) |
| Bulk API 2.0 (jobs de la org) | `bulkJobs` (listado de query o ingest, todas las páginas), `bulkQueryJob`, `bulkJob` |
| Bulk API 2.0 (consultas) | `bulkQueryCreate`, `bulkQueryWait`, `bulkQueryResults`, `bulkQueryAbort` |
| Bulk API 2.0 (ingesta) | `bulkCreateJob`, `bulkUpload`, `bulkSetState`, `bulkWait`, `bulkResults`, `bulkResultsBuffer` |
| Org | `userInfo`, `orgInfo`, `limits`, `versions` |
| Apex / Logs | `executeAnonymous` (SOAP), `apexLogs`, `apexLogBody`, `deleteApexLogs`, `enableTraceFlag` |
| URLs | `recordUrl`, `newRecordUrl`, `setupUrl`, `objectSetupUrls` |

**Reintentos**: las lecturas se repiten tras un corte o un 429/502/503/504, respetando `Retry-After`. Una escritura sólo se repite si Salesforce la rechazó sin ejecutarla (429 o demasiadas llamadas a la vez); si se corta a medias, queda *Sin confirmar*.

La versión de API de cada conexión sale de `lib/settings.js` (`apiVersionFor`): la de la org si se fijó en la pestaña Org u Options, o la predeterminada (62.0).

## Options

`chrome://extensions` → Nodal Studio → **Opciones**, o el botón **Options** del panel.

- Pestaña predeterminada del panel, botones visibles de la barra (REST, Schema y Jobs desactivados por defecto) y API Version predeterminada.
- Tabla de orgs (se registran al abrir el panel en cada una): color y etiqueta del favicon, API Version propia, olvidar la org.
- **Fechas en Data Export**: formato y zona horaria (ISO original por defecto).
- **Sonido de las notificaciones** (valores predeterminados; la campana de Data Export y Jobs los cambia solo para la página abierta): activar o silenciar, volumen y tono: Chime suave, Campana cristalina, Doble pulso, Pop minimalista, Acorde sutil, Gota limpia o Notificación clásica, generados con Web Audio. Los errores usan el mismo tono en su versión de error u otro distinto. Admite un audio propio MP3, WAV u OGG de hasta 500 KB, del que suenan los primeros 10 s. **Probar** reproduce el sonido y enseña la tarjeta.
- **Notificaciones**:
  - *Al terminar una consulta o un job*: tarjeta en la esquina y duración mínima (0, 3, 5, 10 o 30 s; con 0 se avisa también en las consultas rápidas y los errores no esperan).
  - *Escritorio* (`chrome.notifications`): interruptor general; eventos por separado (consultas de Data Export y query jobs, procesos de Data Import e ingest jobs, ejecuciones de Anonymous Apex, errores críticos y fallos de API); *Solo si la pestaña no está activa* y modo silencioso. Si suena el tono de Nodal Studio, la notificación va sin el sonido del sistema (en Firefox lo decide el sistema operativo).
  - *Toasts*: posición (superior/inferior, izquierda/derecha), duración (2 s, 3,5 s, 5 s, 8 s) y *Ocultar avisos rutinarios* (los errores se muestran siempre).
  - Botones **Probar toast** y **Probar notificación de escritorio** (en Chromium comprueba también si el navegador las tiene bloqueadas).
- **Exportar / importar JSON** con la configuración, las fechas, las notificaciones (sin el audio propio), las orgs, las Saved Queries, los Saved Scripts de Anonymous Apex y, opcionalmente, la consulta en curso de Data Export (las copias de la 1.1.0 con pestañas se importan tomando la activa). Al importar, las Saved Queries y los Saved Scripts de igual nombre se actualizan.
- **Restaurar copia automática**: Nodal Studio copia tus datos antes de cada cambio de formato; el botón aparece cuando hay una copia.

## Almacenamiento

| Clave (`chrome.storage.local`) | Contenido |
|---|---|
| `nodal.settings` | Pestaña del panel, barra, API Version predeterminada, tema, escala y fuente del editor |
| `nodal.orgs` | Color, etiqueta, API Version, nombre y entorno por org (Id de 15) |
| `nodal.trigger.top` | Posición vertical del disparador (0–1) |
| `nodal.qe.current` · `nodal.qe.idCopy` | Consulta en curso de Data Export · formato de Copy IDs |
| `nodal.jobs.recent` · `nodal.jobs.notified` · `nodal.jobs.split` | Jobs lanzados desde Nodal Studio (Id, org, objeto y SOQL; 8 días, máximo 100) · Ids de jobs ya avisados · última división elegida |
| `nodal.notifications` | Preferencias de notificaciones de escritorio, tarjeta y toasts |
| `nodal.dates` | Formato predeterminado de las fechas (Options): `{ short, format, zone }` |
| `nodal.sound` · `nodal.sound.file` | Sonido predeterminado al terminar (Options): `{ enabled, tone, errorTone, volume }` (hasta la 1.4.0 era `true` o `false` y se sigue leyendo) · audio propio en base64 |
| `nodal.apex.scripts` · `nodal.apex.current` | Saved Scripts de Anonymous Apex · código, script abierto y nivel de log en curso |
| `nodal.backup` · `nodal.schema` · `<clave>.recovered` | Copia automática · versión del formato · valor con formato inesperado, apartado sin borrarlo |
| `nodal.qe.saved` · `nodal.qe.history` | Saved Queries · historial de Data Export |
| `nodal.apex.history` · `nodal.rest.history` | Últimas ejecuciones de Anonymous Apex · últimas peticiones de REST Console (sin body) |
| `nodal.import.copyOptions` | Opciones de copia de Data Import |

El editor de Data Export y el de Anonymous Apex guardan además su borrador por pestaña (`nodal.qe.tab` y `nodal.apex.tab` en `sessionStorage`), para que dos pestañas abiertas no se pisen.

**Datos temporales**: las filas de una consulta grande o de una importación se guardan en IndexedDB (`nodal-data-…`) y las descargas grandes, en el sistema de archivos privado del navegador. Se borran con la siguiente consulta o descarga o al cerrar la pestaña; si el navegador se cerró de golpe, al volver a abrirlo.

Las claves de versiones anteriores (las que llevaban el nombre antiguo de la extensión y `nodal.qe.tabs`) pasan a su nombre actual la primera vez que se usa (`lib/storage-safe.js`). Si ya hubiera datos con el nombre nuevo no se pisan: los antiguos quedan en `<clave>.recovered`.

## Íconos

`icons/nodal-studio.svg` es el original de todos los tamaños. Si cambia, exporta los 4 PNG con fondo transparente desde un editor de SVG; `verify.ps1` comprueba las medidas y la transparencia.

## Atajos de teclado

| Atajo | Acción |
|---|---|
| `Ctrl+Alt+I` (`Ctrl+Option+I` en macOS) | Mostrar u ocultar el panel (lo gestiona el content script: Chrome no permite `Ctrl+Alt` como comando). Otro atajo adicional: `chrome://extensions/shortcuts` → *Nodal Studio*. |
| `Alt+1…4` | Pestañas del panel |
| `a` · `p` · `n` | Show All Data · Show API Names · New record |
| `Ctrl/Cmd+Enter` · `Esc` | Ejecutar · detener consulta |
| `Ctrl/Cmd+Enter` (editando una celda) | Data Export: aplicar el valor a todas las filas visibles |
| `Ctrl/Cmd+S` · `Ctrl/Cmd+Shift+S` · `Ctrl/Cmd+O` | Anonymous Apex: guardar · guardar como · panel de scripts |
