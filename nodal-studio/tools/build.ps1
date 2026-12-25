# Nodal Studio: genera los paquetes para Chromium (Chrome, Edge, Brave, Opera) y Firefox.
#
#   powershell -ExecutionPolicy Bypass -File tools\build.ps1
#
# Salida en ..\dist (junto a nodal-studio):
#   chromium\ y firefox\                      carpetas para cargar sin empaquetar
#   nodal-studio-<version>-chromium.zip / -firefox.zip   paquetes para las tiendas
# Los .zip de otras versiones que haya en esa carpeta se borran: quedan en GitHub Releases.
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

# Deja $dst igual que $src sin vaciarla: el navegador puede tener cargada esa carpeta y, si le
# faltan archivos al registrar el service worker, falla con "Status code: 10".
function Sync-Folder($src, $dst) {
  $keep = @{}
  foreach ($f in Get-ChildItem -LiteralPath $src -Recurse -File) {
    $rel = $f.FullName.Substring($src.Length + 1)
    $keep[$rel] = $true
    $to = Join-Path $dst $rel
    [void](New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to))
    if (-not (Test-Path -LiteralPath $to)) { Copy-Item -LiteralPath $f.FullName -Destination $to; continue }
    if ((Get-FileHash -LiteralPath $to).Hash -eq (Get-FileHash -LiteralPath $f.FullName).Hash) { continue }
    Copy-Item -LiteralPath $f.FullName -Destination "$to.new"
    [IO.File]::Replace("$to.new", $to, [NullString]::Value) # nunca queda a medio escribir
  }
  Get-ChildItem -LiteralPath $dst -Recurse -File | Where-Object { -not $keep[$_.FullName.Substring($dst.Length + 1)] } | Remove-Item -Force
  Get-ChildItem -LiteralPath $dst -Recurse -Directory | Sort-Object { $_.FullName.Length } -Descending |
    Where-Object { -not (Get-ChildItem -LiteralPath $_.FullName -Force) } | Remove-Item -Force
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

# Borra los paquetes de otras versiones. Solo toca archivos con el nombre exacto que genera este script.
function Remove-OldPackages($target, $version) {
  Get-ChildItem -LiteralPath $OutDir -File |
    Where-Object { $_.Name -match "^nodal-studio-(\d+(?:\.\d+){1,3})-$target\.zip$" -and $Matches[1] -ne $version } |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force; "eliminado $($_.Name)" }
}

$version = (Read-Manifest).version
foreach ($target in 'chromium', 'firefox') {
  $out = Join-Path $OutDir $target
  # Solo se modifica una carpeta generada antes por este script.
  if ((Test-Path -LiteralPath $out) -and -not (Test-Path -LiteralPath (Join-Path $out 'manifest.json'))) { throw "$out existe y no parece un paquete de Nodal Studio: no se modifica." }
  # El paquete se prepara y se comprueba aparte; a dist solo llega completo.
  $dir = Join-Path ([IO.Path]::GetTempPath()) "nodal-studio-build-$PID-$target"
  [void](New-Item -ItemType Directory -Path $dir)
  $dir = (Get-Item -LiteralPath $dir).FullName
  try {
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
  [void](New-Item -ItemType Directory -Force -Path $out)
  Sync-Folder $dir $out

  # Se limpia cuando el paquete nuevo ya esta comprobado: un build fallido no deja dist sin paquetes.
  Remove-OldPackages $target $version
  $zipPath = Join-Path $OutDir "nodal-studio-$version-$target.zip"
  Write-Package $dir $zipPath
  } finally { Remove-Item -LiteralPath $dir -Recurse -Force }
  '{0,-9} {1}  ({2:N0} KB)' -f $target, $zipPath, ((Get-Item -LiteralPath $zipPath).Length / 1KB)
}
