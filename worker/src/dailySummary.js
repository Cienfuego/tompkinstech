import pool from './db.js';
import { sendAlert } from './mailer.js';
import { getTodayTimeline, getDailyDowntimeTrend } from './metrics.js';

const STATUS_COLOR = { good: '#1f9d55', warning: '#b7791f', critical: '#c53030' };
const STATUS_LABEL = { good: 'Operational', warning: 'Degraded', critical: 'Down' };

function fmtDuration(mins) {
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export async function buildDailySummary() {
  const { rows: sites } = await pool.query('select id, name from sites order by name');
  const timeline = await getTodayTimeline();
  const trend = await getDailyDowntimeTrend(14);

  const statusLines = [];
  for (const site of sites) {
    const { rows: recent } = await pool.query(
      'select status, checked_at from checks where site_id = $1 order by checked_at desc limit 50',
      [site.id]
    );
    const last = recent[0];
    if (!last || last.status === 'up') {
      statusLines.push({ name: site.name, status: 'good', detail: 'up' });
    } else {
      let streakStart = last.checked_at;
      for (const r of recent) {
        if (r.status === 'up') break;
        streakStart = r.checked_at;
      }
      const downMins = Math.round((Date.now() - new Date(streakStart).getTime()) / 60000);
      statusLines.push({ name: site.name, status: last.status, detail: `down for ${fmtDuration(downMins)}` });
    }
  }

  const text = [
    `Daily status summary — ${new Date().toLocaleDateString()}`,
    '',
    ...statusLines.map(s => `${s.name}: ${STATUS_LABEL[s.status]}${s.status !== 'good' ? ` (${s.detail})` : ''}`)
  ].join('\n');

  const statusRowsHtml = statusLines.map(s => `
    <tr>
      <td style="padding:4px 12px 4px 0; font-family:monospace; color:#191919;">${s.name}</td>
      <td style="padding:4px 0;">
        <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${STATUS_COLOR[s.status]};"></span>
        <span style="font-family:monospace; color:${STATUS_COLOR[s.status]};">${STATUS_LABEL[s.status]}${s.status !== 'good' ? ` — ${s.detail}` : ''}</span>
      </td>
    </tr>`).join('');

  const timelineHtml = timeline.map(site => {
    const cells = site.segments.map(seg => {
      const widthPct = ((seg.end - seg.start) / 1440 * 100).toFixed(2);
      return `<td style="width:${widthPct}%; background:${STATUS_COLOR[seg.status]}; font-size:1px; line-height:16px;">&nbsp;</td>`;
    }).join('');
    return `
      <tr>
        <td style="padding:4px 12px 4px 0; font-family:monospace; font-size:12px; color:#666; white-space:nowrap;">${site.site}</td>
        <td style="width:100%;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>${cells}</tr></table>
        </td>
      </tr>`;
  }).join('');

  const last7 = trend.dates.slice(-7);
  const trendHeaderHtml = trend.sites.map(s => `<td style="padding:3px 10px; font-family:monospace; font-size:11px; color:#999;">${s}</td>`).join('');
  const trendRowsHtml = last7.map((date, i) => {
    const idx = trend.dates.length - 7 + i;
    const cells = trend.sites.map(s => `<td style="padding:3px 10px; font-family:monospace; font-size:12px; color:#191919;">${trend.trend[s][idx]}m</td>`).join('');
    return `<tr><td style="padding:3px 10px 3px 0; font-family:monospace; font-size:12px; color:#666;">${date.slice(5)}</td>${cells}</tr>`;
  }).join('');

  const html = `
  <div style="font-family:-apple-system,Helvetica,Arial,sans-serif; max-width:600px;">
    <h2 style="font-size:16px; margin:0 0 12px;">Daily status summary — ${new Date().toLocaleDateString()}</h2>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">${statusRowsHtml}</table>
    <h3 style="font-size:13px; color:#666; margin:0 0 8px;">Today's timeline</h3>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">${timelineHtml}</table>
    <h3 style="font-size:13px; color:#666; margin:0 0 8px;">Downtime — last 7 days (minutes)</h3>
    <table role="presentation" cellpadding="0" cellspacing="0">
      <tr><td></td>${trendHeaderHtml}</tr>
      ${trendRowsHtml}
    </table>
  </div>`;

  return { subject: `Daily status summary — ${new Date().toLocaleDateString()}`, text, html };
}

export async function sendDailySummary() {
  const { subject, text, html } = await buildDailySummary();
  await sendAlert(subject, text, html);
}
