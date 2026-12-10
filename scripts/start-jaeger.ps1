# scripts/start-jaeger.ps1 — 启动 Jaeger all-in-one（OpenTelemetry 可视化 trace UI）
# 前提：本机已安装 Docker Desktop 并在运行（docker ps 能返回）
# 启动后：浏览器打开 http://localhost:16686 即可看 trace 树
# server 端：
#   $env:OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:4317"
#   $env:OTEL_TRACES_EXPORTER="otlp-grpc"
#   node --import tsx bin/server.ts

$containerName = "jaeger-app"
$ports = "-p 16686:16686 -p 4317:4317 -p 4318:4318"

$existing = docker ps -a --filter "name=$containerName" --format "{{.ID}}" 2>$null
if ($existing) {
    Write-Host "[jaeger] 容器已存在，尝试启动..." -ForegroundColor Cyan
    docker start $containerName 2>&1 | Out-Null
} else {
    Write-Host "[jaeger] 首次拉取并启动 all-in-one（镜像约 120MB）..." -ForegroundColor Cyan
    docker run -d --name $containerName $ports jaegertracing/all-in-one:latest 2>&1
}

Write-Host ""
Write-Host "[jaeger] ✅ 已就绪" -ForegroundColor Green
Write-Host "   UI:    http://localhost:16686" -ForegroundColor White
Write-Host "   OTLP:  localhost:4317 (gRPC) / localhost:4318 (HTTP)" -ForegroundColor White
Write-Host ""
Write-Host "   停止:  docker stop $containerName" -ForegroundColor Gray
Write-Host "   清理:  docker rm -f $containerName" -ForegroundColor Gray
