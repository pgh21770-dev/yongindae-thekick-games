$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$root = Split-Path -Parent $MyInvocation.MyCommand.Definition
$listener = $null
$port = 0
foreach ($p in 8080, 8081, 8082, 8090) {
  try {
    $l = New-Object System.Net.Sockets.TcpListener -ArgumentList ([System.Net.IPAddress]::Loopback), $p
    $l.Start()
    $listener = $l
    $port = $p
    break
  } catch { }
}
if (-not $listener) {
  Write-Host "No free port (8080-8090). Close other server windows and try again."
  Read-Host "Press Enter to close"
  exit 1
}

$url = "http://127.0.0.1:" + $port + "/index.html"
$candidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$chrome = $null
foreach ($c in $candidates) { if (Test-Path $c) { $chrome = $c; break } }
if ($chrome) { Start-Process $chrome $url } else { Start-Process $url }

Write-Host ""
Write-Host "도장 놀이 화면을 열었습니다: $url"
Write-Host "게임하는 동안 이 창을 닫지 마세요. 닫으면 서버가 꺼집니다."
Write-Host ""

while ($true) {
  $client = $listener.AcceptTcpClient()
  try {
    $stream = $client.GetStream()
    $stream.ReadTimeout = 5000
    $buf = New-Object byte[] 4096
    $sb = New-Object System.Text.StringBuilder
    $total = 0
    while ($total -lt 16384) {
      $n = $stream.Read($buf, 0, $buf.Length)
      if ($n -le 0) { break }
      $total = $total + $n
      [void]$sb.Append([System.Text.Encoding]::ASCII.GetString($buf, 0, $n))
      if ($sb.ToString().Contains("`r`n`r`n")) { break }
    }
    $request = $sb.ToString()
    $firstLine = ($request -split "`r`n")[0]
    $parts = $firstLine.Split(" ")
    $path = "/index.html"
    if ($parts.Length -ge 2) { $path = $parts[1] }
    $qi = $path.IndexOf("?")
    if ($qi -ge 0) { $path = $path.Substring(0, $qi) }
    if ($path -eq "/" -or $path -eq "") { $path = "/index.html" }
    $rel = $path.TrimStart("/")
    try { $rel = [System.Uri]::UnescapeDataString($rel) } catch { }
    $rel = $rel -replace "/", "\"
    $status = "404 Not Found"
    $mime = "text/plain; charset=utf-8"
    $body = [System.Text.Encoding]::UTF8.GetBytes("파일을 찾을 수 없습니다")
    if ($rel -ne "") {
      $file = Join-Path $root $rel
      if (Test-Path $file -PathType Leaf) {
        $full = [System.IO.Path]::GetFullPath($file)
        if ($full.StartsWith($root)) {
          $body = [System.IO.File]::ReadAllBytes($full)
          $status = "200 OK"
          $ext = [System.IO.Path]::GetExtension($full).ToLower()
          if ($ext -eq ".html" -or $ext -eq ".htm") { $mime = "text/html; charset=utf-8" }
          elseif ($ext -eq ".js") { $mime = "text/javascript; charset=utf-8" }
          elseif ($ext -eq ".css") { $mime = "text/css; charset=utf-8" }
          elseif ($ext -eq ".png") { $mime = "image/png" }
          elseif ($ext -eq ".jpg" -or $ext -eq ".jpeg") { $mime = "image/jpeg" }
          elseif ($ext -eq ".svg") { $mime = "image/svg+xml" }
          elseif ($ext -eq ".ico") { $mime = "image/x-icon" }
          else { $mime = "application/octet-stream" }
        }
      }
    }
    $head = "HTTP/1.1 " + $status + "`r`nContent-Type: " + $mime + "`r`nContent-Length: " + $body.Length + "`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n"
    $hb = [System.Text.Encoding]::ASCII.GetBytes($head)
    $stream.Write($hb, 0, $hb.Length)
    $stream.Write($body, 0, $body.Length)
    $stream.Flush()
  } catch { }
  try { $client.Close() } catch { }
}
