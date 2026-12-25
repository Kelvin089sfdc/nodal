# Privacy Policy · Política de Privacidad

**Nodal Studio** (browser extension) · Last updated / Última actualización: 2026-12-24

[English](#english) · [Español](#español)

---

## English

**In short:** Nodal Studio works inside your browser and talks only to Salesforce, using the session you already have open. The developer runs no servers and receives none of your data. There are no trackers, analytics or ads, and no data is sold.

### 1. What Nodal Studio accesses, and why

| Data | Purpose | Where it goes |
|---|---|---|
| **Authentication information**: the Salesforce session cookie (`sid`) of the org you are using | To identify the org and authenticate API requests on your behalf | Only to that org's own Salesforce API domain, over HTTPS. It is never written to storage, logged or shared with the Salesforce page |
| **Website content**: the address and field labels of the Salesforce page you are viewing | To detect the current object or record and to show API names | Processed in your browser. Record Ids and object names are sent only to your Salesforce org |
| **Salesforce data**: records, metadata, users (name, username, email), debug logs, limits and bulk jobs | To show, export, import or edit what you request | Between your browser and your Salesforce org |
| **Files or text you load into Data Import** | To create, update or delete the records you confirm | Read in your browser and sent only to your Salesforce org |

Nodal Studio can only reach what your Salesforce user is already allowed to see or change. It does not run on websites outside the Salesforce domains listed in its manifest.

### 2. What is stored on your device

In the browser's local extension storage:

- Preferences: panel, appearance, date format, notifications and API version.
- The alert sound file, if you choose one of your own. It is only played on your device and stays until you remove it in Options.
- Orgs you have used: org Id, name, domain, environment, colour and label.
- Saved queries, query history and the query being edited.
- Saved Apex scripts, recent executions and the script being edited.
- The 20 most recent REST requests: method and path only, never the body.
- Bulk jobs started from Nodal Studio: Id, org, object and query, for up to 8 days. Expired entries are erased when the next job is started.
- An automatic backup of your preferences, orgs, queries and scripts, made before a format change.

Queries, scripts and request paths are saved as you typed them, so they contain any data you wrote in them.

Temporary data:

- Rows of large queries and imports are kept on your device while the page is in use. They are deleted when it is closed or, if the browser closed unexpectedly, the next time Nodal Studio runs. Working copies of large downloads are deleted by a later cleanup, at least 30 minutes after they were created.
- Drafts of each tab, including the REST request body being edited, last until that tab is closed.

Nodal Studio does not use browser sync storage.

### 3. What is shared

Nothing is sent to the developer or to third parties. The only recipient is your own Salesforce org, whose handling of data is governed by your organization's agreement with Salesforce. Files you download, text you copy and backups you export are under your control.

### 4. Limited Use

The use of information received by Nodal Studio complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements. In particular, user data is:

- used only to provide the features described here;
- not sold or transferred to third parties;
- not used for advertising, profiling, creditworthiness or lending;
- not read by the developer or any other person.

### 5. Permissions

| Permission | Use |
|---|---|
| `cookies` | Read the Salesforce session cookie |
| `storage`, `unlimitedStorage` | Keep the data in section 2 on your device, including large temporary results |
| `notifications` | Tell you when a query, import, job or script finishes (configurable) |
| Access to Salesforce domains | Show the panel and call the API of your org |

### 6. Your choices

- Delete saved queries, query history, scripts and recent Apex executions, and forget orgs, from Nodal Studio itself. Recent REST requests are replaced as you make new ones.
- Turn notifications off in Options.
- Uninstall Nodal Studio to remove everything it stored in the browser. Changes made in Salesforce and files already downloaded are not affected.

### 7. Changes and contact

Changes are published in this file, and its history is public. For questions, open an issue in this repository's [Issues](../../issues) section. Do not include session Ids, passwords or customer data.

Nodal Studio is an independent project, not affiliated with or endorsed by Salesforce, Inc.

---

## Español

**En resumen:** Nodal Studio funciona dentro de tu navegador y solo se comunica con Salesforce, con la sesión que ya tienes abierta. El desarrollador no tiene servidores ni recibe tus datos. No hay rastreadores, analítica ni publicidad, y no se venden datos.

### 1. A qué accede Nodal Studio y para qué

| Datos | Finalidad | Adónde van |
|---|---|---|
| **Información de autenticación**: la cookie de sesión de Salesforce (`sid`) de la org que usas | Identificar la org y autenticar las peticiones a la API en tu nombre | Solo al dominio de API de Salesforce de esa org, por HTTPS. Nunca se guarda, se registra ni se comparte con la página de Salesforce |
| **Contenido del sitio web**: la dirección y las etiquetas de los campos de la página de Salesforce que ves | Detectar el objeto o registro actual y mostrar los API Names | Se procesan en tu navegador. Los Ids de registro y nombres de objeto se envían solo a tu org |
| **Datos de Salesforce**: registros, metadatos, usuarios (nombre, username, email), debug logs, límites y bulk jobs | Mostrar, exportar, importar o editar lo que pides | Entre tu navegador y tu org de Salesforce |
| **Archivos o texto que cargas en Data Import** | Crear, actualizar o eliminar los registros que confirmas | Se leen en tu navegador y se envían solo a tu org |

Nodal Studio solo llega a lo que tu usuario de Salesforce ya puede ver o cambiar. No se ejecuta en sitios ajenos a los dominios de Salesforce declarados en su manifiesto.

### 2. Qué se guarda en tu dispositivo

En el almacenamiento local de la extensión:

- Preferencias: panel, tema, escala, fuente del editor, formato de fechas, notificaciones y versión de API.
- El archivo de audio de los avisos, si eliges uno propio. Solo se reproduce en tu dispositivo y se conserva hasta que lo quites en Options.
- Orgs que has usado: Id, nombre, dominio, entorno, color y etiqueta.
- Consultas guardadas, historial de consultas y la consulta en curso.
- Scripts de Apex guardados, ejecuciones recientes y el script en curso.
- Las 20 peticiones REST más recientes: solo método y ruta, nunca el body.
- Bulk jobs lanzados desde Nodal Studio: Id, org, objeto y consulta, durante un máximo de 8 días. Los caducados se borran al lanzar el siguiente job.
- Una copia automática de tus preferencias, orgs, consultas y scripts, hecha antes de un cambio de formato.

Las consultas, los scripts y las rutas se guardan tal como los escribiste, así que contienen los datos que hayas puesto en ellos.

Datos temporales:

- Las filas de consultas grandes e importaciones se guardan en tu dispositivo mientras usas la página. Se borran al cerrarla o, si el navegador se cerró de golpe, la siguiente vez que se ejecute Nodal Studio. Las copias de trabajo de las descargas grandes se borran en una limpieza posterior, al menos 30 minutos después de crearse.
- Los borradores de cada pestaña, incluido el body de la petición REST que editas, duran hasta que cierras esa pestaña.

Nodal Studio no usa el almacenamiento sincronizado del navegador.

### 3. Qué se comparte

No se envía nada al desarrollador ni a terceros. El único destinatario es tu propia org de Salesforce, cuyo tratamiento de datos se rige por el acuerdo de tu organización con Salesforce. Los archivos que descargas, el texto que copias y las copias que exportas quedan bajo tu control.

### 4. Uso limitado

El uso de la información que recibe Nodal Studio cumple la [política de datos de usuario de Chrome Web Store](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), incluidos los requisitos de uso limitado (*Limited Use*). En concreto, los datos de usuario:

- se usan solo para ofrecer las funciones descritas aquí;
- no se venden ni se transfieren a terceros;
- no se usan para publicidad, perfiles, solvencia ni préstamos;
- no los lee el desarrollador ni ninguna otra persona.

### 5. Permisos

| Permiso | Uso |
|---|---|
| `cookies` | Leer la cookie de sesión de Salesforce |
| `storage`, `unlimitedStorage` | Guardar en tu dispositivo los datos de la sección 2, incluidos resultados temporales grandes |
| `notifications` | Avisarte cuando termina una consulta, importación, job o script (configurable) |
| Acceso a dominios de Salesforce | Mostrar el panel y llamar a la API de tu org |

### 6. Tus opciones

- Eliminar consultas guardadas, historial de consultas, scripts y ejecuciones recientes de Apex, y olvidar orgs, desde la propia Nodal Studio. Las peticiones REST recientes se sustituyen al hacer otras nuevas.
- Desactivar las notificaciones en Options.
- Desinstalar Nodal Studio para borrar todo lo que guardó en el navegador. No afecta a los cambios hechos en Salesforce ni a los archivos ya descargados.

### 7. Cambios y contacto

Los cambios se publican en este archivo, cuyo historial es público. Si tienes preguntas, abre una incidencia en la sección [Issues](../../issues) de este repositorio. No incluyas identificadores de sesión, contraseñas ni datos de clientes.

Nodal Studio es un proyecto independiente, sin afiliación ni respaldo de Salesforce, Inc.
