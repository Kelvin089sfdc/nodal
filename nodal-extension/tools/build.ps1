# Nodal: genera los paquetes para Chromium (Chrome, Edge, Brave, Opera) y Firefox.
#
#   powershell -ExecutionPolicy Bypass -File tools\build.ps1
#
# Salida en ..\dist (junto a nodal-extension):
#   chromium\ y firefox\                      carpetas para cargar sin empaquetar
#   nodal-<version>-chromium.zip / -firefox.zip   paquetes para las tiendas
#
# manifest.json es la unica fuente: el manifiesto de Firefox se obtiene de el aqui, porque
# Chrome anterior a 121 rechaza "background.scripts" y Firefox no admite "service_worker".
param([string]$OutDir)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path (Split-Path -Parent $root) 'dist' }
$OutDir = [IO.Path]::GetFullPath($OutDir)
$utf8 = New-Object Text.UTF8Encoding $false
$folders = 'background.js', 'content', 'icons', 'lib', 'pages'
# Licencias de la raiz del repositorio: la de los iconos obliga a incluirla en cada copia.
$licenses = 'LICENSE', 'THIRD-PARTY-NOTICES.md'

function Read-Manifest { [IO.File]::ReadAllText((Join-Path $root 'manifest.json'), $utf8) | ConvertFrom-Json }

function ConvertTo-FirefoxManifest($m) {
  $m.PSObject.Properties.Remove('minimum_chrome_version')
  $m.PSObject.Properties.Remove('incognito')
  $m.background = [pscustomobject]@{ scripts = @('background.js'); type = 'module' }
  $m | Add-Member -NotePropertyName browser_specific_settings -NotePropertyValue ([pscustomobject]@{
      gecko = [pscustomobject]@{
        id = 'nodal-extension@nodal.local'
        strict_min_version = '128.0'
        data_collection_permissions = [pscustomobject]@{ required = @('none') }
      }
    })
  $m
}

# Todo archivo que nombra el manifiesto debe existir en el paquete.
function Test-ManifestFiles($m, $dir) {
  $files = @($m.content_scripts | ForEach-Object { $_.js }) + @($m.web_accessible_resources | ForEach-Object { $_.resources })
  $files += @($m.icons.PSObject.Properties.Value) + $m.options_ui.page
  $missing = $files | Where-Object { -not (Test-Path -LiteralPath (Join-Path $dir $_)) }
  if ($missing) { throw "Faltan archivos del manifiesto: $($missing -join ', ')" }
}

# Compress-Archive de PowerShell 5.1 escribe rutas con "\", que las tiendas rechazan.
function Write-Package($dir, $zipPath) {
  if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
  $zip = [IO.Compression.ZipFile]::Open($zipPath, 'Create')
  try {
    foreach ($f in Get-ChildItem -LiteralPath $dir -Recurse -File) {
      $name = $f.FullName.Substring($dir.Length + 1).Replace('\', '/')
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $name, 'Optimal')
    }
  } finally { $zip.Dispose() }
}

$version = (Read-Manifest).version
foreach ($target in 'chromium', 'firefox') {
  $dir = Join-Path $OutDir $target
  if (Test-Path -LiteralPath $dir) {
    # Solo se borra una carpeta generada antes por este script.
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'manifest.json'))) { throw "$dir existe y no parece un paquete de Nodal: no se borra." }
    Remove-Item -LiteralPath $dir -Recurse -Force
  }
  [void](New-Item -ItemType Directory -Force -Path $dir)
  foreach ($item in $folders) { Copy-Item -LiteralPath (Join-Path $root $item) -Destination $dir -Recurse }
  foreach ($item in $licenses) { Copy-Item -LiteralPath (Join-Path (Split-Path -Parent $root) $item) -Destination $dir }

  $m = Read-Manifest
  if ($target -eq 'firefox') {
    $m = ConvertTo-FirefoxManifest $m
    [IO.File]::WriteAllText((Join-Path $dir 'manifest.json'), ($m | ConvertTo-Json -Depth 20), $utf8)
  } else {
    Copy-Item -LiteralPath (Join-Path $root 'manifest.json') -Destination $dir
  }
  Test-ManifestFiles $m $dir

  $zipPath = Join-Path $OutDir "nodal-$version-$target.zip"
  Write-Package $dir $zipPath
  '{0,-9} {1}  ({2:N0} KB)' -f $target, $zipPath, ((Get-Item -LiteralPath $zipPath).Length / 1KB)
}
