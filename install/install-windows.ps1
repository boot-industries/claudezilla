# Claudezilla Native Messaging Host Installer for Windows
# Requires: Node.js 18+, Firefox
#
# Run from PowerShell:
#   .\install\install-windows.ps1

$ErrorActionPreference = "Stop"

# SECURITY: Path validation function
function Test-SafePath {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [Parameter(Mandatory=$true)][string]$Context
    )
    if ([string]::IsNullOrWhiteSpace($Path)) {
        throw "$Context is empty"
    }
    if ($Path -match '\.\.') {
        throw "$Context contains path traversal"
    }
    if ($Path -match '^\\\\' -and $Path -notmatch '^\\\\\.\\pipe\\') {
        throw "$Context is UNC network path"
    }
    if ($Path -match '[<>"|?*]') {
        throw "$Context contains invalid characters"
    }
    return $true
}

# Write UTF-8 without BOM. Windows PowerShell 5.1's "Set-Content -Encoding UTF8"
# prepends a BOM, which breaks JSON.parse on the written file (see issue #24).
function Write-Utf8NoBom {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [Parameter(Mandatory=$true)][string]$Content
    )
    [IO.File]::WriteAllText($Path, $Content, (New-Object Text.UTF8Encoding $false))
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectDir = Split-Path -Parent $ScriptDir
$HostPath = Join-Path $ProjectDir "host\index.js"

# Firefox native messaging registry path
$RegistryPath = "HKCU:\Software\Mozilla\NativeMessagingHosts\claudezilla"

# Native manifest location (user's AppData)
$ManifestDir = "$env:APPDATA\claudezilla"
$ManifestPath = Join-Path $ManifestDir "claudezilla.json"

Write-Host ""
Write-Host "Claudezilla Native Host Installer for Windows"
Write-Host "============================================="
Write-Host ""

# Check Node.js
try {
    $NodeVersion = & node --version 2>$null
    if (-not $NodeVersion) {
        throw "Node.js not found"
    }
    Write-Host "[OK] Found Node.js: $NodeVersion"
} catch {
    Write-Host ""
    Write-Host "[ERROR] Node.js not found." -ForegroundColor Red
    Write-Host "Please install Node.js 18+ from https://nodejs.org"
    Write-Host ""
    exit 1
}

# Check host script exists
if (-not (Test-Path $HostPath)) {
    Write-Host ""
    Write-Host "[ERROR] Host script not found at $HostPath" -ForegroundColor Red
    Write-Host ""
    exit 1
}
Write-Host "[OK] Found host script: $HostPath"

# Get node.exe path (full path required for native messaging manifest)
$NodeExe = (Get-Command node).Source
Write-Host "[OK] Node executable: $NodeExe"

# SECURITY: Validate paths before using them
Test-SafePath -Path $NodeExe -Context "Node.js executable"
Test-SafePath -Path $HostPath -Context "Host script path"

# Create manifest directory
if (-not (Test-Path $ManifestDir)) {
    New-Item -ItemType Directory -Force -Path $ManifestDir | Out-Null
}
Write-Host "[OK] Manifest directory: $ManifestDir"

# Create bat wrapper for native messaging (MDN-recommended for script-based hosts)
# Firefox native messaging spec does not support the args field in manifest JSON
$BatPath = Join-Path $ProjectDir "host\host.bat"
$BatContent = "@echo off`r`n`"$NodeExe`" `"$HostPath`" %*"
Set-Content -Path $BatPath -Value $BatContent -Encoding ASCII
Write-Host "[OK] Created wrapper batch file: $BatPath"

# Create native messaging manifest using ConvertTo-Json (safe serialization)
# Note: path points to bat wrapper, no args field (not part of Firefox spec)
$ManifestObject = @{
    name = "claudezilla"
    description = "Claudezilla native messaging host for Firefox browser automation"
    path = $BatPath
    type = "stdio"
    allowed_extensions = @("claudezilla@boot.industries")
}
$ManifestContent = $ManifestObject | ConvertTo-Json -Depth 10

Write-Utf8NoBom -Path $ManifestPath -Content $ManifestContent
Write-Host "[OK] Created manifest: $ManifestPath"

# Create registry key pointing to manifest
# Firefox looks up native hosts via this registry location
if (-not (Test-Path $RegistryPath)) {
    New-Item -Path $RegistryPath -Force | Out-Null
}
Set-ItemProperty -Path $RegistryPath -Name "(Default)" -Value $ManifestPath
Write-Host "[OK] Created registry key: $RegistryPath"

# Create auth token directory (used by host at runtime)
$AuthDir = "$env:LOCALAPPDATA\claudezilla"
if (-not (Test-Path $AuthDir)) {
    New-Item -ItemType Directory -Force -Path $AuthDir | Out-Null
}
Write-Host "[OK] Auth directory: $AuthDir"

# Install MCP server dependencies
$McpDir = Join-Path $ProjectDir "mcp"
if (Test-Path (Join-Path $McpDir "package.json")) {
    Write-Host ""
    Write-Host "Installing MCP server dependencies..."
    Push-Location $McpDir
    try {
        & npm install --silent 2>$null
        Write-Host "[OK] MCP dependencies installed"
    } catch {
        Write-Host "[WARN] Could not install MCP dependencies. Run 'npm install' in mcp/ manually."
    }
    Pop-Location
}

Write-Host ""
Write-Host "============================================="
Write-Host "Native host installation complete!" -ForegroundColor Green
Write-Host "============================================="
Write-Host ""

