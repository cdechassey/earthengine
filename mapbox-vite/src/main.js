import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import './style.css';

const tokenRaw = import.meta.env.VITE_MAPBOX_TOKEN || '';
/** Jeton utilisé après trim (chemins/quotes évites). */
const token = String(tokenRaw).trim();
mapboxgl.accessToken = token;

/** Contenu vignette sans miniature — icône Lucide Satellite (ISC) + barre indicative. */
const TIMELINE_NOSAT_INNER_HTML =
  '<div class="thumb-nodata" aria-hidden="true">' +
  '<svg class="thumb-nodata-icon" viewBox="0 0 24 24" width="40" height="40" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M13 7 9 3 5 7l4 4"/>' +
  '<path d="m17 11 4 4-4 4-4-4"/>' +
  '<path d="m8 12 4 4 6-6-4-4Z"/>' +
  '<path d="m16 8 3-3"/>' +
  '<path d="M9 21a6 6 0 0 0-6-6"/>' +
  '<path class="thumb-nodata-slash" d="M3 3L21 21"/>' +
  '</svg>' +
  '<span class="thumb-nodata-caption">Pas de données satellite</span>' +
  '</div>';

const hintEl = document.getElementById('hint');
const yearEl = document.getElementById('year');
const deltaLayerEl = document.getElementById('deltaLayer');
const vminEl = document.getElementById('vmin');
const vmaxEl = document.getElementById('vmax');
const dwMinEl = document.getElementById('dwMin');
const opacityDeltaEl = document.getElementById('opacityDelta');
const resetBtn = document.getElementById('resetDelta');
const auxTogglesEl = document.getElementById('auxToggles');
const metaEl = document.getElementById('meta');
const timelineTrackEl = document.getElementById('timelineTrack');
const timelineHintEl = document.getElementById('timelineHint');
const timelineScrollPrevEl = document.getElementById('timelineScrollPrev');
const timelineScrollNextEl = document.getElementById('timelineScrollNext');

let map = null;
/** Référencée par rebuildTimeline / changement année après boot. */
let mapAppCfg = /** @type {Record<string, unknown> | null} */ (null);
/** Point d’étude EE sur la carte Mapbox */
let studySiteMarker = /** @type {mapboxgl.Marker | null} */ (null);
let auxLayerIds = [];
let debounceId = 0;
/** Référence semaine sélectionnée : null = fenêtre « printemps » comme le script EE. */
let selectedIsoWeek = null;
/** Année calendaire du bouton semaine actif (ISO « pur ») — pour frise multi‑années. */
let selectedTimelineYear = /** @type {number | null} */ (null);

/** Sélection frise mode couverture EE (segment `actDeb`…`actFinExcl`). */
let selectedActDeb = null;
let selectedActFinExcl = null;
let selectedCovIsoStart = /** @type {number | null} */ (null);
let selectedCovIsoEnd = /** @type {number | null} */ (null);

/** Frise construite depuis `/api/map/timeline/coverage` (fusion client peu utile). */
let timelineUsesCoverage = false;

/** Semaines présentes sur la frise, tri chronologique (année + ISO). */
let timelineWeekChrono = /** @type {{ year: number; iso: number }[]} */ ([]);

/** Métadonnées par `${year}|${isoWeek}` (libellés Δ / couverture). */
let timelineWeekWindows =
  /** @type {Map<string, { actDeb: string; actFinExcl: string }>} */
  new Map();

/** Années déjà présentes dans le carrousel (append / prepend successifs). */
let timelineLoadedYears = /** @type {Set<number>} */ (new Set());

let timelineInjectInFlight = false;


/** Debounce fusion des tuiles consécutives à miniature identique. */
let timelineMergeTid = 0;

/** @param {number} y @param {number} iso */
function weekWinKey(y, iso) {
  return `${y}|${iso}`;
}

/** @param {{ year: number; iso: number }} a @param {{ year: number; iso: number }} b */
function chronCompare(a, b) {
  if (a.year !== b.year) return a.year - b.year;
  return a.iso - b.iso;
}

function pushWeekChrono(y, iso) {
  if (!Number.isFinite(y) || !Number.isFinite(iso)) return;
  for (let i = 0; i < timelineWeekChrono.length; i++) {
    const c = timelineWeekChrono[i];
    if (c.year === y && c.iso === iso) return;
  }
  timelineWeekChrono.push({ year: y, iso });
  timelineWeekChrono.sort(chronCompare);
}

function clearWeekChronoReplacing() {
  timelineWeekChrono = [];
}

function ctxForYearString(yStr) {
  return {
    year: String(yStr),
    layerId: deltaLayerEl.value,
    vmin: vminEl.value,
    vmax: vmaxEl.value,
    dwMin: dwMinEl.value,
  };
}

/** Contexte EE pour une vignette ou le sélecteur d’année (pas de bouton tuile). */
function thumbCtx() {
  return {
    year: yearEl.value,
    layerId: deltaLayerEl.value,
    vmin: vminEl.value,
    vmax: vmaxEl.value,
    dwMin: dwMinEl.value,
  };
}

/** @param {HTMLElement | null | undefined} itemEl */
function thumbCtxFromEl(itemEl) {
  let y =
    itemEl instanceof HTMLElement &&
    itemEl.dataset.year != null &&
    String(itemEl.dataset.year).trim() !== ''
      ? String(itemEl.dataset.year).trim()
      : yearEl.value;
  return {
    year: y,
    layerId: deltaLayerEl.value,
    vmin: vminEl.value,
    vmax: vmaxEl.value,
    dwMin: dwMinEl.value,
  };
}

function deltaRefreshYear() {
  if (timelineUsesCoverage && selectedActDeb && String(selectedActDeb).trim() !== '') {
    const yr = parseInt(String(selectedActDeb).slice(0, 4), 10);
    if (Number.isFinite(yr)) return String(yr);
  }
  if (selectedTimelineYear != null) return String(selectedTimelineYear);
  return yearEl.value;
}

/** @param {Record<string, unknown>} [cfg] */
function timelineWantsCoverage(cfg) {
  if (cfg && cfg.timelineMode === 'coverage') return true;
  try {
    const v = import.meta.env.VITE_MAP_TIMELINE_MODE;
    return String(v || '').trim().toLowerCase() === 'coverage';
  } catch {
    return false;
  }
}

function deltaOptsFromSelection() {
  if (
    timelineUsesCoverage &&
    selectedActDeb &&
    selectedActFinExcl
  ) {
    /** @type {Record<string, string | number | null | undefined>} */
    const o = {
      actDeb: selectedActDeb,
      actFinExcl: selectedActFinExcl,
      isoWeek: selectedIsoWeek,
    };
    if (
      selectedCovIsoStart != null &&
      Number.isFinite(/** @type {number} */ (selectedCovIsoStart))
    )
      o.isoWeekStart = /** @type {number} */ (selectedCovIsoStart);
    if (
      selectedCovIsoEnd != null &&
      Number.isFinite(/** @type {number} */ (selectedCovIsoEnd))
    )
      o.isoWeekEnd = /** @type {number} */ (selectedCovIsoEnd);
    return o;
  }
  return { isoWeek: selectedIsoWeek };
}

/** Cache : clé thumbCacheKey → URL string réussie, ou sentinel false si échec confirmé pour cette fenêtre EE. */
const thumbFetchCache = new Map();

/** @param {string} iso
 * @param {{ year: string; layerId: string; vmin: string; vmax: string; dwMin: string }} ctx */
function thumbCacheKey(iso, ctx) {
  return `${ctx.year}|${iso}|${ctx.layerId}|${ctx.vmin}|${ctx.vmax}|${ctx.dwMin}`;
}

/** @param {string} actD YYYY-MM-DD
 * @param {string} actF exclusive YYYY-MM-DD
 * @param {{ year: string; layerId: string; vmin: string; vmax: string; dwMin: string }} ctx */
function covThumbCacheKey(actD, actF, ctx) {
  return (
    'cov|' +
    actD +
    '|' +
    actF +
    '|' +
    ctx.year +
    '_' +
    ctx.layerId +
    '_' +
    ctx.vmin +
    '_' +
    ctx.vmax +
    '_' +
    ctx.dwMin
  );
}

/** @param {HTMLElement} itemEl */
function timelineItemThumbCk(itemEl, ctx) {
  const actD = itemEl.dataset.actDeb;
  const actF = itemEl.dataset.actFinExcl;
  const isCov =
    itemEl.dataset.timelineSource === 'coverage' && actD && actF;
  const iso = itemEl.dataset.isoWeek;
  if (isCov) return covThumbCacheKey(actD, actF, ctx);
  if (!iso) return '';
  return (
    iso +
    '_' +
    ctx.year +
    '_' +
    ctx.layerId +
    '_' +
    ctx.vmin +
    '_' +
    ctx.vmax +
    '_' +
    ctx.dwMin
  );
}

