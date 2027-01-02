'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const {
  SLEEP_METRICS,
  EXTRA_SUMMARY_FIELDS,
  METRIC_CAPABILITIES
} = require('../lib/sleep-metrics');
const { readMetrics, summariseLastNight } = require('../lib/bed-state');
const { WithingsApi, WithingsError, SUMMARY_FIELDS } = require('../lib/withings-api');

const ROOT = path.join(__dirname, '..');
const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
const changelog = JSON.parse(fs.readFileSync(path.join(ROOT, '.homeychangelog.json'), 'utf8'));

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'sv', 'es', 'da', 'ru', 'pl', 'ko', 'ar'];

/**
 * The ten metrics requested in issue #2. Withings reports durations in seconds
 * and efficiency as a 0-1 ratio; the app shows minutes and percent.
 */
const EXPECTED = [
  // capability, Withings field, readMetrics key, Flow token, unit ('min', '%' or null)
  ['withings_total_sleep', 'total_sleep_time', 'totalSleepMinutes', 'total_sleep', 'min'],
  ['withings_awake_time', 'wakeupduration', 'awakeMinutes', 'awake_time', 'min'],
  ['withings_wakeup_count', 'wakeupcount', 'wakeupCount', 'wakeup_count', null],
  ['withings_light_sleep', 'lightsleepduration', 'lightSleepMinutes', 'light_sleep', 'min'],
  ['withings_deep_sleep', 'deepsleepduration', 'deepSleepMinutes', 'deep_sleep', 'min'],
  ['withings_rem_sleep', 'remsleepduration', 'remSleepMinutes', 'rem_sleep', 'min'],
  ['withings_sleep_efficiency', 'sleep_efficiency', 'sleepEfficiency', 'sleep_efficiency', '%'],
  ['withings_sleep_latency', 'sleep_latency', 'sleepLatencyMinutes', 'sleep_latency', 'min'],
  ['withings_waso', 'waso', 'wasoMinutes', 'waso', 'min'],
  ['withings_out_of_bed_count', 'out_of_bed_count', 'outOfBedCount', 'out_of_bed_count', null]
];

const SAMPLE = {
  total_sleep_time: 28320,
  wakeupduration: 660,
  wakeupcount: 1,
  lightsleepduration: 0,
  deepsleepduration: 10860,
  remsleepduration: null,
  sleep_efficiency: 0.98,
  sleep_latency: 120,
  waso: 2400,
  out_of_bed_count: 0
};

function driverOf(id) {
  return app.drivers.find(d => d.id === id);
}

// --- The mapping itself -----------------------------------------------------

test('every requested metric is mapped to one capability and one key', () => {
  assert.deepStrictEqual(
    SLEEP_METRICS.map(m => [m.capability, m.field, m.key]),
    EXPECTED.map(([capability, field, key]) => [capability, field, key])
  );
});

test('METRIC_CAPABILITIES lists exactly the ten new capabilities', () => {
  assert.deepStrictEqual(METRIC_CAPABILITIES, EXPECTED.map(e => e[0]));
});

test('readMetrics converts seconds to minutes and the ratio to percent', () => {
  const m = readMetrics(SAMPLE);

  assert.strictEqual(m.totalSleepMinutes, 472);
  assert.strictEqual(m.awakeMinutes, 11);
  assert.strictEqual(m.wakeupCount, 1);
  assert.strictEqual(m.lightSleepMinutes, 0);
  assert.strictEqual(m.deepSleepMinutes, 181);
  assert.strictEqual(m.remSleepMinutes, null);
  assert.strictEqual(m.sleepEfficiency, 98);
  assert.strictEqual(m.sleepLatencyMinutes, 2);
  assert.strictEqual(m.wasoMinutes, 40);
  assert.strictEqual(m.outOfBedCount, 0);
});

test('readMetrics keeps the three original metrics alongside the new ones', () => {
  const m = readMetrics({ ...SAMPLE, sleep_score: 81, hr_average: 56, rr_average: 13.5 });

  assert.strictEqual(m.sleepScore, 81);
  assert.strictEqual(m.heartRate, 56);
  assert.strictEqual(m.breathingRate, 13.5);
});

test('a metric Withings did not report stays null, never zero', () => {
  const m = readMetrics({});

  for (const { key } of EXPECTED.map(e => ({ key: e[2] }))) {
    assert.strictEqual(m[key], null, `${key} should be null`);
  }
  assert.strictEqual(m.sleepScore, null);
});

