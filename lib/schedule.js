'use strict';

/**
 * Calculate the next time of a daily job in local time. Changes of daylight saving time are respected.
 *
 * @param {string} time - Time as HH:mm or HH:mm:ss
 * @param {Date} now - Start of the search
 * @returns {Date | null} Next time or null if the time is invalid
 */
function nextDailyTime(time, now) {
    const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(time).trim());
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
        return null;
    }
    const next = new Date(now);
    next.setHours(Number(match[1]), Number(match[2]), 0, 0);
    if (next.getTime() <= now.getTime()) {
        next.setDate(next.getDate() + 1);
        next.setHours(Number(match[1]), Number(match[2]), 0, 0);
    }
    return next;
}

/**
 * Calculate the pause after failed attempts. The pause doubles with every failure. Jobs with a long interval are
 * repeated much earlier than their interval, so a short interruption does not cost a whole day.
 *
 * @param {number} interval - Regular interval in milliseconds
 * @param {number} fails - Number of consecutive failures, at least 1
 * @returns {number} Pause in milliseconds
 */
function retryPause(interval, fails) {
    const first = Math.min(interval, 60_000);
    const longest = Math.min(Math.max(interval, 120_000), 60 * 60_000);
    return Math.min(first * 2 ** Math.min(fails - 1, 20), longest);
}

module.exports = { nextDailyTime, retryPause };