/** Vignette « ok » ou, à défaut, cellules borne (gap). `yearStr` désambiguïse plusieurs années. */
function thumbUrlFromTimelineWeekDom(isoStr, yearStr) {
  const ys = yearStr != null ? String(yearStr).trim() : '';
  const is = String(isoStr);
  let el =
    ys !== ''
      ? timelineTrackEl.querySelector(
          '.timeline-item[data-mode="week"][data-year="' +
            ys +
            '"][data-iso-week="' +
            is +
            '"]'
        )
      : null;
  if (!el)
    el = timelineTrackEl.querySelector(
      '.timeline-item[data-mode="week"][data-iso-week="' + is + '"]'
    );
  if (!(el instanceof HTMLElement)) return null;
  if (el.dataset.thumbState === 'ok') {
    const img = el.querySelector('.thumb-wrap > img:first-of-type');
    if (
      !(img instanceof HTMLImageElement) ||
      !img.src ||
      img.src.startsWith('data:')
    )
      return null;
    return img.src.trim() || null;
  }
  if (el.dataset.thumbState === 'gap') {
    const imgs = el.querySelectorAll('.thumb-split img');
    for (let i = 0; i < imgs.length; i++) {
      const im = imgs[i];
      if (
        im instanceof HTMLImageElement &&
        im.src &&
        !im.src.startsWith('data:')
      )
        return im.src.trim() || null;
    }
  }
  return null;
}

/**
 * Télécharge uniquement la miniature EE pour une semaine (cache + DOM d’abord).
 * @returns {Promise<string|null>}
 */
async function fetchThumbUrlForWeekRaw(isoStr, ctx) {
  const k = thumbCacheKey(isoStr, ctx);
  if (thumbFetchCache.has(k)) {
    const c = thumbFetchCache.get(k);
    return typeof c === 'string' && c !== '' ? c : null;
  }
  const fromDom = thumbUrlFromTimelineWeekDom(isoStr, ctx.year);
  if (fromDom) {
    thumbFetchCache.set(k, fromDom);
    return fromDom;
  }
  try {
    const thumb = await fetchApi('/api/map/tiles/delta/thumb', {
      year: ctx.year,
      layerId: ctx.layerId,
      vmin: ctx.vmin,
      vmax: ctx.vmax,
      dwMin: ctx.dwMin,
      isoWeek: isoStr,
    });
    const u = typeof thumb.thumbUrl === 'string' ? thumb.thumbUrl.trim() : '';
    if (u) {
      thumbFetchCache.set(k, u);
      return u;
    }
    thumbFetchCache.set(k, false);
    return null;
  } catch {
    thumbFetchCache.set(k, false);
    return null;
  }
}

/**
 * Fenêtre EE / cache alignés sur mode couverture (cov|…) sinon ISO brut.
 * @param {number} yearNum
 * @param {number} isoWeek
 * @param {{ year: string; layerId: string; vmin: string; vmax: string; dwMin: string }} ctx
 * @returns {Promise<string|null>}
 */
async function thumbUrlForTimelineWeek(yearNum, isoWeek, ctx) {
  if (timelineUsesCoverage) {
    const win = timelineWeekWindows.get(weekWinKey(yearNum, isoWeek));
    if (win && win.actDeb && win.actFinExcl) {
      const k = covThumbCacheKey(win.actDeb, win.actFinExcl, ctx);
      if (thumbFetchCache.has(k)) {
        const c = thumbFetchCache.get(k);
        return typeof c === 'string' && c ? c : null;
      }
      const fromDom = thumbUrlFromTimelineWeekDom(String(isoWeek), String(yearNum));
      if (fromDom) {
        thumbFetchCache.set(k, fromDom);
        return fromDom;
      }
      try {
        const thumb = await fetchApi('/api/map/tiles/delta/thumb', {
          year: ctx.year,
          layerId: ctx.layerId,
          vmin: ctx.vmin,
          vmax: ctx.vmax,
          dwMin: ctx.dwMin,
          actDeb: win.actDeb,
          actFinExcl: win.actFinExcl,
          isoWeekStart: String(isoWeek),
          isoWeekEnd: String(isoWeek),
        });
        const u = typeof thumb.thumbUrl === 'string' ? thumb.thumbUrl.trim() : '';
        if (u) {
          thumbFetchCache.set(k, u);
          return u;
        }
        thumbFetchCache.set(k, false);
        return null;
      } catch {
        thumbFetchCache.set(k, false);
        return null;
      }
    }
  }
  return fetchThumbUrlForWeekRaw(String(isoWeek), ctx);
}

/**
 * Couple {year, iso} voisins chronologiques pour vignettes manquantes (borne inf. / sup.).
 * @param {number} failedYear
 * @param {number} failedIso
 */
async function findNeighborThumbUrls(failedYear, failedIso) {
  const chrono =
    timelineWeekChrono.length > 0
      ? timelineWeekChrono
      : buildWeekChronoFromDom();
  const failed = { year: failedYear, iso: failedIso };

  /** @type {{ year: number; iso: number; url: string } | null} */
  let lower = null;
  /** @type {{ year: number; iso: number; url: string } | null} */
  let upper = null;

  for (let i = chrono.length - 1; i >= 0; i--) {
    const c = chrono[i];
    if (chronoCompare(c, failed) >= 0) continue;
    const ctx = ctxForYearString(c.year);
    const u = await thumbUrlForTimelineWeek(c.year, c.iso, ctx);
    if (u) {
      lower = { year: c.year, iso: c.iso, url: u };
      break;
    }
  }
  for (let i = 0; i < chrono.length; i++) {
    const c = chrono[i];
    if (chronoCompare(c, failed) <= 0) continue;
    const ctx = ctxForYearString(c.year);
    const u = await thumbUrlForTimelineWeek(c.year, c.iso, ctx);
    if (u) {
      upper = { year: c.year, iso: c.iso, url: u };
      break;
    }
  }

  return { lower, upper };
}

function buildWeekChronoFromDom() {
  /** @type {{ year: number; iso: number }[]} */
  const acc = [];
  timelineTrackEl.querySelectorAll('.timeline-item[data-mode="week"]').forEach((n) => {
    if (!(n instanceof HTMLElement)) return;
    const yi = parseInt(String(n.dataset.year || '').trim(), 10);
    const wi = parseInt(String(n.dataset.isoWeek || '').trim(), 10);
    if (!Number.isFinite(yi) || !Number.isFinite(wi)) return;
    pushWeekChronoInto(acc, yi, wi);
  });
  acc.sort(chronCompare);
  return acc;
}

/** @param {{ year: number; iso: number }[]} acc */
function pushWeekChronoInto(acc, y, iso) {
  for (let i = 0; i < acc.length; i++) {
    const c = acc[i];
    if (c.year === y && c.iso === iso) return;
  }
  acc.push({ year: y, iso });
}

/**
 * Déclenche le chargement des miniatures natives après la borne chronologique supérieure.
 * @param {number} upperYear
 * @param {number} upperIso
 */
function queueForwardLoadsFromUpper(upperYear, upperIso) {
  const chrono =
    timelineWeekChrono.length > 0
      ? timelineWeekChrono
      : buildWeekChronoFromDom();
  const idx = chrono.findIndex((c) => c.year === upperYear && c.iso === upperIso);
  if (idx < 0) return;
  const upto = Math.min(idx + 6, chrono.length - 1);
  window.setTimeout(() => {
    for (let j = idx + 1; j <= upto; j++) {
      const c = chrono[j];
      const sel =
        '[data-mode="week"][data-year="' +
        c.year +
        '"][data-iso-week="' +
        c.iso +
        '"]';
      const el = timelineTrackEl.querySelector(sel);
      if (el instanceof HTMLElement) void loadThumbInto(el);
    }
  }, 80);
}

/**
 * Remplit une puce avec demi-miniatures borne inf. / borne sup.; `failedIso` = semaine nominale sous la vignette.
 * @param {number|null} lw
 * @param {number|null} uw */
function applyTimelineGapSplit(
  itemEl,
  wrap,
  ck,
  failedIso,
  lw,
  lowerUrl,
  uw,
  upperUrl
) {
  itemEl.classList.remove('is-nodata');
  itemEl.disabled = false;
  itemEl.removeAttribute('aria-disabled');
  itemEl.dataset.thumbCk = ck;
  itemEl.dataset.thumbState = 'gap';
  itemEl.dataset.gapLower = lw != null ? String(lw) : '';
  itemEl.dataset.gapUpper = uw != null ? String(uw) : '';
  const parts = [];
  if (lw != null && lowerUrl) {
    parts.push(
      '<div class="thumb-split-cell" title="Semaine S' +
        lw +
        ' (borne passée)" aria-hidden="true"><img loading="lazy" alt="" src="' +
        escapeHtml(lowerUrl) +
        '"/></div>'
    );
  }
  if (uw != null && upperUrl) {
    parts.push(
      '<div class="thumb-split-cell" title="Semaine S' +
        uw +
        ' (borne future)" aria-hidden="true"><img loading="lazy" alt="" src="' +
        escapeHtml(upperUrl) +
        '"/></div>'
    );
  }
  if (parts.length === 0) {
    applyTimelineWeekNoSatellite(itemEl, wrap, ck);
    itemEl.dataset.thumbState = 'nodata';
    return;
  }

  wrap.innerHTML =
    '<div class="thumb-split" role="img" aria-label="Aperçu entre deux semaines disponibles">' +
    parts.join('') +
    '</div>';

  itemEl.title =
    lw != null && uw != null
      ? 'Pas de vignette EE pour cette semaine · affichée : S' +
        lw +
        ' et S' +
        uw +
        '.'
    : lw != null && uw == null
      ? 'Vignette de la borne passée · S' + lw + '.'
      : uw != null
        ? 'Vignette de la borne suivante · S' + uw + '.'
      : '';
}

/**
 * Propage la même vignette interpolée aux semaines chronologiquement entre les deux bornes.
 * @param {number} failedYear @param {number} failedIso
 * @param {{ year: number; iso: number; url: string } | null} lowerN
 * @param {{ year: number; iso: number; url: string } | null} upperN */
