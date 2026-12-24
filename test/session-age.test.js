'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { toMillis, formatAge, isSilent, SILENT_AFTER } = require('../lib/session-age');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Stands in for Homey's __(), and deliberately returns the key rather than a
 * sentence: these tests are about which key is chosen and which number goes
 * into it, not about the wording, which lives in locales/.
 */
function translate(key, tokens) {
  return tokens ? `${key}:${tokens.n}` : key;
}

// --- toMillis -------------------------------------------------------------

test('toMillis turns Withings seconds into milliseconds', () => {
  // 2026-12-24T12:06:36Z, the reading that ended the December 2026 outage.
  assert.strictEqual(toMillis(1766577996), 1766577996000);
});

test('toMillis accepts the seconds as a string', () => {
  // Withings is inconsistent about quoting its numbers across endpoints.
  assert.strictEqual(toMillis('1766577996'), 1766577996000);
});

test('toMillis returns null when the field is missing or unusable', () => {
  // A device Withings gives no reporting time for must read as unknown, never
  // as "reported at the epoch" and never as "reported just now".
  for (const value of [undefined, null, 0, -1, '', 'never', NaN, Infinity, {}]) {
    assert.strictEqual(toMillis(value), null, `${String(value)} should be null`);
  }
});

test('toMillis does not throw on a device object without the field', () => {
  const device = { type: 'Sleep Monitor', model: 'Aura Sensor V2' };
  assert.strictEqual(toMillis(device.last_session_date), null);
});

// --- formatAge ------------------------------------------------------------

test('formatAge says nothing numeric under a minute', () => {
  const now = 2_000_000_000_000;
  assert.strictEqual(formatAge(now - 1000, now, translate), 'settings.profiles_age_now');
  assert.strictEqual(formatAge(now, now, translate), 'settings.profiles_age_now');
});

test('formatAge reports minutes below an hour', () => {
  const now = 2_000_000_000_000;

  assert.strictEqual(formatAge(now - MINUTE, now, translate), 'settings.profiles_age_minute:1');
  assert.strictEqual(formatAge(now - 8 * MINUTE, now, translate), 'settings.profiles_age_minutes:8');
  // Floored, not rounded up: 59.9 minutes is still minutes.
  assert.strictEqual(formatAge(now - (HOUR - 1000), now, translate), 'settings.profiles_age_minutes:59');
});

test('formatAge switches to hours exactly at the hour', () => {
  const now = 2_000_000_000_000;

  assert.strictEqual(formatAge(now - HOUR, now, translate), 'settings.profiles_age_hour:1');
  assert.strictEqual(formatAge(now - (HOUR - 1), now, translate), 'settings.profiles_age_minutes:59');
});

test('formatAge reports hours below a day', () => {
  const now = 2_000_000_000_000;

  // The reading Thomas needs to recognise at a glance.
  assert.strictEqual(formatAge(now - 8 * HOUR, now, translate), 'settings.profiles_age_hours:8');
  assert.strictEqual(formatAge(now - 23 * HOUR, now, translate), 'settings.profiles_age_hours:23');
  // 7.9 hours is 7 hours, not 8: the unit is whole steps.
  assert.strictEqual(formatAge(now - 7.9 * HOUR, now, translate), 'settings.profiles_age_hours:7');
});

test('formatAge switches to days exactly at the day', () => {
  const now = 2_000_000_000_000;

  assert.strictEqual(formatAge(now - DAY, now, translate), 'settings.profiles_age_day:1');
  assert.strictEqual(formatAge(now - (DAY - 1), now, translate), 'settings.profiles_age_hours:23');
  assert.strictEqual(formatAge(now - 2 * DAY, now, translate), 'settings.profiles_age_days:2');
  assert.strictEqual(formatAge(now - 40 * DAY, now, translate), 'settings.profiles_age_days:40');
});

test('formatAge returns null for a device with no reporting time', () => {
  assert.strictEqual(formatAge(null, 2_000_000_000_000, translate), null);
  assert.strictEqual(formatAge(undefined, 2_000_000_000_000, translate), null);
});

test('formatAge never produces a negative age', () => {
  // Withings timestamps have run ahead of the Homey's clock before; "in -3
  // minutes" would make the reading look broken rather than fresh.
  const now = 2_000_000_000_000;
  assert.strictEqual(formatAge(now + 3 * MINUTE, now, translate), 'settings.profiles_age_now');
});

// --- isSilent -------------------------------------------------------------

test('isSilent states two days of silence and nothing sooner', () => {
  const now = 2_000_000_000_000;

  assert.strictEqual(SILENT_AFTER, 2 * DAY);
  // A single night away must not trip it, which is why the threshold is two
  // days and not one.
  assert.strictEqual(isSilent(now - 8 * HOUR, now), false);
  assert.strictEqual(isSilent(now - 36 * HOUR, now), false);
  assert.strictEqual(isSilent(now - (2 * DAY - 1), now), false);
  assert.strictEqual(isSilent(now - 2 * DAY, now), true);
  assert.strictEqual(isSilent(now - 9 * DAY, now), true);
});

test('isSilent claims nothing when there is no reporting time', () => {
  // Unknown is not silence: the page says it does not know instead.
  assert.strictEqual(isSilent(null, 2_000_000_000_000), false);
  assert.strictEqual(isSilent(undefined, 2_000_000_000_000), false);
});

// --- locales --------------------------------------------------------------

test('every key formatAge can return exists in all thirteen locales', () => {
  const fs = require('node:fs');
  const path = require('node:path');

  const now = 2_000_000_000_000;
  // Walk one age per branch and collect the keys actually asked for, so the
  // list cannot drift away from the code the way a hand-written one would.
  const asked = new Set();
  const collect = key => { asked.add(key); return key; };
  for (const age of [0, MINUTE, 8 * MINUTE, HOUR, 8 * HOUR, DAY, 2 * DAY]) {
    formatAge(now - age, now, collect);
  }
  asked.add('settings.profiles_reported');
  asked.add('settings.profiles_reported_never');
  asked.add('settings.profiles_silent');

  assert.strictEqual(asked.size, 10);

  const dir = path.join(__dirname, '..', 'locales');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
  assert.strictEqual(files.length, 13);

  for (const file of files) {
    const strings = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));

    for (const key of asked) {
      const value = key.split('.').reduce((node, part) => (node ? node[part] : undefined), strings);
      assert.strictEqual(typeof value, 'string', `${file} is missing ${key}`);
      assert.ok(value.length, `${file} has an empty ${key}`);
      // No em dash anywhere in user-facing text, in any language.
      assert.ok(!value.includes('\u2014'), `${file} has an em dash in ${key}`);
    }

    // Every counted age must carry its number through to the screen.
    for (const key of ['profiles_age_minute', 'profiles_age_minutes', 'profiles_age_hour',
      'profiles_age_hours', 'profiles_age_day', 'profiles_age_days']) {
      assert.ok(strings.settings[key].includes('__n__'), `${file} drops __n__ from ${key}`);
    }
  }
});

test('the Norwegian wording keeps its Norwegian letters', () => {
  const strings = require('../locales/no.json');

  assert.strictEqual(strings.settings.profiles_age_days, '__n__ døgn siden');
  assert.match(strings.settings.profiles_silent, /døgn/);
});
