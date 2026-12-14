'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dashboard = require('./dashboard');

test('Sinkronisasi otomatis menolak URL di luar tujuan yang diizinkan', t => {
  const before = process.env;
  t.after(() => { process.env = before; });
  process.env = {
    GB_FIREBASE: 'cloud', SUMBER: 'alat', DEVICE_TOKEN: 'test',
    FIREBASE_PROJECT_ID: 'example-test',
    FIREBASE_DATABASE_URL: 'https://example-test-default-rtdb.firebaseio.com',
    FIREBASE_ALLOWED_DATABASE_URL: 'https://another-test-default-rtdb.firebaseio.com',
  };
  const link = dashboard(() => assert.fail('Tidak boleh membaca data alat'), 3000);
  link.start();
  assert.equal(link.status().message, 'Periksa tujuan Firebase');
  assert.equal(link.status().ok, false);
});
