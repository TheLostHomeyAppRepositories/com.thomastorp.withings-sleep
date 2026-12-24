'use strict';

/**
 * When a Withings device last reported in, and how long ago that was.
 *
 * This exists because of a two-day outage in December 2026 where every signal
 * the app could show looked healthy: the subscriptions were in place, Withings'
 * own callback probes reached the Homey, and not a line of the webhook path had
 * changed. The mat had simply stopped reporting to Withings at all, and the one
 * field that said so, `last_session_date` from getdevice, was never read.
 *
 * Kept apart from api.js so the arithmetic can be tested without a Homey.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Two days of silence is stated as a fact, nothing more. A mat in daily use
 * reports at least once a night, so the threshold does not trip over a single
 * night away, and staying under it is never reported as good news: the whole
 * point of this screen is to show the number and let the reader judge it.
 */
const SILENT_AFTER = 2 * DAY;

/**
 * Withings counts in seconds since the epoch; everything else here counts in
 * milliseconds. A missing or unusable field becomes null rather than a guess,
 * because "we do not know when" and "it reported just now" must never look
 * the same on screen.
 */
function toMillis(seconds) {
  const n = typeof seconds === 'string' ? Number(seconds) : seconds;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1000);
}

/**
 * How long ago, in words: minutes below an hour, hours below a day, then days.
 * The question being answered is "is this thing still reporting", and no one
 * needs "2 days 7 hours" to answer it, so each unit is floored to whole steps.
 *
 * `translate` is Homey's __() passed in, which keeps this function free of both
 * the DOM and the Homey runtime.
 */
function formatAge(ms, now, translate) {
  if (ms === null || ms === undefined) return null;

  // A clock that disagrees with Withings must not produce a negative age.
  const age = Math.max(0, now - ms);

  if (age < MINUTE) return translate('settings.profiles_age_now');

  if (age < HOUR) {
    const n = Math.floor(age / MINUTE);
    return translate(n === 1 ? 'settings.profiles_age_minute' : 'settings.profiles_age_minutes', { n: String(n) });
  }

  if (age < DAY) {
    const n = Math.floor(age / HOUR);
    return translate(n === 1 ? 'settings.profiles_age_hour' : 'settings.profiles_age_hours', { n: String(n) });
  }

  const n = Math.floor(age / DAY);
  return translate(n === 1 ? 'settings.profiles_age_day' : 'settings.profiles_age_days', { n: String(n) });
}

/** Whether the device has been silent long enough to be worth saying so. */
function isSilent(ms, now) {
  if (ms === null || ms === undefined) return false;
  return now - ms >= SILENT_AFTER;
}

module.exports = { toMillis, formatAge, isSilent, SILENT_AFTER, MINUTE, HOUR, DAY };
