:: Gera o instalador do ZYPA no Windows.
:: Requer Node.js 24+ e npm 11+.
@echo off
setlocal
cd /d "%~dp0"

echo [1/4] Instalando dependencias...
call npm ci
if errorlevel 1 goto erro

echo [2/4] Rodando testes...
call npm test
if errorlevel 1 goto erro

echo [3/4] Baixando binarios e gerando instalador...
call npm run build
if errorlevel 1 goto erro

echo [4/4] Verificando pacote...
call npm run verify
if errorlevel 1 goto erro

echo.
echo Pronto! Os arquivos estao na pasta dist.
pause
exit /b 0

:erro
echo.
echo Falhou. Veja a mensagem acima.
pause
exit /b 1
