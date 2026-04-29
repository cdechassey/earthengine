'use strict';

const DEFAULT_ISO_WEEK_MIN = 10;
const DEFAULT_ISO_WEEK_MAX = 44;

/** @returns {number} */
function isoWeekBoundMin() {
  const raw = Number.parseInt(process.env.MAP_TIMELINE_ISO_WEEK_MIN || `${DEFAULT_ISO_WEEK_MIN}`, 10);
  return Number.isFinite(raw) ? Math.min(53, Math.max(1, raw)) : DEFAULT_ISO_WEEK_MIN;
}

/** @returns {number} */
function isoWeekBoundMax() {
  const raw = Number.parseInt(process.env.MAP_TIMELINE_ISO_WEEK_MAX || `${DEFAULT_ISO_WEEK_MAX}`, 10);
  return Number.isFinite(raw) ? Math.min(53, Math.max(1, raw)) : DEFAULT_ISO_WEEK_MAX;
}

/** Lundi 00h UTC du début de la semaine ISO `isoWeek` (1-based) dans l'année calendaire `year`.
 * Règle ISO : la semaine 1 est celle qui contient le 4 janvier. */
function isoWeekMondayUtc(year, isoWeek) {
  const jan4Utc = Date.UTC(year, 0, 4);
  const dow = new Date(jan4Utc).getUTCDay() || 7;
  const week1MondayMs = jan4Utc - (dow - 1) * 86400000;
  const monMs = week1MondayMs + (isoWeek - 1) * 7 * 86400000;
  return new Date(monMs);
}

function utcYmd(d) {
  return d.toISOString().slice(0, 10);
}

/**
 * Fenêtre EE [deb, finExcl[ sur 7 jours alignés ISO.
 * @returns {{ actDeb: string, actFinExcl: string, weekStartMs: number }}
 */
function actWindowFromIsoWeek(year, isoWeek) {
  const mon = isoWeekMondayUtc(year, isoWeek);
  const finMs = mon.getTime() + 7 * 86400000;
  return {
    actDeb: utcYmd(mon),
    actFinExcl: utcYmd(new Date(finMs)),
    weekStartMs: mon.getTime(),
  };
}

/** Libellé court FR : S12 · 17–24 mar. */
function formatWeekLabel(year, isoWeek) {
  const { actDeb, actFinExcl } = actWindowFromIsoWeek(year, isoWeek);
  const end = new Date(actFinExcl + 'T00:00:00.000Z');
  end.setUTCDate(end.getUTCDate() - 1);
  const fmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return 'S' + isoWeek + ' · ' + fmt.format(new Date(actDeb + 'T00:00:00.000Z')) + ' – ' + fmt.format(end);
}

/**
 * @returns {Array<{ isoWeek: number, actDeb: string, actFinExcl: string, label: string }>}
 */
function listTimelineWeeks(year) {
  const y = parseInt(String(year), 10) || new Date().getUTCFullYear();
  let lo = isoWeekBoundMin();
  let hi = isoWeekBoundMax();
  if (lo > hi) {
    const t = lo;
    lo = hi;
    hi = t;
  }
  const out = [];
  for (let w = lo; w <= hi; w++) {
    const aw = actWindowFromIsoWeek(y, w);
    out.push({
      isoWeek: w,
      actDeb: aw.actDeb,
      actFinExcl: aw.actFinExcl,
      label: formatWeekLabel(y, w),
    });
  }
  return out;
}

module.exports = {
  actWindowFromIsoWeek,
  formatWeekLabel,
  listTimelineWeeks,
  isoWeekBoundMin,
  isoWeekBoundMax,
  utcYmd,
};
