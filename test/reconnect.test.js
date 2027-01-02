'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const manifest = require('../app.json');
const english = require('../locales/en.json');
const { WithingsApi } = require('../lib/withings-api');
const { lastAliveMs } = require('../lib/bed-state');

// The homey module only exists on a Homey.
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return { App: class {}, Device: class {} };
  return originalLoad.call(this, request, ...rest);
};
const WithingsSleepApp = require('../app');
const SleepAnalyzer = require('../drivers/sleep_analyzer/device');
Module._load = originalLoad;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const LANGUAGES = ['en', 'no', 'nl', 'de', 'fr', 'it', 'sv', 'es', 'da', 'ru', 'pl', 'ko', 'ar'];
const BUTTONS = ['button.set_in_bed', 'button.set_out_of_bed'];

const at = clock => Date.parse(`2026-11-03T${clock}:00+01:00`);

/**
 * A Homey whose power and internet can be switched off, running the real app and
 * the real device. Time only passes when the test says so, and everything a
 * device keeps through a restart is kept here too.
 */
function makeHome(t, { now = at('12:00'), configured = true } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now });

  const home = {
    online: true,
    withingsStatus: null,
    webhooks: 0,
    subscribeCalls: [],
    flows: [],
    warning: null,
    listeners: {},
    capabilities: new Set(manifest.drivers[0].capabilities),
    options: {},
    values: {},
    store: { userId: 'user', stateSince: now, scope: 'user.sleepevents' },
    timers: []
  };

  const settle = async () => {
    for (let i = 0; i < 40; i += 1) await new Promise(resolve => setImmediate(resolve));
  };

  const addTimer = (fn, ms, every) => {
    const timer = { fn, due: Date.now() + ms, every };
    home.timers.push(timer);
    return timer;
  };
  const dropTimer = timer => { home.timers = home.timers.filter(other => other !== timer); };

  const answer = value => async () => {
    if (!home.online) throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { status: undefined });
    return value;
  };
  t.mock.method(WithingsApi.prototype, 'getDevices', answer([{ type: 'Sleep Monitor', deviceid: 'mat' }]));
  t.mock.method(WithingsApi.prototype, 'getSleepSummary', answer([]));
  t.mock.method(WithingsApi.prototype, 'getSleepSeries', answer([]));
  t.mock.method(WithingsApi.prototype, 'listSubscriptions', answer([{}]));
  t.mock.method(WithingsApi.prototype, 'ensureSubscriptions', async (url, applis, { force } = {}) => {
    home.subscribeCalls.push({ force: Boolean(force) });
    if (!home.online) throw new Error('getaddrinfo ENOTFOUND');
    if (home.withingsStatus) throw Object.assign(new Error('refused'), { status: home.withingsStatus });
    return [];
  });

  home.start = async () => {
    const homey = {
      __: (key, tokens = {}) => key.split('.').reduce((node, part) => node[part], english)
        .replace(/__(\w+)__/g, (match, name) => tokens[name]),
      i18n: { getLanguage: () => 'en' },
      clock: { getTimezone: () => 'Europe/Oslo' },
      setTimeout: (fn, ms) => addTimer(fn, ms),
      setInterval: (fn, ms) => addTimer(fn, ms, ms),
      clearTimeout: dropTimer,
      clearInterval: dropTimer,
      cloud: {
        getHomeyId: async () => 'homey-id',
        createWebhook: async () => {
          if (!home.online) throw new Error('getaddrinfo ENOTFOUND');
          home.webhooks += 1;
          return { on: (name, fn) => { home.deliver = fn; } };
        }
      }
    };

    const app = new WithingsSleepApp();
    app.homey = homey;
    app._config = key => (configured ? { WEBHOOK_ID: 'id', WEBHOOK_SECRET: 'secret' }[key] : undefined);
    app.log = () => {};
    app.error = () => {};
    homey.app = app;

    const flow = name => ({ trigger: async () => { home.flows.push(name); } });
    const device = new SleepAnalyzer();
    Object.assign(device, {
      homey,
      log: () => {},
      error: () => {},
      driver: {
        manifest: manifest.drivers[0],
        bedInTrigger: flow('in'),
        bedOutTrigger: flow('out'),
        subscriptionLostTrigger: flow('lost'),
        reauthorizeTrigger: flow('reauthorize')
      },
      getData: () => ({ id: 'user' }),
      getStore: () => home.store,
      getSetting: key => ({ poll_interval_seconds: 60, bed_freshness_seconds: 60 }[key] ?? null),
      getStoreValue: key => home.store[key],
      setStoreValue: async (key, value) => { home.store[key] = value; },
      unsetStoreValue: async key => { delete home.store[key]; },
      hasCapability: id => home.capabilities.has(id),
      addCapability: async id => { home.capabilities.add(id); },
      removeCapability: async id => { home.capabilities.delete(id); },
      getCapabilityOptions: id => {
        if (!home.options[id]) throw new Error('Invalid Capability Options');
        return home.options[id];
      },
      setCapabilityOptions: async (id, options) => { home.options[id] = options; },
      registerCapabilityListener: (id, fn) => { home.listeners[id] = fn; },
      getCapabilityValue: key => home.values[key] ?? null,
      setCapabilityValue: async (key, value) => { home.values[key] = value; },
      setWarning: async message => { home.warning = message; },
      unsetWarning: async () => { home.warning = null; },
      setAvailable: async () => {},
      setUnavailable: async () => {}
    });

    home.device = device;
    await device.onInit();
    await settle();
  };

  /** Lets time pass, running whatever falls due on the way. */
  home.wait = async ms => {
    const end = Date.now() + ms;
    for (;;) {
      const next = home.timers.filter(timer => timer.due <= end).sort((a, b) => a.due - b.due)[0];
      if (!next) break;
      // The clock can have been put right in the meantime. It never goes back.
      t.mock.timers.setTime(Math.max(Date.now(), next.due));
      if (next.every) next.due += next.every;
      else dropTimer(next);
      next.fn();
      await settle();
    }
    t.mock.timers.setTime(end);
  };
  home.waitUntil = clock => home.wait(at(clock) - Date.now());

  /** Nothing runs and nothing is delivered, and the clock moves on. */
  home.powerCut = () => {
    home.timers = [];
    home.deliver = null;
    home.warning = null;
  };
  home.passWithoutPower = clock => t.mock.timers.setTime(at(clock));

  /** What Withings sends. Lost when nothing is listening. */
  home.bedEvent = async inBed => {
    if (!home.deliver) return;
    home.deliver({ body: { userid: 'user', deviceid: 'mat', appli: inBed ? 50 : 51, date: Math.floor(Date.now() / 1000) } });
    await settle();
  };

  home.press = async id => {
    await home.listeners[id](true);
    await settle();
  };

  home.retries = () => home.timers.filter(timer => !timer.every && timer.due - Date.now() <= 30 * MINUTE).length;

  return home;
}

