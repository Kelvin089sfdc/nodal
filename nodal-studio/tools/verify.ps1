# Nodal Studio: verificacion rapida previa al empaquetado. No modifica ni genera nada.
#
#   powershell -ExecutionPolicy Bypass -File tools\verify.ps1
#
# FALLO: impide publicar. AVISO: hay que revisarlo. Termina con codigo 1 si hay algun FALLO.
# Este archivo no entra en el paquete (build.ps1 solo copia las carpetas de la extension).
param([string]$DistDir)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
if (-not $DistDir) { $DistDir = Join-Path (Split-Path -Parent $root) 'dist' }
$shipped = 'background.js', 'content', 'icons', 'lib', 'pages'
$licenses = 'LICENSE', 'THIRD-PARTY-NOTICES.md'
$strict = New-Object Text.UTF8Encoding $false, $true
$script:fails = 0
$script:warns = 0

function Write-Ok($m) { "  OK     $m" }
function Write-Fail($m) { $script:fails++; "  FALLO  $m" }
function Write-Warn($m) { $script:warns++; "  AVISO  $m" }
function Get-Rel($path) { $path.Substring($root.Length + 1).Replace('\', '/') }
function Resolve-Ref($fromFile, $ref) { [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $fromFile) ($ref -replace '[?#].*$', ''))) }

$files = foreach ($item in $shipped) { Get-ChildItem -LiteralPath (Join-Path $root $item) -Recurse -File }
$text = @{}

'Codificacion y contenido'
$n = $script:fails
foreach ($f in $files | Where-Object { $_.Extension -in '.js', '.html', '.css', '.svg' }) {
  try { $text[$f.FullName] = [IO.File]::ReadAllText($f.FullName, $strict) }
  catch { Write-Fail "$(Get-Rel $f.FullName) no es UTF-8 valido"; continue }
  if ($text[$f.FullName] -match "\u00C3[\u0080-\u00BF]|\uFFFD") { Write-Fail "$(Get-Rel $f.FullName) tiene texto con la codificacion rota" }
}
$rules = @(
  @{ re = '\b(TODO|FIXME|XXX|HACK)\b'; msg = 'marca de trabajo pendiente'; ext = '.js', '.html', '.css' },
  @{ re = '\bconsole\.(log|debug|info|trace|dir|table)\s*\('; msg = 'console de depuracion'; ext = @('.js') },
  @{ re = '^\s*debugger\b'; msg = 'debugger'; ext = @('.js') },
  @{ re = '(?i)orglens|nodal-icon|nodal-extension'; msg = 'nombre anterior de la extension'; ext = '.js', '.html', '.css', '.svg' },
  @{ re = '\bNodal\b(?! Studio)(?!" \} = \{\}\))'; msg = 'nombre sin Studio'; ext = '.js', '.html', '.css', '.svg' },
  @{ re = '\beval\s*\(|\bnew\s+Function\s*\('; msg = 'codigo dinamico (lo bloquea la CSP)'; ext = @('.js') },
  @{ re = '<script(?![^>]*\bsrc=)[^>]*>'; msg = 'script en linea (lo bloquea la CSP)'; ext = @('.html') },
  @{ re = '\son[a-z]+\s*=\s*"'; msg = 'manejador en linea (lo bloquea la CSP)'; ext = @('.html') },
  @{ re = '(src|href)\s*=\s*"(https?:)?//|(@import\s+|url\(\s*)["'']?(https?:)?//'; msg = 'recurso remoto'; ext = '.html', '.css' }
)
foreach ($p in $text.Keys | Sort-Object) {
  $i = 0
  foreach ($line in $text[$p] -split "`n") {
    $i++
    if ($p -like '*\lib\storage-safe.js' -and $line -match '^\s*"orglens\.[\w.]+": "nodal\.[\w.]+",\s*$') { continue } # mapa de migracion
    foreach ($r in $rules) {
      if ([IO.Path]::GetExtension($p) -in $r.ext -and $line -cmatch $r.re) { Write-Fail "$(Get-Rel $p):$i $($r.msg)" }
    }
  }
}
if ($script:fails -eq $n) { Write-Ok "$($text.Count) archivos de texto sin restos de desarrollo" }

