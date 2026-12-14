#!/usr/bin/env bash
# Membuat GreenBuilding.exe untuk Windows (64-bit): backend + dashboard dalam satu file, tanpa
# perlu memasang Node.js. Token perangkat diambil dari backend/.env, nama WiFi dari secrets.h.
#
#   ./buat-exe.sh        -> dist/GreenBuilding.exe dan dist/GreenBuilding-Windows.zip (exe + BACA-DULU.txt)
#   ./buat-exe.sh mac    -> dist/GreenBuilding-mac (untuk mencoba exe yang sama di Mac ini)
#
# Butuh: Mac, Node.js (versinya ikut dipakai di exe), internet saat pertama (unduh Node.js resmi & postject).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
TARGET="${1:-win}"
NODE_VER="$(node -p process.versions.node)"
DIST="$ROOT/dist"
CACHE="$DIST/.cache"
BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT
mkdir -p "$CACHE"

# unduh Node.js resmi (Node dari Homebrew tidak mendukung single executable) + cek checksum
fetch_node() {
  local f="$1"
  [ -f "$CACHE/$f" ] && return
  echo "Mengunduh $f ..."
  [ -f "$CACHE/SHASUMS256-$NODE_VER.txt" ] || curl -fsSL -o "$CACHE/SHASUMS256-$NODE_VER.txt" "https://nodejs.org/dist/v$NODE_VER/SHASUMS256.txt"
  curl -fsSL -o "$CACHE/$f.part" "https://nodejs.org/dist/v$NODE_VER/$f"
  local want got
  want="$(grep " $f\$" "$CACHE/SHASUMS256-$NODE_VER.txt" | cut -d' ' -f1)"
  got="$(shasum -a 256 "$CACHE/$f.part" | cut -d' ' -f1)"
  [ -n "$want" ] && [ "$want" = "$got" ] || { echo "Checksum $f tidak cocok!"; rm -f "$CACHE/$f.part"; exit 1; }
  mv "$CACHE/$f.part" "$CACHE/$f"
}
HOSTARCH="$(uname -m | sed 's/x86_64/x64/')"
HOSTPKG="node-v$NODE_VER-darwin-$HOSTARCH"
fetch_node "$HOSTPKG.tar.gz"
SEANODE="$CACHE/$HOSTPKG-node"
[ -x "$SEANODE" ] || tar -xzOf "$CACHE/$HOSTPKG.tar.gz" "$HOSTPKG/bin/node" > "$SEANODE" && chmod +x "$SEANODE"

# file aplikasi
APP="$BUILD/app"
mkdir -p "$APP"
cp "$ROOT/backend/server.js" "$ROOT/backend/devices.js" "$ROOT/backend/package.json" "$APP/"
cp "$ROOT/backend/klasifikasi.js" "$ROOT/backend/model-demo.json.gz" "$APP/"
cp -R "$ROOT/backend/public" "$APP/public"
cp -R "$ROOT/backend/node_modules" "$APP/node_modules"
PB="$APP/node_modules/@serialport/bindings-cpp/prebuilds"
KEEP=$([ "$TARGET" = mac ] && echo "darwin-x64+arm64" || echo "win32-x64")
for d in "$PB"/*; do [ "$(basename "$d")" = "$KEEP" ] || rm -rf "$d"; done
rm -rf "$APP/node_modules/@serialport/bindings-cpp/src" "$APP/node_modules/.package-lock.json"
find "$APP" -name '.DS_Store' -delete

TOKEN="$(sed -n 's/^DEVICE_TOKEN=//p' "$ROOT/backend/.env" 2>/dev/null | tail -1 | tr -d '\r')"
WIFI="$(sed -n 's/^#define WIFI_SSID *"\(.*\)".*/\1/p' "$ROOT/../greenbuilding-firmware/include/secrets.h" 2>/dev/null | head -1 || true)"

# manifest + konfigurasi SEA
cp "$ROOT/exe/launcher.js" "$BUILD/launcher.js"
TOKEN="${TOKEN:-ganti-token-rahasia}" WIFI="${WIFI:-WiFi ESP32}" node - "$BUILD" <<'EOF'
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const build = process.argv[2], app = path.join(build, 'app');
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else files.push(path.relative(app, p).split(path.sep).join('/'));
  }
})(app);
files.sort();
const h = crypto.createHash('sha256');
for (const f of files) h.update(f).update(fs.readFileSync(path.join(app, f)));
const manifest = {
  version: h.digest('hex').slice(0, 12), files, wifi: process.env.WIFI,
  config: { PORT: 3000, DEVICE_TOKEN: process.env.TOKEN, SERIAL_PORT: 'auto', SAMPLE_MS: 1000 },
};
fs.writeFileSync(path.join(build, 'manifest.json'), JSON.stringify(manifest));
const assets = { 'manifest.json': path.join(build, 'manifest.json') };
for (const f of files) assets['f:' + f] = path.join(app, f);
fs.writeFileSync(path.join(build, 'sea.json'), JSON.stringify({
  main: path.join(build, 'launcher.js'), output: path.join(build, 'sea.blob'),
  disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false, assets,
}));
console.log(`Aplikasi: ${files.length} file, versi ${manifest.version}`);
EOF
(cd "$BUILD" && "$SEANODE" --experimental-sea-config sea.json)

# sisipkan ke program Node.js
POSTJECT=(npx --yes postject@1.0.0-alpha.6)
FUSE=NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
mkdir -p "$DIST"
if [ "$TARGET" = mac ]; then
  OUT="$DIST/GreenBuilding-mac"
  cp "$SEANODE" "$OUT"
  chmod u+w "$OUT"
  codesign --remove-signature "$OUT"
  "${POSTJECT[@]}" "$OUT" NODE_SEA_BLOB "$BUILD/sea.blob" --sentinel-fuse "$FUSE" --macho-segment-name NODE_SEA
  codesign --sign - "$OUT"
  echo "Selesai: $OUT"
  exit 0
fi

ZIPN="node-v$NODE_VER-win-x64.zip"
fetch_node "$ZIPN"
OUT="$DIST/GreenBuilding.exe"
unzip -p "$CACHE/$ZIPN" "node-v$NODE_VER-win-x64/node.exe" > "$OUT"
node "$ROOT/exe/strip-signature.js" "$OUT"
"${POSTJECT[@]}" "$OUT" NODE_SEA_BLOB "$BUILD/sea.blob" --sentinel-fuse "$FUSE"

rm -f "$DIST/GreenBuilding-Windows.zip"
(cd "$DIST" && cp "$ROOT/exe/BACA-DULU.txt" . && zip -qX GreenBuilding-Windows.zip GreenBuilding.exe BACA-DULU.txt && rm BACA-DULU.txt)
echo "Selesai:"
ls -lh "$OUT" "$DIST/GreenBuilding-Windows.zip" | awk '{print "  " $5 "  " $NF}'
