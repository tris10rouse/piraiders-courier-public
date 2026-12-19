# The courier's tray icon (row C-009). Started by the worker (src/app/trayhost.js) with Windows' own PowerShell 5.1,
# no admin rights, nothing installed: Windows Forms' NotifyIcon draws the icon, its menu and the delivery pop-ups,
# and FolderBrowserDialog is the folder picker. It talks to the worker in JSON lines (UTF-8) on stdin and stdout:
#   in:  view {colour, tip, title, status, items[{id,label,enabled}]} | notify {title,text} | pickFolder {req,title} | quit
#   out: ready | menu {id} | open {screen?} | folder {req, path or null} | error {code}
# Colours: green, red, and paused (amber: he paused deliveries until tomorrow, row C-021). Clicking a pop-up opens
# Recent deliveries.
# It draws only what it is sent, writes nothing to disk, and ends when the worker goes (stdin closes) or says quit.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$utf8 = New-Object System.Text.UTF8Encoding $false
$in = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), $utf8
$out = New-Object System.IO.StreamWriter ([Console]::OpenStandardOutput()), $utf8
$out.AutoFlush = $true

function Send($msg) {
  try { $out.WriteLine(($msg | ConvertTo-Json -Compress -Depth 4)) } catch { }
}

function New-Dot($r, $g, $b) {
  $bmp = New-Object System.Drawing.Bitmap 16, 16
  $gr = [System.Drawing.Graphics]::FromImage($bmp)
  $gr.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $gr.Clear([System.Drawing.Color]::Transparent)
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, $r, $g, $b))
  $gr.FillEllipse($brush, 1, 1, 14, 14)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 255, 255, 255)), 1.5
  $gr.DrawEllipse($pen, 1, 1, 14, 14)
  $gr.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{ green = (New-Dot 46 160 67); red = (New-Dot 200 40 40); paused = (New-Dot 224 118 43) }

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icons.red
$tray.Text = 'PiRaiders Courier'
$tray.ContextMenuStrip = $menu
$tray.add_DoubleClick({ Send @{ type = 'open' } })
$tray.add_BalloonTipClicked({ Send @{ type = 'open'; screen = 'recent' } })

function Set-View($v) {
  if ($icons.ContainsKey([string]$v.colour)) { $tray.Icon = $icons[[string]$v.colour] }
  $tip = [string]$v.tip
  if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 63) }
  $tray.Text = $tip
  $menu.Items.Clear()
  $head = New-Object System.Windows.Forms.ToolStripMenuItem ([string]$v.title)
  $head.Enabled = $false
  $head.Font = New-Object System.Drawing.Font $head.Font, ([System.Drawing.FontStyle]::Bold)
  [void]$menu.Items.Add($head)
  $status = New-Object System.Windows.Forms.ToolStripMenuItem ([string]$v.status)
  $status.Enabled = $false
  [void]$menu.Items.Add($status)
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  foreach ($it in @($v.items)) {
    $item = New-Object System.Windows.Forms.ToolStripMenuItem ([string]$it.label)
    $item.Tag = [string]$it.id
    $item.Enabled = [bool]$it.enabled
    $item.add_Click({ param($s, $e) Send @{ type = 'menu'; id = [string]$s.Tag } })
    [void]$menu.Items.Add($item)
  }
}

function Pick-Folder($m) {
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = [string]$m.title
  $dlg.ShowNewFolderButton = $true
  $path = $null
  $timer.Stop()
  if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $path = $dlg.SelectedPath }
  $dlg.Dispose()
  if (-not $script:stopped) { $timer.Start() }
  Send @{ type = 'folder'; req = [int]$m.req; path = $path }
}

$script:stopped = $false
function Stop-Tray {
  if ($script:stopped) { return }
  $script:stopped = $true
  $timer.Stop()
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
}

function On-Line($line) {
  if ($null -eq $line) { Stop-Tray; return }
  try { $m = $line | ConvertFrom-Json } catch { Send @{ type = 'error'; code = 'BAD_LINE' }; return }
  switch ([string]$m.type) {
    'view' { Set-View $m }
    'notify' { $tray.ShowBalloonTip(5000, [string]$m.title, [string]$m.text, [System.Windows.Forms.ToolTipIcon]::None) }
    'pickFolder' { Pick-Folder $m }
    'quit' { Stop-Tray }
    default { Send @{ type = 'error'; code = 'UNKNOWN_TYPE' } }
  }
}

# stdin is read without blocking the window loop: one pending ReadLineAsync, looked at by a timer.
$pending = $in.ReadLineAsync()
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 150
$timer.add_Tick({
  while (-not $script:stopped -and $script:pending.IsCompleted) {
    $line = $null
    try { $line = $script:pending.Result } catch { $line = $null }
    if ($null -eq $line) { Stop-Tray; return }
    $script:pending = $in.ReadLineAsync()
    On-Line $line
  }
})

$tray.Visible = $true
$timer.Start()
Send @{ type = 'ready' }
[System.Windows.Forms.Application]::Run()