'Funciones mas nuevas que los navegadores minimos (Chromium 128, Firefox 128)'
$n = $script:warns
$modern = 'Promise\.withResolvers', 'Promise\.try', 'Array\.fromAsync', 'Object\.groupBy', 'Map\.groupBy', 'RegExp\.escape', 'Iterator\.from',
  'Uint8Array\.fromBase64', '\.toBase64\(', '\.(union|intersection|symmetricDifference|isSubsetOf|isSupersetOf|isDisjointFrom)\(',
  '\.(values|keys|entries)\(\)\.(map|filter|take|drop|toArray|flatMap)\(', 'light-dark\(', 'field-sizing', 'interpolate-size', '@starting-style', 'anchor-name', 'showOpenFilePicker', 'showSaveFilePicker'
foreach ($p in $text.Keys | Sort-Object) {
  foreach ($m in $modern) { if ($text[$p] -cmatch $m) { Write-Warn "$(Get-Rel $p) usa $($Matches[0])" } }
}
if ($script:warns -eq $n) { Write-Ok 'ninguna de la lista' }

'Referencias entre archivos'
$n = $script:fails
$used = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$imports = 0
foreach ($p in $text.Keys | Sort-Object) {
  $t = $text[$p]
  $refs = @()
  if ($p -like '*.js') {
    $refs += [regex]::Matches($t, '(?:from|import)\s*\(?\s*"(\.[^"]+)"') | ForEach-Object { $_.Groups[1].Value }
    $refs += [regex]::Matches($t, 'new URL\(\s*"(\.[^"]+)"\s*,\s*import\.meta\.url') | ForEach-Object { $_.Groups[1].Value }
    foreach ($im in [regex]::Matches($t, '(?s)import\s*\{([^}]*)\}\s*from\s*"(\.[^"]+)"')) {
      $target = Resolve-Ref $p $im.Groups[2].Value
      if (-not $text.ContainsKey($target)) { continue }
      foreach ($local in $im.Groups[1].Value -split ',' | ForEach-Object { ($_.Trim() -split '\s+as\s+')[-1] } | Where-Object { $_ }) {
        if ([regex]::Matches($t, "(?<![\w`$])$([regex]::Escape($local))(?![\w`$])").Count -lt 2) { Write-Fail "$(Get-Rel $p) importa '$local' y no lo usa" }
      }
      foreach ($name in $im.Groups[1].Value -split ',' | ForEach-Object { ($_.Trim() -split '\s+as\s+')[0] } | Where-Object { $_ }) {
        $imports++
        $e = [regex]::Escape($name)
        if ($text[$target] -cnotmatch "export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+$e(?![\w`$])" -and $text[$target] -cnotmatch "export\s*\{[^}]*(?<![\w`$])$e(?![\w`$])") {
          Write-Fail "$(Get-Rel $p) importa '$name', que $(Get-Rel $target) no exporta"
        }
      }
    }
  } elseif ($p -like '*.html') {
    $refs += [regex]::Matches($t, '(?:src|href)\s*=\s*"([^"#:]+)"') | ForEach-Object { $_.Groups[1].Value }
  }
  elseif ($p -like '*.css') {
    $refs += [regex]::Matches($t, '(?:@import\s+|url\()"(?!data:)([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
  }
  foreach ($r in $refs) {
    $target = Resolve-Ref $p $r
    [void]$used.Add($target)
    if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { Write-Fail "$(Get-Rel $p) apunta a $r, que no existe" }
  }
}
if ($script:fails -eq $n) { Write-Ok "todas las rutas existen y los $imports nombres importados se exportan" }

'Identificadores de las paginas'
$n = $script:fails
foreach ($js in $files | Where-Object { $_.DirectoryName -like '*\pages' -and $_.Extension -eq '.js' }) {
  $html = [IO.Path]::ChangeExtension($js.FullName, '.html')
  if (-not $text.ContainsKey($html)) { continue }
  foreach ($id in [regex]::Matches($text[$js.FullName], '\$\("#([\w-]+)"\)') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique) {
    $e = [regex]::Escape($id)
    if ($text[$html] -cnotmatch "id=""$e""" -and $text[$js.FullName] -cnotmatch "id:\s*""$e""") { Write-Fail "$(Get-Rel $js.FullName) busca #$id, que su pagina no tiene" }
  }
}
if ($script:fails -eq $n) { Write-Ok 'todos los elementos buscados existen' }

'Manifiesto'
$m = [IO.File]::ReadAllText((Join-Path $root 'manifest.json'), $strict) | ConvertFrom-Json
if ($m.manifest_version -eq 3) { Write-Ok 'Manifest V3' } else { Write-Fail 'no es Manifest V3' }
if ($m.version -match '^\d+(\.\d+){1,3}$') { Write-Ok "version $($m.version)" } else { Write-Fail "version no valida: $($m.version)" }
if ($m.description.Length -le 132) { Write-Ok "descripcion de $($m.description.Length) caracteres (maximo 132)" } else { Write-Fail "descripcion de $($m.description.Length) caracteres (maximo 132)" }
$named = @($m.content_scripts | ForEach-Object { $_.js }) + @($m.web_accessible_resources | ForEach-Object { $_.resources }) + @($m.icons.PSObject.Properties.Value) + @($m.action.default_icon.PSObject.Properties.Value) + $m.options_ui.page + $m.background.service_worker
foreach ($f in $named | Sort-Object -Unique) {
  $full = [IO.Path]::GetFullPath((Join-Path $root $f))
  [void]$used.Add($full)
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { Write-Fail "falta $f" }
}
$js = ($text.Keys | Where-Object { $_ -like '*.js' } | ForEach-Object { $text[$_] }) -join "`n"
$css = ($text.Keys | Where-Object { $_ -like '*.css' } | ForEach-Object { $text[$_] }) -join "`n"
$uses = @{ cookies = '\.cookies\b'; storage = '\.storage\b'; unlimitedStorage = 'indexedDB'; notifications = '\.notifications\b' }
foreach ($perm in $m.permissions) {
  if (-not $uses.ContainsKey($perm)) { Write-Warn "permiso '$perm' sin comprobar por este script" }
  elseif ($js -cnotmatch $uses[$perm]) { Write-Fail "permiso '$perm' sin uso en el codigo" }
}
if ($m.host_permissions | Where-Object { $_ -match '<all_urls>|^\*://\*/|://\*/' }) { Write-Fail 'permiso para todos los sitios' } else { Write-Ok "$($m.permissions.Count) permisos y $($m.host_permissions.Count) dominios, todos de Salesforce" }
foreach ($res in $m.web_accessible_resources | ForEach-Object { $_.resources }) {
  if ($js -cnotmatch [regex]::Escape("getURL(""$res"")") -and -not $css.Contains('@import "' + ($res -replace '^lib/', '') + '"')) { Write-Warn "$res es accesible desde la web pero el codigo no lo pide" }
}

'Iconos'
foreach ($size in 16, 32, 48, 128) {
  $rel = "icons/icon$size.png"
  if ($m.icons."$size" -ne $rel -or $m.action.default_icon."$size" -ne $rel) { Write-Fail "$rel no esta declarado en icons y en action.default_icon"; continue }
  $bmp = New-Object Drawing.Bitmap (Join-Path $root $rel)
  try {
    $e = $size - 1
    $corners = $bmp.GetPixel(0, 0).A, $bmp.GetPixel($bmp.Width - 1, 0).A, $bmp.GetPixel(0, $bmp.Height - 1).A, $bmp.GetPixel($bmp.Width - 1, $bmp.Height - 1).A
    if ($bmp.Width -ne $size -or $bmp.Height -ne $size) { Write-Fail "$rel mide $($bmp.Width)x$($bmp.Height)" }
    elseif (($corners | Measure-Object -Maximum).Maximum -gt 0) { Write-Fail "$rel no tiene las esquinas transparentes" }
    else { Write-Ok "$rel ${size}x$size con transparencia" }
  } finally { $bmp.Dispose() }
}

'Archivos sin uso en el paquete'
$n = $script:warns
foreach ($f in $files | Where-Object { -not $used.Contains($_.FullName) }) {
  $rel = Get-Rel $f.FullName
  $opened = $f.Extension -eq '.html' -and $js.Contains($f.BaseName)
  if (-not $opened) { Write-Warn $rel }
}
if ($script:warns -eq $n) { Write-Ok 'ninguno' }

'Paquetes en dist'
foreach ($target in 'chromium', 'firefox') {
  $dir = Join-Path $DistDir $target
  if (-not (Test-Path -LiteralPath (Join-Path $dir 'manifest.json'))) { Write-Warn "$target sin generar"; continue }
  $diff = @()
  foreach ($f in $files) {
    $copy = Join-Path $dir $f.FullName.Substring($root.Length + 1)
    if (-not (Test-Path -LiteralPath $copy) -or (Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $f.FullName).Hash) { $diff += Get-Rel $f.FullName }
  }
  foreach ($l in $licenses) {
    $copy = Join-Path $dir $l
    if (-not (Test-Path -LiteralPath $copy) -or (Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath (Join-Path (Split-Path -Parent $root) $l)).Hash) { Write-Fail "$target no incluye $l actualizado" }
  }
  $extra = @(Get-ChildItem -LiteralPath $dir -Recurse -File | Where-Object { $_.Name -ne 'manifest.json' -and $_.Name -notin $licenses -and -not (Test-Path -LiteralPath (Join-Path $root $_.FullName.Substring($dir.Length + 1))) })
  $dm = [IO.File]::ReadAllText((Join-Path $dir 'manifest.json'), $strict) | ConvertFrom-Json
  if ($dm.version -ne $m.version) { Write-Fail "$target tiene la version $($dm.version)" }
  if ($extra) { Write-Fail "$target contiene archivos de mas: $(($extra | ForEach-Object Name) -join ', ')" }
  if ($target -eq 'firefox' -and ($dm.background.service_worker -or -not $dm.background.scripts -or -not $dm.browser_specific_settings.gecko.id)) { Write-Fail 'manifiesto de Firefox incorrecto' }
  if ($diff) { Write-Warn "$target desactualizado: $($diff -join ', ')" } else { Write-Ok "$target es identico al codigo actual ($($files.Count) archivos)" }
}

'Zip para las tiendas'
$expected = 'chromium', 'firefox' | ForEach-Object { "nodal-studio-$($m.version)-$_.zip" }
$others = @(Get-ChildItem -LiteralPath $DistDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin $expected })
if ($others) { Write-Warn "sobran en dist: $(($others | ForEach-Object Name) -join ', ')" }
foreach ($target in 'chromium', 'firefox') {
  $name = "nodal-studio-$($m.version)-$target.zip"
  $dir = Join-Path $DistDir $target
  if (-not (Test-Path -LiteralPath (Join-Path $DistDir $name))) { Write-Warn "$name sin generar"; continue }
  $zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $DistDir $name))
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    # Mismos archivos que la carpeta ya comprobada, con manifest.json en la raiz y rutas con "/".
    $bad = @(foreach ($e in $zip.Entries) {
      $file = Join-Path $dir $e.FullName
      $s = $e.Open()
      try { $hash = [BitConverter]::ToString($sha.ComputeHash($s)).Replace('-', '') } finally { $s.Dispose() }
      if ($e.FullName.Contains('\') -or -not (Test-Path -LiteralPath $file) -or (Get-FileHash -LiteralPath $file).Hash -ne $hash) { $e.FullName }
    })
    $total = @(Get-ChildItem -LiteralPath $dir -Recurse -File -ErrorAction SilentlyContinue).Count
    if (-not $zip.GetEntry('manifest.json')) { Write-Fail "$name no tiene manifest.json en la raiz" }
    elseif ($bad -or $zip.Entries.Count -ne $total) { Write-Fail "$name no coincide con dist/$target ($($zip.Entries.Count) de $total archivos) $($bad -join ', ')" }
    else { Write-Ok "$name coincide con dist/$target ($total archivos)" }
  } finally { $zip.Dispose(); $sha.Dispose() }
}

''
"Resultado: $($script:fails) fallos, $($script:warns) avisos"
if ($script:fails) { exit 1 }
