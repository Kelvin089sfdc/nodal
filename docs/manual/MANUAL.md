# Manual de usuario de Nodal Studio

Guía para admins y developers de Salesforce · Versión 1.7.0

Las capturas y el [PDF](Nodal-v1.6.1-Manual.pdf) son de la versión 1.6.1, cuando la extensión se llamaba «Nodal Studio»: las opciones son las mismas, con el diseño anterior.

## Contenido

1. [Introducción y primeros pasos](#1-introducción-y-primeros-pasos)
2. [Panel lateral](#2-panel-lateral)
3. [Show API Names](#3-show-api-names)
4. [Show All Data](#4-show-all-data)
5. [Data Export](#5-data-export)
6. [Data Import](#6-data-import)
7. [Bulk Jobs](#7-bulk-jobs)
8. [REST Console](#8-rest-console)
9. [Anonymous Apex](#9-anonymous-apex)
10. [Debug Logs](#10-debug-logs)
11. [Schema Explorer](#11-schema-explorer)
12. [Org Limits](#12-org-limits)
13. [Options, sonido y notificaciones](#13-options-sonido-y-notificaciones)
14. [Referencia rápida](#14-referencia-rápida)

Todas las imágenes usan una org de demostración con datos ficticios.

## 1. Introducción y primeros pasos

### Qué es Nodal Studio

Nodal Studio es una extensión de navegador que añade un panel lateral a Salesforce. Con ella puedes consultar, exportar, importar y depurar los datos y metadatos de la org que ya tienes abierta.

- Usa tu sesión de Salesforce. No pide contraseña y no necesita una Connected App.
- Trabaja con tus permisos: si no puedes ver o editar un campo en Salesforce, tampoco puedes hacerlo en Nodal Studio.
- No envía datos a ningún servidor propio. Las consultas, los scripts y las preferencias se guardan en tu navegador.

### Compatibilidad

| Navegador | Versión mínima | Estado |
|---|---|---|
| Chrome, Edge, Brave, Opera | Chromium 128 | Compatible. El paquete se ha probado en Chrome y Edge |
| Firefox | 128 | Experimental: el paquete se genera, pero todavía no se ha probado en Firefox |

### Instalar desde la Chrome Web Store

Disponible cuando Google apruebe la publicación. La ficha no aparece en las búsquedas de la tienda, así que hay que entrar con el enlace directo.

1. Abre `https://chromewebstore.google.com/detail/hgibehdondjgicpapnmogahgbdeohgpn`.
2. Pulsa **Añadir a Chrome** y acepta los permisos.
3. Recarga las pestañas de Salesforce que ya tuvieras abiertas.

### Instalar en modo desarrollador

1. Descarga `nodal-studio-1.7.0-chromium.zip` de la sección **Releases** del repositorio y descomprímelo en una carpeta fija.
2. Abre `chrome://extensions` (o `edge://extensions`, `brave://extensions`, `opera://extensions`).
3. Activa **Modo de desarrollador**.
4. Pulsa **Cargar descomprimida** y elige la carpeta que contiene `manifest.json`.
5. Recarga la pestaña de Salesforce.

No borres ni muevas la carpeta: el navegador carga la extensión desde ella. Estas instalaciones no se actualizan solas.

**Firefox (experimental).** Abre `about:debugging`, entra en **Este Firefox**, pulsa **Cargar complemento temporal** y elige el `manifest.json` del paquete de Firefox descomprimido. Se retira al cerrar el navegador.

### Cómo detecta tu sesión

Nodal Studio lee la cookie de sesión (`sid`) de la org que tienes delante y encuentra su dominio de API. No tienes que configurar nada.

| Página abierta | Dominio de API que usa |
|---|---|
| Lightning: `org.lightning.force.com` | `org.my.salesforce.com` |
| Sandbox: `org--dev.sandbox.lightning.force.com` | `org--dev.sandbox.my.salesforce.com` |
| Setup: `org.develop.my.salesforce-setup.com` | `org.develop.my.salesforce.com` |
| Visualforce: `org--c.vf.force.com` | `org.my.salesforce.com` |

- Funciona en Lightning Experience y en Classic, con Enhanced Domains incluidos.
- El panel no aparece en las páginas de inicio de sesión, Help, Trailhead, AppExchange ni dentro de páginas Visualforce.
- La cookie solo se envía al dominio de tu propia org y nunca se guarda.

### Tema, escala y fuente del editor

En **Options › Panel** puedes cambiar el aspecto del panel y de todas las páginas. Los cambios se aplican al instante en las pestañas abiertas.

- **Tema**: **Automático** alterna Tokyo Night y Tokyo Light según el sistema. También puedes fijar uno oscuro (Tokyo Night, Dracula, One Dark Pro, Catppuccin Mocha, GitHub Dark, Monokai Pro) o claro (Tokyo Light, GitHub Light, Catppuccin Latte).
- **Escala de la interfaz**: del 75 al 150 %. Empieza en 110 % y el botón **Restablecer (110 %)** vuelve a ese tamaño.
- **Fuente del editor (Query / Apex)**: JetBrains Mono, Fira Code, Cascadia Code o la monoespaciada del sistema. Solo cambia el editor de consultas de Data Export y el de código de Anonymous Apex; las tablas y el resto de la interfaz no cambian.

### Diseño de las páginas

Cada herramienta se abre en su propia pestaña del navegador. La barra superior muestra el nombre de la org, una insignia con el entorno (**Developer**, **Sandbox** o **Producción**) y los enlaces a las demás herramientas: **Export, Import, Jobs, REST, Apex, Logs, Schema, Limits** y **Options**.

Mira la insignia antes de modificar datos. Si no aparece, Nodal Studio no ha podido comprobar el entorno y trata la org como Producción.

## 2. Panel lateral

**Para qué sirve.** Reconoce el objeto o registro que estás viendo y te da acceso a las herramientas sin salir de la página.

**Cómo abrirlo.** Pulsa la pestaña con la flecha azul del borde derecho, el icono de Nodal Studio del navegador o `Ctrl+Alt+I` (`Ctrl+Option+I` en macOS).

![Panel lateral con el contexto de una cuenta](img/panel-objects.png)
*[CAPTURA: panel-objects.png] · 1280 × 800 px*

### Paso a paso

**Objects.** Sin escribir nada, muestra el contexto de la página: objeto, Id, fechas de creación y edición, y enlaces a **Fields**, **Record Types** y **List View**. Debajo están **Show all data**, **Show API Names** y **New** seguido del nombre del objeto.

Para buscar, escribe el nombre de un objeto, su API Name, un prefijo como `001` o un Record Id completo. Cada resultado ofrece:

| Botón | Qué hace |
|---|---|
| Show All Data | Abre el último registro modificado del objeto |
| Fields, Object Manager, Record Types | Van a esa sección de Setup |
| List View | Abre la vista de lista |
| Export SOQL | Abre Data Export con una consulta preparada |

![Búsqueda de un objeto en el panel](img/panel-busqueda.png)
*[CAPTURA: panel-busqueda.png] · 1280 × 800 px*

**Users.** Busca por nombre, username o email. Con el buscador vacío lista usuarios activos recientes. Puedes usar **Login As**, **Detail**, **Profile**, **Perm Sets** y **PS Groups**.

![Pestaña Users](img/panel-users.png)
*[CAPTURA: panel-users.png] · 1280 × 800 px*

**Shortcuts.** Busca páginas de Setup: Flows, Apex Classes, Profiles, Permission Sets, Custom Labels, Scheduled Jobs y otras.

**Org.** Muestra Org ID, instancia, entorno y dominio. También permite fijar la **API Version** de esa org y ponerle un color y una etiqueta al favicon.

![Pestaña Org con el color del favicon](img/panel-org.png)
*[CAPTURA: panel-org.png] · 1280 × 800 px*

**Barra inferior.** Contiene **Export, Import, Apex, Logs, Limits** y **Options**. **REST, Schema** y **Jobs** vienen desactivados: actívalos en **Options › Panel › Botones de la barra de herramientas**.

### Atajos y consejos

- `Alt+1` a `Alt+4` cambian de pestaña. `Esc` cierra el panel.
- `A`, `P` y `N` abren Show All Data, Show API Names y New. Funcionan en la pestaña Objects cuando el cursor no está en el buscador: haz clic antes en una zona vacía del panel.
- `↑`, `↓` y `Enter` recorren y abren los resultados.
- Arrastra la pestaña lateral para subirla o bajarla. Con el teclado, enfócala y pulsa `Alt+↑` o `Alt+↓`.
- Pon el favicon rojo y la etiqueta `PRD` a Producción: la distinguirás entre muchas pestañas.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| No aparece la pestaña lateral | Recarga la página de Salesforce. Si acabas de instalar o actualizar Nodal Studio, es necesario |
| No se reconoce el prefijo del Id | El objeto no existe en esta org o no tienes acceso |
| **Login As** desactivado | Es tu propio usuario o está inactivo. La opción también requiere permiso de administrador |

## 3. Show API Names

**Para qué sirve.** Muestra el API Name de cada campo junto a su etiqueta, en la propia página del registro.

**Cómo abrirlo.** En un registro, abre el panel y pulsa **Show API Names**.

![API Names junto a las etiquetas del registro](img/show-api-names.png)
*[CAPTURA: show-api-names.png] · 1280 × 800 px*

### Paso a paso

1. Abre un registro en Lightning o Classic.
2. Abre el panel y pulsa **Show API Names**. El botón queda en azul.
3. Haz clic en un API Name para copiarlo.
4. Pulsa el botón otra vez para ocultarlos. No hace falta recargar.

### Atajos y consejos

- Atajo `P` desde la pestaña Objects, con el cursor fuera del buscador.
- Al navegar por el registro, Nodal Studio anota también los campos que se cargan después.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| Algunos campos no se anotan | El componente puede ser a medida y no exponer el campo. Consulta el registro en Show All Data |
| No se copia al portapapeles | El navegador lo ha bloqueado. Haz clic en la página y repite |

## 4. Show All Data

**Para qué sirve.** Enseña todos los campos de un registro a los que tienes acceso, aunque no estén en el layout, y permite editarlos.

**Cómo abrirlo.** En un registro, abre el panel y pulsa **Show all data**. También puedes pegar un Record Id en el buscador del panel, o usar el icono del ojo junto a un Id en Data Export.

![Todos los campos de una cuenta](img/show-all-data.png)
*[CAPTURA: show-all-data.png] · 1280 × 800 px*

### Paso a paso

**Encontrar un campo**

1. Pulsa `/` y escribe parte de la etiqueta, el API Name o el valor.
2. Limita la búsqueda con la lista **Todo**, **Label**, **API Name** o **Value**.
3. Activa **Ocultar vacíos** o **Solo editables** para reducir la lista.

**Editar**

1. Haz doble clic en un valor, o pulsa el lápiz que aparece al pasar el cursor.
2. Escribe el valor y pulsa `Enter`. Con `Esc` se descarta.
3. Repite con otros campos si lo necesitas.
4. Pulsa **Guardar** en el pie. Solo entonces se envían los cambios a Salesforce.

En Producción, Nodal Studio pide confirmación antes de guardar.

**Ver el JSON.** Pulsa **JSON** para la vista en árbol, con **Expandir todo**, **Colapsar todo** y **Copiar JSON**.

![Vista JSON del registro](img/show-all-json.png)
*[CAPTURA: show-all-json.png] · 1280 × 800 px*

**Ir a un registro padre.** Los lookups muestran el nombre del padre. Haz clic en él para ver todos sus datos.

**Otros botones.** **Abrir en Salesforce**, **Fields**, **Record Types**, **Object Manager**, **Data Export** (abre la consulta del registro), **Copiar Id** y **Clone Record**.

### Atajos y consejos

- Haz clic en un API Name para copiarlo.
- **Clone Record** crea un registro nuevo con los valores guardados. No copia los campos únicos y avisa de cuáles son.
- Escribe otro Id en **Otro Id de registro…** y pulsa **Ver** para cambiar de registro.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| Campos marcados en rojo al guardar | Lee el mensaje de cada campo: suele ser una regla de validación |
| Registro no encontrado o sin acceso | Comprueba que el Id es de esta org y que puedes verlo |
| Un campo no se puede editar | Es una fórmula, un campo de sistema o no tienes permiso |

## 5. Data Export

**Para qué sirve.** Ejecuta consultas SOQL y permite copiar, descargar, editar o eliminar los resultados.

**Cómo abrirlo.** Pulsa **Export** en el panel. Si lo abres desde un registro, una vista de lista o un objeto, Nodal Studio ofrece **Cargar SOQL** con una consulta preparada.

![Data Export con fechas cortas](img/data-export-fechas-cortas.png)
*[CAPTURA: data-export-fechas-cortas.png] · 1280 × 800 px*

### Cómo está organizado

Hay una consulta por cada pestaña del navegador, sin pestañas internas. Para trabajar con dos consultas a la vez, abre Data Export en otra pestaña del navegador. Para volver a una anterior, usa el historial.

### Paso a paso

**Ejecutar una consulta**

1. Escribe la SOQL. El editor sugiere objetos, campos, relaciones y funciones.
2. Elige el modo con los interruptores de la tabla siguiente.
3. Pulsa **Run** o `Ctrl+Enter`. Para detenerla, pulsa **Stop** o `Esc`.

| Modo | Cuándo usarlo |
|---|---|
| REST (sin interruptores) | Consultas normales. Permite editar los resultados |
| **Query All** | Para incluir registros de la papelera y archivados |
| **Tooling API** | Para metadatos: ApexClass, FieldDefinition, TraceFlag |
| **Bulk API 2.0** | Para cientos de miles de registros. El resultado es de solo lectura |

**Campos compuestos en Bulk API 2.0**

Bulk API 2.0 no admite direcciones como `BillingAddress`, geolocalizaciones ni `FIELDS()`. Nodal Studio lo detecta antes de crear el job. Pulsa **Cambiar y ejecutar** y sustituirá cada uno por sus campos: `BillingStreet`, `BillingCity`, etc.

![Aviso de campo compuesto con el botón para cambiarlo](img/data-export-compuestos.png)
*[CAPTURA: data-export-compuestos.png] · 1280 × 800 px*

Tampoco admite `GROUP BY`, `COUNT()` y otros agregados, `OFFSET`, `TYPEOF` ni subconsultas de hijos. En esos casos, desactiva **Bulk API 2.0**.

**Enviar a Jobs**

Pulsa **Enviar a Jobs** para lanzar la consulta como job y no esperar. Puedes cerrar la pestaña: el seguimiento y la descarga están en [Bulk Jobs](#7-bulk-jobs).

![Consulta enviada a Jobs](img/data-export-enviar-jobs.png)
*[CAPTURA: data-export-enviar-jobs.png] · 1280 × 800 px*

**Trabajar con la tabla**

- Escribe en **Filtrar resultados…** para reducir las filas. Copiar, descargar y eliminar actúan sobre las filas visibles.
- Haz clic en una cabecera para ordenar y arrastra su borde derecho para cambiar el ancho.
- Pasa el cursor por un Id para ver sus acciones: **Copiar ID**, **Abrir en Show All Data** y **Abrir en Salesforce**.
- La tabla solo dibuja las filas que se ven, así que se desplaza con fluidez con muchos registros.

**Fechas cortas**

1. Pulsa el botón del calendario (**Fechas cortas** en pantallas anchas).
2. Abre la flecha contigua para elegir el formato y la zona horaria.

Los formatos son `DD/MM/YYYY HH:mm`, `YYYY-MM-DD HH:mm:ss` y las dos variantes de solo fecha. La zona puede ser la hora local del navegador o UTC. El formato se aplica también a lo que copias y descargas. El valor original aparece al pasar el cursor y es el que se usa para ordenar y editar.

El cambio vale solo para la página abierta: al cerrarla o recargarla, Data Export vuelve al formato predeterminado, que se elige en **Options › Fechas en Data Export**.

![Menú del formato de fechas](img/data-export-menu-fechas.png)
*[CAPTURA: data-export-menu-fechas.png] · 1280 × 800 px*

**Editar en la tabla**

1. Incluye `Id` en la consulta.
2. Haz doble clic en una celda, o pulsa el lápiz.
3. `Enter` aplica el valor a esa fila. `Ctrl+Enter` lo aplica a **todas las filas visibles**.
4. Revisa las celdas en color crema y pulsa **Guardar** en el pie.

Si un valor no es válido, la celda queda marcada en rojo. Lo escrito se conserva aunque te desplaces por la tabla, y no se puede guardar hasta que lo corrijas o lo descartes.

![Celdas modificadas y pie para guardar](img/data-export-edicion.png)
*[CAPTURA: data-export-edicion.png] · 1280 × 800 px*

**Eliminar registros**

1. Incluye `Id` en la consulta: aparece el botón **Delete**.
2. Filtra hasta que solo queden visibles las filas que quieres eliminar.
3. Pulsa **Delete** y revisa el objeto y el número de registros.
4. Elige **REST · sObject Collections** o **Bulk API 2.0**, que se propone por encima de 2.000 registros.
5. Escribe el nombre del objeto si se pide y pulsa **Confirmar eliminación**.

El nombre se pide a partir de 11 registros y siempre en Producción. Los registros van a la papelera de reciclaje. Con **Tooling API** el borrado es definitivo.

![Confirmación antes de eliminar](img/data-export-delete.png)
*[CAPTURA: data-export-delete.png] · 1280 × 800 px*

**Copiar y descargar**

| Botón | Resultado |
|---|---|
| Copy IDs | Ids únicos, listos para una cláusula `IN`, uno por línea o en CSV |
| Excel, CSV, JSON (copiar) | Portapapeles. **Excel** pega en columnas |
| CSV, JSON (descargar) | Archivo. El CSV conserva los acentos al abrirlo en Excel |
| CSV en partes… | Varios archivos. Aparece con resultados grandes |

Nodal Studio no genera archivos `.xlsx`: para Excel, usa el botón **Excel** y pega, o descarga el CSV.

**Guardar consultas y usar el historial**

1. Escribe un nombre en **Nombre para guardar la consulta…** y pulsa el disquete o `Ctrl+S`.
2. Añade tags si quieres. El objeto del `FROM` se añade como tag.
3. Haz clic en **Saved Queries e historial…** para ver las guardadas y las últimas 100 ejecutadas.
4. Escribe `#Account` para filtrar por tag, y haz clic en una consulta para cargarla.

### Atajos y consejos

- `Ctrl+Espacio` abre las sugerencias y `Ctrl+Shift+F` da formato a la SOQL.
- La consulta en curso se guarda sola y se recupera al volver.
- A partir de 50.000 filas el resultado es de solo lectura, también con REST.
- El botón de la campana ajusta el sonido al terminar, solo en la página abierta.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| `INVALID_FIELD` | El campo no existe o no tienes acceso. Compruébalo en Schema Explorer |
| La consulta es demasiado larga | Activa **Bulk API 2.0** o divide la lista de valores del filtro |
| No aparece el lápiz ni **Delete** | Falta `Id` en la consulta, o es una consulta de agregación |
| Una fila con **!** después de guardar | Pasa el cursor por el símbolo para leer el motivo |

## 6. Data Import

**Para qué sirve.** Crea, actualiza o elimina registros en lote a partir de Excel, CSV o texto pegado.

**Cómo abrirlo.** Pulsa **Import** en el panel o en la barra superior.

![Configuración y mapeo de campos](img/data-import-mapeo.png)
*[CAPTURA: data-import-mapeo.png] · 1280 × 800 px*

### Paso a paso

**1. Cargar los datos.** Pega desde Excel en **Data**, pulsa **Cargar archivo** o arrastra un archivo `.csv`, `.tsv`, `.xlsx`, `.xlsm` o `.xls`. La primera fila debe tener los nombres de los campos. Si el libro tiene varias hojas, elige una en **Hoja**. El archivo se lee en tu equipo.

**2. Comprobar el objeto.** Nodal Studio lo detecta por el prefijo de la columna `Id` o por la columna de tipo que exportan otras herramientas. Si no lo detecta, escríbelo en **Object**.

**3. Elegir la acción y la API.**

| Action | Qué necesita |
|---|---|
| **Insert** | Los campos obligatorios del objeto |
| **Update** | Una columna `Id` |
| **Upsert** | Una columna con el campo elegido en **Campo External Id** |
| **Delete** | Una columna `Id` |

| API Type | Cuándo usarlo |
|---|---|
| **REST (default)** | Hasta unas 20.000 filas. Usa **Batch size** (1 a 200) y **Threads** (1 a 10) |
| **Tooling** | Metadatos, un registro por llamada. No admite Upsert |
| **Bulk API 2.0** | Volúmenes grandes. Divide los datos en cargas de hasta 200.000 filas o 50 MB |

**4. Revisar Field Mapping.** Cada columna se empareja con un campo:

- **Verde:** campo válido.
- **Azul:** clave o lookup por External Id, como `Account.Codigo__c`.
- **Rojo:** desconocido, no editable o repetido. No se envía.
- **Gris:** columna ignorada.

Reasigna las columnas rojas con su lista, o pulsa **Skip all unknown fields**.

**5. Revisar fechas, decimales y vacíos.**

| Opción | Efecto |
|---|---|
| **Fechas** | `DD/MM/AAAA` o `MM/DD/AAAA`. **Auto** lo deduce de los datos |
| **Decimales** | `1.234,56` o `1,234.56`. Si un valor es ambiguo, Nodal Studio pide elegir |
| **Vacías = null** | Activado, una celda vacía borra el valor del campo. Desactivado, se ignora |
| `#N/A` en una celda | Siempre borra el valor |

Las fechas y los números de un libro de Excel se leen con su valor exacto, sin depender de estas opciones.

**6. Ejecutar.** Pulsa **Run Insert** (el nombre cambia con la acción) y confirma. Cada fila pasa por **Queued**, **Processing** y **Succeeded** o **Failed**.

![Resultado con filas correctas y fallidas](img/data-import-resultados.png)
*[CAPTURA: data-import-resultados.png] · 1280 × 800 px*

**7. Resolver los fallos.**

- **Retry Failed** reenvía solo las filas fallidas. Úsalo cuando la causa esté resuelta en Salesforce.
- **Cancel Queued** cancela lo que aún no se ha enviado. En Bulk API 2.0 aborta el job.
- Después de cancelar, **Run** ofrece continuar solo con las filas pendientes.
- **Copy Options** permite elegir qué se copia, copiar los Ids correctos y descargar el CSV.

### Atajos y consejos

- Prueba primero con 5 filas en un Sandbox.
- En **Custom Headers**, pulsa `↓` para ver sugerencias, como desactivar las reglas de asignación.
- En Producción, **Delete** exige escribir el nombre del objeto.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| **Unknown object** | El nombre no existe en esta org. Usa la lupa para buscarlo |
| Campos obligatorios sin columna | Añade esas columnas al archivo |
| Una fila con fecha o número no reconocido | No se envía. Corrige el valor o cambia **Fechas** o **Decimales** |
| **Sin confirmar** | Se envió, pero no llegó respuesta. Comprueba en la org si se procesó antes de reintentar |
| Libro con contraseña o `.xlsb` | No se admiten. Guárdalo como `.xlsx` sin contraseña |

## 7. Bulk Jobs

**Para qué sirve.** Sigue los jobs de Bulk API 2.0 de la org, de consulta y de carga, y descarga sus resultados. Incluye los creados con otras herramientas que puedas ver.

**Cómo abrirlo.** Pulsa **Jobs** en la barra superior de cualquier página de Nodal Studio, o **Ver en Jobs** después de usar **Enviar a Jobs**.

![Lista de jobs](img/bulk-jobs.png)
*[CAPTURA: bulk-jobs.png] · 1280 × 800 px*

### Paso a paso

**Exportar un volumen grande**

1. Escribe la consulta en Data Export y pulsa **Enviar a Jobs**.
2. Pulsa **Ver en Jobs**. La lista se actualiza sola mientras haya jobs en curso.
3. Cuando el estado sea **JobComplete**, pulsa **Descargar**.
4. Elige la **División del archivo** y pulsa **Descargar**.

![División del archivo al descargar](img/bulk-jobs-division.png)
*[CAPTURA: bulk-jobs-division.png] · 1280 × 800 px*

| División | Opciones |
|---|---|
| Sin dividir | Un único archivo |
| Por filas | Cada 100.000, 250.000, 500.000 o 1.000.000 |
| Por tamaño | Partes de 25, 50 o 100 MB |

Cada parte repite los encabezados y ningún registro queda cortado entre dos archivos. Los nombres siguen el patrón `Account_20261222_part01.csv`. Deja activado **UTF-8 con BOM** si vas a abrir los archivos en Excel.

**Descargar los resultados de una carga**

| Botón | Contenido |
|---|---|
| **Correctos** | Registros procesados (`successfulResults`) |
| **Fallidos** | Registros con error y su motivo (`failedResults`) |
| **Sin procesar** | Registros que no llegaron a procesarse (`unprocessedRecords`) |

**Fallidos** y **Sin procesar** mantienen las fechas en formato ISO, aunque uses fechas cortas, para que puedas corregirlos y volver a importarlos.

**Filtrar y consultar.** Usa **Todos / Query / Ingest**, el estado, el buscador o **Desde Nodal Studio**. El icono de información abre el detalle, con el error y los tiempos.

### Atajos y consejos

- **Abortar** detiene un job. En una carga, lo ya procesado no se deshace.
- Excel admite 1.048.576 filas por hoja: divide cada 1.000.000 como máximo.
- Al descargar varias partes, el navegador puede pedir permiso para guardar varios archivos.
- Para recibir el aviso al terminar, deja abierta la pestaña de Jobs o la de Export que lanzó el job.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| La descarga falla en un job antiguo | Salesforce conserva los resultados 7 días. Lanza la consulta de nuevo |
| Estado **Failed** | Abre el detalle y lee el error de Salesforce |
| Falta un archivo en Descargas | Pulsa su nombre en la lista de partes para guardarlo otra vez |

## 8. REST Console

**Para qué sirve.** Envía peticiones a la API de Salesforce y muestra la respuesta en árbol.

**Cómo abrirlo.** Pulsa **REST** en la barra superior.

![REST Console con la respuesta en árbol](img/rest-console.png)
*[CAPTURA: rest-console.png] · 1280 × 800 px*

### Paso a paso

1. Elige el método: **GET, POST, PUT, PATCH** o **DELETE**.
2. Escribe la ruta. `/limits` equivale a `/services/data/v62.0/limits`.
3. Si el método lleva cuerpo, escribe el JSON. Nodal Studio indica si es válido o en qué línea está el error. **Formatear** lo ordena.
4. Pulsa **Enviar** o `Ctrl+Enter`.
5. Revisa el estado, el tiempo y la respuesta. Cambia entre **Árbol** y **Texto**, o usa **Expandir** y **Colapsar**.

### Atajos y consejos

- Pulsa `↓` en la ruta para ver los endpoints habituales y tus peticiones recientes.
- Sustituye los textos entre llaves por valores reales.
- Haz clic en una ruta `/services/data/…` de la respuesta para abrirla.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| JSON no válido | Corrige la línea y la columna indicadas. No se puede enviar hasta entonces |
| `404 NOT_FOUND` | Revisa la ruta, el Id y la versión de API |
| Pide confirmación | Es normal con **DELETE** y, en Producción, con todo lo que no sea **GET** |

## 9. Anonymous Apex

**Para qué sirve.** Ejecuta Apex y muestra el log en la misma página, sin activar antes un Trace Flag.

**Cómo abrirlo.** Pulsa **Apex** en el panel o en la barra superior.

![Ejecución con la salida USER_DEBUG](img/anonymous-apex.png)
*[CAPTURA: anonymous-apex.png] · 1280 × 800 px*

### Paso a paso

**Ejecutar**

1. Escribe o pega el código.
2. Elige el **Nivel Apex** del log. **Debug** sirve para la mayoría de los casos.
3. Pulsa **Ejecutar** o `Ctrl+Enter`. En Producción se pide confirmación.
4. Lee el resultado de compilación y ejecución, los límites consumidos y la salida **USER_DEBUG**.

**Filtrar el log.** Usa **Todo**, **USER_DEBUG**, **EXCEPTION**, **FATAL_ERROR**, **Errores**, **SOQL** o **DML**, o usa el buscador del log.

**Guardar scripts**

1. Pulsa **Guardar**, escribe un nombre y, si quieres, una etiqueta.
2. Pulsa **Scripts** para ver los **Guardados** y las 20 últimas ejecuciones en **Recientes**.
3. Haz clic en un script para cargarlo. También puedes renombrarlo, duplicarlo o eliminarlo.

![Panel de scripts guardados](img/anonymous-apex-scripts.png)
*[CAPTURA: anonymous-apex-scripts.png] · 1280 × 800 px*

### Atajos y consejos

- `Ctrl+S` guarda, `Ctrl+Shift+S` guarda como copia y `Ctrl+O` abre los scripts.
- **● Modificado** indica que el código difiere del script guardado.
- Un error de compilación o una excepción lleva el cursor a la línea.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| No hay salida USER_DEBUG | Sube el **Nivel Apex** y comprueba que el código llama a `System.debug` |
| Se cortó la conexión durante la ejecución | Nodal Studio no la repite, porque el código pudo haberse ejecutado. Compruébalo en la org |
| Error de permisos | El usuario necesita permiso para ejecutar Apex y usar la API |

## 10. Debug Logs

**Para qué sirve.** Activa el registro de logs, los lista y los muestra con filtros.

**Cómo abrirlo.** Pulsa **Logs** en el panel o en la barra superior.

![Lista y visor de logs](img/debug-logs.png)
*[CAPTURA: debug-logs.png] · 1280 × 800 px*

### Paso a paso

1. Elige la duración (15 min, 30 min, 1 h o 4 h) y pulsa **Activar Trace Flag**.
2. Reproduce en Salesforce la operación que quieres depurar.
3. Pulsa **Recargar**, o activa **Auto (10 s)**.
4. Haz clic en un log. Se abre con el filtro más relevante.
5. Usa los filtros, la búsqueda, **Copiar** o **Descargar**.

### Atajos y consejos

- `J` y `K` pasan al log siguiente y al anterior.
- **Sólo mis logs** está activado por defecto. Desactívalo para ver los de otros usuarios.
- **Renovar** alarga el Trace Flag que ya está activo.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| No hay logs | Activa el Trace Flag y repite la operación |
| No se pudo activar el Trace Flag | Tu usuario necesita permiso para gestionarlo. Consulta con el administrador |
| No se generan logs nuevos | La org puede haber llegado al máximo de almacenamiento de logs. Borra los que no necesites: no se puede deshacer |

## 11. Schema Explorer

**Para qué sirve.** Consulta campos, tipos, fórmulas, picklists y relaciones de cualquier objeto sin pasar por Setup.

**Cómo abrirlo.** Pulsa **Schema** en la barra superior.

![Campos de un objeto](img/schema-explorer.png)
*[CAPTURA: schema-explorer.png] · 1280 × 800 px*

### Paso a paso

1. Busca el objeto por nombre, etiqueta o prefijo. Puedes filtrar por **Estándar**, **Custom** o **Custom Settings**, o activar **Tooling**.
2. Elige una sección: **Campos**, **Relaciones hijas** o **Record Types**.
3. Filtra por texto, por tipo o con **Sólo custom**.
4. Haz clic en un API Name para copiarlo, o pulsa **Copiar tabla** para llevarla a Excel.

### Atajos y consejos

- Haz clic en un objeto relacionado para saltar a él.
- El nombre de la relación hija es el que necesitas para una subconsulta SOQL.
- **Query Editor** abre Data Export con todos los campos del objeto.
- La dirección de la página conserva el objeto abierto: puedes guardarla en marcadores.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| Falta un objeto o un campo | Tu usuario no tiene acceso, o el objeto es de Tooling |
| Un campo nuevo no aparece | Recarga la página. La lista de objetos se guarda hasta 30 minutos |

## 12. Org Limits

**Para qué sirve.** Muestra el consumo de los límites de la org.

**Cómo abrirlo.** Pulsa **Limits** en el panel o en la barra superior.

![Límites principales y tabla completa](img/org-limits.png)
*[CAPTURA: org-limits.png] · 1280 × 800 px*

### Paso a paso

1. Mira las tarjetas de **Límites principales**: verde, ámbar desde el 70 % y rojo desde el 90 %.
2. Busca cualquier otro en **Todos los límites**, o activa **Sólo con consumo**.
3. Pulsa **Actualizar** para refrescar los datos o **Copiar tabla** para llevarlos a Excel.

### Atajos y consejos

- Consulta **Daily API Requests** antes de una importación grande con REST.
- Bulk API 2.0 gasta muchas menos llamadas que REST con el mismo volumen.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| `REQUEST_LIMIT_EXCEEDED` en cualquier herramienta | La org agotó sus llamadas de API. Espera o consulta con el administrador |

## 13. Options, sonido y notificaciones

**Para qué sirve.** Reúne las preferencias de Nodal Studio, los avisos y las copias de seguridad. Los cambios se aplican al instante.

**Cómo abrirlo.** Pulsa **Options** en el panel o en la barra superior.

![Preferencias del panel y de las orgs](img/options-panel.png)
*[CAPTURA: options-panel.png] · 1280 × 800 px*

### Paso a paso

**Panel.** Pestaña inicial, **API Version predeterminada**, **Tema**, **Escala de la interfaz**, **Fuente del editor (Query / Apex)** y botones de la barra.

**Orgs y favicon.** Color, etiqueta y versión de API de cada org que hayas abierto con el panel.

**Fechas en Data Export.** El formato y la zona horaria con los que se abre Data Export. También se usan al descargar resultados desde Jobs.

**Sonido de las notificaciones**

1. Activa **Sonido al terminar consultas y jobs** y ajusta el **Volumen**.
2. Elige el **Tono al terminar bien**: Chime suave, Campana cristalina, Doble pulso, Pop minimalista, Acorde sutil, Gota limpia o Notificación clásica.
3. Elige el **Tono de error**, o deja **El mismo, en versión de error**.
4. Pulsa **Probar** para escucharlo.
5. Para usar tu propio sonido, pulsa **Cargar audio…** y elige un MP3, WAV u OGG de hasta 500 KB. Suenan los primeros 10 segundos y se guarda solo en este navegador.

**Notificaciones**

| Aviso | Cuándo aparece |
|---|---|
| Tarjeta al terminar | En la esquina inferior derecha de Nodal Studio. Si la pestaña está oculta, espera a que vuelvas |
| Escritorio | Notificación del sistema. Por defecto, solo si la pestaña de Nodal Studio no está activa |
| Toasts | Mensajes breves, como «copiado». Puedes elegir la posición y la duración |

**Duración mínima de la operación** decide a partir de cuántos segundos se avisa. Por defecto son 3. Con 0 se avisa siempre.

![Ajustes de sonido y notificaciones, con la tarjeta de aviso](img/aviso-tarjeta.png)
*[CAPTURA: aviso-tarjeta.png] · 1280 × 800 px*

**Copia de seguridad**

1. Elige qué incluir y pulsa **Exportar JSON**.
2. En el otro navegador o equipo, arrastra el archivo a **Importar JSON** y confirma.

Incluye las preferencias, las orgs, las consultas y los scripts guardados. No incluye el historial ni el audio propio.

### Atajos y consejos

- La campana de Data Export y Jobs cambia el sonido solo en la página abierta. Al cerrarla o recargarla vuelven los ajustes de Options, donde también se carga el audio propio.
- Exporta una copia antes de desinstalar Nodal Studio: al desinstalarla se borran sus datos.

### Errores comunes

| Qué ves | Qué hacer |
|---|---|
| No suena | Sube el volumen, haz clic en la página y pulsa **Probar**. El navegador bloquea el sonido hasta que interactúas |
| No llega la notificación de escritorio | Pulsa **Probar notificación de escritorio** y revisa los permisos del navegador y del sistema |

## 14. Referencia rápida

### Atajos de teclado

En macOS, usa `Cmd` en lugar de `Ctrl`, salvo en `Ctrl+Option+I` y `Ctrl+Espacio`.

| Atajo | Dónde | Acción |
|---|---|---|
| `Ctrl+Alt+I` | Salesforce | Mostrar u ocultar el panel |
| `Alt+1` a `Alt+4` | Panel | Objects, Users, Shortcuts, Org |
| `A` · `P` · `N` | Panel, pestaña Objects | Show All Data · Show API Names · New |
| `Esc` | Panel | Cerrar el panel |
| `Alt+↑` · `Alt+↓` | Pestaña lateral enfocada | Moverla |
| `Ctrl+Enter` | Data Export, Apex, REST | Ejecutar o enviar |
| `Ctrl+Enter` | Data Export, editando una celda | Aplicar a todas las filas visibles |
| `Ctrl+Espacio` | Data Export | Sugerencias |
| `Ctrl+Shift+F` | Data Export | Dar formato a la SOQL |
| `Esc` | Data Export | Detener la consulta |
| `Ctrl+S` | Data Export, Apex | Guardar |
| `Ctrl+Shift+S` | Apex | Guardar como copia |
| `Ctrl+O` | Apex | Abrir los scripts |
| `Tab` · `Shift+Tab` | Apex | Indentar · quitar indentación |
| `J` · `K` | Debug Logs | Log siguiente · anterior |
| `/` | Show All Data | Ir al filtro |

Para añadir otro atajo al panel, abre `chrome://extensions/shortcuts`.

### Developer Org, Sandbox y Producción

| Situación | Developer, Scratch y Sandbox | Producción o entorno sin comprobar |
|---|---|---|
| Guardar en Data Export o Show All Data | Sin confirmación | Pide confirmación |
| Ejecutar Anonymous Apex | Sin confirmación | Pide confirmación |
| **Delete** en Data Export | Pide el nombre del objeto desde 11 registros | Lo pide siempre |
| **Delete** en Data Import | Confirmación | Pide el nombre del objeto |
| POST, PUT o PATCH en REST Console | Sin confirmación | Pide confirmación |
| DELETE en REST Console | Pide confirmación | Pide confirmación con aviso de Producción |

Otras diferencias dependen de la propia org:

- Una Developer Org tiene menos llamadas de API y almacenamiento. Consulta los valores en Org Limits.
- Las orgs reales suelen tener más reglas de validación, triggers y flujos: una carga que funciona en la Developer Org puede fallar.
- Las empresas pueden restringir el acceso por IP, los permisos de API o las apps autorizadas.

### Errores frecuentes

| Mensaje o síntoma | Causa | Solución |
|---|---|---|
| La sesión expiró o no es válida | Salesforce cerró la sesión | Inicia sesión en otra pestaña y repite la acción. No hace falta recargar Nodal Studio |
| No se encontró una sesión activa | No has iniciado sesión en esa org | Inicia sesión y abre Nodal Studio desde la org |
| Ahora hay iniciada sesión como otro usuario | Cambiaste de usuario en el navegador | Recarga la página de Nodal Studio |
| Bulk API 2.0 no admite `BillingAddress` | Es un campo compuesto | Pulsa **Cambiar y ejecutar** |
| Bulk API 2.0 no admite `GROUP BY`… | La consulta usa algo que esa API no permite | Desactiva **Bulk API 2.0** |
| Esta org restringe el uso de la API a las apps aprobadas | API Access Control | Solo puede resolverlo el administrador de la org |
| `INSUFFICIENT_ACCESS` | Te falta permiso sobre el objeto, campo o registro | Pide el permiso al administrador |
| `REQUEST_LIMIT_EXCEEDED` | Límite de llamadas agotado | Consulta Org Limits y espera |
| Página web en lugar de datos | Mantenimiento o restricción de IP | Comprueba que Salesforce abre con normalidad |
| `FIELD_CUSTOM_VALIDATION_EXCEPTION` | Regla de validación | Corrige el valor que indica el mensaje |

### Ayuda

Para comunicar un problema, abre una incidencia en `https://github.com/Kelvin089sfdc/nodal/issues`. No incluyas datos de clientes, Ids reales ni tokens de sesión.

