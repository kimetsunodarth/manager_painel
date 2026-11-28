$ErrorActionPreference = 'Stop'
# Ananim Manager Agent (Windows). .NET Framework 4.x, sem dependências externas.
$here = $PSScriptRoot
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = Join-Path $here 'dist'
New-Item -ItemType Directory -Force $out | Out-Null
& $csc /nologo /target:winexe /platform:x64 /optimize+ /out:"$out\AnanimManagerAgent.exe" /win32manifest:"$here\app.manifest" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.ServiceProcess.dll /r:System.Web.Extensions.dll /r:System.Net.Http.dll /r:System.Security.dll /r:System.Core.dll `
    "$here\Program.cs" "$here\Common.cs" "$here\Agent.cs" "$here\Service.cs" "$here\MainForm.cs"
if ($LASTEXITCODE -ne 0) { throw 'Compilation failed.' }
$stream = [System.IO.File]::OpenRead((Join-Path $out 'AnanimManagerAgent.exe'))
$sha256 = [System.Security.Cryptography.SHA256]::Create()
try {
    $hash = [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '')
    [pscustomobject]@{ Hash = $hash; Path = (Join-Path $out 'AnanimManagerAgent.exe') } | Format-List Hash, Path
} finally {
    $sha256.Dispose()
    $stream.Dispose()
}