function propagateGapNeighbors(failedYear, failedIso, lowerN, upperN) {
  if (!lowerN || !upperN || !lowerN.url || !upperN.url) return;
  const lo = { year: lowerN.year, iso: lowerN.iso };
  const hi = { year: upperN.year, iso: upperN.iso };
  if (chronoCompare(lo, hi) >= 0) return;
  const between = timelineWeekChrono.filter((c) => {
    return (
      chronoCompare(lo, c) < 0 &&
      chronoCompare(c, hi) < 0 &&
      !(c.year === failedYear && c.iso === failedIso)
    );
  });
  for (let i = 0; i < between.length; i++) {
    const bw = between[i];
    const btn = timelineTrackEl.querySelector(
      '[data-mode="week"][data-year="' +
        bw.year +
        '"][data-iso-week="' +
        bw.iso +
        '"]'
    );
    if (!(btn instanceof HTMLElement)) continue;
    if (btn.dataset.thumbState === 'ok') continue;
    const wrap = btn.querySelector('.thumb-wrap');
    if (!(wrap instanceof HTMLElement)) continue;
    const ck = timelineItemThumbCk(btn, thumbCtxFromEl(btn));
    applyTimelineGapSplit(
      btn,
      wrap,
      ck,
      bw.iso,
      lowerN.iso,
      lowerN.url,
      upperN.iso,
      upperN.url
    );
  }
  scheduleTimelineMerge();
}

async function maybeFillGapAroundFailedThumb(itemEl, wrap, ck, failedIso, ctx, errCause) {
  const fy =
    parseInt(String(itemEl.dataset.year || '').trim(), 10) ||
    parseInt(yearEl.value, 10);
  const n = await findNeighborThumbUrls(fy, failedIso);
  const lwP = n.lower;
  const uwP = n.upper;

  const hasMid = lwP && uwP && lwP.url && uwP.url;
  const hasLowOnly = lwP && lwP.url && !uwP;
  const hasUpOnly = uwP && uwP.url && !lwP;

  if (!hasMid && !hasLowOnly && !hasUpOnly) {
    console.warn(errCause === 'direct' ? 'Miniature Δ' : 'Miniature Δ image', failedIso);
    applyTimelineWeekNoSatellite(itemEl, wrap, ck);
    itemEl.dataset.thumbState = 'nodata';
    return false;
  }

  if (hasMid)
    applyTimelineGapSplit(
      itemEl,
      wrap,
      ck,
      failedIso,
      lwP.iso,
      lwP.url,
      uwP.iso,
      uwP.url
    );
  else if (hasLowOnly)
    applyTimelineGapSplit(itemEl, wrap, ck, failedIso, lwP.iso, lwP.url, null, '');
  else if (hasUpOnly)
    applyTimelineGapSplit(itemEl, wrap, ck, failedIso, null, '', uwP.iso, uwP.url);

  propagateGapNeighbors(fy, failedIso, lwP, uwP);

  if (uwP != null) queueForwardLoadsFromUpper(uwP.year, uwP.iso);
  else if (lwP != null) queueForwardLoadsFromUpper(lwP.year, lwP.iso);
  scheduleTimelineMerge();
  return true;
}

/** @param {HTMLElement} el */
function weekTileSpanStart(el) {
  const n = parseInt(el.dataset.isoWeek || '0', 10);
  return Number.isFinite(n) ? n : 0;
}

/** @param {HTMLElement} el */
function weekTileSpanEnd(el) {
  if (el.dataset.isoWeekLast) {
    const n = parseInt(el.dataset.isoWeekLast, 10);
    if (Number.isFinite(n)) return n;
  }
  return weekTileSpanStart(el);
}

/**
 * Signature visuelle + contexte EE (hors numéro de semaine) pour fusionner des tuiles adjacentes.
 * @param {HTMLElement} el
 */
function thumbMergeIdentity(el) {
  const st = el.dataset.thumbState;
  if (!st || st === '') return '';
  const ctx = thumbCtxFromEl(el);
  const ctxSig =
    ctx.year +
    '|' +
    ctx.layerId +
    '|' +
    ctx.vmin +
    '|' +
    ctx.vmax +
    '|' +
    ctx.dwMin;
  if (st === 'ok') {
    const img = el.querySelector('.thumb-wrap img:first-of-type');
    const src = img instanceof HTMLImageElement ? img.src.trim() : '';
    if (!src || src.startsWith('data:')) return '';
    return 'ok|' + ctxSig + '|' + src;
  }
  if (st === 'gap') {
    const gl = el.dataset.gapLower || '';
    const gu = el.dataset.gapUpper || '';
    return 'gap|' + ctxSig + '|' + gl + '|' + gu;
  }
  if (st === 'nodata') return 'nodata|' + ctxSig + '|nodata';
  return '';
}

/** Dates extrêmes (UTC) pour une plage de semaines ISO consécutives (même année). */
function formatMergedExtremesDateRange(yearNum, isoStart, isoEnd) {
  const a = timelineWeekWindows.get(weekWinKey(yearNum, isoStart));
  const b = timelineWeekWindows.get(weekWinKey(yearNum, isoEnd));
  if (!a || !b) return '';
  try {
    const fmt = new Intl.DateTimeFormat('fr-FR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    const end = new Date(b.actFinExcl + 'T00:00:00.000Z');
    end.setUTCDate(end.getUTCDate() - 1);
    return (
      fmt.format(new Date(a.actDeb + 'T00:00:00.000Z')) +
      ' → ' +
      fmt.format(end)
    );
  } catch {
    return '';
  }
}

function scheduleTimelineMerge() {
  if (timelineUsesCoverage) return;
  window.clearTimeout(timelineMergeTid);
  timelineMergeTid = window.setTimeout(() => consolidateTimelineMergedWeeks(), 100);
}

/**
 * Regroupe les boutons « semaine » consécutifs dont la vignette représente strictement les mêmes données.
 */
function consolidateTimelineMergedWeeks() {
  if (!timelineTrackEl || timelineUsesCoverage) return;
  /** @type {HTMLElement[]} */
  const items = [...timelineTrackEl.querySelectorAll('.timeline-item[data-mode="week"]')];

  let i = 0;
  while (i < items.length) {
    const first = items[i];
    const id0 = thumbMergeIdentity(first);
    if (!id0) {
      i++;
      continue;
    }
    /** @type {HTMLElement[]} */
    const chain = [first];
    let endPrev = weekTileSpanEnd(first);
    let j = i + 1;
    while (j < items.length) {
      const nx = items[j];
      if (thumbMergeIdentity(nx) !== id0) break;
      if (String(first.dataset.year || '') !== String(nx.dataset.year || ''))
        break;
      if (weekTileSpanStart(nx) !== endPrev + 1) break;
      chain.push(nx);
      endPrev = weekTileSpanEnd(nx);
      j++;
    }
    if (chain.length >= 2) {
      const startIso = weekTileSpanStart(chain[0]);
      const lastIso = weekTileSpanEnd(chain[chain.length - 1]);
      const yr = parseInt(
        String(chain[0].dataset.year || yearEl.value).trim(),
        10
      );
      const nWeeks = lastIso - startIso + 1;
      for (let k = 1; k < chain.length; k++) chain[k].remove();
      const head = chain[0];
      head.dataset.isoWeekLast = String(lastIso);
      head.dataset.weekSpan = String(nWeeks);
      head.classList.add('is-merged-weeks');
      const lw = head.querySelector('.lbl-week');
      const ld = head.querySelector('.lbl-dates');
      const ext = formatMergedExtremesDateRange(yr, startIso, lastIso);
      if (lw) lw.textContent = 'S' + startIso + '–S' + lastIso + ' · ' + nWeeks + ' sem.';
      if (ld) ld.textContent = ext;
      syncTimelineActiveStates();
    }
    i = j;
  }
}

function fitMapFromBounds(boundsLike) {
  if (!map || !boundsLike || boundsLike.length !== 2) return;
  const sw = [boundsLike[0][1], boundsLike[0][0]];
  const ne = [boundsLike[1][1], boundsLike[1][0]];
  map.fitBounds([sw, ne], { padding: 48, duration: 0 });
}

/** Recalcul ROI EE (point + buffer), couches aux., frise, Δ. */
async function reloadStudySiteMaps() {
  if (!map || !mapAppCfg) return;
  const qs = siteQs();
  if (!qs.eeLon) {
    hintEl.hidden = false;
    hintEl.textContent =
      'Longitude, latitude et rayon (m) sont requis — ou clic sur la carte puis « Recalculer ».';
    return;
  }
  hintEl.hidden = true;
  thumbFetchCache.clear();
  clearTimelineThumbCache();
  metaEl.textContent = 'Recalcul zone d’étude…';
  try {
    const aux = await fetchApi('/api/map/tiles/aux', { year: yearEl.value });
    addAuxiliaryLayers(aux);
    buildAuxToggles(aux.layers);
    fitMapFromBounds(aux.bounds);
    map.jumpTo({ center: [aux.center[1], aux.center[0]], zoom: aux.zoom });
    if (studySiteMarker) {
      studySiteMarker.setLngLat([parseFloat(qs.eeLon), parseFloat(qs.eeLat)]);
    }
    await rebuildTimeline(mapAppCfg);
    await refreshDelta(
      deltaRefreshYear(),
      deltaLayerEl.value,
      deltaOptsFromSelection()
    );
  } catch (err) {
    console.error(err);
    metaEl.textContent = String(err && err.message ? err.message : err);
  }
}

/** @param {unknown} j @param {string} fb */
function apiErrorDetail(j, fb) {
  if (!j || typeof j !== 'object') return fb;
  const o = /** @type {{ error?: unknown; detail?: unknown }} */ (j);
  if (typeof o.error === 'string') return o.error;
  const d = o.detail;
  if (typeof d === 'string') return d;
  if (Array.isArray(d) && /** @type {{ msg?: string }[]} */ (d)[0]?.msg) {
    return /** @type {{ msg?: string }[]} */ (d).map((x) => x.msg || '').filter(Boolean).join('; ');
  }
  return fb;
}

/** Lecture champs longitude / latitude / buffer ; `{}` tant que incomplet ou absents du DOM. */
function siteQs() {
  const loEl = document.getElementById('studyLon');
  const laEl = document.getElementById('studyLat');
  const buEl = document.getElementById('studyBufferM');
  if (!(loEl instanceof HTMLInputElement) || !(laEl instanceof HTMLInputElement)) return {};
  if (!(buEl instanceof HTMLInputElement)) return {};
  const lo = parseFloat(String(loEl.value || '').trim());
  const la = parseFloat(String(laEl.value || '').trim());
  const buf = parseInt(String(buEl.value || '').trim(), 10);
  if (!Number.isFinite(lo) || !Number.isFinite(la) || !Number.isFinite(buf))
    return {};
  return {
    eeLon: String(lo),
    eeLat: String(la),
    eeBufferM: String(buf),
  };
}

/** @param {Record<string, string | undefined>} [q] */
async function fetchApi(path, q = {}) {
  const u = new URL(path, window.location.origin);
  const merged = Object.assign(siteQs(), q);
  Object.entries(merged).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  });
  const r = await fetch(u.pathname + u.search);
  if (!r.ok) {
    const raw = await r.text();
    let msg = raw;
    try {
      msg = apiErrorDetail(JSON.parse(raw), raw);
    } catch (_) {
      /* JSON invalide ou non-JSON : garder le corps brut */
    }
    throw new Error(msg || r.statusText);
  }
  return r.json();
}