test('empty strings and null values are not read as zero', () => {
  const m = readMetrics({ total_sleep_time: '', waso: null, wakeupcount: undefined });

  assert.strictEqual(m.totalSleepMinutes, null);
  assert.strictEqual(m.wasoMinutes, null);
  assert.strictEqual(m.wakeupCount, null);
});

test('a real zero is kept as zero', () => {
  const m = readMetrics({ out_of_bed_count: 0, lightsleepduration: 0 });

  assert.strictEqual(m.outOfBedCount, 0);
  assert.strictEqual(m.lightSleepMinutes, 0);
});

test('readMetrics tolerates a missing data object', () => {
  const m = readMetrics(null);

  assert.strictEqual(m.totalSleepMinutes, null);
  assert.strictEqual(m.sleepScore, null);
});

test('summariseLastNight carries the new metrics for the latest night', () => {
  const night = summariseLastNight([
    { startdate: 1000, enddate: 2000, data: { sleep_score: 60 } },
    { startdate: 5000, enddate: 30000, data: SAMPLE }
  ]);

  assert.strictEqual(night.metrics.sleepScore, null);
  assert.strictEqual(night.metrics.totalSleepMinutes, 472);
  assert.strictEqual(night.metrics.sleepEfficiency, 98);
});

// --- The request to Withings ----------------------------------------------

test('the summary request asks for the original and the new fields', () => {
  assert.deepStrictEqual(EXTRA_SUMMARY_FIELDS, EXPECTED.map(e => e[1]));
});

test('getSleepSummary requests the extended field list by default', async () => {
  const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
  const seen = [];
  api._authed = async (p, params) => {
    seen.push(params.data_fields);
    return { series: [] };
  };

  await api.getSleepSummary('2026-01-01', '2026-01-02');

  assert.strictEqual(seen.length, 1);
  assert.deepStrictEqual(seen[0].split(','), [...SUMMARY_FIELDS, ...EXTRA_SUMMARY_FIELDS]);
});

test('if Withings rejects the extended field list, the original list is used', async () => {
  const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
  const seen = [];
  api._authed = async (p, params) => {
    seen.push(params.data_fields);
    if (params.data_fields.includes('wakeupcount')) {
      throw new WithingsError(293, 'invalid data field');
    }
    return { series: [{ startdate: 1, enddate: 2 }] };
  };

  const series = await api.getSleepSummary('2026-01-01', '2026-01-02');

  assert.deepStrictEqual(series, [{ startdate: 1, enddate: 2 }]);
  assert.strictEqual(seen.length, 2);
  assert.deepStrictEqual(seen[1].split(','), SUMMARY_FIELDS);
});

test('after one fallback the extended list is not retried on every call', async () => {
  const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
  const seen = [];
  api._authed = async (p, params) => {
    seen.push(params.data_fields);
    if (params.data_fields.includes('wakeupcount')) {
      throw new WithingsError(293, 'invalid data field');
    }
    return { series: [] };
  };

  await api.getSleepSummary('2026-01-01', '2026-01-02');
  await api.getSleepSummary('2026-01-03', '2026-01-04');

  assert.strictEqual(seen.length, 3, 'one failed attempt, then two base-list calls');
  assert.deepStrictEqual(seen[2].split(','), SUMMARY_FIELDS);
});

test('a rate limit is not treated as a field problem and does not fall back', async () => {
  const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
  const seen = [];
  api._authed = async (p, params) => {
    seen.push(params.data_fields);
    throw new WithingsError(429, 'HTTP 429');
  };

  await assert.rejects(() => api.getSleepSummary('2026-01-01', '2026-01-02'), WithingsError);
  assert.strictEqual(seen.length, 1);
});

test('neither is a request that timed out, nor Withings asking for fewer of them', async () => {
  for (const status of [0, 601]) {
    const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
    const seen = [];
    let failing = true;
    api._authed = async (p, params) => {
      seen.push(params.data_fields);
      if (failing) throw new WithingsError(status, 'not now');
      return { series: [] };
    };

    await assert.rejects(() => api.getSleepSummary('2026-01-01', '2026-01-02'), WithingsError);
    assert.strictEqual(seen.length, 1);
    failing = false;
    await api.getSleepSummary('2026-01-01', '2026-01-02');
    assert.deepStrictEqual(seen[1].split(','), [...SUMMARY_FIELDS, ...EXTRA_SUMMARY_FIELDS]);
  }
});

test('a refusal of both lists was not about the fields, and the next call asks for all of them', async () => {
  const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
  const seen = [];
  let failing = true;
  api._authed = async (p, params) => {
    seen.push(params.data_fields);
    if (failing) throw new WithingsError(2555, 'an error occurred');
    return { series: [] };
  };

  await assert.rejects(() => api.getSleepSummary('2026-01-01', '2026-01-02'), WithingsError);
  failing = false;
  await api.getSleepSummary('2026-01-01', '2026-01-02');
  assert.deepStrictEqual(seen.at(-1).split(','), [...SUMMARY_FIELDS, ...EXTRA_SUMMARY_FIELDS]);
});

