# 보드온 연결 (Windows 작업 표시줄 트레이 앱)
# 사이트 안 AI 창의 말을 이 PC의 Claude Code(본인 계정)로 실행하고 답을 돌려준다. 터미널 없이 트레이에서 돈다.
# Mac 메뉴 막대 앱(dev/connector/mac)과 같은 동작 — 설정 파일도 같은 형식: %USERPROFILE%\.boardon\connector.json
#
# - 이 PC가 사이트에 접속해 본인 요청만 가져간다(2초마다). 사이트가 PC로 접속하지 않는다.
# - 대화는 사이트에 남지 않고, CLI도 세션을 저장하지 않는다(--no-session-persistence).
# - CLI 권한: 기본 도구는 모두 끄고(--tools ""), 허용 목록의 MCP 도구만 쓴다(--permission-mode dontAsk).
# - Claude 데스크톱 앱에 등록된 사내 MCP(메일·Jira·위키)를 불러와 함께 쓴다.
# 실행: 같은 폴더의 'BoardOn Connector.vbs'를 두 번 클릭(창 없이 켜짐). Windows PowerShell 5.1 기본 탑재로 동작.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$VERSION = '0.2.3'
$SITE_URL = 'https://17-boardon-web.vercel.app'
# 공개 값(사이트 config.js와 같음 — secret key 아님)
$DEF_SUPABASE = 'https://hzzfjsgaajlrflnezcmk.supabase.co'
$DEF_PUBLISHABLE = 'sb_publishable_WEKt2QYNWtPWzQNkWbmypA_NR8LXWq-'
$DEF_MCP = 'https://17-boardon-web.vercel.app/mcp'

$BOARDON_HOME = if ($env:BOARDON_HOME) { $env:BOARDON_HOME } else { Join-Path $env:USERPROFILE '.boardon' }
$CONFIG_FILE = Join-Path $BOARDON_HOME 'connector.json'
$LOG_FILE = Join-Path $BOARDON_HOME 'connector.log'
$WORK_DIR = Join-Path $BOARDON_HOME 'work'
$MCP_FILE = Join-Path $BOARDON_HOME 'mcp-boardon.json'
$SYS_FILE = Join-Path $BOARDON_HOME 'system-prompt.txt'
$DESKTOP_CONFIG = Join-Path $env:APPDATA 'Claude\claude_desktop_config.json'
$SCRIPT_DIR = Split-Path -Parent $MyInvocation.MyCommand.Path
$LAUNCHER = Join-Path $SCRIPT_DIR 'BoardOn Connector.vbs'
$UTF8 = New-Object System.Text.UTF8Encoding $false

$DEF_IMPORT = @('naverworks-mail', 'mcp-atlassian-jira', 'mcp-atlassian-skmns')
# 메일은 조회만(보내기 없음), Jira·위키는 조회 + 올리기(만들기·수정·댓글). 지우기·옮기기는 넣지 않는다
$DEF_TOOLS = @(
  'mcp__boardon',
  'mcp__naverworks-mail__list_mail_folders', 'mcp__naverworks-mail__list_mails', 'mcp__naverworks-mail__count_unread_mails', 'mcp__naverworks-mail__get_mail',
  'mcp__mcp-atlassian-jira__jira_search', 'mcp__mcp-atlassian-jira__jira_get_issue', 'mcp__mcp-atlassian-jira__jira_get_project_issues',
  'mcp__mcp-atlassian-jira__jira_get_all_projects', 'mcp__mcp-atlassian-jira__jira_get_transitions', 'mcp__mcp-atlassian-jira__jira_get_worklog',
  'mcp__mcp-atlassian-jira__jira_create_issue', 'mcp__mcp-atlassian-jira__jira_update_issue', 'mcp__mcp-atlassian-jira__jira_add_comment',
  'mcp__mcp-atlassian-skmns__confluence_search', 'mcp__mcp-atlassian-skmns__confluence_get_page', 'mcp__mcp-atlassian-skmns__confluence_get_page_children',
  'mcp__mcp-atlassian-skmns__confluence_get_space_page_tree', 'mcp__mcp-atlassian-skmns__confluence_get_comments', 'mcp__mcp-atlassian-skmns__confluence_get_labels',
  'mcp__mcp-atlassian-skmns__confluence_create_page', 'mcp__mcp-atlassian-skmns__confluence_update_page', 'mcp__mcp-atlassian-skmns__confluence_add_comment'
)