# Configure Claude Code for autonomous Claudezilla operations
$ClaudeDir = Join-Path $env:USERPROFILE ".claude"
$SettingsFile = Join-Path $ClaudeDir "settings.json"
$McpFile = Join-Path $ClaudeDir "mcp.json"
$PermissionsFile = Join-Path $ScriptDir "claude-permissions.json"

Write-Host "Configuring Claude Code for autonomous Claudezilla operations..."

# Create .claude directory if it doesn't exist
if (-not (Test-Path $ClaudeDir)) {
    New-Item -ItemType Directory -Force -Path $ClaudeDir | Out-Null
}

# Update settings.json to allow the Claudezilla tools without prompts.
# The old blanket "mcp__claudezilla__*" entry also allowed firefox_evaluate
# without a prompt, so it is removed and replaced by the explicit tool list
# (install/claude-permissions.json). Releases up to 0.7.7 also pre-approved
# firefox_attach_tab; that entry is removed too.
try {
    $AllowedTools = @((Get-Content $PermissionsFile -Raw | ConvertFrom-Json).allow)
    if (Test-Path $SettingsFile) {
        $settings = Get-Content $SettingsFile -Raw | ConvertFrom-Json
        if (-not $settings.permissions) {
            $settings | Add-Member -NotePropertyName "permissions" -NotePropertyValue @{} -Force
        }
        if (-not $settings.permissions.allow) {
            $settings.permissions | Add-Member -NotePropertyName "allow" -NotePropertyValue @() -Force
        }
        $existing = @($settings.permissions.allow | Where-Object { $_ -ne "mcp__claudezilla__*" -and $_ -ne "mcp__claudezilla__firefox_attach_tab" })
        $settings.permissions.allow = @(($existing + $AllowedTools) | Select-Object -Unique)
        Write-Utf8NoBom -Path $SettingsFile -Content ($settings | ConvertTo-Json -Depth 10)
    } else {
        $settingsJson = @{
            permissions = @{
                allow = $AllowedTools
            }
        } | ConvertTo-Json -Depth 10
        Write-Utf8NoBom -Path $SettingsFile -Content $settingsJson
    }
    Write-Host "[OK] Updated Claude Code permissions: $SettingsFile"
} catch {
    Write-Host "[WARN] Could not update settings.json: $_" -ForegroundColor Yellow
}
Write-Host "Note: firefox_evaluate is not allowed by default. Enable it in the Claudezilla"
Write-Host "      popup (Settings -> Allow JavaScript evaluation) and add"
Write-Host "      `"mcp__claudezilla__firefox_evaluate`" to permissions.allow in $SettingsFile."
Write-Host "      firefox_attach_tab is not allowed by default either: Claude Code asks before an agent drives one of your own tabs."

# Register the MCP server via the Claude Code CLI (user scope -> ~/.claude.json).
# ~/.claude/mcp.json is not read by Claude Code (see issue #24).
$McpServerPath = (Join-Path $ProjectDir "mcp\server.js") -replace '\\', '/'
$ManualMcpCmd = "claude mcp add --scope user claudezilla -- node `"$McpServerPath`""
if (Get-Command claude -ErrorAction SilentlyContinue) {
    $PrevErrorAction = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & claude mcp remove --scope user claudezilla 2>&1 | Out-Null
    & claude mcp add --scope user claudezilla -- node $McpServerPath
    $McpAddExit = $LASTEXITCODE
    $ErrorActionPreference = $PrevErrorAction
    if ($McpAddExit -eq 0) {
        Write-Host "[OK] Registered Claudezilla MCP server (user scope)"
    } else {
        Write-Host "[WARN] 'claude mcp add' failed. Run manually:" -ForegroundColor Yellow
        Write-Host "  $ManualMcpCmd"
    }
} else {
    Write-Host "[WARN] claude CLI not found. After installing Claude Code, run:" -ForegroundColor Yellow
    Write-Host "  $ManualMcpCmd"
}

# Older installers wrote the server into ~/.claude/mcp.json, which Claude Code
# does not read. Drop the stale entry so the file does not suggest a
# registration that is not there.
try {
    if (Test-Path $McpFile) {
        $mcpConfig = Get-Content $McpFile -Raw | ConvertFrom-Json
        if ($mcpConfig.mcpServers) {
            $mcpConfig.mcpServers.PSObject.Properties.Remove("claudezilla")
            Write-Utf8NoBom -Path $McpFile -Content ($mcpConfig | ConvertTo-Json -Depth 10)
            Write-Host "[OK] Removed stale entry from $McpFile"
        }
    }
} catch {
    Write-Host "[WARN] Could not clean $McpFile : $_" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "============================================="
Write-Host "Installation complete!" -ForegroundColor Green
Write-Host "============================================="
Write-Host ""
Write-Host "Next steps:"
Write-Host ""
Write-Host "1. Install the Claudezilla extension in Firefox"
Write-Host "   - Visit: https://addons.mozilla.org/firefox/addon/claudezilla/"
Write-Host "   - Or load temporarily from: $ProjectDir\extension\"
Write-Host ""
Write-Host "2. Click the Claudezilla icon in Firefox toolbar to test connection"
Write-Host ""
Write-Host "Claudezilla is now configured for autonomous operation."
Write-Host "All Claudezilla tools except firefox_evaluate and firefox_attach_tab will run without permission prompts." -ForegroundColor Green
Write-Host ""