test('the night of the power cut, from the lost event to getting up', async t => {
  const home = makeHome(t, { now: at('01:00') });
  home.store.stateSince = at('01:00') - 6 * 60 * MINUTE;
  home.values.withings_in_bed = false;
  home.values.withings_time_out_of_bed = 6 * 60;
  await home.start();
  assert.equal(home.warning, null);
  await home.waitUntil('03:30');

  // The power goes. Homey is back after eight minutes, the internet is not.
  home.powerCut();
  home.online = false;
  home.passWithoutPower('03:38');
  await home.start();
  assert.equal(home.values.withings_subscription_ok, false);
  assert.match(home.warning, /^Homey is not told when someone gets into or out of bed right now/);

  await home.waitUntil('04:00');
  await home.bedEvent(true);
  assert.equal(home.values.withings_in_bed, false, 'nothing was listening');

  // No restart of the app: it finds its own way back.
  await home.waitUntil('04:20');
  home.online = true;
  await home.waitUntil('04:51');
  assert.equal(home.values.withings_subscription_ok, true);
  assert.match(home.warning, /^Homey got no bed notifications from Nov 3, 03:30 to Nov 3, 04:\d\d, so the bed status may be wrong\./);
  assert.deepEqual(home.flows, []);

  await home.press('button.set_in_bed');
  assert.equal(home.values.withings_in_bed, true);
  assert.equal(home.warning, null);
  assert.deepEqual(home.flows, ['in']);
  assert.equal(home.subscribeCalls.at(-1).force, true, 'the button also renews the connection');

  await home.waitUntil('08:30');
  await home.bedEvent(false);
  assert.equal(home.values.withings_in_bed, false);
  assert.deepEqual(home.flows, ['in', 'out']);
});

