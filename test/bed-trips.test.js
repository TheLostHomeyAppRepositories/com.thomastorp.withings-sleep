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

const { tripsFromEvents } = require('../lib/bed-state');
const manifest = require('../app.json');

const TRIPS = 'withings_bed_trips';
const at = (day, hour, minute) => Date.UTC(2026, 11, day, hour, minute);

// Real sequences from a mat, true for into bed and false for out of it.
const QUIET_THEN_ONE = [[true, at(26, 15, 46)], [false, at(26, 15, 48)], [true, at(26, 23, 37)], [false, at(27, 6, 26)], [true, at(27, 6, 32)]];
const TWO_TRIPS = [[true, at(25, 1, 22)], [false, at(25, 1, 37)], [true, at(25, 1, 48)], [false, at(25, 2, 11)], [true, at(25, 3, 6)], [false, at(25, 14, 32)]];

const keys = events => events.map(([inBed, ms]) => `${inBed ? 50 : 51}:1:mat:${ms / 1000}`);

function makeDevice({ caps = {}, store = {} } = {}) {
  const card = { trigger: async () => {} };
  return Object.assign(new SleepAnalyzerDevice(), {
    caps: { ...caps },
    store: { ...store },
    homey: {
      __: key => key,
      clock: { getTimezone: () => 'Europe/Oslo' },
      setTimeout: () => ({}),
      clearTimeout: () => {}
    },
    driver: { bedInTrigger: card, bedOutTrigger: card },
    log() {},
    error(err) { throw err; },
    getSetting: () => null,
    getCapabilityValue(id) { return this.caps[id] ?? null; },
    async setCapabilityValue(id, value) { this.caps[id] = value; },
    getStoreValue(key) { return this.store[key]; },
    async setStoreValue(key, value) { this.store[key] = value; }
  });
}

/** Hand every event to the webhook handler at once, as after an outage. */
async function deliver(device, events) {
  for (const [inBed, ms] of events) {
    device._onWebhookMessage({ body: { appli: inBed ? 50 : 51, userid: 1, deviceid: 'mat', startdate: ms / 1000 } });
    // lastEventMs is written in the queue, so let the queue drain only at the end.
  }
  await device._bedEvents;
  return device;
}

async function replay(events, options) {
  const device = makeDevice(options);
  const seen = [];
  for (const [inBed, ms] of events) {
    await device._setBedState(inBed, ms);
    seen.push(device.caps[TRIPS]);
  }
  return seen;
}

test('a trip counts on the way back, and a new night starts at zero', async () => {
  assert.deepStrictEqual(await replay(QUIET_THEN_ONE), [0, 0, 0, 0, 1]);
});

test('two trips count as two, and getting up for the day adds nothing', async () => {
  assert.deepStrictEqual(await replay(TWO_TRIPS), [0, 0, 1, 1, 2, 2]);
});

test('an hour away is still a trip, a minute more is a new night', async () => {
  const start = at(27, 1, 0);
  const away = minutes => [[true, start], [false, start + 3600000], [true, start + 3600000 + minutes * 60000]];
  assert.strictEqual((await replay(away(60))).at(-1), 1);
  assert.strictEqual((await replay(away(61))).at(-1), 0);
});

test('a bed-in that never arrived costs one trip, not the whole count', async () => {
  const night = [[true, at(26, 23, 0)], [false, at(27, 1, 0)], [true, at(27, 1, 5)], [false, at(27, 3, 0)], [false, at(27, 5, 0)], [true, at(27, 5, 5)]];
  assert.strictEqual(tripsFromEvents(keys(night)), 2);

  const device = await deliver(makeDevice(), night);
  assert.strictEqual(device.caps[TRIPS], 2);
});

test('events delivered in the same instant are handled one at a time', async () => {
  const device = await deliver(makeDevice(), QUIET_THEN_ONE);
  assert.strictEqual(device.caps[TRIPS], 1);
  assert.strictEqual(device.caps.withings_in_bed, true);
});

test('a missed morning bed-out does not carry last night into tonight', () => {
  const missed = [[true, at(25, 23, 0)], [false, at(26, 3, 0)], [true, at(26, 3, 5)], [true, at(26, 23, 0)]];
  assert.strictEqual(tripsFromEvents(keys(missed)), 0);
});

test('a restart just after getting up does not invent a return', async () => {
  const out = Date.now() - 2 * 60000;
  const poll = async enddate => {
    const device = makeDevice({ caps: { withings_in_bed: false, [TRIPS]: 1 }, store: { stateSince: out, lastBedOutMs: out } });
    device.api = { getSleepSeries: async () => [{ enddate }] };
    device.setAvailable = async () => {};
    await device._poll();
    return device.caps;
  };

  assert.deepStrictEqual(await poll(Math.floor(out / 1000)), { withings_in_bed: false, [TRIPS]: 1 });
  const back = await poll(Math.floor(out / 1000) + 90);
  assert.strictEqual(back.withings_in_bed, true);
  assert.strictEqual(back[TRIPS], 2);
});

test('hearing the same state twice does not count twice', async () => {
  const back = QUIET_THEN_ONE.at(-1);
  assert.strictEqual((await replay([...QUIET_THEN_ONE, [true, back[1] + 60000]])).at(-1), 1);
});

test('a return discovered after a restart still counts', async () => {
  const device = makeDevice({ caps: { withings_in_bed: false, [TRIPS]: 1 }, store: { stateSince: at(27, 3, 0) } });
  await device._setBedState(true, at(27, 3, 10), { silent: true });
  assert.strictEqual(device.caps[TRIPS], 2);
});

test('a newly paired device does not count its first bed-in as a trip', async () => {
  const device = makeDevice({ store: { stateSince: at(27, 21, 0) } });
  await device._setBedState(true, at(27, 21, 5));
  assert.strictEqual(device.caps[TRIPS], 0);
});

test('the remembered events give the same answer as living through them', () => {
  assert.strictEqual(tripsFromEvents(keys(QUIET_THEN_ONE)), 1);
  assert.strictEqual(tripsFromEvents(keys(TWO_TRIPS)), 2);
  assert.strictEqual(tripsFromEvents([]), null);
  assert.strictEqual(tripsFromEvents(undefined), null);
});

test('an update fills the tile once and never overwrites a live count', async () => {
  const fresh = makeDevice({ store: { seenEvents: keys(QUIET_THEN_ONE) } });
  await fresh._seedBedTrips();
  assert.strictEqual(fresh.caps[TRIPS], 1);

  const live = makeDevice({ caps: { [TRIPS]: 0 }, store: { seenEvents: keys(TWO_TRIPS) } });
  await live._seedBedTrips();
  assert.strictEqual(live.caps[TRIPS], 0);
});

test('the two counts cannot be mistaken for each other in any language', () => {
  const ours = manifest.capabilities[TRIPS];
  const theirs = manifest.capabilities.withings_out_of_bed_count;
  assert.ok(manifest.drivers.find(d => d.id === 'sleep_analyzer').capabilities.includes(TRIPS));
  assert.strictEqual(ours.insights, true);
  for (const language of Object.keys(manifest.name)) {
    assert.ok(ours.title[language], language);
    assert.ok(!ours.title[language].includes('Withings'), language);
    assert.match(ours.title[language], /\(.+\)$/, language);
    assert.ok(theirs.title[language].includes('Withings'), language);
  }
});