const EE_TILE_HOST = 'earthengine.googleapis.com';

/**
 * Mapbox GL charge les tuiles raster via fetch/WebGL : les URL EE OAuth n’incluent pas le jeton
 * (contrairement au serveur Python). On relaie vers /api/map/tiles/ee-fetch (AuthorizedSession).
 */
function transformMapRequest(url, _resourceType) {
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.hostname === EE_TILE_HOST) {
      const prox = new URL('/api/map/tiles/ee-fetch', window.location.origin);
      prox.searchParams.set('u', url);
      return { url: prox.pathname + prox.search };
    }
  } catch {
    /* URL relative ou mal formée */
  }
  return { url };
}

function currentDefaultsForLayer(legend, id) {
  for (let i = 0; i < legend.length; i++) {
    if (legend[i].id === id) return legend[i];
  }
  return legend[0];
}

function clearAuxLayers() {
  if (!map) return;
  for (let i = 0; i < auxLayerIds.length; i++) {
    const lid = auxLayerIds[i];
    if (map.getLayer(lid)) map.removeLayer(lid);
    const sid = lid.replace('aux-layer-', 'aux-src-');
    if (map.getSource(sid)) map.removeSource(sid);
  }
  auxLayerIds = [];
}

function addAuxiliaryLayers(payload) {
  clearAuxLayers();
  const sorted = payload.layers.slice().sort((a, b) => a.zIndex - b.zIndex);
  for (let i = 0; i < sorted.length; i++) {
    const L = sorted[i];
    const sid = 'aux-src-' + L.id;
    const lid = 'aux-layer-' + L.id;
    map.addSource(sid, {
      type: 'raster',
      tiles: [L.tileUrl],
      tileSize: 256,
      attribution: '© Google Earth Engine',
    });
    map.addLayer(
      {
        id: lid,
        type: 'raster',
        source: sid,
        paint: { 'raster-opacity': L.opacity },
        layout: { visibility: L.visible ? 'visible' : 'none' },
      },
      undefined
    );
    auxLayerIds.push(lid);
  }
}

function removeDelta() {
  if (!map) return;
  if (map.getLayer('delta-raster')) map.removeLayer('delta-raster');
  if (map.getSource('ee-delta')) map.removeSource('ee-delta');
}

/**
 * @param {string|number} y
 * @param {string} layerId
 * @param {{ isoWeek?: number | null }} [opt]
 */
async function refreshDelta(y, layerId, opt = {}) {
  const vmin = vminEl.value;
  const vmax = vmaxEl.value;
  const dwMin = dwMinEl.value;
  /** @type {Record<string, string>} */
  const q = {
    year: String(y),
    layerId,
    vmin,
    vmax,
    dwMin,
  };
  let isoWeek =
    opt.isoWeek !== undefined ? opt.isoWeek : selectedIsoWeek;
  if (opt.actDeb && opt.actFinExcl) {
    q.actDeb = String(opt.actDeb);
    q.actFinExcl = String(opt.actFinExcl);
    if (opt.isoWeekStart != null && Number.isFinite(Number(opt.isoWeekStart)))
      q.isoWeekStart = String(opt.isoWeekStart);
    if (opt.isoWeekEnd != null && Number.isFinite(Number(opt.isoWeekEnd)))
      q.isoWeekEnd = String(opt.isoWeekEnd);
  } else if (isoWeek != null && Number.isFinite(isoWeek)) {
    q.isoWeek = String(isoWeek);
  }

  const d = await fetchApi('/api/map/tiles/delta', q);
  removeDelta();
  map.addSource('ee-delta', {
    type: 'raster',
    tiles: [d.tileUrl],
    tileSize: 256,
    attribution: '© Google Earth Engine',
  });
  map.addLayer({
    id: 'delta-raster',
    type: 'raster',
    source: 'ee-delta',
    paint: { 'raster-opacity': Number(opacityDeltaEl.value) },
  });
  const wk =
    typeof d.weekLabel === 'string' && d.weekLabel.trim() !== ''
      ? ' · ' + d.weekLabel
      : '';
  metaEl.textContent =
    'Δ ' + d.label + ' · année ' + d.year + wk + ' · opacité ' + Number(opacityDeltaEl.value).toFixed(2);
}

function scheduleDelta() {
  window.clearTimeout(debounceId);
  debounceId = window.setTimeout(async () => {
    try {
      await refreshDelta(
        deltaRefreshYear(),
        deltaLayerEl.value,
        deltaOptsFromSelection()
      );
    } catch (e) {
      console.error(e);
      metaEl.textContent = String(e && e.message ? e.message : e);
    }
  }, 450);
}

function syncTimelineActiveStates() {
  const nodes = timelineTrackEl.querySelectorAll('.timeline-item');
  for (let i = 0; i < nodes.length; i++) {
    const el = /** @type {HTMLElement} */ (nodes[i]);
    if (el.classList.contains('is-nodata')) {
      el.classList.remove('is-active');
      continue;
    }
    const mode = el.dataset.mode;
    const w = el.dataset.isoWeek;
    let on = false;
    if (mode === 'season')
      on =
        selectedIsoWeek === null &&
        selectedActDeb == null &&
        selectedActFinExcl == null;
    else if (el.dataset.timelineSource === 'coverage' && el.dataset.actDeb) {
      const ad = el.dataset.actDeb || '';
      const af = el.dataset.actFinExcl || '';
      on =
        selectedActDeb != null &&
        selectedActFinExcl != null &&
        ad === selectedActDeb &&
        af === selectedActFinExcl;
    } else if (w != null && w !== '') {
      const lo = parseInt(w, 10);
      let hi = el.dataset.isoWeekLast ? parseInt(el.dataset.isoWeekLast, 10) : lo;
      if (!Number.isFinite(hi)) hi = lo;
      const tyEff =
        parseInt(String(el.dataset.year || '').trim(), 10) ||
        parseInt(yearEl.value, 10);
      on =
        selectedTimelineYear != null &&
        selectedTimelineYear === tyEff &&
        selectedIsoWeek != null &&
        selectedIsoWeek >= lo &&
        selectedIsoWeek <= hi;
    }
    el.classList.toggle('is-active', on);
  }
}

/**
 * @param {HTMLElement} itemEl bouton `.timeline-item`
 * @param {HTMLElement} wrap `.thumb-wrap`
 * @param {string} ck clé thumb pour éviter boucles / re-fetch
 */
function applyTimelineWeekNoSatellite(itemEl, wrap, ck) {
  itemEl.dataset.thumbCk = ck;
  itemEl.classList.add('is-nodata');
  itemEl.disabled = true;
  itemEl.setAttribute('aria-disabled', 'true');
  itemEl.title = 'Pas de données satellite pour cette fenêtre.';
  wrap.innerHTML = TIMELINE_NOSAT_INNER_HTML;
}

let timelineThumbIo = /** @type {IntersectionObserver | null} */ (null);

function ensureTimelineThumbIo() {
  if (timelineThumbIo) return timelineThumbIo;
  timelineThumbIo = new IntersectionObserver(
    (entries) => {
      for (let i = 0; i < entries.length; i++) {
        const en = entries[i];
        const el = /** @type {HTMLElement | undefined} */ (en.target instanceof HTMLElement ? en.target : undefined);
        if (!en.isIntersecting || !el || el.dataset.mode === 'season') continue;
        if (el.classList.contains('is-nodata')) continue;
        const w = el.dataset.isoWeek;
        if (!w) continue;
        void loadThumbInto(el);
      }
    },
    { root: timelineTrackEl, rootMargin: '80px', threshold: 0.02 }
  );
  return timelineThumbIo;
}

