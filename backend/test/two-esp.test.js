const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const { createDevices, peerMessage } = require('../devices');

const radar = { type: 'telemetry', role: 'radar', radarOk: true, rssi: -55, presence: true, occupancy: 1,
  targets: [{ id: 1, pid: 5, x: 12, y: 2100, zone: 'in' }], counts: { in: 1, out: 0, blocked: 0 },
  settings: { lampTimeout: 10, chimeMode: 0 }, chimePlaying: 0, chimeMaxMode: 4, lcdPhase: 'radar', line: { seq: 0, count: 1 } };
const control = { type: 'telemetry', role: 'control', rssi: -64, env: { temp: 29, override: null },
  power: { power: 3600 }, lamp: { mode: 'auto', on: true }, fan: { mode: 'auto', speed: 70 },
  settings: { fanTempOn: 28 } };

test('LED GPIO2 mengikuti radar tanpa mengubah jumlah orang untuk ESP32 2', () => {
  const hub = createDevices({ onConnect() {}, onFrame() {}, onOffline() {} });
  const usb = { link: 'usb' };
  hub.receive('control', { link: 'wifi' }, { ...control, presenceLed: true });
  assert.equal(hub.room().presenceLed, undefined);
  for (const presenceLed of [true, false]) {
    const frame = { ...radar, presenceLed, targets: presenceLed ? radar.targets : [] };
    hub.receive('radar', usb, frame);
    assert.equal(hub.room().presenceLed, presenceLed);
    assert.equal(hub.room().presence, true);
    assert.deepEqual(peerMessage('radar', frame), { type: 'peer', role: 'radar', occupancy: 1 });
  }
});

test('USB diprioritaskan per papan dan waktu kedaluwarsa tiap peran terpisah', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 });
  const lost = [];
  const hub = createDevices({ onConnect() {}, onFrame() {}, onOffline: role => lost.push(role) });
  const wifi = { link: 'wifi' }, usb1 = { link: 'usb' }, usb2 = { link: 'usb' };
  hub.receive('radar', wifi, radar);
  hub.receive('control', usb2, control);
  hub.receive('radar', usb1, { ...radar, occupancy: 3 });
  hub.receive('radar', wifi, radar);
  assert.equal(hub.room().occupancy, 3);
  assert.equal(hub.status().devices.control.link, 'usb');
  hub.disconnect(wifi);
  assert.equal(hub.status().ready, true);
  t.mock.timers.tick(2000);
  hub.receive('control', usb2, control);
  t.mock.timers.tick(1100);
  hub.expire();
  assert.deepEqual(lost, ['radar']);
  assert.equal(hub.room().presence, undefined);
  assert.equal(hub.room().env.temp, 29);
  hub.receive('radar', wifi, radar);
  hub.disconnect(usb1);
  assert.equal(hub.status().devices.radar.link, 'wifi');
  t.mock.timers.tick(5000);
  hub.expire();
  assert.equal(hub.room(), null);
});

async function waitFor(read) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await delay(25);
  }
  assert.fail('Tidak menerima data yang diharapkan');
}

