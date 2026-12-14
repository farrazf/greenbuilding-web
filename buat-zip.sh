#!/usr/bin/env bash
# Membuat ulang firmware-greenbuilding.zip dan web-greenbuilding.zip dari kode terbaru.
# secrets.h, .env, database, dan node_modules tidak pernah ikut.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FW="$TMP/firmware-greenbuilding"
mkdir -p "$FW/src" "$FW/include"
cp "$ROOT/../greenbuilding-firmware/platformio.ini" "$ROOT/../greenbuilding-firmware/CARA-FLASH.txt" "$FW/"
cp "$ROOT/../greenbuilding-firmware/src/"*.cpp "$FW/src/"
cp "$ROOT/../greenbuilding-firmware/include/secrets.h.example" "$FW/include/"
for f in "$ROOT"/../greenbuilding-firmware/include/*.h; do   # semua header kecuali secrets.h (berisi password WiFi & token)
  [ "$(basename "$f")" = secrets.h ] || cp "$f" "$FW/include/"
done

WEB="$TMP/web-greenbuilding"
mkdir -p "$WEB/public"
cp "$ROOT/backend/demo.js" "$ROOT/backend/klasifikasi.js" "$ROOT/backend/model-demo.json.gz" "$WEB/"
cp "$ROOT/backend/server.js" "$ROOT/backend/devices.js" "$ROOT/backend/simulator.js" "$ROOT/backend/package.json" \
   "$ROOT/backend/package-lock.json" "$ROOT/backend/.env.example" "$ROOT/backend/CARA-MENJALANKAN.txt" "$WEB/"
cp "$ROOT/backend/public/"*.html "$ROOT/backend/public/"*.css "$ROOT/backend/public/"*.js "$WEB/public/"
cp "$ROOT/README.md" "$WEB/README-PROYEK.md"

rm -f "$ROOT/firmware-greenbuilding.zip" "$ROOT/web-greenbuilding.zip"
(cd "$TMP" && zip -qrX "$ROOT/firmware-greenbuilding.zip" firmware-greenbuilding \
           && zip -qrX "$ROOT/web-greenbuilding.zip" web-greenbuilding)
echo "Selesai:"
unzip -l "$ROOT/firmware-greenbuilding.zip" | tail -1
unzip -l "$ROOT/web-greenbuilding.zip" | tail -1
