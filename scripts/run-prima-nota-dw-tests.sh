#!/usr/bin/env bash
set -euo pipefail
echo "[prima-nota-dw-tests] running suite ..."
npx tsx --test tests/prima-nota-dw-parity.test.ts