test('the extended list is asked for again a day after it was refused', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-02T08:00:00Z') });
  const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
  const seen = [];
  let refusing = true;
  api._authed = async (p, params) => {
    seen.push(params.data_fields);
    if (refusing && params.data_fields.includes('wakeupcount')) throw new WithingsError(2555, 'an error occurred');
    return { series: [] };
  };

  await api.getSleepSummary('2026-01-01', '2026-01-02');
  refusing = false;
  t.mock.timers.setTime(Date.parse('2026-01-03T07:00:00Z'));
  await api.getSleepSummary('2026-01-02', '2026-01-03');
  assert.deepStrictEqual(seen.at(-1).split(','), SUMMARY_FIELDS);
  t.mock.timers.setTime(Date.parse('2026-01-03T09:00:00Z'));
  await api.getSleepSummary('2026-01-02', '2026-01-03');
  assert.deepStrictEqual(seen.at(-1).split(','), [...SUMMARY_FIELDS, ...EXTRA_SUMMARY_FIELDS]);
});

test('asked to, it goes for the extended list again at once', async () => {
  const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
  const seen = [];
  api._authed = async (p, params) => {
    const asked = params.data_fields.split(',').length;
    seen.push(asked);
    if (seen.length === 1) throw new WithingsError(293, 'invalid data field');
    return { series: [] };
  };

  await api.getSleepSummary('2026-01-01', '2026-01-02');
  await api.getSleepSummary('2026-01-03', '2026-01-04');
  api.askForAllFigures();
  await api.getSleepSummary('2026-01-05', '2026-01-06');

  const [all, few] = [seen[0], SUMMARY_FIELDS.length];
  assert.deepStrictEqual(seen, [all, few, few, all]);
  assert.ok(all > few);
});

test('a network failure is not swallowed by the fallback', async () => {
  const api = new WithingsApi({ clientId: 'c', clientSecret: 's' });
  const seen = [];
  api._authed = async (p, params) => {
    seen.push(params.data_fields);
    throw new TypeError('fetch failed');
  };

  await assert.rejects(() => api.getSleepSummary('2026-01-01', '2026-01-02'), TypeError);
  assert.strictEqual(seen.length, 1);
});

// --- What the user sees in Homey -------------------------------------------

test('each new capability is defined in app.json with its unit and Insights logging', () => {
  for (const [capability, , , , unit] of EXPECTED) {
    const def = app.capabilities[capability];
    assert.ok(def, `${capability} missing from app.json capabilities`);
    assert.strictEqual(def.type, 'number', capability);
    assert.strictEqual(def.getable, true, capability);
    assert.strictEqual(def.setable, false, capability);
    assert.strictEqual(def.insights, true, `${capability} should log to Insights`);

    for (const lang of LANGS) {
      assert.ok(def.title[lang], `${capability} title missing for ${lang}`);
    }

    if (unit) {
      assert.ok(def.units, `${capability} needs units`);
      for (const lang of LANGS) {
        assert.ok(def.units[lang], `${capability} units missing for ${lang}`);
      }
    } else {
      assert.strictEqual(def.units, undefined, `${capability} is a count and has no unit`);
    }
  }
});

test('the sleep analyzer driver lists every new capability', () => {
  const driver = driverOf('sleep_analyzer');
  for (const capability of METRIC_CAPABILITIES) {
    assert.ok(driver.capabilities.includes(capability), `${capability} not on the driver`);
  }
});

test('the summary Flow trigger carries a token for every new metric', () => {
  const trigger = app.flow.triggers.find(t => t.id === 'withings_summary_ready');
  const names = trigger.tokens.map(t => t.name);

  for (const [, , , token] of EXPECTED) {
    assert.ok(names.includes(token), `token ${token} missing`);
  }

  for (const token of trigger.tokens.filter(t => EXPECTED.some(e => e[3] === t.name))) {
    for (const lang of LANGS) {
      assert.ok(token.title[lang], `token ${token.name} title missing for ${lang}`);
    }
  }
});

test('the changelog has an entry for the current version in every language', () => {
  const entry = changelog[app.version];
  assert.ok(entry, `no changelog entry for ${app.version}`);
  for (const lang of LANGS) {
    assert.ok(entry[lang], `changelog ${app.version} missing ${lang}`);
  }
});
