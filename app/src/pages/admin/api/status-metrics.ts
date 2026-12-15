import type { APIRoute } from 'astro';
import pool from '../../../lib/db';

export const prerender = false;

const CHECK_INTERVAL_MINUTES = 5; // keep in sync with worker/src/index.js and worker/src/metrics.js

async function getTodayTimeline() {
  const { rows: sites } = await pool.query('select id, name from sites order by name');

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const dayStartMs = startOfDay.getTime();
  const minutesSince = (d) => Math.max(0, Math.round((new Date(d).getTime() - dayStartMs) / 60000));

  const result = [];
  for (const site of sites) {
    const { rows: checks } = await pool.query(
      `select status, checked_at from checks
       where site_id = $1 and checked_at >= $2
       order by checked_at asc`,
      [site.id, startOfDay]
    );

    const segments = [];
    if (checks.length === 0) {
      segments.push({ status: 'good', start: 0, end: 1440 });
    } else {
      let currentStatus = checks[0].status;
      let segStart = 0;
      checks.forEach((row) => {
        const t = minutesSince(row.checked_at);
        if (row.status !== currentStatus) {
          segments.push({ status: currentStatus, start: segStart, end: t });
          currentStatus = row.status;
          segStart = t;
        }
      });
      segments.push({ status: currentStatus, start: segStart, end: 1440 });
    }

    result.push({ site: site.name, segments });
  }
  return result;
}

async function getDailyDowntimeTrend(days = 14) {
  const { rows: sites } = await pool.query('select id, name from sites order by name');

  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (days - 1));

  const dates = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(since);
    d.setDate(d.getDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  const trend = {};
  for (const site of sites) {
    const { rows } = await pool.query(
       `select date_trunc('day', checked_at AT TIME ZONE 'America/New_York') as day, count(*) as down_checks
       from checks
       where site_id = $1 and checked_at >= $2 and status != 'up'
       group by day`,
      [site.id, since]
    );
    const byDay = Object.fromEntries(rows.map((r) => [r.day.toISOString().slice(0, 10), Number(r.down_checks)]));
    trend[site.name] = dates.map((d) => (byDay[d] || 0) * CHECK_INTERVAL_MINUTES);
  }

  return { dates, sites: Object.keys(trend), trend };
}

export const GET: APIRoute = async () => {
  const [timeline, trend] = await Promise.all([getTodayTimeline(), getDailyDowntimeTrend(14)]);
  return new Response(JSON.stringify({ timeline, trend }), {
    headers: { 'Content-Type': 'application/json' }
  });
};
