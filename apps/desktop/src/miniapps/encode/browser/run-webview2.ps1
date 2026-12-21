# Run the encode checks inside a real WebView2 (the engine Cipherline Next uses) on Windows.
#   powershell -ExecutionPolicy Bypass -File run-webview2.ps1 -Page C:\path\encode-check.html -Out C:\path\result.json
# Needs a desktop session (a WebView2 controller needs a window; it is placed off-screen) and the WebView2 WinForms
# assemblies: -Bin points at any folder holding Microsoft.Web.WebView2.Core.dll, .WinForms.dll and WebView2Loader.dll
# (Office's Power Query add-in ships them on most Windows 11 PCs).
param(
  [Parameter(Mandatory = $true)][string]$Page,
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Bin = 'C:\Program Files\Microsoft Office\root\Office16\ADDINS\Microsoft Power Query for Excel Integrated\bin'
)
$ErrorActionPreference = 'Stop'
$work = Join-Path $env:TEMP 'cl-encode-check'
New-Item -ItemType Directory -Force $work | Out-Null
foreach ($f in 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll') { Copy-Item (Join-Path $Bin $f) $work -Force }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Path (Join-Path $work 'Microsoft.Web.WebView2.Core.dll')
Add-Type -Path (Join-Path $work 'Microsoft.Web.WebView2.WinForms.dll')
Remove-Item $Out -EA SilentlyContinue
$form = New-Object System.Windows.Forms.Form
$form.Width = 400; $form.Height = 300; $form.ShowInTaskbar = $false
$form.StartPosition = 'Manual'; $form.Left = -3000; $form.Top = -3000
$wv = New-Object Microsoft.Web.WebView2.WinForms.WebView2
$wv.Dock = 'Fill'
$props = New-Object Microsoft.Web.WebView2.WinForms.CoreWebView2CreationProperties
$props.UserDataFolder = Join-Path $work 'profile'
$wv.CreationProperties = $props
$form.Controls.Add($wv)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 500
$script:ticks = 0; $script:pending = $null
$timer.Add_Tick({
  $script:ticks++
  if ($script:ticks -gt 360) { Set-Content $Out '{"engine":"webview2","cases":[{"name":"timeout","ok":false,"detail":{}}]}'; $form.Close(); return }
  if ($wv.CoreWebView2 -eq $null) { return }
  if ($script:pending -ne $null -and $script:pending.IsCompleted) {
    $res = $script:pending.Result; $script:pending = $null
    if ($res -and $res -ne '""' -and $res -ne 'null') { Set-Content $Out ($res | ConvertFrom-Json); $form.Close(); return }
  }
  if ($script:pending -eq $null) { $script:pending = $wv.CoreWebView2.ExecuteScriptAsync('window.__done ? JSON.stringify(window.__done) : ""') }
})
$form.Add_Shown({
  $wv.Source = New-Object System.Uri ('file:///' + ($Page -replace '\\', '/'))
  $timer.Start()
})
[System.Windows.Forms.Application]::Run($form)
'webview2 ' + [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::GetAvailableBrowserVersionString()