/** @param {ArrayLike<Element> | NodeListOf<Element> | HTMLElement[]} nodes */
function observeTimelineThumbs(nodes) {
  const io = ensureTimelineThumbIo();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n instanceof HTMLElement && n.dataset.requiresThumb === '1') io.observe(n);
  }
}

function attachThumbLoader() {
  observeTimelineThumbs(timelineTrackEl.querySelectorAll('[data-requires-thumb="1"]'));
}

function clearTimelineThumbCache() {
  thumbFetchCache.clear();
  timelineTrackEl.querySelectorAll('.timeline-item').forEach((n) => {
    if (!(n instanceof HTMLElement)) return;
    delete n.dataset.thumbCk;
    delete n.dataset.thumbState;
    delete n.dataset.gapLower;
    delete n.dataset.gapUpper;
    delete n.dataset.isoWeekLast;
    delete n.dataset.weekSpan;
    delete n.dataset.actDeb;
    delete n.dataset.actFinExcl;
    delete n.dataset.timelineSource;
    delete n.dataset.isoWeekStart;
    delete n.dataset.isoWeekEnd;
    delete n.dataset.year;
    n.classList.remove('is-merged-weeks');
  });
}

/**
 * Charge la miniature EE pour une puce `.timeline-item` (sans la puce saison).
 */
async function loadThumbInto(itemEl) {
  const actD = itemEl.dataset.actDeb;
  const actF = itemEl.dataset.actFinExcl;
  const isCov =
    itemEl.dataset.timelineSource === 'coverage' && actD && actF;
  const iso = itemEl.dataset.isoWeek;
  if (!isCov && !iso) return;
  const ctx = thumbCtxFromEl(itemEl);
  const ck = timelineItemThumbCk(itemEl, ctx);
  if (
    itemEl.dataset.thumbCk === ck &&
    (itemEl.dataset.thumbState === 'ok' || itemEl.dataset.thumbState === 'gap')
  )
    return;
  if (itemEl.dataset.thumbCk === ck && itemEl.dataset.thumbState === 'nodata') return;
  const wrap = itemEl.querySelector('.thumb-wrap');
  if (!(wrap instanceof HTMLElement)) return;
  const failedIsoRaw =
    itemEl.dataset.isoWeekStart ||
    itemEl.dataset.isoWeek ||
    (isCov ? '' : '');
  const failedIso =
    parseInt(String(failedIsoRaw), 10) ||
    parseInt(String(iso || '0'), 10) ||
    0;
  if (itemEl.dataset.isoWeekLast || itemEl.classList.contains('is-merged-weeks')) {
    const w0 = weekTileSpanStart(itemEl);
    const yTile =
      parseInt(String(itemEl.dataset.year || '').trim(), 10) ||
      parseInt(yearEl.value, 10);
    const wm = timelineWeekWindows.get(weekWinKey(yTile, w0));
    const lwEl = itemEl.querySelector('.lbl-week');
    const ldEl = itemEl.querySelector('.lbl-dates');
    if (lwEl) lwEl.textContent = 'S' + w0;
    if (ldEl && wm)
      ldEl.textContent = formatInclusiveDateRangeUtc(wm.actDeb, wm.actFinExcl);
    delete itemEl.dataset.isoWeekLast;
    delete itemEl.dataset.weekSpan;
    itemEl.classList.remove('is-merged-weeks');
  }
  itemEl.dataset.thumbState = '';
  itemEl.disabled = false;
  itemEl.classList.remove('is-nodata');
  itemEl.removeAttribute('aria-disabled');
  itemEl.title = '';
  delete itemEl.dataset.gapLower;
  delete itemEl.dataset.gapUpper;
  if (!wrap.querySelector('.thumb-skel')) {
    wrap.insertAdjacentHTML(
      'afterbegin',
      '<span class="thumb-skel" aria-hidden="true"></span>'
    );
  }
  try {
    /** @type {Record<string, string>} */
    const tq = {
      year: ctx.year,
      layerId: ctx.layerId,
      vmin: ctx.vmin,
      vmax: ctx.vmax,
      dwMin: ctx.dwMin,
    };
    if (isCov && actD && actF) {
      tq.actDeb = actD;
      tq.actFinExcl = actF;
      if (itemEl.dataset.isoWeekStart) tq.isoWeekStart = itemEl.dataset.isoWeekStart;
      if (itemEl.dataset.isoWeekEnd) tq.isoWeekEnd = itemEl.dataset.isoWeekEnd;
    } else if (iso) {
      tq.isoWeek = iso;
    }
    const thumb = await fetchApi('/api/map/tiles/delta/thumb', tq);
    const url = typeof thumb.thumbUrl === 'string' ? thumb.thumbUrl.trim() : '';
    if (!url) {
      const filled = await maybeFillGapAroundFailedThumb(
        itemEl,
        wrap,
        ck,
        failedIso,
        ctx,
        'direct'
      );
      if (!filled) return;
      return;
    }
    if (isCov && actD && actF) {
      thumbFetchCache.set(covThumbCacheKey(actD, actF, ctx), url);
    } else if (iso) thumbFetchCache.set(thumbCacheKey(iso, ctx), url);
    wrap.textContent = '';
    const img = document.createElement('img');
    img.alt = '';
    img.src = url;
    img.loading = 'lazy';
    itemEl.dataset.thumbCk = ck;
    itemEl.dataset.thumbState = 'ok';
    img.addEventListener(
      'error',
      () => {
        void maybeFillGapAroundFailedThumb(
          itemEl,
          wrap,
          ck,
          failedIso,
          ctx,
          'image'
        );
      },
      { once: true }
    );
    wrap.appendChild(img);
    scheduleTimelineMerge();
  } catch (e) {
    console.warn('Miniature Δ', iso || actD, e);
    void maybeFillGapAroundFailedThumb(itemEl, wrap, ck, failedIso, ctx, 'except');
  }
}

/** Plage [deb ; fin] affichée inclusive (EE : fin exclue). */
function formatInclusiveDateRangeUtc(debYmd, finExclYmd) {
  if (!debYmd || !finExclYmd) return '';
  try {
    const end = new Date(finExclYmd + 'T00:00:00.000Z');
    end.setUTCDate(end.getUTCDate() - 1);
    const finIncl = end.toISOString().slice(0, 10);
    const fmt = new Intl.DateTimeFormat('fr-FR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return (
      fmt.format(new Date(debYmd + 'T00:00:00.000Z')) +
      ' → ' +
      fmt.format(new Date(finIncl + 'T00:00:00.000Z'))
    );
  } catch {
    return '';
  }
}

/** @param {{ timelineIsoWeekMin?: number; timelineIsoWeekMax?: number }} [cfgMini] */
function setTimelineHint(cfgMini) {
  if (!timelineHintEl) return;
  const lo = cfgMini?.timelineIsoWeekMin;
  const hi = cfgMini?.timelineIsoWeekMax;
  if (typeof lo !== 'number' || typeof hi !== 'number')
    timelineHintEl.textContent = '';
  else
    timelineHintEl.textContent =
      `Semaines ISO ${lo} à ${hi} vs fin hiver (réf. script)`;
}

