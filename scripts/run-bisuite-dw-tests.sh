#!/usr/bin/env bash
set -euo pipefail
echo "[bisuite-dw-tests] running suite ..."
npx tsx --test tests/bisuite-data-warehouse.test.ts
