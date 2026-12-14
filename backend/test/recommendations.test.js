const test = require('node:test');
const assert = require('node:assert/strict');
const { roomRecommendations } = require('../public/recommendations');

function frame(overrides = {}, radar = true, control = true) {
  return {
    devices: { radar: { online: radar }, control: { online: control } },
    data: {
      radarOk: true, radarLinked: true, counts: { in: 1 }, occupancy: 1, presence: true,
      env: { temp: 26, override: null }, power: { power: 180 },
      sensors: { i2cBus: 'ok', aht20: true, bmp280: true, ina219: true },
      lamp: { on: false, mode: 'manual' }, fan: { speed: 0, mode: 'manual' },
      settings: { lampTimeout: 12, crowdCount: 4, fanTempOn: 27.5, fanSlow: 45, fanMid: 65, fanFast: 95 },
      ...overrides,
    },
  };
}

const empty = { counts: { in: 0 }, occupancy: 0, presence: false };
const on = { lamp: { mode: 'manual', on: true }, fan: { mode: 'manual', speed: 80 } };

test('saran tidak mengubah status dan tidak menganggap daya kecil saat OFF sebagai kerusakan', () => {
  const state = frame();
  const before = structuredClone(state);
  const result = roomRecommendations(state);
  assert.deepEqual(state, before);
  assert.deepEqual(Object.values(result).map(x => x.level), ['ok', 'ok', 'ok']);
});

test('ambang suhu dan ramai inklusif, mengikuti setelan dan jumlah terbesar antara pintu dan radar', () => {
  for (const [temp, visible, door, speed] of [[27.49, 1, 4, 45], [27.5, 1, 0, 65], [27.5, 4, 1, 95]]) {
    const { room } = roomRecommendations(frame({ env: { temp }, counts: { in: visible }, line: { count: door } }));
    assert.equal(room.level, 'suggest');
    assert.equal(room.link, 'fanBox');
    assert.ok(room.detail.includes(speed + '%'));
  }
});

test('saat suhu uji aktif tampilkan nilainya terpisah dari suhu ruangan', () => {
  const { room, energy } = roomRecommendations(frame({ env: { temp: 26.7, override: 0 }, fan: on.fan }));
  assert.match(room.title, /Suhu uji/);
  assert.match(room.detail, /26,7 °C.*0 °C/);
  assert.notEqual(energy.link, 'fanBox');
});

test('tahan saran mematikan alat selama jeda, saat hitungan pintu tersisa, dan jika data belum lengkap', () => {
  for (const data of [
    { counts: { in: 0 } }, { ...empty, occupancy: 2 }, { ...empty, line: { count: 2 } },
    { ...empty, presence: undefined, occupancy: undefined }, { ...empty, counts: undefined },
  ]) {
    const { room, energy } = roomRecommendations(frame({ ...data, ...on }));
    assert.notEqual(room.title, 'Ruangan kosong');
    assert.equal(energy.level, 'pending');
  }
  assert.match(roomRecommendations(frame({ counts: { in: 0 } })).room.detail, /12 detik/);
});

test('setelah kosong, sarankan hanya beban manual aktif, dengan daya lampu dalam watt', () => {
  const data = { ...on, ...empty, power: { power: 8650 } };
  const { energy } = roomRecommendations(frame(data));
  assert.equal(energy.title, 'Matikan lampu dan kipas');
  assert.match(energy.detail, /Daya lampu 8,65 W/);
  const onlyFan = roomRecommendations(frame({ ...data, lamp: { on: true, mode: 'auto' } }));
  assert.equal(onlyFan.energy.title, 'Matikan kipas');
  assert.doesNotMatch(onlyFan.energy.detail, / W/);
  assert.equal(roomRecommendations(frame({ ...data, fan: { mode: 'auto', speed: 80 } })).energy.title, 'Matikan lampu');
});

test('kecepatan kipas manual mengikuti acuan dan batas minimum firmware', () => {
  const state = frame({ fan: on.fan, env: { temp: 30 } });
  assert.match(roomRecommendations(state).energy.title, /65%/);
  state.data.settings.fanMid = 15;
  assert.match(roomRecommendations(state).energy.title, /35%/);
  state.data.settings.fanMid = 0;
  const { room, energy } = roomRecommendations(state);
  assert.equal(room.link, 'settingsBox');
  assert.notEqual(energy.link, 'fanBox');
});

test('putus dari server berbeda dari papan offline, dan data lama diabaikan', () => {
  assert.equal(roomRecommendations({ devices: {}, data: null }).devices.level, 'pending');
  assert.match(roomRecommendations(frame({}, false, false)).devices.title, /Kedua ESP32 offline/);
  const noRadar = roomRecommendations(frame({ ...empty, ...on }, false));
  assert.equal(noRadar.energy.level, 'pending');
  assert.match(noRadar.devices.detail, /ESP32 1 offline/);
  const noControl = roomRecommendations(frame({ ...empty, ...on }, true, false));
  assert.equal(noControl.energy.level, 'pending');
  assert.match(noControl.devices.detail, /ESP32 2 offline/);
  assert.doesNotMatch(noControl.room.detail, /°C/);
});

test('bedakan LD2450 kehilangan data dan ESP32 2 kehilangan koneksi radar', () => {
  const lost = roomRecommendations(frame({ ...empty, ...on, radarOk: false, radarLinked: false }));
  assert.match(lost.devices.detail, /LD2450/);
  assert.equal(lost.energy.level, 'pending');
  const peer = roomRecommendations(frame({ ...empty, ...on, radarLinked: false }));
  assert.match(peer.devices.detail, /ESP32 2 belum menerima data radar/);
  assert.doesNotMatch(peer.energy.detail, /Otomatis/);
});

test('cadangan suhu, I²C, pembacaan hilang dan suhu di luar rentang uji', () => {
  const backup = roomRecommendations(frame({ sensors: { aht20: false, bmp280: true, ina219: false }, ...empty, ...on }));
  assert.match(backup.devices.detail, /AHT20, INA219/);
  assert.match(backup.room.detail, /26 °C/);
  assert.doesNotMatch(backup.energy.detail, / W/);
  for (const [data, expected] of [
    [{ sensors: { i2cBus: 'sda_low' } }, /I²C/],
    [{ env: { temp: null }, power: null }, /AHT20.*INA219/],
    [{ env: { temp: 180 } }, /180 °C/],
  ]) {
    const result = roomRecommendations(frame({ ...data, fan: on.fan }));
    assert.equal(result.devices.level, 'check');
    assert.match(result.devices.detail, expected);
    assert.equal(result.room.level, 'pending');
    assert.notEqual(result.energy.link, 'fanBox');
  }
});