# 설치 위치 — 처음 켜면 여기로 스스로 설치(시작 메뉴·설정 › 앱 목록). 연결 키·설정은 %USERPROFILE%\.boardon에 따로 남는다
$INSTALL_DIR = Join-Path $env:LOCALAPPDATA 'Programs\BoardOn Connector'
$UNINSTALL_KEY = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\BoardOnConnector'
$START_LNK = Join-Path ([Environment]::GetFolderPath('Programs')) '보드온 연결.lnk'
$IS_INSTALLED = ($SCRIPT_DIR.TrimEnd('\') -ieq $INSTALL_DIR)
$IS_DEV = ($SCRIPT_DIR -like '*\dev\connector\windows*')

# 제거(설정 › 앱 › 보드온 연결 › 제거) — 켜져 있는 것을 끄고 등록·바로가기·설치 폴더를 지운다. 연결 키·설정(.boardon)은 남긴다
if ($args -contains '-Uninstall') {
  $ok = [System.Windows.Forms.MessageBox]::Show("보드온 연결을 이 PC에서 지울까요?`n`n연결 키와 설정(.boardon 폴더)은 남겨 둬요. 다시 설치하면 그대로 써요.", '보드온 연결 제거', 'YesNo', 'Question')
  if ($ok -ne 'Yes') { exit }
  try { Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*BoardOnConnector.ps1*' -and $_.CommandLine -notlike '*-Uninstall*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force } } catch {}
  Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'BoardOnConnector' -ErrorAction SilentlyContinue
  Remove-Item -Path 'HKCU:\Software\Classes\boardon' -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -Path $UNINSTALL_KEY -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -Path $START_LNK -Force -ErrorAction SilentlyContinue
  Start-Process cmd.exe -ArgumentList ('/c timeout /t 2 /nobreak >nul & rmdir /s /q "' + $INSTALL_DIR + '"') -WindowStyle Hidden
  [void][System.Windows.Forms.MessageBox]::Show('보드온 연결을 지웠어요.', '보드온 연결 제거', 'OK', 'Information')
  exit
}

# 한 번에 하나만 실행
$created = $false
$script:mutex = New-Object System.Threading.Mutex($true, 'Local\BoardOnConnector', [ref]$created)
if (-not $created) {
  # 받은 새 버전을 눌렀는데 설치된 것이 켜져 있으면 — 조용히 끝나지 않고 알려 준다
  if (-not $IS_INSTALLED -and -not ($args -match '^boardon:')) { [void][System.Windows.Forms.MessageBox]::Show("보드온 연결이 이미 켜져 있어요.`n`n새 버전으로 바꾸려면 작업 표시줄 오른쪽 아래 보드온 아이콘 › '보드온 연결 끝내기'를 누른 뒤 다시 눌러 주세요.", '보드온 연결', 'OK', 'Information') }
  exit
}

# ───── 기록(대화 내용은 남기지 않고 글자 수만) ─────
function Write-Log([string]$s) {
  try {
    if (-not (Test-Path $BOARDON_HOME)) { New-Item -ItemType Directory -Path $BOARDON_HOME -Force | Out-Null }
    if ((Test-Path $LOG_FILE) -and ((Get-Item $LOG_FILE).Length -gt 1MB)) { Move-Item $LOG_FILE ($LOG_FILE + '.old') -Force }
    [IO.File]::AppendAllText($LOG_FILE, ((Get-Date).ToString('MM-dd HH:mm:ss') + ' ' + $s + "`r`n"), $UTF8)
  } catch {}
}

# ───── 설정 ─────
function Load-Config {
  $c = @{}
  if (Test-Path $CONFIG_FILE) {
    try { $o = [IO.File]::ReadAllText($CONFIG_FILE, $UTF8) | ConvertFrom-Json; foreach ($p in $o.PSObject.Properties) { $c[$p.Name] = $p.Value } } catch {}
  }
  return $c
}
function Save-Config($c) {
  if (-not (Test-Path $BOARDON_HOME)) { New-Item -ItemType Directory -Path $BOARDON_HOME -Force | Out-Null }
  if (-not $c.ContainsKey('cli')) { $c['cli'] = 'claude' }
  [IO.File]::WriteAllText($CONFIG_FILE, ($c | ConvertTo-Json -Depth 6), $UTF8)
}
function CfgStr($k) { $v = $script:cfg[$k]; if ($v -is [string]) { $v = $v.Trim(); if ($v) { return $v } }; return $null }
function CfgNum($k, $d) { $v = $script:cfg[$k]; if ($v -is [int] -or $v -is [long] -or $v -is [double]) { return [int]$v }; return $d }
function Get-PcName { $n = CfgStr 'pcName'; if ($n) { return $n }; return $env:COMPUTERNAME }
function Get-Tools { $a = @($script:cfg['allowedTools'] | Where-Object { $_ }); if ($a.Count) { return $a }; return $DEF_TOOLS }
function Get-Import { if ($script:cfg.ContainsKey('importMcp')) { return @($script:cfg['importMcp']) }; return $DEF_IMPORT }
function Get-Problem($c) {
  $k = $c['key']; if ($k -is [string]) { $k = $k.Trim() }
  if (-not $k) { return '연결 키가 없어요' }
  if ($k -notmatch '^swb_[A-Za-z0-9]{16,}$') { return '연결 키 형식이 달라요 — swb_로 시작하는 값 전체를 붙여 넣으세요' }
  if ($c['cli'] -and $c['cli'] -ne 'claude') { return '지금은 Claude Code만 지원해요' }
  foreach ($t in @($c['allowedTools'] | Where-Object { $_ })) { if ($t -notmatch '^mcp__[A-Za-z0-9_-]+(__[A-Za-z0-9_*-]+)?$') { return 'allowedTools에는 MCP 도구만 적을 수 있어요' } }
  $t = $c['summaryToken']; if ($t -is [string]) { $t = $t.Trim() }
  if ($t -and $t -notmatch '^bc_[A-Za-z0-9]{16,}$') { return '위클리 요약 토큰 형식이 달라요 — bc_로 시작하는 값' }
  return $null
}

# ───── 사이트(DB 함수) 호출 ─────
function Invoke-Rpc([string]$fn, $body, [switch]$Connector) {
  $base = CfgStr 'supabaseUrl'; if (-not $base) { $base = $DEF_SUPABASE }
  $pk = CfgStr 'publishableKey'; if (-not $pk) { $pk = $DEF_PUBLISHABLE }
  $h = @{ 'apikey' = $pk; 'Content-Profile' = 'boardon'; 'Accept-Profile' = 'boardon' }
  if ($Connector) { $h['x-boardon-connector'] = [string](CfgStr 'summaryToken') } else { $h['x-boardon-key'] = [string](CfgStr 'key') }
  if ($null -eq $body) { $body = @{} }
  $json = ConvertTo-Json -InputObject $body -Depth 40 -Compress
  try {
    $r = Invoke-WebRequest -Uri ($base + '/rest/v1/rpc/' + $fn) -Method Post -Headers $h -UseBasicParsing -TimeoutSec 20 `
      -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json))
    $text = [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
    if (-not $text -or $text -eq 'null') { return $null }
    return ConvertFrom-Json $text
  } catch [System.Net.WebException] {
    $resp = $_.Exception.Response; $msg = 'NETWORK'
    if ($resp) {
      $msg = 'HTTP ' + [int]$resp.StatusCode
      try { $t = (New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)).ReadToEnd(); $m = (ConvertFrom-Json $t).message; if ($m) { $msg = $m } } catch {}
    }
    throw (New-Object Exception $msg)
  }
}

# ───── Claude Code 실행 ─────
function Quote-Arg([string]$a) {
  if ($a -eq '') { return '""' }
  if ($a -notmatch '[\s"]') { return $a }
  $s = [regex]::Replace($a, '(\\*)"', { param($m) ($m.Groups[1].Value * 2) + '\"' })
  $s = [regex]::Replace($s, '(\\+)$', { param($m) $m.Groups[1].Value * 2 })
  return '"' + $s + '"'
}
# 설치 뒤 로그인을 다시 안 했으면 작업 표시줄이 옛 PATH를 갖고 있으므로, 레지스트리에서 PATH를 새로 읽는다
function Refresh-Path {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine'); $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($m, $u) | Where-Object { $_ }) -join ';'
}
function Find-Claude {
  $p = CfgStr 'claudePath'
  if ($p -and $p -ne 'claude') { if (Test-Path $p) { return $p } else { return $null } }
  Refresh-Path
  $cands = @(
    (Join-Path $env:USERPROFILE '.local\bin\claude.exe'),
    (Join-Path $env:USERPROFILE '.claude\local\claude.exe'), (Join-Path $env:USERPROFILE '.claude\local\claude.cmd'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\claude.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\claude-code\claude.exe'),
    (Join-Path $env:APPDATA 'npm\claude.cmd'))
  foreach ($x in $cands) { if ($x -and (Test-Path $x)) { return $x } }
  $c = Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Where-Object { $_.Source -match '\.(exe|cmd|bat)$' } | Select-Object -First 1
  if ($c) { return $c.Source }
  try { $w = (& where.exe claude 2>$null) | Where-Object { $_ -match '\.(exe|cmd|bat)$' } | Select-Object -First 1; if ($w) { return $w } } catch {}
  return $null
}
# 자동으로 못 찾을 때 — claude.exe(또는 claude.cmd)를 직접 고른다
function Pick-Claude {
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Title = 'Claude Code 실행 파일(claude.exe) 고르기'; $d.Filter = 'Claude Code (claude.exe;claude.cmd)|claude.exe;claude.cmd|모든 파일|*.*'
  $d.InitialDirectory = $env:USERPROFILE
  if ($d.ShowDialog() -ne 'OK') { return }
  $c = Load-Config; $c['claudePath'] = $d.FileName; Save-Config $c
  Write-Log 'Claude Code 위치 지정'; Start-Connector
}
function New-Psi([string[]]$argv) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $line = ($argv | ForEach-Object { Quote-Arg $_ }) -join ' '
  if ($script:claudeExe -match '\.(cmd|bat)$') { $psi.FileName = $env:ComSpec; $psi.Arguments = '/d /s /c "' + (Quote-Arg $script:claudeExe) + ' ' + $line + '"' }
  else { $psi.FileName = $script:claudeExe; $psi.Arguments = $line }
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8; $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  if (-not (Test-Path $WORK_DIR)) { New-Item -ItemType Directory -Path $WORK_DIR -Force | Out-Null }
  $psi.WorkingDirectory = $WORK_DIR
  return $psi
}
# 말(프롬프트)은 표준 입력으로 UTF-8 그대로 넘긴다(명령줄 길이·한글 깨짐 방지)
function Start-Claude([string[]]$argv, [string]$stdin) {
  $p = [System.Diagnostics.Process]::Start((New-Psi $argv))
  $o = $p.StandardOutput.ReadToEndAsync(); $e = $p.StandardError.ReadToEndAsync()
  if ($stdin) { $b = [Text.Encoding]::UTF8.GetBytes($stdin); $p.StandardInput.BaseStream.Write($b, 0, $b.Length); $p.StandardInput.BaseStream.Flush() }
  $p.StandardInput.Close()
  return @{ proc = $p; out = $o; err = $e; started = Get-Date; killed = $false }
}
function Check-Cli {
  $script:lastCliCheck = Get-Date
  $script:claudeExe = Find-Claude
  $was = $script:cliOk
  if (-not $script:claudeExe) {
    $script:cliOk = $false; if ($was -ne $false) { Write-Log '✗ Claude Code를 찾지 못했어요' }
    if (-not $script:askedSetup -and -not $script:installing) { $script:askedSetup = $true; Update-Icon; Offer-Install }
    return
  }
  try {
    $r = Start-Claude @('auth', 'status', '--json') ''
    if (-not $r.proc.WaitForExit(20000)) { try { $r.proc.Kill() } catch {} }
    $j = $null; try { $j = ConvertFrom-Json $r.out.Result } catch {}
    $script:cliOk = [bool]($j -and $j.loggedIn)
  } catch { $script:cliOk = $false }
  if ($was -ne $script:cliOk) { Write-Log $(if ($script:cliOk) { '✓ Claude Code 로그인됨' } else { '✗ Claude Code 로그인 필요' }) }
  if ($script:cliOk) { $script:installing = $false }
  elseif (-not $script:askedSetup -and -not $script:installing) {
    $script:askedSetup = $true; Update-Icon
    $r = [System.Windows.Forms.MessageBox]::Show("Claude Code 로그인이 필요해요.`n`n'예'를 누르면 브라우저에서 본인 Claude 계정으로 로그인해요. 처음 한 번만 하면 돼요.", '보드온 연결', 'YesNo')
    if ($r -eq 'Yes') { Start-Login }
  }
}

# Claude Code가 없으면 설치 → 경로 등록 → 로그인까지 이어서 한다(PowerShell 창에 진행 상황이 보임)
function Offer-Install {
  $r = [System.Windows.Forms.MessageBox]::Show("Claude Code를 설치할까요?`n`nAI 창은 이 PC의 Claude Code(터미널용 claude 명령)로 동작해요. Claude 데스크톱 앱과는 따로예요.`n`n· 예: PowerShell 창이 열려 공식 설치 명령을 실행하고, 경로 등록과 로그인(브라우저)까지 이어서 해요.`n· 아니요: 이미 설치돼 있으면 claude.exe 위치를 직접 골라요.", '보드온 연결', 'YesNoCancel')
  if ($r -eq 'Yes') { Install-Claude } elseif ($r -eq 'No') { Pick-Claude }
}
function Install-Claude {
  $script:installing = $true
  $f = Join-Path $BOARDON_HOME 'claude-install.ps1'
  $body = @'
$ErrorActionPreference = 'Stop'
Write-Host '보드온 연결 — Claude Code 설치' -ForegroundColor Cyan
Write-Host ''
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression }
catch { Write-Host ''; Write-Host ('설치하지 못했어요: ' + $_.Exception.Message) -ForegroundColor Red; Write-Host '회사 네트워크·보안 프로그램이 막았을 수 있어요. 창을 닫고 보드온 아이콘 > Claude Code 설치를 다시 눌러 보세요.'; return }
$bin = Join-Path $env:USERPROFILE '.local\bin'
$u = [Environment]::GetEnvironmentVariable('Path', 'User'); if (-not $u) { $u = '' }
$u = (($u -split ';') | Where-Object { $_ -and $_ -notmatch [char]8 }) -join ';'   # 이전 버전이 잘못 넣은 경로 정리
if (-not (($u -split ';') -contains $bin)) { [Environment]::SetEnvironmentVariable('Path', ($u.TrimEnd(';') + ';' + $bin).TrimStart(';'), 'User'); Write-Host '경로 등록 끝' }
$env:Path = $env:Path + ';' + $bin
$exe = Join-Path $bin 'claude.exe'
if (-not (Test-Path $exe)) { $c = Get-Command claude -ErrorAction SilentlyContinue; if ($c) { $exe = $c.Source } }
Write-Host ''
Write-Host '설치 끝 — 이제 로그인해요. 브라우저가 열리면 본인 Claude 계정으로 로그인하세요.' -ForegroundColor Cyan
& $exe auth login
Write-Host ''
Write-Host '끝났어요. 이 창을 닫으세요. 보드온 연결이 곧 다시 확인합니다.' -ForegroundColor Green
'@
  [IO.File]::WriteAllText($f, $body, (New-Object System.Text.UTF8Encoding $true))
  Start-Process -FilePath 'powershell.exe' -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -NoExit -File "' + $f + '"')
  Write-Log 'Claude Code 설치 시작'
  $script:lastCliCheck = (Get-Date).AddSeconds(-15)
}

function Kst-Today { [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'Korea Standard Time').ToString('yyyy-MM-dd') }
function Write-SystemPrompt {
  $s = @(
    '너는 보드온(전사 업무 관리 사이트) 안의 AI 창이다. 사용자는 이 사이트에 로그인한 본인이고, 너는 그 사람 PC의 Claude Code로 실행된다.',
    ('오늘은 ' + (Kst-Today) + '(한국 시간)이다.'),
    '- 사용자가 한 일·계획을 적고 등록을 부탁하면 정리해서 boardon MCP의 add_card로 바로 올린다. 확인을 따로 묻지 않는다. 한 일은 done, 계획은 plan.',
    '- 과제 연결이 필요하면 list_my_tasks로 과제 id를 찾는다. 맞는 과제가 없으면 과제 없이 올린다.',
    '- 보드온 카드 지우기(delete_card)는 사용자가 이번 말에서 지워 달라고 분명히 했을 때만 한다. 어떤 카드인지 헷갈리면 지우지 말고 묻는다.',
    '- 메일은 읽기만 한다. 보내지 않는다.',
    '- Jira·위키(Confluence)에 올리기(이슈·페이지 만들기, 수정, 댓글)는 사용자가 이번 말에서 분명히 부탁했을 때만 한다. 올린 뒤에는 무엇을 어디에 올렸는지와 링크를 알려 준다. 지우기·옮기기는 하지 않는다.',
    '- 올린 뒤에는 무엇을 올렸는지(구분·제목·날짜, 중복이면 기존 카드)를 짧게 알려 준다.',
    '- 한국어로, 짧고 쉽게 답한다. 답은 평문으로 쓰고 마크다운 기호(**, #, 표)는 쓰지 않는다.'
  ) -join "`n"
  [IO.File]::WriteAllText($SYS_FILE, $s, $UTF8)
}
function Write-McpConfig {
  $servers = @{ boardon = @{ type = 'http'; url = $(if (CfgStr 'mcpUrl') { CfgStr 'mcpUrl' } else { $DEF_MCP }); headers = @{ Authorization = 'Bearer ' + (CfgStr 'key') } } }
  $script:imported = @()
  if (Test-Path $DESKTOP_CONFIG) {
    try {
      $d = [IO.File]::ReadAllText($DESKTOP_CONFIG, $UTF8) | ConvertFrom-Json
      foreach ($n in (Get-Import)) { $v = $d.mcpServers.$n; if ($v) { $servers[$n] = $v; $script:imported += $n } }
    } catch { Write-Log ('✗ 데스크톱 앱 MCP 설정을 읽지 못했어요: ' + $_.Exception.Message) }
  }
  if (-not (Test-Path $BOARDON_HOME)) { New-Item -ItemType Directory -Path $BOARDON_HOME -Force | Out-Null }
  [IO.File]::WriteAllText($MCP_FILE, (ConvertTo-Json -InputObject @{ mcpServers = $servers } -Depth 20), $UTF8)
}

# ───── AI 창 대화 ─────
function Prompt-For([string]$conv, [string]$text) {
  $s = $script:convs[$conv]
  if (-not $s -or $s.turns.Count -eq 0) { return $text }
  $hist = ($s.turns | ForEach-Object { '사용자: ' + $_.u + "`nAI: " + $_.a }) -join "`n`n"
  return "[지금까지 이 창의 대화]`n" + $hist + "`n`n[이번 말]`n" + $text
}
function Remember([string]$conv, [string]$u, [string]$a) {
  $s = $script:convs[$conv]
  if (-not $s) { $s = @{ turns = New-Object System.Collections.ArrayList; at = Get-Date }; $script:convs[$conv] = $s }
  [void]$s.turns.Add(@{ u = $u; a = $a }); while ($s.turns.Count -gt (CfgNum 'keepTurns' 10)) { $s.turns.RemoveAt(0) }
  $s.at = Get-Date
  foreach ($k in @($script:convs.Keys)) { if (((Get-Date) - $script:convs[$k].at).TotalMinutes -gt 30) { $script:convs.Remove($k) } }
}
function Start-Chat($m) {
  Write-Log ('← 받은 말 (' + $m.text.Length + '자)')
  try { Invoke-Rpc 'pc_reply' @{ p_conv = $m.conv; p_kind = 'working'; p_text = '내 PC의 Claude Code가 처리하고 있어요…' } | Out-Null } catch {}
  if (-not $script:claudeExe) { $script:claudeExe = Find-Claude }
  if (-not $script:claudeExe) { Send-Reply $m.conv 'error' '이 PC에서 Claude Code를 찾지 못했어요. Claude Code를 설치한 뒤 다시 보내 주세요.'; return }
  Write-SystemPrompt
  $argv = @('-p', '--output-format', 'json', '--no-session-persistence', '--tools', '', '--permission-mode', 'dontAsk',
    '--allowedTools', ((Get-Tools) -join ','), '--mcp-config', $MCP_FILE, '--strict-mcp-config',
    '--append-system-prompt-file', $SYS_FILE, '--setting-sources', 'project,local')
  if (CfgStr 'model') { $argv += @('--model', (CfgStr 'model')) }
  $script:job = @{ kind = 'chat'; conv = $m.conv; text = $m.text; run = (Start-Claude $argv (Prompt-For $m.conv $m.text)) }
}
# 과제 AI 추천 — 사이트(DB)가 만든 요청 글을 도구·MCP 없이 돌려 결과 글을 그대로 돌려준다
function Start-Suggest($m) {
  Write-Log '← 과제 추천 요청'
  try { Invoke-Rpc 'pc_reply' @{ p_conv = $m.conv; p_kind = 'working'; p_text = '내 PC의 Claude Code가 과제를 찾고 있어요…' } | Out-Null } catch {}
  if (-not $script:claudeExe) { $script:claudeExe = Find-Claude }
  if (-not $script:claudeExe) { Send-Reply $m.conv 'error' '이 PC에서 Claude Code를 찾지 못했어요.'; return }
  $argv = @('-p', '--output-format', 'json', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--setting-sources', 'project,local')
  if (CfgStr 'model') { $argv += @('--model', (CfgStr 'model')) }
  $script:job = @{ kind = 'suggest'; conv = $m.conv; run = (Start-Claude $argv ([string]$m.text)) }
}
function Finish-Suggest($j, [string]$out, [string]$err) {
  $res = $null; try { $res = ConvertFrom-Json $out } catch {}
  if ($res -and ($res.result -is [string]) -and -not $res.is_error) { Send-Reply $j.conv 'suggest' $res.result; return }
  $why = if ($res -and $res.result) { [string]$res.result } else { (($err -split "`n") | Where-Object { $_.Trim() } | Select-Object -Last 3) -join ' ' }
  if (-not $why) { $why = $(if ($j.run.killed) { '시간 초과' } else { '응답 없음' }) }
  if ($why -match '(?i)log ?in|login|auth') { $script:cliOk = $false; Send-Reply $j.conv 'error' '이 PC의 Claude Code가 로그인돼 있지 않아요. 로그인한 뒤 다시 눌러 주세요.'; return }
  if ($why -match '(?i)limit|usage') { Send-Reply $j.conv 'error' 'Claude 사용 한도에 닿았어요. 잠시 뒤 다시 눌러 주세요.'; return }
  Send-Reply $j.conv 'error' ('과제를 찾지 못했어요: ' + $why.Substring(0, [Math]::Min(200, $why.Length)))
}
function Send-Reply([string]$conv, [string]$kind, [string]$text) {
  try { Invoke-Rpc 'pc_reply' @{ p_conv = $conv; p_kind = $kind; p_text = $text } | Out-Null } catch { Write-Log ('✗ 답 보내기 실패: ' + $_.Exception.Message) }
  Write-Log ('→ 답 보냄 (' + $kind + ')')
}
function Finish-Chat($j, [string]$out, [string]$err) {
  $res = $null; try { $res = ConvertFrom-Json $out } catch {}
  if ($res -and ($res.result -is [string]) -and -not $res.is_error) { Remember $j.conv $j.text $res.result; Send-Reply $j.conv 'text' $res.result; return }
  $why = if ($res -and $res.result) { [string]$res.result } else { (($err -split "`n") | Where-Object { $_.Trim() } | Select-Object -Last 3) -join ' ' }
  if (-not $why) { $why = $(if ($j.run.killed) { '시간 초과' } else { '응답 없음' }) }
  if ($why -match '(?i)log ?in|login|auth') { $script:cliOk = $false; Send-Reply $j.conv 'error' "이 PC의 Claude Code가 로그인돼 있지 않아요. 작업 표시줄의 보드온 아이콘 > 'Claude Code 로그인'으로 로그인한 뒤 다시 보내 주세요."; return }
  if ($why -match '(?i)limit|usage') { Send-Reply $j.conv 'error' ('Claude 사용 한도에 닿았어요. 잠시 뒤 다시 보내 주세요. (' + $why.Substring(0, [Math]::Min(120, $why.Length)) + ')'); return }
  Send-Reply $j.conv 'error' ('답을 만들지 못했어요: ' + $why.Substring(0, [Math]::Min(300, $why.Length)))
}

# ───── 위클리 AI 요약(시연 PC 한 대 — summaryToken이 있을 때만) ─────
$SUM_SHAPE = @{
  team = '[{"task_id": "<items의 team_task_id 값, 과제가 없으면 null>", "text": "그 과제의 이번 주 요약 1~3문장"}]'
  division = '[{"task_id": "<items의 division_task_id 값, 과제가 없으면 null>", "text": "그 과제의 이번 주 요약 1~3문장"}]'
  company = '{"divisions": [{"division_id": "<divisions의 division_id>", "text": "그 본부의 이번 주 요약 2~4문장"}], "issues": [{"text": "전사가 알아야 할 이슈 한 줄", "note": "어느 본부·과제인지"}]}'
}
function Start-Summary($jb) {
  $scope = [string]$jb.scope
  Write-Log ('← 요약 요청 (' + $scope + ', ' + $jb.week_start + ')')
  if (-not $SUM_SHAPE.ContainsKey($scope) -or -not $script:claudeExe) { Finish-SummaryWith $jb $null 'summary_failed: 처리할 수 없는 요청'; return }
  $name = @{ team = '팀'; division = '본부'; company = '전사' }[$scope]
  $rule = if ($scope -eq 'company') { '- 확정된 본부(confirmed_at이 있는 divisions)만 본부별로 요약하고, 전사가 알아야 할 이슈를 고른다.' }
          else { '- items를 ' + $scope + '_task_id별로 묶어, 과제마다 한 줄 요약을 만든다. excluded가 true인 항목은 뺀다. 과제가 없는 항목은 task_id null(기타·일상 업무)로 묶는다.' }
  $prompt = @(('아래 JSON은 보드온 ' + $name + ' 위클리(' + $jb.week_start + ' 주)의 기록이다.'), $rule,
    '- 기록에 없는 내용은 지어내지 않는다. 진척률(%) 표현은 쓰지 않는다. 한국어, 짧고 쉬운 문장.',
    ('- 답은 다른 말 없이 JSON 하나만: ' + $SUM_SHAPE[$scope]), '', (ConvertTo-Json -InputObject $jb.input -Depth 40 -Compress)) -join "`n"
  $argv = @('-p', '--output-format', 'json', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--setting-sources', 'project,local')
  if (CfgStr 'model') { $argv += @('--model', (CfgStr 'model')) }
  $script:job = @{ kind = 'summary'; jb = $jb; run = (Start-Claude $argv $prompt) }
}
function Finish-SummaryWith($jb, $output, $failMsg) {
  try { Invoke-Rpc 'connector_finish_job' @{ p_job = $jb.id; p_output = $output; p_error = $failMsg } -Connector | Out-Null } catch { Write-Log ('✗ 요약 돌려주기 실패: ' + $_.Exception.Message) }
  Write-Log $(if ($failMsg) { '→ 요약 실패 (' + $failMsg + ')' } else { '→ 요약 보냄' })
}
function Finish-Summary($j, [string]$out, [string]$err) {
  $scope = [string]$j.jb.scope
  try {
    $res = ConvertFrom-Json $out
    if ($res.is_error) { throw [string]$res.result }
    $t = ([string]$res.result) -replace '```json', '' -replace '```', ''
    $a = $t.IndexOfAny([char[]]'[{'); $b = [Math]::Max($t.LastIndexOf(']'), $t.LastIndexOf('}'))
    if ($a -lt 0 -or $b -lt $a) { throw 'JSON이 없음' }
    $v = ConvertFrom-Json $t.Substring($a, $b - $a + 1)
    if ($scope -eq 'company') {
      if (-not ($v.divisions -is [array])) { throw '형식이 다름' }
      $output = @{ divisions = @($v.divisions); issues = @($v.issues | Where-Object { $_ }) }
    } else {
      $list = @($v)
      if (@($list | Where-Object { -not ($_.text -is [string]) }).Count) { throw '형식이 다름' }
      $output = @($list | ForEach-Object { @{ task_id = $(if ($_.task_id) { [string]$_.task_id } else { $null }); text = $_.text } })
    }
    Finish-SummaryWith $j.jb $output $null
  } catch { Finish-SummaryWith $j.jb $null ('summary_failed: ' + $_.Exception.Message) }
}

# ───── 돌기 ─────
$script:cfg = Load-Config
$script:online = $false; $script:lastErr = $null; $script:cliOk = $null; $script:claudeExe = $null
$script:queue = New-Object System.Collections.ArrayList
$script:job = $null; $script:activeUntil = [datetime]::MinValue; $script:lastSum = [datetime]::MinValue; $script:convs = @{}; $script:imported = @(); $script:sumErr = $null
$script:lastCliCheck = [DateTime]::MinValue; $script:ticking = $false; $script:running = $false
$script:askedSetup = $false; $script:installing = $false

function Start-Connector {
  $script:cfg = Load-Config; $script:online = $false; $script:lastErr = $null; $script:sumErr = $null
  $p = Get-Problem $script:cfg
  if ($p) { Write-Log ('설정 필요: ' + $p); $script:running = $false; Update-Icon; return }
  Write-McpConfig
  Write-Log ('PC: ' + (Get-PcName) + ', 불러온 MCP: ' + $(if ($script:imported.Count) { $script:imported -join ', ' } else { '없음' }) + $(if (CfgStr 'summaryToken') { ', 위클리 요약 처리: 켬' } else { '' }))
  $script:lastCliCheck = [DateTime]::MinValue; $script:running = $true
  Update-Icon
}
function Set-Fail([string]$msg) { if ($msg -ne $script:lastErr) { Write-Log ('✗ ' + $msg) }; $script:online = $false; $script:lastErr = $msg; Update-Icon }

function Check-Job {
  $j = $script:job; if (-not $j) { return }
  $p = $j.run.proc
  if (-not $p.HasExited) {
    if (-not $j.run.killed -and ((Get-Date) - $j.run.started).TotalSeconds -gt (CfgNum 'timeoutSec' 180)) { try { $p.Kill() } catch {}; $j.run.killed = $true }
    return
  }
  if (-not ($j.run.out.IsCompleted -and $j.run.err.IsCompleted)) { return }
  $script:job = $null
  if ($j.kind -eq 'chat') { Finish-Chat $j $j.run.out.Result $j.run.err.Result }
  elseif ($j.kind -eq 'suggest') { Finish-Suggest $j $j.run.out.Result $j.run.err.Result }
  else { Finish-Summary $j $j.run.out.Result $j.run.err.Result }
  Update-Icon
}

# ───── 새 버전 확인(사이트 downloads/version.json, 30분마다) — 기획자 결정 12/11: 최신이 아니면 무조건 업데이트 ─────
$script:latest = $null; $script:minVer = $null; $script:toldVer = $null; $script:lastVerCheck = [datetime]::MinValue
function Compare-Ver([string]$a, [string]$b) { try { return ([version]$a).CompareTo([version]$b) } catch { return 0 } }
function Test-Outdated { return [bool]($script:latest -and (Compare-Ver $VERSION $script:latest) -lt 0) }
function Test-MustUpdate { return [bool]($script:minVer -and (Compare-Ver $VERSION $script:minVer) -lt 0) }
function Check-Version {
  $script:lastVerCheck = Get-Date
  try {
    $r = Invoke-WebRequest -Uri ($SITE_URL + '/downloads/version.json') -UseBasicParsing -TimeoutSec 10 -Headers @{ 'Cache-Control' = 'no-cache' }
    $o = $r.Content | ConvertFrom-Json
    if ($o.latest) { $script:latest = [string]$o.latest; $script:minVer = [string]$o.min }
    if ((Test-Outdated) -and $script:toldVer -ne $script:latest) {
      $script:toldVer = $script:latest
      Write-Log ('새 버전 ' + $script:latest + '이 있어요 — 메뉴의 ''새 버전 받기''로 업데이트하세요' + $(if (Test-MustUpdate) { ' (업데이트해야 AI 창을 쓸 수 있어요)' } else { '' }))
    }
    Update-Icon
  } catch {}
}
function Get-Update {
  Start-Process ($SITE_URL + '/downloads/boardon-connector-windows.zip')
  $t = "1. 이 프로그램을 끝내요('예')`n2. 받은 파일을 오른쪽 클릭 › 속성 › '차단 해제' 체크 뒤 풀어요`n3. 풀린 폴더의 'BoardOn Connector.vbs'를 두 번 눌러요`n4. '설치할까요?'에 '예' — 새 버전으로 바뀌고 다시 켜져요`n`n받은 파일은 지워도 돼요. 연결 키와 설정은 그대로 남아요.`n`n지금 끝낼까요?"
  if ([System.Windows.Forms.MessageBox]::Show($t, ('새 버전 ' + $script:latest + '을 받고 있어요'), 'YesNo', 'Information') -eq 'Yes') { Stop-App }
}

function Tick {
  if ($script:ticking -or -not $script:running) { return }
  $script:ticking = $true
  try {
    Check-Job
    if (((Get-Date) - $script:lastVerCheck).TotalMinutes -gt 30) { Check-Version }
    $gap = if ($script:cliOk) { 300 } else { 30 }
    if (-not $script:job -and ((Get-Date) - $script:lastCliCheck).TotalSeconds -gt $gap) { Check-Cli; Update-Icon }
    try {
      $got = Invoke-Rpc 'pc_pull' @{ p_pc_name = (Get-PcName); p_cli = 'claude'; p_cli_ok = $script:cliOk; p_caps = ('suggest ver=' + $VERSION + ' os=win') }
      if ($script:lastErr) { Write-Log '✓ 사이트에 다시 연결됐어요' } elseif (-not $script:online) { Write-Log '✓ 사이트에 연결됨' }
      if (-not $script:online -or $script:lastErr) { $script:online = $true; $script:lastErr = $null; Update-Icon }
      foreach ($m in @($got)) { if ($m -and $m.conv) { [void]$script:queue.Add($m); $script:activeUntil = (Get-Date).AddSeconds(60) } }
    } catch {
      $e = $_.Exception.Message
      Set-Fail $(if ($e -eq 'AUTH_REQUIRED') { '연결 키가 맞지 않거나 폐기됐어요' } elseif ($e -eq 'NETWORK') { '사이트에 연결하지 못했어요 — 인터넷 연결을 확인하세요' } else { $e })
    }
    if (-not $script:job -and $script:queue.Count) { $m = $script:queue[0]; $script:queue.RemoveAt(0); if ($m.kind -eq 'suggest') { Start-Suggest $m } else { Start-Chat $m }; Update-Icon }
    elseif (-not $script:job -and $script:online -and (CfgStr 'summaryToken') -and ((Get-Date) - $script:lastSum).TotalMilliseconds -ge ($script:idleMs - 500)) {
      $script:lastSum = Get-Date
      try { $jb = Invoke-Rpc 'connector_claim_job' @{} -Connector; $script:sumErr = $null; if ($jb -and $jb.id) { Start-Summary $jb; Update-Icon } }
      catch { $e = $_.Exception.Message; if ($e -ne $script:sumErr) { Write-Log $(if ($e -eq 'CONNECTOR_AUTH') { '✗ 위클리 요약 토큰이 맞지 않아요 — 요약은 건너뛰어요' } else { '✗ 요약 요청 확인 실패: ' + $e }) }; $script:sumErr = $e }
    }
  } catch { Write-Log ('✗ ' + $_.Exception.Message) }
  finally {
    # 0.2.3: 대화·추천·요약이 오가는 동안(최근 1분)은 빠르게, 평소엔 천천히 묻는다
    if ($script:job) { $script:activeUntil = (Get-Date).AddSeconds(60) }
    $want = if ($script:job -or $script:queue.Count -or (Get-Date) -lt $script:activeUntil) { $script:fastMs } else { $script:idleMs }
    if ($script:timer -and $script:timer.Interval -ne $want) { $script:timer.Interval = $want }
    $script:ticking = $false
  }
}

# ───── 트레이 아이콘·메뉴 ─────
function New-DotIcon([string]$hex) {
  $bmp = New-Object System.Drawing.Bitmap 16, 16
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'; $g.Clear([System.Drawing.Color]::Transparent)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($hex))), 1, 1, 14, 14)
  $g.DrawString('B', (New-Object System.Drawing.Font('Segoe UI', 7, [System.Drawing.FontStyle]::Bold)), [System.Drawing.Brushes]::White, 3.5, 1.5)
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$ICON = @{ ok = (New-DotIcon '#5B3FD9'); work = (New-DotIcon '#2F80ED'); wait = (New-DotIcon '#9AA0A6'); warn = (New-DotIcon '#E8710A') }

function Get-StatusLine {
  $p = Get-Problem $script:cfg
  if ($p) { return '설정 필요 — ' + $p }
  if ($script:lastErr) { return '연결 안 됨 — ' + $script:lastErr }
  if (-not $script:online) { return '연결하는 중…' }
  if ($script:job) { return 'AI 요청 처리 중…' }
  if (Test-MustUpdate) { return '업데이트 필요 — 새 버전 ' + $script:latest + '을 받아 설치하세요' }
  if ($script:cliOk -eq $false) { if ($script:claudeExe) { return '연결됨 — Claude Code 로그인 필요' } else { return '연결됨 — Claude Code가 없어요' } }
  return '연결됨 — 사이트에서 AI 창을 쓸 수 있어요'
}
function Update-Icon {
  $k = if ((Get-Problem $script:cfg) -or $script:lastErr -or $script:cliOk -eq $false -or ($script:online -and (Test-MustUpdate))) { 'warn' } elseif (-not $script:online) { 'wait' } elseif ($script:job) { 'work' } else { 'ok' }
  $script:tray.Icon = $ICON[$k]
  $t = '보드온 연결 — ' + (Get-StatusLine); if ($t.Length -gt 63) { $t = $t.Substring(0, 62) + '…' }
  $script:tray.Text = $t
}

$RUN_KEY = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Test-AutoStart { try { return [bool](Get-ItemProperty -Path $RUN_KEY -Name 'BoardOnConnector' -ErrorAction Stop) } catch { return $false } }
function Set-AutoStart([bool]$on) {
  if ($on) { Set-ItemProperty -Path $RUN_KEY -Name 'BoardOnConnector' -Value ('wscript.exe "' + $LAUNCHER + '"') }
  else { Remove-ItemProperty -Path $RUN_KEY -Name 'BoardOnConnector' -ErrorAction SilentlyContinue }
  Write-Log ('로그인 시 자동 실행: ' + $(if ($on) { '켬' } else { '끔' }))
}
# 사이트의 '연결 프로그램 켜기'(boardon://open)로 이 앱을 켤 수 있게 내 계정에만 등록(관리자 권한 필요 없음)
function Register-UrlScheme {
  try {
    $k = 'HKCU:\Software\Classes\boardon'
    New-Item -Path "$k\shell\open\command" -Force | Out-Null
    Set-Item -Path $k -Value 'URL:BoardOn Connector'
    New-ItemProperty -Path $k -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
    Set-Item -Path "$k\shell\open\command" -Value ('wscript.exe "' + $LAUNCHER + '" "%1"')
  } catch { Write-Log ('✗ 사이트 켜기 주소 등록 실패: ' + $_.Exception.Message) }
}

function Show-Form([string]$title, [string]$desc, $fields, [string]$check, [bool]$checked) {
  $f = New-Object System.Windows.Forms.Form
  $f.Text = $title; $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false
  $f.StartPosition = 'CenterScreen'; $f.TopMost = $true; $f.Font = New-Object System.Drawing.Font('Malgun Gothic', 9)
  $y = 14
  $l = New-Object System.Windows.Forms.Label; $l.Text = $desc; $l.SetBounds(16, $y, 400, 36); $f.Controls.Add($l); $y += 42
  $boxes = @()
  foreach ($fd in $fields) {
    $lb = New-Object System.Windows.Forms.Label; $lb.Text = $fd[0]; $lb.SetBounds(16, $y, 400, 18); $f.Controls.Add($lb); $y += 20
    $tb = New-Object System.Windows.Forms.TextBox; $tb.Text = [string]$fd[1]; $tb.SetBounds(16, $y, 400, 24); $f.Controls.Add($tb); $y += 34
    $boxes += $tb
  }
  $cb = $null
  if ($check) { $cb = New-Object System.Windows.Forms.CheckBox; $cb.Text = $check; $cb.Checked = $checked; $cb.SetBounds(16, $y, 400, 22); $f.Controls.Add($cb); $y += 30 }
  $ok = New-Object System.Windows.Forms.Button; $ok.Text = '저장'; $ok.DialogResult = 'OK'; $ok.SetBounds(246, $y, 82, 28); $f.Controls.Add($ok)
  $no = New-Object System.Windows.Forms.Button; $no.Text = '취소'; $no.DialogResult = 'Cancel'; $no.SetBounds(334, $y, 82, 28); $f.Controls.Add($no)
  $f.AcceptButton = $ok; $f.CancelButton = $no; $f.ClientSize = New-Object System.Drawing.Size(432, ($y + 42))
  $r = $f.ShowDialog()
  return @{ ok = ($r -eq 'OK'); values = @($boxes | ForEach-Object { $_.Text.Trim() }); checked = $(if ($cb) { $cb.Checked } else { $false }) }
}
function Show-Msg([string]$title, [string]$text) { [void][System.Windows.Forms.MessageBox]::Show($text, $title) }

function Show-Setup {
  $first = -not (CfgStr 'key')
  $fields = @(@('연결 키', (CfgStr 'key')), @('PC 이름 (사이트 AI 창에 보여요)', (Get-PcName)))
  $title = if ($first) { '보드온 연결 시작하기' } else { '보드온 연결 설정' }
  $r = Show-Form $title "보드온 사이트 > 관리 > AI 연동에서 발급한 '내 연결 키'를 붙여 넣으세요." $fields 'Windows에 로그인하면 자동으로 켜기' ($first -or (Test-AutoStart))
  if (-not $r.ok) { return }
  $c = Load-Config; $c['key'] = $r.values[0]; $c['pcName'] = $r.values[1]
  $p = Get-Problem $c; if ($p) { Show-Msg '저장하지 않았어요' $p; return }
  try { Save-Config $c } catch { Show-Msg '설정을 저장하지 못했어요' $_.Exception.Message; return }
  if ($r.checked -ne (Test-AutoStart)) { Set-AutoStart $r.checked }
  Write-Log '설정 저장'; Start-Connector
}
function Show-Token {
  $r = Show-Form '위클리 AI 요약 토큰' '팀·본부·전사 위클리의 AI 요약을 이 PC가 맡을 때만 넣어요(시연 PC 한 대). 비우면 요약을 맡지 않아요.' @(, @('토큰 (bc_로 시작)', (CfgStr 'summaryToken'))) $null $false
  if (-not $r.ok) { return }
  $c = Load-Config
  if ($r.values[0]) { $c['summaryToken'] = $r.values[0] } else { $c.Remove('summaryToken') }
  $p = Get-Problem $c; if ($p) { Show-Msg '저장하지 않았어요' $p; return }
  try { Save-Config $c } catch { Show-Msg '설정을 저장하지 못했어요' $_.Exception.Message; return }
  Write-Log '위클리 요약 토큰 저장'; Start-Connector
}
function Start-Login {
  if (-not $script:claudeExe) { $script:claudeExe = Find-Claude }
  if (-not $script:claudeExe) { Offer-Install; return }
  Start-Process -FilePath $env:ComSpec -ArgumentList ('/k ' + (Quote-Arg $script:claudeExe) + ' auth login')
  $script:lastCliCheck = (Get-Date).AddSeconds(-25)
}
function Stop-App {
  $script:timer.Stop()
  if (-not (Get-Problem $script:cfg)) { try { Invoke-Rpc 'pc_bye' @{} | Out-Null } catch {} }
  Write-Log '끝냄'
  $script:tray.Visible = $false; $script:tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
}

function Add-Item($menu, [string]$text, [scriptblock]$onClick, $enabled = $true) {
  $i = New-Object System.Windows.Forms.ToolStripMenuItem $text
  $i.Enabled = $enabled; if ($onClick) { $i.Add_Click($onClick) }
  [void]$menu.Items.Add($i); return $i
}
function Build-Menu($menu) {
  $menu.Items.Clear()
  $h = Add-Item $menu '보드온 연결' $null $false; $h.Font = New-Object System.Drawing.Font('Malgun Gothic', 9, [System.Drawing.FontStyle]::Bold)
  [void](Add-Item $menu (Get-StatusLine) $null $false)
  [void](Add-Item $menu ('버전 ' + $VERSION + $(if (Test-Outdated) { ' · 새 버전 ' + $script:latest + ' 있어요' } elseif ($script:latest) { ' (최신)' } else { '' })) $null $false)
  if (Test-Outdated) { [void](Add-Item $menu '새 버전 받기…' { Get-Update }) }
  if (-not (Get-Problem $script:cfg)) {
    [void](Add-Item $menu ('PC 이름: ' + (Get-PcName)) $null $false)
    $w = '쓸 수 있는 곳: 보드온'
    if ($script:imported -contains 'naverworks-mail') { $w += ' · 메일(조회)' }
    if ($script:imported -contains 'mcp-atlassian-jira') { $w += ' · Jira' }
    if ($script:imported -contains 'mcp-atlassian-skmns') { $w += ' · 위키' }
    [void](Add-Item $menu $w $null $false)
    if ($script:cliOk -eq $false) { [void](Add-Item $menu $(if ($script:claudeExe) { 'Claude Code 로그인…' } else { 'Claude Code 설치…' }) { Start-Login }) }
  }
  if (CfgStr 'summaryToken') { [void](Add-Item $menu '위클리 AI 요약 처리: 켬' $null $false) }
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  [void](Add-Item $menu '보드온 사이트 열기' { Start-Process $SITE_URL })
  [void](Add-Item $menu $(if (CfgStr 'key') { '연결 키·PC 이름 바꾸기…' } else { '연결 설정…' }) { Show-Setup })
  $a = Add-Item $menu 'Windows에 로그인하면 자동으로 켜기' { Set-AutoStart (-not (Test-AutoStart)) }; $a.Checked = (Test-AutoStart)
  $more = New-Object System.Windows.Forms.ToolStripMenuItem '더 보기'
  [void]$more.DropDownItems.Add('위클리 요약 토큰…', $null, { Show-Token })
  [void]$more.DropDownItems.Add('기록 보기', $null, { if (-not (Test-Path $LOG_FILE)) { [IO.File]::WriteAllText($LOG_FILE, '', $UTF8) }; Start-Process notepad.exe -ArgumentList ('"' + $LOG_FILE + '"') })
  [void]$more.DropDownItems.Add('다시 연결', $null, { Write-Log '다시 연결'; Start-Connector })
  [void]$more.DropDownItems.Add('Claude Code 위치 지정…', $null, { Pick-Claude })
  $v = $more.DropDownItems.Add('버전 ' + $VERSION); $v.Enabled = $false
  [void]$menu.Items.Add($more)
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  [void](Add-Item $menu '보드온 연결 끝내기' { Stop-App })
}

# ───── 설치 — 설치 위치가 아닌 곳(받은 폴더)에서 켜면 묻고 스스로 설치한 뒤 거기서 다시 켠다 ─────
function Install-Self {
  New-Item -ItemType Directory -Path $INSTALL_DIR -Force | Out-Null
  foreach ($f in @('BoardOnConnector.ps1', 'BoardOn Connector.vbs')) { Copy-Item -LiteralPath (Join-Path $SCRIPT_DIR $f) -Destination (Join-Path $INSTALL_DIR $f) -Force }
  try { Get-ChildItem -Path $INSTALL_DIR -File | Unblock-File } catch {}
  $vbs = Join-Path $INSTALL_DIR 'BoardOn Connector.vbs'
  $wsh = New-Object -ComObject WScript.Shell
  $l = $wsh.CreateShortcut($START_LNK); $l.TargetPath = (Join-Path $env:WINDIR 'System32\wscript.exe'); $l.Arguments = '"' + $vbs + '"'
  $l.WorkingDirectory = $INSTALL_DIR; $l.Description = '보드온 연결 — 사이트 AI 창을 내 PC의 Claude Code로'; $l.IconLocation = (Join-Path $env:WINDIR 'System32\shell32.dll') + ',13'; $l.Save()
  New-Item -Path $UNINSTALL_KEY -Force | Out-Null
  $ps = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
  @{ DisplayName = '보드온 연결'; DisplayVersion = $VERSION; Publisher = '보드온'; InstallLocation = $INSTALL_DIR
     UninstallString = ('"' + $ps + '" -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $INSTALL_DIR 'BoardOnConnector.ps1') + '" -Uninstall')
     DisplayIcon = (Join-Path $env:WINDIR 'System32\shell32.dll') + ',13' }.GetEnumerator() | ForEach-Object { New-ItemProperty -Path $UNINSTALL_KEY -Name $_.Key -Value $_.Value -PropertyType String -Force | Out-Null }
  foreach ($n in @('NoModify', 'NoRepair')) { New-ItemProperty -Path $UNINSTALL_KEY -Name $n -Value 1 -PropertyType DWord -Force | Out-Null }
  if (Test-AutoStart) { Set-ItemProperty -Path $RUN_KEY -Name 'BoardOnConnector' -Value ('wscript.exe "' + $vbs + '"') }   # 자동으로 켜기도 설치 위치로
  Write-Log ('설치함: ' + $INSTALL_DIR)
  return $vbs
}

# ───── 시작 ─────
[System.Windows.Forms.Application]::EnableVisualStyles()
try { Get-ChildItem -Path $SCRIPT_DIR -File | Unblock-File } catch {}   # 내려받은 파일 표시 해제(다음 실행부터 경고 없음)
if (-not $IS_INSTALLED -and -not $IS_DEV) {
  $q = "보드온 연결을 이 PC에 설치할까요?`n`n설치하면 시작 메뉴와 설정 › 앱 목록에 '보드온 연결'이 생겨요. 설치한 뒤에는 받은 파일과 이 폴더를 지워도 돼요. 연결 키와 설정은 그대로 남아요.`n`n'아니요'를 누르면 설치하지 않고 이 자리에서 켜요."
  if ([System.Windows.Forms.MessageBox]::Show($q, '보드온 연결 설치', 'YesNo', 'Question') -eq 'Yes') {
    try {
      $vbs = Install-Self
      $script:mutex.ReleaseMutex(); $script:mutex.Dispose()   # 설치된 쪽이 바로 켜지게
      Start-Process (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + $vbs + '"')
      [void][System.Windows.Forms.MessageBox]::Show("설치했어요. 작업 표시줄 오른쪽 아래에 보드온 아이콘이 보여요.`n`n받은 파일과 이 폴더는 지워도 돼요.", '보드온 연결 설치', 'OK', 'Information')
      exit
    } catch {
      Write-Log ('✗ 설치 실패: ' + $_.Exception.Message)
      [void][System.Windows.Forms.MessageBox]::Show('설치하지 못했어요 — 이 자리에서 켜요. ' + $_.Exception.Message, '보드온 연결 설치', 'OK', 'Warning')
    }
  }
}
if ($IS_INSTALLED) { try { Set-ItemProperty -Path $UNINSTALL_KEY -Name 'DisplayVersion' -Value $VERSION -ErrorAction Stop } catch {} }   # 덮어쓴 새 버전을 앱 목록에 반영
Register-UrlScheme
Write-Log ('보드온 연결 ' + $VERSION + ' 시작 (Windows)')

$script:tray = New-Object System.Windows.Forms.NotifyIcon
$script:tray.Icon = $ICON.wait; $script:tray.Text = '보드온 연결'; $script:tray.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.Add_Opening({ Build-Menu $menu })
$script:tray.ContextMenuStrip = $menu
$script:tray.Add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { $m = [System.Windows.Forms.NotifyIcon].GetMethod('ShowContextMenu', [Reflection.BindingFlags]'Instance,NonPublic'); $m.Invoke($script:tray, $null) } })

$script:timer = New-Object System.Windows.Forms.Timer
$script:fastMs = [Math]::Max(1000, (CfgNum 'pollMs' 2000))
$script:idleMs = [Math]::Max($script:fastMs, (CfgNum 'idlePollMs' 10000))
$script:timer.Interval = $script:idleMs
$script:timer.Add_Tick({ Tick })

$boot = New-Object System.Windows.Forms.Timer; $boot.Interval = 300
$boot.Add_Tick({
  $boot.Stop()
  if (-not (CfgStr 'key')) { Show-Setup }
  if (-not $script:running) { Start-Connector }
  $script:timer.Start()
  Tick   # 0.2.3: 평소 간격이 10초라 첫 확인은 바로 한다
})
$boot.Start()
Update-Icon
[System.Windows.Forms.Application]::Run()