test('the internet coming back during the first ten minutes is noticed within half a minute', async t => {
  const home = makeHome(t);
  home.online = false;
  await home.start();
  await home.wait(8 * MINUTE + 10 * SECOND);
  assert.equal(home.webhooks, 0);

  home.online = true;
  await home.wait(30 * SECOND);
  assert.equal(home.webhooks, 1);
  assert.equal(home.values.withings_subscription_ok, true);

  await home.bedEvent(true);
  assert.deepEqual(home.flows, ['in']);
});

test('without internet the attempts thin out but never stop', async t => {
  const home = makeHome(t);
  home.online = false;
  await home.start();

  const attempts = async ms => {
    const before = setup.mock.callCount();
    await home.wait(ms);
    return setup.mock.callCount() - before;
  };
  const setup = t.mock.method(home.device, '_setupWebhook');

  assert.equal(await attempts(10 * MINUTE), 20);
  assert.ok(await attempts(60 * MINUTE) <= 6);
  assert.ok(await attempts(120 * MINUTE) >= 4);
  assert.equal(home.subscribeCalls.length, 0, 'Withings is not asked while nothing can be delivered');
});

test('Withings failing with the webhook in place is asked again, calmly', async t => {
  const home = makeHome(t);
  home.withingsStatus = 503;
  await home.start();
  assert.equal(home.values.withings_subscription_ok, false);
  assert.equal(home.warning, english.error.subscription_degraded);

  const before = home.subscribeCalls.length;
  await home.wait(10 * MINUTE);
  assert.ok(home.subscribeCalls.length - before <= 3);

  home.withingsStatus = null;
  await home.wait(10 * MINUTE);
  assert.equal(home.values.withings_subscription_ok, true);
  assert.equal(home.warning, null);
});

test('after a long wait for the webhook, a failing Withings is not left for half an hour', async t => {
  const home = makeHome(t);
  home.online = false;
  await home.start();
  await home.wait(8 * MINUTE);

  home.online = true;
  home.withingsStatus = 503;
  await home.wait(30 * SECOND);
  home.withingsStatus = null;
  await home.wait(MINUTE);
  assert.equal(home.values.withings_subscription_ok, true);
});

test('overlapping checks leave one attempt waiting, not several', async t => {
  const home = makeHome(t);
  home.online = false;
  await home.start();
  await Promise.all([1, 2, 3].map(() => home.device.renewSubscriptions()));
  assert.equal(home.retries(), 1);
});

test('an authorization only the user can renew is not retried', async t => {
  const home = makeHome(t);
  home.withingsStatus = 401;
  await home.start();
  assert.equal(home.retries(), 0);
});

test('without webhook config there is nothing to reconnect and nothing to doubt', async t => {
  const home = makeHome(t, { configured: false });
  await home.start();
  await home.wait(20 * MINUTE);
  assert.equal(home.retries(), 0);
  assert.equal(home.warning, null);
  assert.equal(home.store.silentSinceMs, undefined);
});