test('dua WebSocket berbagi satu ruangan, perintah, lintasan dan sampel tetap terpisah', { timeout: 12000 }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gb-dual-'));
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: port, DEVICE_TOKEN: 'test', DISCOVERY: 'off', SERIAL_PORT: 'off',
      DB_PATH: path.join(dir, 'test.db'), SAMPLE_MS: 200 }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const clients = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server.stdout, 'data');
  const host = '127.0.0.1:' + port;
  async function connect(role) {
    const ws = new WebSocket('ws://' + host + '/device?token=test&role=' + role);
    clients.push(ws);
    ws.inbox = [];
    ws.on('message', buf => ws.inbox.push(JSON.parse(buf)));
    await once(ws, 'open');
    return ws;
  }
  const api = async (route, body, method = 'POST') => {
    const res = await fetch('http://' + host + '/api/' + route, body && {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return res.json();
  };
  const last = async () => (await api('export?format=json')).at(-1);
  const c = await connect('control');
  c.send(JSON.stringify({ ...control, occupancy: 91, targets: radar.targets }));
  await waitFor(async () => (await last())?.temp === 29);
  assert.equal((await last()).in_count, null);
  assert.equal((await api('zones', { zones: [] }, 'PUT')).synced, false);
  assert.equal((await api('control', { count: { add: 1 }, lamp: { on: true } })).ok, false);
  const r = await connect('radar');
  r.send(JSON.stringify({ ...radar, env: { temp: 4 } }));
  await waitFor(() => c.inbox.find(m => m.type === 'peer' && m.occupancy === 1));
  c.send(JSON.stringify(control));
  await waitFor(() => r.inbox.find(m => m.type === 'peer' && m.temp === 29 && m.lamp));
  const s = await api('state');
  assert.ok(s.ready);
  assert.equal(s.data.occupancy, 1);
  assert.equal(s.data.env.temp, 29);
  assert.deepEqual(s.data.settings, { lampTimeout: 10, chimeMode: 0, fanTempOn: 28 });
  const cmd = { settings: { lampTimeout: 7, lcdInvert: false, lcdBrightness: 55, fanTempOn: 30 }, count: { add: 2 }, fan: { speed: 80 }, temp: { value: 25 } };
  assert.ok((await api('control', cmd)).ok);
  await waitFor(() => c.inbox.find(m => m.type === 'cmd'));
  assert.deepEqual(c.inbox.filter(m => m.type === 'cmd'), [
    { type: 'cmd', fan: cmd.fan, temp: cmd.temp, settings: { fanTempOn: 30 } },
  ]);
  assert.deepEqual(r.inbox.filter(m => m.type === 'cmd'), [
    { type: 'cmd', zones: [] }, { type: 'cmd', count: cmd.count, settings: { lampTimeout: 7, lcdInvert: false, lcdBrightness: 55 } },
  ]);
  assert.equal(s.data.lcdPhase, 'radar');
  assert.equal((await api('control', { lcdTest: 'false' })).ok, false);
  for (const lcdTest of [true, false]) {
    assert.ok((await api('control', { lcdTest })).ok);
    await waitFor(() => r.inbox.some(m => m.type === 'cmd' && m.lcdTest === lcdTest));
  }
  assert.equal(c.inbox.some(m => 'lcdTest' in m), false);
  assert.equal(s.data.chimePlaying, 0);
  assert.equal(s.data.chimeMaxMode, 4);
  for (const invalid of ['1', true, 5, -1, 3.5]) {
    assert.equal((await api('control', { chimeTest: invalid })).ok, false);
    assert.equal((await api('control', { settings: { chimeMode: invalid } })).ok, false);
  }
  for (const chimeTest of [1, 2, 3, 4, 0]) {
    assert.ok((await api('control', { chimeTest })).ok);
    const received = await waitFor(() => r.inbox.find(m => m.chimeTest === chimeTest));
    assert.deepEqual(received, { type: 'cmd', chimeTest });
  }
  for (const chimeMode of [2, 3, 4]) {
    assert.ok((await api('control', { settings: { chimeMode } })).ok);
    await waitFor(() => r.inbox.some(m => m.settings?.chimeMode === chimeMode));
  }
  assert.equal(c.inbox.some(m => 'chimeTest' in m || m.settings?.chimeMode != null), false);
  await waitFor(async () => (await last())?.in_count === 1);
  const both = await last();
  assert.equal(both.rssi, -55);
  assert.equal(both.control_rssi, -64);
  assert.equal(both.lamp_on, 1);
  assert.equal(both.t1_x, 12);
  assert.equal(both.t1_speed, null);
  assert.ok((await api('state')).energyWh > 0);
  c.close();
  await once(c, 'close');
  await waitFor(async () => (await last())?.temp === null);
  assert.equal((await last()).lamp_on, null);
  assert.equal((await api('control', { lamp: { on: true } })).ok, false);
  assert.ok((await api('control', { count: { set: 0 } })).ok);
  const c2 = await connect('control');
  c2.send(JSON.stringify(control));
  r.send(JSON.stringify({ ...radar, line: { seq: 1, count: 2, ev: [[1, 1, 1, 5]] } }));
  await waitFor(async () => (await api('state')).data.line.count === 2);
  const [person] = await api('people');
  assert.equal(person.points, 2);
  assert.equal(person.entered, 1);
  r.close();
  await once(r, 'close');
  await waitFor(async () => !(await api('state')).devices.radar.online);
  assert.ok((await api('control', { lamp: { on: true } })).ok);
  assert.equal((await api('control', { count: { add: -1 } })).ok, false);
});
