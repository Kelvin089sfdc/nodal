<p align="center">
  <img src="nodal-studio/icons/icon128.png" width="96" height="96" alt="Logo de Nodal Studio">
</p>

<h1 align="center">Nodal Studio</h1>

<p align="center">Panel rápido para admins y developers de Salesforce, dentro del navegador.</p>

Nodal Studio añade un panel lateral a Salesforce para consultar, exportar, importar y depurar sin salir de la org. Usa la sesión que ya tienes abierta: no pide contraseña, no necesita una Connected App y no envía datos a ningún servidor propio.

*Nodal Studio is a browser extension for Salesforce admins and developers. The interface is in Spanish. See the [privacy policy](PRIVACY.md#english) in English.*

## Funcionalidades

| Módulo | Qué hace |
|---|---|
| **Panel lateral** | Busca objetos, registros, usuarios y páginas de Setup. Muestra los datos de la org y permite distinguir cada una con un color de favicon |
| **Show All Data** | Todos los campos de un registro, con filtro, edición inline y clonado |
| **Show API Names** | API Names junto a las etiquetas, en Lightning y Classic |
| **Data Export** | SOQL con autocompletado, historial, consultas guardadas con tags, edición y borrado. REST, Tooling y Bulk API 2.0 |
| **Data Import** | Insert, update, upsert y delete desde texto pegado, CSV, TSV o Excel (`.xlsx`, `.xlsm`, `.xls`), con mapeo de campos y reintento de fallidos |
| **Bulk Jobs** | Seguimiento de los jobs de Bulk API 2.0 y descarga dividida en varios CSV |
| **Anonymous Apex** | Ejecución con log filtrable, límites y scripts guardados |
| **Debug Logs** | Visor con filtros y Trace Flag en un clic |
| **REST Console** | Peticiones a la API con respuesta en árbol |
| **Schema Explorer** | Campos, relaciones y Record Types de cada objeto |
| **Org Limits** | Consumo de los límites de la org |

El atajo `Ctrl+Alt+I` (`Ctrl+Option+I` en macOS) abre y cierra el panel.

**Apariencia**: nueve temas (Tokyo Night, Dracula, One Dark Pro, Catppuccin, GitHub, Monokai Pro…) o el que siga al sistema, y una escala de la interfaz del 75 al 150 %, 110 % de forma predeterminada. La fuente de los editores de Query y Apex también se elige (JetBrains Mono, Fira Code, Cascadia Code o la del sistema). Se cambian en **Options › Panel**.

## Compatibilidad

| Navegador | Versión mínima | Estado |
|---|---|---|
| Chrome, Edge, Brave, Opera | Chromium 128 | Paquete probado en Chrome y Edge |
| Firefox | 128 | Experimental: el paquete se genera, pero aún no se ha probado en Firefox |

## Instalación manual

**Desde un Release**

1. Descarga `nodal-studio-<versión>-chromium.zip` (hasta la 1.6.1, `nodal-<versión>-chromium.zip`) de la sección [Releases](../../releases) y descomprímelo en una carpeta fija.
2. Abre `chrome://extensions` (o `edge://extensions`, `brave://extensions`, `opera://extensions`).
3. Activa **Modo de desarrollador**.
4. Pulsa **Cargar descomprimida** y elige la carpeta que contiene `manifest.json`.
5. Recarga la pestaña de Salesforce.

No borres la carpeta: el navegador carga la extensión desde ella. Las instalaciones manuales no se actualizan solas.

**Desde el código**

Clona el repositorio y sigue los mismos pasos con la carpeta `nodal-studio`. No hay que compilar nada.

**Firefox**: abre `about:debugging` › **Este Firefox** › **Cargar complemento temporal** y elige `dist\firefox\manifest.json`, después de generar el build. Se retira al cerrar Firefox.

## Manual de usuario

El [manual](docs/manual/MANUAL.md) explica cada módulo paso a paso, con capturas, atajos y errores comunes. También puedes [descargarlo en PDF](docs/manual/Nodal-v1.6.1-Manual.pdf), en su edición de la versión 1.6.1.

## Generar el build

Requiere Windows con PowerShell 5.1. No usa Node ni dependencias externas.

```powershell
powershell -ExecutionPolicy Bypass -File nodal-studio\tools\build.ps1
```

```powershell
powershell -ExecutionPolicy Bypass -File nodal-studio\tools\verify.ps1
```

`build.ps1` crea en `dist\` una carpeta y un `.zip` para Chromium y otros para Firefox, y borra los `.zip` de versiones anteriores. `verify.ps1` comprueba el código, el manifiesto, los íconos y los paquetes, y debe terminar con 0 fallos.

## Estructura

```
├── nodal-studio/     Código de la extensión
│   ├── manifest.json    Manifiesto (fuente única de los dos paquetes)
│   ├── background.js    Service worker
│   ├── content/         Panel lateral y API Names
│   ├── lib/             Módulos compartidos
│   ├── pages/           Páginas de cada herramienta
│   ├── icons/
│   └── tools/           Build y verificación
├── docs/manual/         Manual de usuario
└── dist/                Paquetes generados (no se versionan)
```

La [documentación técnica](nodal-studio/README.md) detalla cada módulo, la sesión y el almacenamiento.

## Privacidad y seguridad

- Los datos viajan solo entre tu navegador y tu org de Salesforce.
- El token de sesión nunca se guarda ni llega a la página.
- Sin analítica, rastreadores ni código remoto.
- Permisos: `cookies`, `storage`, `unlimitedStorage`, `notifications` y acceso a dominios de Salesforce.

Consulta la [Política de Privacidad](PRIVACY.md). Nodal Studio puede modificar y borrar datos con los permisos de tu usuario: prueba antes en una Sandbox.

## Contribuir

Abre una [incidencia](../../issues) con los pasos para reproducir el problema, el navegador y la versión. No incluyas identificadores de sesión ni datos de clientes.

## Licencia

[MIT](LICENSE). Los íconos son de [Lucide](https://lucide.dev) y las fuentes de los editores son JetBrains Mono, Fira Code y Cascadia Code: consulta los [avisos de terceros](THIRD-PARTY-NOTICES.md).

Nodal Studio es un proyecto independiente, sin afiliación ni respaldo de Salesforce, Inc. Salesforce es una marca de Salesforce, Inc.
