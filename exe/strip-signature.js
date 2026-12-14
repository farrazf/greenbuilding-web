// Menghapus tanda tangan digital (Authenticode) dari file .exe Windows.
// node.exe resmi bertanda tangan; setelah aplikasi disisipkan tanda tangan itu rusak, jadi dihapus
// lebih dulu (sama dengan "signtool remove /s"). Pemakaian: node strip-signature.js file.exe
const fs = require('fs');
const file = process.argv[2];
const b = fs.readFileSync(file);
const pe = b.readUInt32LE(0x3c);
if (b.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('Bukan file PE');
const opt = pe + 24;
const magic = b.readUInt16LE(opt);
const dirs = opt + (magic === 0x20b ? 112 : 96); // PE32+ / PE32
const sec = dirs + 4 * 8;                         // IMAGE_DIRECTORY_ENTRY_SECURITY
const off = b.readUInt32LE(sec), size = b.readUInt32LE(sec + 4);
if (!size) { console.log('Tidak ada tanda tangan'); process.exit(0); }
b.writeUInt32LE(0, sec);
b.writeUInt32LE(0, sec + 4);
// sertifikat selalu di akhir file
fs.writeFileSync(file, off + size >= b.length - 8 ? b.subarray(0, off) : b);
console.log(`Tanda tangan dihapus (${size} byte)`);
