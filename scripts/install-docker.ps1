# install-docker.ps1 — 一键装 Docker Desktop（需要管理员权限 + 1 次重启）
# 运行完脚本后会提示是否立即重启，重启后继续执行剩余步骤

Write-Host "=== Docker Desktop 一键安装 ===" -ForegroundColor Cyan

# 1. 启用 WSL + VirtualMachinePlatform
Write-Host "[1/4] 启用 WSL 和 VirtualMachinePlatform..." -ForegroundColor Yellow
dism.exe /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "❌ WSL 启用失败" -ForegroundColor Red; exit 1 }
dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "❌ VirtualMachinePlatform 启用失败" -ForegroundColor Red; exit 1 }
Write-Host "✅ WSL + VMP 已启用（需重启生效）" -ForegroundColor Green

# 2. WSL 默认版本设为 2
Write-Host "[2/4] 设 WSL 默认版本 = 2..." -ForegroundColor Yellow
wsl --set-default-version 2 2>&1 | Out-Null
Write-Host "✅ WSL 默认版本已设为 2" -ForegroundColor Green

# 3. 安装 Docker Desktop
Write-Host "[3/4] winget install Docker Desktop..." -ForegroundColor Yellow
winget install -e --id Docker.DockerDesktop --accept-source-agreements --accept-package-agreements 2>&1
if ($LASTEXITCODE -ne 0) { Write-Host "❌ winget install 失败" -ForegroundColor Red; exit 1 }
Write-Host "✅ Docker Desktop 已安装" -ForegroundColor Green

# 4. 完成提示
Write-Host ""
Write-Host "=== 安装完成 ===" -ForegroundColor Green
Write-Host "⚠️  需要重启 Windows 才能让 WSL + VMP 生效" -ForegroundColor Yellow
Write-Host "重启后：开始菜单搜索 'Docker Desktop' 启动一次（它会自动完成 WSL 初始化）"
Write-Host "然后回到项目目录运行: powershell -ExecutionPolicy Bypass -File scripts/start-jaeger.ps1"
