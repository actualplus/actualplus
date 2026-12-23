#!/bin/bash
# cron-sync.sh — Wrapper para execução via cron
cd "$(dirname "$0")"
exec node sync.js 2>&1