test('a stopped device drops the waiting attempt and plans no new one', async t => {
  const home = makeHome(t);
  home.online = false;
  await home.start();
  await home.device.onUninit();
  assert.equal(home.timers.length, 0);

  home.online = true;
  assert.equal(await home.device.renewSubscriptions(), false);
  assert.equal(home.timers.length, 0);
  assert.equal(home.webhooks, 0);
});

test('a device stopped in the middle of an attempt plans no new one either', async t => {
  const home = makeHome(t);
  await home.start();
  home.withingsStatus = 503;
  const attempt = home.device.renewSubscriptions();
  await home.device.onUninit();
  await attempt;
  assert.equal(home.timers.length, 0);
});

test('a plain restart is no reason for a message', async t => {
  const home = makeHome(t);
  await home.start();
  await home.wait(60 * MINUTE);

  home.powerCut();
  home.passWithoutPower('13:03');
  await home.start();
  assert.equal(home.warning, null);
});

test('a router a little behind Homey is no reason for one either', async t => {
  const home = makeHome(t);
  home.online = false;
  await home.start();
  await home.wait(4 * MINUTE);
  assert.equal(home.warning, null);
});

test('a real bed event settles the doubt', async t => {
  const home = makeHome(t);
  await home.start();
  home.powerCut();
  home.passWithoutPower('12:30');
  await home.start();
  assert.match(home.warning, /^Homey got no bed notifications/);

  await home.bedEvent(true);
  assert.equal(home.warning, null);
  assert.equal(home.values.withings_in_bed, true);
  assert.deepEqual(home.flows, ['in']);
});

test('the doubt outlives a restart of the app, and the first gap still counts', async t => {
  const home = makeHome(t);
  await home.start();
  home.powerCut();
  home.passWithoutPower('12:30');
  await home.start();

  home.powerCut();
  home.passWithoutPower('12:32');
  await home.start();
  assert.match(home.warning, /from Nov 3, 12:00 to Nov 3, 12:30,/);

  home.powerCut();
  home.passWithoutPower('13:30');
  await home.start();
  assert.match(home.warning, /from Nov 3, 12:00 to Nov 3, 13:30,/);
});

test('what is wrong now is said before what may have been missed', async t => {
  const home = makeHome(t);
  await home.start();
  home.powerCut();
  home.passWithoutPower('12:30');
  await home.start();
  assert.match(home.warning, /^Homey got no bed notifications/);

  home.withingsStatus = 503;
  await home.device.renewSubscriptions();
  assert.equal(home.warning, english.error.subscription_degraded);

  home.withingsStatus = null;
  await home.wait(2 * MINUTE);
  assert.match(home.warning, /^Homey got no bed notifications/);
});

test('an app restarted again before it got to listen remembers the whole gap', async t => {
  const home = makeHome(t);
  await home.start();
  await home.wait(10 * MINUTE);

  home.powerCut();
  home.online = false;
  home.passWithoutPower('12:20');
  await home.start();
  await home.wait(20 * MINUTE);

  home.powerCut();
  home.passWithoutPower('12:41');
  await home.start();
  home.online = true;
  await home.wait(MINUTE);
  assert.match(home.warning, /from Nov 3, 12:10 to Nov 3, 12:4\d,/);
});

test('a clock that is behind until the internet is back does not hide the gap', async t => {
  const home = makeHome(t);
  await home.start();
  await home.wait(10 * MINUTE);

  home.powerCut();
  home.online = false;
  home.passWithoutPower('11:00');
  await home.start();
  assert.equal(home.warning, null);

  home.passWithoutPower('13:00');
  home.online = true;
  await home.wait(MINUTE);
  assert.match(home.warning, /from Nov 3, 12:10 to Nov 3, 13:0\d,/);
});

test('pressing the button that matches the status starts no Flows but settles the doubt', async t => {
  const home = makeHome(t);
  home.values.withings_in_bed = true;
  await home.start();
  home.powerCut();
  home.passWithoutPower('12:30');
  await home.start();

  await home.press('button.set_in_bed');
  assert.equal(home.warning, null);
  assert.deepEqual(home.flows, []);
  assert.equal(home.subscribeCalls.at(-1).force, true);
});

