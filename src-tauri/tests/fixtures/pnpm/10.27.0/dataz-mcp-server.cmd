@SETLOCAL
@IF NOT DEFINED NODE_PATH (
  @SET "NODE_PATH=C:\pnpm-fixture\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules\@dataz-app\mcp-server\bin\node_modules;C:\pnpm-fixture\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules\@dataz-app\mcp-server\node_modules;C:\pnpm-fixture\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules\@dataz-app\node_modules;C:\pnpm-fixture\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules;C:\pnpm-fixture\global\5\.pnpm\node_modules"
) ELSE (
  @SET "NODE_PATH=C:\pnpm-fixture\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules\@dataz-app\mcp-server\bin\node_modules;C:\pnpm-fixture\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules\@dataz-app\mcp-server\node_modules;C:\pnpm-fixture\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules\@dataz-app\node_modules;C:\pnpm-fixture\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules;C:\pnpm-fixture\global\5\.pnpm\node_modules;%NODE_PATH%"
)
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\..\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules\@dataz-app\mcp-server\bin\dataz-mcp-server.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\..\global\5\.pnpm\@dataz-app+mcp-server@0.4.71\node_modules\@dataz-app\mcp-server\bin\dataz-mcp-server.js" %*
)