async function rebuildTimeline(cfg) {
  if (!timelineTrackEl) return;
  timelineTrackEl.textContent = '';
  clearWeekChronoReplacing();
  timelineWeekWindows.clear();
  timelineLoadedYears.clear();
  const yrCtl = parseInt(yearEl.value, 10);
  if (Number.isFinite(yrCtl)) timelineLoadedYears.add(yrCtl);
  thumbFetchCache.clear();
  timelineUsesCoverage = false;
  selectedActDeb = null;
  selectedActFinExcl = null;
  selectedCovIsoStart = null;
  selectedCovIsoEnd = null;
  setTimelineHint(cfg);

  try {
    const meta = await fetchApi('/api/map/timeline/weeks', { year: yearEl.value });
    const yr = parseInt(yearEl.value, 10);

    const weeksFlat = Array.isArray(meta.weeks) ? meta.weeks : [];
    for (let wx = 0; wx < weeksFlat.length; wx++) {
      const wRow = weeksFlat[wx];
      const iwk =
        typeof wRow.isoWeek === 'number'
          ? wRow.isoWeek
          : parseInt(String(wRow.isoWeek), 10);
      if (
        typeof wRow.actDeb === 'string' &&
        typeof wRow.actFinExcl === 'string' &&
        Number.isFinite(iwk)
      )
        timelineWeekWindows.set(
          weekWinKey(yr, iwk),
          {
            actDeb: wRow.actDeb,
            actFinExcl: wRow.actFinExcl,
          }
        );
    }

    /** @type {{ printempsDeb?: string; printempsFinExcl?: string }} */
    const season =
      meta.season && typeof meta.season === 'object' ? meta.season : {};
    const pb = season.printempsDeb || `${yr}-04-01`;
    const pf = season.printempsFinExcl || `${yr}-04-29`;
    const defaultDates = formatInclusiveDateRangeUtc(pb, pf);

    const bt = document.createElement('button');
    bt.type = 'button';
    bt.className =
      'timeline-item' +
      (selectedIsoWeek === null &&
      selectedActDeb == null &&
      selectedActFinExcl == null
        ? ' is-active'
        : '');
    bt.classList.add('is-default');
    bt.id = 'timelineSeasonBtn';
    bt.dataset.mode = 'season';
    bt.dataset.requiresThumb = '0';
    bt.innerHTML =
      '<div class="thumb-wrap">' +
      '<span class="muted" style="display:flex;height:100%;align-items:center;justify:center;font-size:10px;line-height:1.2;text-align:center;padding:4px">Δ fenêtre printemps<br/>(réf.)</span>' +
      '</div>' +
      '<span class="lbl-week">Défaut (printemps)</span>' +
      '<span class="lbl-dates">' +
      escapeHtml(defaultDates) +
      '</span>';
    bt.addEventListener('click', async () => {
      selectedIsoWeek = null;
      selectedActDeb = null;
      selectedActFinExcl = null;
      selectedCovIsoStart = null;
      selectedCovIsoEnd = null;
      selectedTimelineYear = null;
      syncTimelineActiveStates();
      try {
        await refreshDelta(yearEl.value, deltaLayerEl.value, { isoWeek: null });
      } catch (e) {
        metaEl.textContent = String(e && e.message ? e.message : e);
      }
    });
    timelineTrackEl.appendChild(bt);

    let cov = /** @type {null | { segments?: unknown[] }} */ (null);
    if (timelineWantsCoverage(cfg)) {
      const covSrc = cfg.timelineCoverageSourceDefault === 'dw' ? 'dw' : 's2';
      try {
        cov = await fetchApi('/api/map/timeline/coverage', {
          year: yearEl.value,
          coverageSource: covSrc,
        });
      } catch (eCv) {
        console.warn(eCv);
        cov = null;
      }
    }
    const covSeg = cov && Array.isArray(cov.segments) ? cov.segments : [];
    const useCovPath = covSeg.length > 0;

    if (useCovPath) {
      timelineUsesCoverage = true;
      /** @type {Array<{ isoWeekStart: number; isoWeekEnd: number; actDeb: string; actFinExcl: string; label: string }>} */
      const segs = /** @type {*} */ ([]);
      for (let sx = 0; sx < covSeg.length; sx++) {
        const raw = covSeg[sx];
        const o =
          typeof raw === 'object' && raw != null
            ? /** @type {Record<string, unknown>} */ (raw)
            : {};
        const w0 =
          typeof o.isoWeekStart === 'number'
            ? o.isoWeekStart
            : parseInt(String(o.isoWeekStart || '0'), 10);
        const w1 =
          typeof o.isoWeekEnd === 'number'
            ? o.isoWeekEnd
            : parseInt(String(o.isoWeekEnd || '0'), 10);
        const ad = typeof o.actDeb === 'string' ? o.actDeb : '';
        const af = typeof o.actFinExcl === 'string' ? o.actFinExcl : '';
        const lab =
          typeof o.label === 'string'
            ? o.label
            : 'S' + w0 + (w0 !== w1 ? '–S' + w1 : '');
        if (!Number.isFinite(w0) || !Number.isFinite(w1) || !ad || !af)
          continue;
        segs.push({
          isoWeekStart: w0,
          isoWeekEnd: w1,
          actDeb: ad,
          actFinExcl: af,
          label: lab,
        });
      }
      for (let sj = 0; sj < segs.length; sj++) {
        const sg = segs[sj];
        const w0 = sg.isoWeekStart;
        const w1 = sg.isoWeekEnd;
        for (let wk = w0; wk <= w1; wk++) pushWeekChrono(yr, wk);

        const b = document.createElement('button');
        b.type = 'button';
        b.className =
          'timeline-item' +
          ((selectedCovIsoStart != null &&
          selectedCovIsoEnd != null &&
          selectedCovIsoStart === w0 &&
          selectedCovIsoEnd === w1 &&
          selectedActDeb === sg.actDeb &&
          selectedActFinExcl === sg.actFinExcl)
            ? ' is-active'
            : '');
        b.dataset.mode = 'week';
        b.dataset.timelineSource = 'coverage';
        b.dataset.requiresThumb = '1';
        b.dataset.year = String(yr);
        b.dataset.isoWeek = String(w0);
        b.dataset.isoWeekStart = String(w0);
        b.dataset.isoWeekEnd = String(w1);
        b.dataset.actDeb = sg.actDeb;
        b.dataset.actFinExcl = sg.actFinExcl;
        b.innerHTML =
          '<div class="thumb-wrap"><span class="thumb-skel" aria-hidden="true"></span></div>' +
          '<span class="lbl-week">' +
          escapeHtml(sg.label) +
          '</span>' +
          '<span class="lbl-dates">' +
          escapeHtml(formatInclusiveDateRangeUtc(sg.actDeb, sg.actFinExcl)) +
          '</span>';
        b.addEventListener('click', async () => {
          selectedIsoWeek = w0;
          selectedCovIsoStart = w0;
          selectedCovIsoEnd = w1;
          selectedActDeb = sg.actDeb;
          selectedActFinExcl = sg.actFinExcl;
          selectedTimelineYear =
            parseInt(String(sg.actDeb).slice(0, 4), 10) || yr;
          syncTimelineActiveStates();
          try {
            await refreshDelta(deltaRefreshYear(), deltaLayerEl.value, {
              actDeb: sg.actDeb,
              actFinExcl: sg.actFinExcl,
              isoWeekStart: w0,
              isoWeekEnd: w1,
              isoWeek: w0,
            });
          } catch (e) {
            metaEl.textContent = String(e && e.message ? e.message : e);
          }
        });
        timelineTrackEl.appendChild(b);
      }
    } else {
      timelineUsesCoverage = false;
      const weeks = weeksFlat;
      for (let i = 0; i < weeks.length; i++) {
        const w = weeks[i];
        const iw =
          typeof w.isoWeek === 'number'
            ? w.isoWeek
            : parseInt(String(w.isoWeek), 10);
        if (!Number.isFinite(iw)) continue;

        pushWeekChrono(yr, iw);

        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.year = String(yr);
        b.className =
          'timeline-item' +
          (((selectedTimelineYear != null
            ? selectedTimelineYear === yr
            : yr === parseInt(yearEl.value, 10)) &&
          selectedIsoWeek === iw)
            ? ' is-active'
            : '');
        b.dataset.mode = 'week';
        b.dataset.isoWeek = String(iw);
        b.dataset.requiresThumb = '1';
        const dateLine =
          typeof w.actDeb === 'string' && typeof w.actFinExcl === 'string'
            ? formatInclusiveDateRangeUtc(w.actDeb, w.actFinExcl)
            : '';
        b.innerHTML =
          '<div class="thumb-wrap"><span class="thumb-skel" aria-hidden="true"></span></div>' +
          '<span class="lbl-week">S' +
          iw +
          '</span>' +
          '<span class="lbl-dates">' +
          escapeHtml(dateLine) +
          '</span>';
        b.addEventListener('click', async () => {
          selectedActDeb = null;
          selectedActFinExcl = null;
          selectedCovIsoStart = null;
          selectedCovIsoEnd = null;
          selectedIsoWeek = iw;
          selectedTimelineYear = yr;
          syncTimelineActiveStates();
          try {
            await refreshDelta(String(yr), deltaLayerEl.value, { isoWeek: iw });
          } catch (e) {
            metaEl.textContent = String(e && e.message ? e.message : e);
          }
        });
        timelineTrackEl.appendChild(b);
      }
    }

    attachThumbLoader();
  } catch (e) {
    console.error(e);
    timelineTrackEl.innerHTML =
      '<p class="muted small" style="padding:8px">Frise semaines indisponible.</p>';
  }
}

/** @param {Record<string, unknown>} cfg */
function getCfgYearRange(cfg) {
  const raw = cfg && cfg.years;
  const ys = Array.isArray(raw)
    ? /** @type {unknown[]} */ (raw)
        .map((y) => parseInt(String(y), 10))
        .filter((n) => Number.isFinite(n))
    : [];
  if (!ys.length) return { min: -Infinity, max: Infinity };
  return { min: Math.min(...ys), max: Math.max(...ys) };
}

const TIMELINE_SCROLL_STEP = 260;
const TIMELINE_EDGE_PX = 56;

let timelineCarouselWired = false;

/** @param {HTMLElement[]} buttons @param {'prepend'|'append'} place */
function insertWeekButtonsInOrder(buttons, place) {
  if (!timelineTrackEl || !buttons.length) return;
  if (place === 'prepend') {
    const firstW = timelineTrackEl.querySelector(
      '.timeline-item[data-mode="week"]'
    );
    const fr = document.createDocumentFragment();
    for (let i = 0; i < buttons.length; i++) fr.appendChild(buttons[i]);
    if (firstW) timelineTrackEl.insertBefore(fr, firstW);
    else timelineTrackEl.appendChild(fr);
  } else {
    for (let i = 0; i < buttons.length; i++)
      timelineTrackEl.appendChild(buttons[i]);
  }
}

/**
 * @param {'prev'|'next'} dir
 * @returns {Promise<void>}
 */
async function injectAdjacentYearAtEdge(dir) {
  const cfg = mapAppCfg;
  if (timelineInjectInFlight || !cfg) return;
  const loaded = [...timelineLoadedYears].filter((y) => Number.isFinite(y));
  if (!loaded.length) return;
  loaded.sort((a, b) => a - b);
  const { min: yrMin, max: yrMax } = getCfgYearRange(cfg);
  const cand =
    dir === 'prev' ? loaded[0] - 1 : loaded[loaded.length - 1] + 1;
  if (cand < yrMin || cand > yrMax) return;
  await injectTimelineYear(cand, dir === 'prev' ? 'prepend' : 'append');
}

