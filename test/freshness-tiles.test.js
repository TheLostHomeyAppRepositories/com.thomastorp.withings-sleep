'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

// device.js needs the Homey SDK, which only exists on a Homey.
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return { Device: class {} };
  return originalLoad.call(this, request, ...rest);
};
const SleepAnalyzerDevice = require('../drivers/sleep_analyzer/device');
Module._load = originalLoad;

const manifest = require('../app.json');

const NIGHT_END = Date.UTC(2026, 11, 27, 6, 25);
const FETCHED = 'withings_data_fetched';
const EVENT = 'withings_last_bed_event';

function makeDevice({ language = 'no', store = {}, getSleepSummary } = {}) {
  const device = new SleepAnalyzerDevice();
  const card = { trigger: async () => {} };
  const night = {
    startdate: NIGHT_END / 1000 - 407 * 60,
    enddate: NIGHT_END / 1000,
    data: { out_of_bed_count: 0 }
  };

  return Object.assign(device, {
    caps: { withings_in_bed: false, withings_out_of_bed_count: 0 },
    store: { stateSince: NIGHT_END, ...store },
    homey: {
      __: key => key,
      i18n: { getLanguage: () => language },
      clock: { getTimezone: () => 'Europe/Oslo' },
      setTimeout: () => ({}),
      clearTimeout: () => {}
    },
    driver: { bedInTrigger: card, bedOutTrigger: card, bedOutMissedTrigger: card, summaryReadyTrigger: card },
    api: { getSleepSummary: getSleepSummary || (async () => [night]) },
    log() {},
    error() {},
    getSetting: () => null,
    getCapabilityValue(id) { return this.caps[id] ?? null; },
    async setCapabilityValue(id, value) { this.caps[id] = value; },
    getStoreValue(key) { return this.store[key]; },
    async setStoreValue(key, value) { this.store[key] = value; }
  });
}

/** Run fn with the clock standing at a given moment. */
async function at(ms, fn) {
  const real = Date.now;
  Date.now = () => ms;
  try { return await fn(); } finally { Date.now = real; }
}

test('the fetched tile moves even when every figure is the same', async () => {
  const device = makeDevice();
  await at(Date.UTC(2026, 11, 27, 6, 31), () => device._sweepForNewNight());
  const first = device.caps[FETCHED];

  await at(Date.UTC(2026, 11, 27, 7, 31), () => device._sweepForNewNight());

  assert.match(first, /27.*07:31/);
  assert.match(device.caps[FETCHED], /27.*08:31/);
  assert.strictEqual(device.caps.withings_out_of_bed_count, 0);
});

test('figures are still refreshed after a restart whose first fetch failed', async () => {
  const device = makeDevice({ store: { summarySeenMs: NIGHT_END } });
  device.caps.withings_out_of_bed_count = 1;
  await device._sweepForNewNight();
  assert.strictEqual(device.caps.withings_out_of_bed_count, 0);
});

test('a failed or empty answer does not count as fetched', async () => {
  const failing = makeDevice({ getSleepSummary: async () => { throw new Error('down'); } });
  await failing._sweepForNewNight();
  assert.strictEqual(failing.caps[FETCHED], undefined);

  const empty = makeDevice({ getSleepSummary: async () => [] });
  await empty._sweepForNewNight();
  assert.strictEqual(empty.caps[FETCHED], undefined);
});

test('an accepted bed event shows the time Withings stamped it', async () => {
  const device = makeDevice();
  await device._recordEvent('key', Date.UTC(2026, 11, 27, 6, 32));

  assert.match(device.caps[EVENT], /27.*07:32/);
  assert.strictEqual(device.store.lastEventMs, Date.UTC(2026, 11, 27, 6, 32));
});

test('a mat that never reported an event keeps a blank tile', async () => {
  const device = makeDevice();
  for (const never of [undefined, null, 0]) await device._showMoment(EVENT, never);
  assert.strictEqual(device.caps[EVENT], undefined);
});

test('a tile that cannot be drawn does not cost the bed event', async () => {
  const device = makeDevice();
  device._formatMoment = () => { throw new RangeError('no such locale'); };
  await device._recordEvent('key', NIGHT_END);
  assert.strictEqual(device.store.lastEventMs, NIGHT_END);
});

test('the moment carries the date and 24-hour digits in every language', () => {
  for (const language of Object.keys(manifest.name)) {
    const text = makeDevice({ language })._formatMoment(Date.UTC(2026, 11, 26, 23, 5));
    assert.match(text, /27/, language);
    // Danish writes 00.05, and that is correct Danish.
    assert.match(text, /00[:.]05/, language);
  }
});

test('both tiles are defined, on the driver, translated and short enough', () => {
  const driver = manifest.drivers.find(d => d.id === 'sleep_analyzer');

  for (const id of [FETCHED, EVENT]) {
    const def = manifest.capabilities[id];
    assert.ok(driver.capabilities.includes(id), id);
    assert.strictEqual(def.type, 'string');
    assert.strictEqual(def.setable, false);
    assert.deepStrictEqual(Object.keys(def.title).sort(), Object.keys(manifest.name).sort());
    for (const [language, title] of Object.entries(def.title)) {
      assert.ok(title.length <= 24, `${id} ${language}: ${title}`);
    }
  }
});
