@echo off
chcp 65001 >nul
title Marca Ai - demonstracao
cd /d "%~dp0"
where python >nul 2>nul
if not errorlevel 1 goto python
where py >nul 2>nul
if not errorlevel 1 goto py
echo Python nao encontrado. Instale em https://www.python.org/downloads/ e marque "Add python.exe to PATH".
goto fim
:python
python servidor.py %*
goto fim
:py
py servidor.py %*
:fim
pause