/**
 * @param {number} dir -1 ou +1
 * @returns {Promise<void>}
 */
async function carouselStepOrExtend(dir) {
  const el = timelineTrackEl;
  if (!el) return;
  const atLeft = el.scrollLeft <= 10;
  const atRight = el.scrollLeft + el.clientWidth >= el.scrollWidth - 10;
  if (dir < 0 && atLeft) {
    await injectAdjacentYearAtEdge('prev');
    return;
  }
  if (dir > 0 && atRight) {
    await injectAdjacentYearAtEdge('next');
    return;
  }
  el.scrollBy({ left: dir * TIMELINE_SCROLL_STEP, behavior: 'smooth' });
}

/**
 * @param {number} targetYear
 * @param {'prepend'|'append'} place
 * @returns {Promise<void>}
 */
async function injectTimelineYear(targetYear, place) {
  const cfg = mapAppCfg;
  if (
    !cfg ||
    timelineInjectInFlight ||
    !(place === 'prepend' || place === 'append')
  )
    return;
  if (timelineLoadedYears.has(targetYear)) return;
  const { min: yMin, max: yMax } = getCfgYearRange(cfg);
  if (targetYear < yMin || targetYear > yMax) return;

  timelineInjectInFlight = true;
  const prevW = timelineTrackEl ? timelineTrackEl.scrollWidth : 0;
  const prevSl = timelineTrackEl ? timelineTrackEl.scrollLeft : 0;
  /** @type {HTMLElement[]} */
  const newBtns = [];

  try {
    const meta = await fetchApi('/api/map/timeline/weeks', {
      year: String(targetYear),
    });
    const weeksFlat = Array.isArray(meta.weeks) ? meta.weeks : [];
    for (let wx = 0; wx < weeksFlat.length; wx++) {
      const wRow = weeksFlat[wx];
      const iwk =
        typeof wRow.isoWeek === 'number'
          ? wRow.isoWeek
          : parseInt(String(wRow.isoWeek), 10);
      if (
        typeof wRow.actDeb === 'string' &&
        typeof wRow.actFinExcl === 'string' &&
        Number.isFinite(iwk)
      ) {
        timelineWeekWindows.set(
          weekWinKey(targetYear, iwk),
          {
            actDeb: wRow.actDeb,
            actFinExcl: wRow.actFinExcl,
          }
        );
      }
    }

    let cov = null;
    if (timelineWantsCoverage(cfg)) {
      const covSrc = cfg.timelineCoverageSourceDefault === 'dw' ? 'dw' : 's2';
      try {
        cov = await fetchApi('/api/map/timeline/coverage', {
          year: String(targetYear),
          coverageSource: covSrc,
        });
      } catch (eCv) {
        console.warn(eCv);
        cov = null;
      }
    }
    const covSeg = cov && Array.isArray(cov.segments) ? cov.segments : [];
    const useCovPath = timelineUsesCoverage && covSeg.length > 0;
    const yr = targetYear;

    if (useCovPath) {
      /** @type {Array<{ isoWeekStart: number; isoWeekEnd: number; actDeb: string; actFinExcl: string; label: string }>} */
      const segs = /** @type {*} */ ([]);
      for (let sx = 0; sx < covSeg.length; sx++) {
        const raw = covSeg[sx];
        const o =
          typeof raw === 'object' && raw != null
            ? /** @type {Record<string, unknown>} */ (raw)
            : {};
        const w0 =
          typeof o.isoWeekStart === 'number'
            ? o.isoWeekStart
            : parseInt(String(o.isoWeekStart || '0'), 10);
        const w1 =
          typeof o.isoWeekEnd === 'number'
            ? o.isoWeekEnd
            : parseInt(String(o.isoWeekEnd || '0'), 10);
        const ad = typeof o.actDeb === 'string' ? o.actDeb : '';
        const af = typeof o.actFinExcl === 'string' ? o.actFinExcl : '';
        const lab =
          typeof o.label === 'string'
            ? o.label
            : 'S' + w0 + (w0 !== w1 ? '–S' + w1 : '');
        if (!Number.isFinite(w0) || !Number.isFinite(w1) || !ad || !af)
          continue;
        segs.push({
          isoWeekStart: w0,
          isoWeekEnd: w1,
          actDeb: ad,
          actFinExcl: af,
          label: lab,
        });
      }
      for (let sj = 0; sj < segs.length; sj++) {
        const sg = segs[sj];
        const w0 = sg.isoWeekStart;
        const w1 = sg.isoWeekEnd;
        for (let wk = w0; wk <= w1; wk++) pushWeekChrono(yr, wk);

        const b = document.createElement('button');
        b.type = 'button';
        b.className =
          'timeline-item' +
          ((selectedCovIsoStart != null &&
            selectedCovIsoEnd != null &&
            selectedCovIsoStart === w0 &&
            selectedCovIsoEnd === w1 &&
            selectedActDeb === sg.actDeb &&
            selectedActFinExcl === sg.actFinExcl)
            ? ' is-active'
            : '');
        b.dataset.mode = 'week';
        b.dataset.timelineSource = 'coverage';
        b.dataset.requiresThumb = '1';
        b.dataset.year = String(yr);
        b.dataset.isoWeek = String(w0);
        b.dataset.isoWeekStart = String(w0);
        b.dataset.isoWeekEnd = String(w1);
        b.dataset.actDeb = sg.actDeb;
        b.dataset.actFinExcl = sg.actFinExcl;

        const segYFinal =
          parseInt(String(sg.actDeb).slice(0, 4), 10) || yr;
        const w0snap = w0;
        const w1snap = w1;
        b.addEventListener('click', async () => {
          selectedIsoWeek = w0snap;
          selectedCovIsoStart = w0snap;
          selectedCovIsoEnd = w1snap;
          selectedActDeb = sg.actDeb;
          selectedActFinExcl = sg.actFinExcl;
          selectedTimelineYear = Number.isFinite(segYFinal)
            ? segYFinal
            : yr;
          syncTimelineActiveStates();
          try {
            await refreshDelta(deltaRefreshYear(), deltaLayerEl.value, {
              actDeb: sg.actDeb,
              actFinExcl: sg.actFinExcl,
              isoWeekStart: w0snap,
              isoWeekEnd: w1snap,
              isoWeek: w0snap,
            });
          } catch (e) {
            metaEl.textContent = String(e && e.message ? e.message : e);
          }
        });
        b.innerHTML =
          '<div class="thumb-wrap"><span class="thumb-skel" aria-hidden="true"></span></div>' +
          '<span class="lbl-week">' +
          escapeHtml(sg.label) +
          '</span>' +
          '<span class="lbl-dates">' +
          escapeHtml(formatInclusiveDateRangeUtc(sg.actDeb, sg.actFinExcl)) +
          '</span>';
        newBtns.push(b);
      }
    } else {
      const weeks = weeksFlat;
      for (let i = 0; i < weeks.length; i++) {
        const w = weeks[i];
        const iw =
          typeof w.isoWeek === 'number'
            ? w.isoWeek
            : parseInt(String(w.isoWeek), 10);
        if (!Number.isFinite(iw)) continue;
        pushWeekChrono(yr, iw);

        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.year = String(yr);
        b.className =
          'timeline-item' +
          (((selectedTimelineYear != null
            ? selectedTimelineYear === yr
            : yr === parseInt(yearEl.value, 10)) &&
          selectedIsoWeek === iw)
            ? ' is-active'
            : '');
        b.dataset.mode = 'week';
        b.dataset.isoWeek = String(iw);
        b.dataset.requiresThumb = '1';
        const dateLine =
          typeof w.actDeb === 'string' && typeof w.actFinExcl === 'string'
            ? formatInclusiveDateRangeUtc(w.actDeb, w.actFinExcl)
            : '';
        const iws = iw;
        b.addEventListener('click', async () => {
          selectedActDeb = null;
          selectedActFinExcl = null;
          selectedCovIsoStart = null;
          selectedCovIsoEnd = null;
          selectedIsoWeek = iws;
          selectedTimelineYear = yr;
          syncTimelineActiveStates();
          try {
            await refreshDelta(String(yr), deltaLayerEl.value, { isoWeek: iws });
          } catch (e) {
            metaEl.textContent = String(e && e.message ? e.message : e);
          }
        });
        b.innerHTML =
          '<div class="thumb-wrap"><span class="thumb-skel" aria-hidden="true"></span></div>' +
          '<span class="lbl-week">S' +
          iw +
          '</span>' +
          '<span class="lbl-dates">' +
          escapeHtml(dateLine) +
          '</span>';
        newBtns.push(b);
      }
    }

    insertWeekButtonsInOrder(newBtns, place);
    timelineLoadedYears.add(targetYear);
    if (place === 'prepend' && timelineTrackEl) {
      timelineTrackEl.scrollLeft =
        prevSl + (timelineTrackEl.scrollWidth - prevW);
    }
    observeTimelineThumbs(newBtns);
  } catch (e) {
    console.warn('Frise année', targetYear, e);
  } finally {
    timelineInjectInFlight = false;
  }
}

