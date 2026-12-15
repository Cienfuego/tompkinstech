import pool from './db.js';
import { checkSite } from './checks.js';
import { sendAlert } from './mailer.js';
import { pruneOldChecks } from './retention.js';
import { sendDailySummary } from './dailySummary.js';


const INTERVAL_MIN = Number(process.env.CHECK_INTERVAL_MINUTES || 5);
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000; // once a day
const CONSECUTIVE_THRESHOLD = 2; // checks must agree before we alert
const QUIET_HOURS_START = 2; // 2am local time
const QUIET_HOURS_END = 3;   // 3am local time - alerts suppressed in this window (nightly backup window)

// tracks whether a down alert has already been sent for the site's CURRENT outage streak,
// so quiet hours can suppress sending without losing track of whether one is still owed
const alertedDown = new Map();
const DAILY_SUMMARY_HOUR = 7; // 7am local
let lastSummaryDate = null;

function inQuietHours() {
  const hour = new Date().getHours();
  return hour >= QUIET_HOURS_START && hour < QUIET_HOURS_END;
}

function maybeSendDailySummary() {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  if (now.getHours() === DAILY_SUMMARY_HOUR && lastSummaryDate !== today) {
    lastSummaryDate = today;
    sendDailySummary().catch(err => console.error('daily summary failed:', err));
  }
}

async function runOnce() {
  const { rows: sites } = await pool.query('select id, name, url from sites');

  for (const site of sites) {
    const { rows: recent } = await pool.query(
      'select status from checks where site_id = $1 order by checked_at desc limit 10',
      [site.id]
    );
    let downStreak = 0;
    for (const row of recent) {
      if (row.status !== 'up') downStreak++;
      else break;
    }

    const result = await checkSite(site.url);

    await pool.query(
      `insert into checks (site_id, status, http_status, response_ms, ssl_days_remaining, error)
       values ($1, $2, $3, $4, $5, $6)`,
      [site.id, result.status, result.httpStatus, result.responseMs, result.sslDaysRemaining, result.error]
    );

    if (result.status !== 'up') {
      const newStreak = downStreak + 1;
      const alreadyAlerted = alertedDown.get(site.id) === true;

      // fire as soon as the outage is confirmed (threshold met) and not already alerted -
      // this also naturally catches an outage that started during quiet hours once the window ends
      if (newStreak >= CONSECUTIVE_THRESHOLD && !alreadyAlerted && !inQuietHours()) {
        const subject = `${site.name} is ${result.status}`;
        const body = [
          `${site.url} returned ${result.httpStatus ?? 'no response'}.`,
          result.error ? `Error: ${result.error}` : null,
          `Checked at ${new Date().toISOString()}.`
        ]
          .filter(Boolean)
          .join('\n');

        sendAlert(subject, body).catch((err) => console.error('alert email failed:', err));
        alertedDown.set(site.id, true);
      }
    } else {
      if (alertedDown.get(site.id) === true && !inQuietHours()) {
        const subject = `${site.name} is back up`;
        const body = [
          `${site.url} is responding normally again (HTTP ${result.httpStatus ?? 'unknown'}).`,
          `Checked at ${new Date().toISOString()}.`
        ].join('\n');

        sendAlert(subject, body).catch((err) => console.error('alert email failed:', err));
      }
      alertedDown.set(site.id, false);
    }

    console.log(`[${new Date().toISOString()}] ${site.name}: ${result.status}`);
  }
}

runOnce().catch((err) => console.error('check run failed:', err));
setInterval(() => {
  runOnce().catch((err) => console.error('check run failed:', err));
  maybeSendDailySummary();
}, INTERVAL_MIN * 60 * 1000);

pruneOldChecks().catch((err) => console.error('retention prune failed:', err));
setInterval(() => {
  pruneOldChecks().catch((err) => console.error('retention prune failed:', err));
}, PRUNE_INTERVAL_MS);