test('the other button empties the bed and starts the Flows for getting up', async t => {
  const home = makeHome(t);
  home.values.withings_in_bed = true;
  await home.start();
  await home.press('button.set_out_of_bed');
  assert.equal(home.values.withings_in_bed, false);
  assert.deepEqual(home.flows, ['out']);
});

test('a correction without internet keeps saying that nothing is heard', async t => {
  const home = makeHome(t);
  await home.start();
  home.powerCut();
  home.online = false;
  home.passWithoutPower('12:30');
  await home.start();

  await home.press('button.set_in_bed');
  assert.equal(home.values.withings_in_bed, true);
  assert.deepEqual(home.flows, ['in']);
  assert.match(home.warning, /^Homey is not told/);

  // Everything up to the correction is settled, so only what follows can be in doubt.
  home.online = true;
  await home.wait(2 * MINUTE);
  assert.equal(home.warning, null);
});

test('the last-event tile shows deliveries only, not corrections', async t => {
  const home = makeHome(t);
  await home.start();
  await home.press('button.set_in_bed');
  assert.equal(home.values.withings_last_bed_event, undefined);
  assert.equal(home.store.lastEventMs, undefined);
});

test('a device paired before the buttons existed gets them, as maintenance actions', async t => {
  const home = makeHome(t);
  for (const id of BUTTONS) home.capabilities.delete(id);
  await home.start();

  for (const id of BUTTONS) {
    assert.ok(home.capabilities.has(id));
    assert.equal(home.options[id].maintenanceAction, true);
    assert.equal(home.options[id].title.no, manifest.drivers[0].capabilitiesOptions[id].title.no);
    assert.equal(typeof home.listeners[id], 'function');
  }
});

test('the time the app last ran is read off the running counter', () => {
  const stateSinceMs = at('08:00');
  const base = { stateSinceMs, minutesInBed: 30, minutesOutOfBed: 90 };
  assert.equal(lastAliveMs({ ...base, inBed: true }), at('08:30'));
  assert.equal(lastAliveMs({ ...base, inBed: false }), at('09:30'));
  assert.equal(lastAliveMs({ ...base, inBed: null }), at('09:30'));
  assert.equal(lastAliveMs({ ...base, inBed: false, minutesOutOfBed: 0 }), stateSinceMs);
  assert.equal(lastAliveMs({ ...base, inBed: false, minutesOutOfBed: null }), null);
  assert.equal(lastAliveMs({ ...base, stateSinceMs: null }), null);
});

test('the buttons sit under maintenance and name the status and the Flow card as Homey shows them', () => {
  const driver = manifest.drivers[0];
  const status = driver.capabilitiesOptions.withings_in_bed;
  const card = id => manifest.flow.triggers.find(trigger => trigger.id === id).title;
  const expected = {
    'button.set_in_bed': [status.titleTrue, card('withings_bed_in')],
    'button.set_out_of_bed': [status.titleFalse, card('withings_bed_out')]
  };

  for (const [id, [words, cardTitle]] of Object.entries(expected)) {
    const options = driver.capabilitiesOptions[id];
    assert.ok(driver.capabilities.includes(id));
    assert.equal(options.maintenanceAction, true);
    for (const language of LANGUAGES) {
      assert.ok(options.title[language].includes(words[language]), `${id} title ${language}`);
      assert.ok(options.desc[language].includes(cardTitle[language]), `${id} desc ${language}`);
    }
  }
});

test('the messages on the device exist in every language, with both times', () => {
  for (const language of LANGUAGES) {
    const { error } = require(`../locales/${language}.json`);
    assert.ok(error.not_listening, language);
    assert.match(error.events_missed, /__from__/, language);
    assert.match(error.events_missed, /__to__/, language);
    if (language !== 'en') {
      assert.notEqual(error.not_listening, english.error.not_listening, language);
      assert.notEqual(error.events_missed, english.error.events_missed, language);
    }
  }
});