function wireTimelineCarousel() {
  if (timelineCarouselWired || !timelineTrackEl) return;
  timelineCarouselWired = true;
  timelineScrollPrevEl?.addEventListener('click', () =>
    void carouselStepOrExtend(-1)
  );
  timelineScrollNextEl?.addEventListener('click', () =>
    void carouselStepOrExtend(1)
  );
  let edgeTid = 0;
  timelineTrackEl.addEventListener(
    'scroll',
    () => {
      window.clearTimeout(edgeTid);
      edgeTid = window.setTimeout(() => {
        const el = timelineTrackEl;
        if (!el || timelineInjectInFlight) return;
        if (el.scrollLeft <= TIMELINE_EDGE_PX) {
          void injectAdjacentYearAtEdge('prev');
        } else if (
          el.scrollLeft + el.clientWidth >=
          el.scrollWidth - TIMELINE_EDGE_PX
        ) {
          void injectAdjacentYearAtEdge('next');
        }
      }, 240);
    },
    { passive: true }
  );
}

/** @param {string} s */
function escapeHtml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildAuxToggles(layers) {
  auxTogglesEl.textContent = '';
  for (let i = 0; i < layers.length; i++) {
    const L = layers[i];
    const row = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = L.visible;
    cb.dataset.layerId = L.id;
    cb.addEventListener('change', () => {
      const lid = 'aux-layer-' + L.id;
      if (!map.getLayer(lid)) return;
      map.setLayoutProperty(lid, 'visibility', cb.checked ? 'visible' : 'none');
    });
    row.appendChild(cb);
    row.appendChild(document.createTextNode(L.name));
    auxTogglesEl.appendChild(row);
  }
}

async function boot() {
  if (!token) {
    hintEl.hidden = false;
    hintEl.textContent =
      'Crée mapbox-vite/.env.local avec VITE_MAPBOX_TOKEN=sk.… (voir env.template).';
  }

  const cfg = await fetchApi('/api/map/config', {});
  mapAppCfg = /** @type {Record<string, unknown>} */ (cfg);

  cfg.years.forEach((y) => {
    const o = document.createElement('option');
    o.value = String(y);
    o.textContent = String(y);
    yearEl.appendChild(o);
  });
  yearEl.value = String(cfg.defaultYear);

  cfg.legend.forEach((e) => {
    const o = document.createElement('option');
    o.value = e.id;
    o.textContent = e.label;
    deltaLayerEl.appendChild(o);
  });
  const defLayer =
    typeof cfg.defaultDeltaLayerId === 'string' &&
    cfg.legend.some((/** @type {{ id: string }} */ x) => x.id === cfg.defaultDeltaLayerId)
      ? cfg.defaultDeltaLayerId
      : cfg.legend[0].id;
  deltaLayerEl.value = defLayer;

  const first = currentDefaultsForLayer(cfg.legend, deltaLayerEl.value);
  vminEl.value = String(first.defaultMin);
  vmaxEl.value = String(first.defaultMax);
  dwMinEl.value = String(cfg.dwProbDefaultPct != null ? cfg.dwProbDefaultPct : 60);
  const slo = document.getElementById('studyLon');
  const sla = document.getElementById('studyLat');
  const sbu = document.getElementById('studyBufferM');
  if (slo instanceof HTMLInputElement) slo.value = String(cfg.lon);
  if (sla instanceof HTMLInputElement) sla.value = String(cfg.lat);
  if (sbu instanceof HTMLInputElement)
    sbu.value = String(
      cfg.bufferM != null ? /** @type {*} */ (cfg.bufferM) : 2000
    );

  opacityDeltaEl.value = String(first.opacity != null ? first.opacity : 0.92);

  /** [lng, lat] WGS84 — aligné sur `cfg` (site d’étude). */
  const center = [cfg.lon, cfg.lat];

  /** Mercator évite rendus vides avec certains fonds lorsque le globe est actif sous GL JS ≥3. */
  const mapOptsCommon = {
    container: 'map',
    projection: 'mercator',
    center,
    zoom: 11,
    transformRequest: transformMapRequest,
  };

  map = token
    ? new mapboxgl.Map({
        ...mapOptsCommon,
        style: 'mapbox://styles/mapbox/satellite-v9',
      })
    : new mapboxgl.Map({
        ...mapOptsCommon,
        style: {
          version: 8,
          sources: {
            osm: {
              type: 'raster',
              tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
              tileSize: 256,
              attribution: '© OpenStreetMap',
            },
          },
          layers: [{ id: 'bg', type: 'raster', source: 'osm' }],
        },
      });

  map.on('error', (ev) => {
    const raw = /** @type {{ message?: unknown; status?: unknown }} */ (ev.error);
    const msg =
      typeof raw?.message === 'string'
        ? raw.message
        : raw != null
          ? JSON.stringify(raw)
          : '';
    hintEl.hidden = false;
    hintEl.textContent =
      'Erreur Mapbox « ' +
      msg +
      ' » — sans jeton valide (VITE_MAPBOX_TOKEN + redémarrage de Vite) le fond peut rester vide ; voir aussi le pare-feu / api.mapbox.com.';
  });

  /** Après mise en page grid : certains layouts gardent canvas 0×0 jusqu'à resize(). */
  const ensureSize = () => {
    window.requestAnimationFrame(() => map && map.resize());
  };

  map.addControl(new mapboxgl.NavigationControl(), 'top-right');

  map.on('click', (e) => {
    const loIn = document.getElementById('studyLon');
    const laIn = document.getElementById('studyLat');
    if (!(loIn instanceof HTMLInputElement) || !(laIn instanceof HTMLInputElement)) return;
    loIn.value = String(e.lngLat.lng);
    laIn.value = String(e.lngLat.lat);
    if (studySiteMarker) studySiteMarker.setLngLat(e.lngLat);
  });

  document.getElementById('applyStudySite')?.addEventListener('click', () => {
    void reloadStudySiteMaps();
  });

  map.on('load', async () => {
    ensureSize();
    const aux = await fetchApi('/api/map/tiles/aux', { year: yearEl.value });
    addAuxiliaryLayers(aux);
    buildAuxToggles(aux.layers);
    fitMapFromBounds(aux.bounds);
    map.jumpTo({ center: [aux.center[1], aux.center[0]], zoom: aux.zoom });

    const slo = document.getElementById('studyLon');
    const sla = document.getElementById('studyLat');
    if (slo instanceof HTMLInputElement && sla instanceof HTMLInputElement) {
      const pin = document.createElement('div');
      pin.className = 'map-marker-study-pin';
      studySiteMarker = new mapboxgl.Marker({ element: pin, anchor: 'center' })
        .setLngLat([parseFloat(slo.value), parseFloat(sla.value)])
        .addTo(map);
    }

    const def = currentDefaultsForLayer(cfg.legend, deltaLayerEl.value);
    vminEl.value = String(def.defaultMin);
    vmaxEl.value = String(def.defaultMax);
    await rebuildTimeline(mapAppCfg);
    await refreshDelta(
      deltaRefreshYear(),
      deltaLayerEl.value,
      deltaOptsFromSelection()
    );
  });

  wireTimelineCarousel();

  yearEl.addEventListener('change', async () => {
    try {
      selectedTimelineYear = parseInt(yearEl.value, 10);
      const aux = await fetchApi('/api/map/tiles/aux', { year: yearEl.value });
      addAuxiliaryLayers(aux);
      buildAuxToggles(aux.layers);
      fitMapFromBounds(aux.bounds);
      clearTimelineThumbCache();
      await rebuildTimeline(mapAppCfg);
      await refreshDelta(
        deltaRefreshYear(),
        deltaLayerEl.value,
        deltaOptsFromSelection()
      );
    } catch (e) {
      metaEl.textContent = String(e && e.message ? e.message : e);
    }
  });

  deltaLayerEl.addEventListener('change', () => {
    const def = currentDefaultsForLayer(cfg.legend, deltaLayerEl.value);
    vminEl.value = String(def.defaultMin);
    vmaxEl.value = String(def.defaultMax);
    clearTimelineThumbCache();
    scheduleDelta();
  });

  [vminEl, vmaxEl, dwMinEl].forEach((el) =>
    el.addEventListener('input', () => {
      clearTimelineThumbCache();
      scheduleDelta();
    })
  );

  opacityDeltaEl.addEventListener('input', () => {
    if (map && map.getLayer('delta-raster')) {
      map.setPaintProperty('delta-raster', 'raster-opacity', Number(opacityDeltaEl.value));
    }
  });

  resetBtn.addEventListener('click', () => {
    const def = currentDefaultsForLayer(cfg.legend, deltaLayerEl.value);
    vminEl.value = String(def.defaultMin);
    vmaxEl.value = String(def.defaultMax);
    opacityDeltaEl.value = '0.92';
    deltaLayerEl.value =
      cfg.defaultDeltaLayerId &&
      cfg.legend.some((/** @type {{ id: string }} */ x) => x.id === cfg.defaultDeltaLayerId)
        ? cfg.defaultDeltaLayerId
        : def.id;
    const d2 = currentDefaultsForLayer(cfg.legend, deltaLayerEl.value);
    vminEl.value = String(d2.defaultMin);
    vmaxEl.value = String(d2.defaultMax);
    selectedIsoWeek = null;
    selectedActDeb = null;
    selectedActFinExcl = null;
    selectedCovIsoStart = null;
    selectedCovIsoEnd = null;
    selectedTimelineYear = null;
    void rebuildTimeline(mapAppCfg).then(() => scheduleDelta());
  });
}

boot().catch((e) => {
  console.error(e);
  metaEl.textContent = 'Erreur init : ' + (e && e.message ? e.message : e);
});
