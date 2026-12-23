'use strict';

/**
 * The night metrics from Withings' sleep summary that this app exposes as
 * capabilities, Flow tokens and Insights logs.
 *
 * Withings reports durations in seconds and sleep efficiency as a 0-1 ratio.
 * Those are converted here once, so every consumer sees minutes and percent.
 * A field Withings did not report is passed through as null, never as zero.
 */

const secondsToMinutes = value => Math.round(value / 60);
const ratioToPercent = value => Math.round(value * 100);
const asCount = value => Math.round(value);

const SLEEP_METRICS = [
  { key: 'totalSleepMinutes', field: 'total_sleep_time', capability: 'withings_total_sleep', token: 'total_sleep', convert: secondsToMinutes },
  { key: 'awakeMinutes', field: 'wakeupduration', capability: 'withings_awake_time', token: 'awake_time', convert: secondsToMinutes },
  { key: 'wakeupCount', field: 'wakeupcount', capability: 'withings_wakeup_count', token: 'wakeup_count', convert: asCount },
  { key: 'lightSleepMinutes', field: 'lightsleepduration', capability: 'withings_light_sleep', token: 'light_sleep', convert: secondsToMinutes },
  { key: 'deepSleepMinutes', field: 'deepsleepduration', capability: 'withings_deep_sleep', token: 'deep_sleep', convert: secondsToMinutes },
  { key: 'remSleepMinutes', field: 'remsleepduration', capability: 'withings_rem_sleep', token: 'rem_sleep', convert: secondsToMinutes },
  { key: 'sleepEfficiency', field: 'sleep_efficiency', capability: 'withings_sleep_efficiency', token: 'sleep_efficiency', convert: ratioToPercent },
  { key: 'sleepLatencyMinutes', field: 'sleep_latency', capability: 'withings_sleep_latency', token: 'sleep_latency', convert: secondsToMinutes },
  { key: 'wasoMinutes', field: 'waso', capability: 'withings_waso', token: 'waso', convert: secondsToMinutes },
  { key: 'outOfBedCount', field: 'out_of_bed_count', capability: 'withings_out_of_bed_count', token: 'out_of_bed_count', convert: asCount }
];

/** The Withings fields added on top of the original summary request. */
const EXTRA_SUMMARY_FIELDS = SLEEP_METRICS.map(m => m.field);

/** Capability ids for the new metrics, in the order they are declared. */
const METRIC_CAPABILITIES = SLEEP_METRICS.map(m => m.capability);

module.exports = {
  SLEEP_METRICS,
  EXTRA_SUMMARY_FIELDS,
  METRIC_CAPABILITIES
};
