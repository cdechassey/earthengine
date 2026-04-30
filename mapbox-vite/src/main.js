import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import './style.css';
import { authApi } from './api-auth.js';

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
const cadastreToggleEl = document.getElementById('cadastreToggle');
const cadastreOpacityEl = document.getElementById('cadastreOpacity');
const ignLidarShowBrutEl = document.getElementById('ignLidarShowBrut');
const ignLidarShowDegradeEl = document.getElementById('ignLidarShowDegrade');
const opacityIgnLidarEl = document.getElementById('opacityIgnLidar');
const ignLidarVizMinEl = document.getElementById('ignLidarVizMin');
const ignLidarVizMaxEl = document.getElementById('ignLidarVizMax');
const ignLidarLblLowEl = document.getElementById('ignLidarLblLow');
const ignLidarLblHighEl = document.getElementById('ignLidarLblHigh');
const ignLidarLegC0El = document.getElementById('ignLidarLegC0');
const ignLidarLegC1El = document.getElementById('ignLidarLegC1');
const ignLidarLegC2El = document.getElementById('ignLidarLegC2');
const ignLidarLegMidEl = document.getElementById('ignLidarLegMid');
const ignLidarLegendPresetEl = document.getElementById('ignLidarLegendPreset');
const ignLidarLegendResetEl = document.getElementById('ignLidarLegendReset');
const metaEl = document.getElementById('meta');
const accountStatusEl = document.getElementById('accountStatus');
const accountLogoutEl = document.getElementById('accountLogout');
const accountSwitchEl = document.getElementById('accountSwitchUser');
const accountSaveStateEl = document.getElementById('accountSaveState');
const accountLoadStateEl = document.getElementById('accountLoadState');
const accountMsgEl = document.getElementById('accountMsg');
const timelineTrackEl = document.getElementById('timelineTrack');
const timelineHintEl = document.getElementById('timelineHint');
const timelineScrollPrevEl = document.getElementById('timelineScrollPrev');
const timelineScrollNextEl = document.getElementById('timelineScrollNext');

let map = null;
/** Dernière session Django (nom affiché dans le panneau compte). */
let sessionUsername = null;
/** Référencée par rebuildTimeline / changement année après boot. */
let mapAppCfg = /** @type {Record<string, unknown> | null} */ (null);
/** Point d’étude EE sur la carte Mapbox */
let studySiteMarker = /** @type {mapboxgl.Marker | null} */ (null);
let auxLayerIds = [];
/** Source / calque raster cadastre IGN (toujours déplacé au-dessus du Δ après refresh). */
const CADASTRE_SOURCE_ID = 'ign-cadastre-parcels';
const CADASTRE_LAYER_ID = 'cadastre-parcellaire-express';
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
    if (chronCompare(c, failed) >= 0) continue;
    const ctx = ctxForYearString(c.year);
    const u = await thumbUrlForTimelineWeek(c.year, c.iso, ctx);
    if (u) {
      lower = { year: c.year, iso: c.iso, url: u };
      break;
    }
  }
  for (let i = 0; i < chrono.length; i++) {
    const c = chrono[i];
    if (chronCompare(c, failed) <= 0) continue;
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
        escapeHtml(eeFetchProxyPath(lowerUrl)) +
        '"/></div>'
    );
  }
  if (uw != null && upperUrl) {
    parts.push(
      '<div class="thumb-split-cell" title="Semaine S' +
        uw +
        ' (borne future)" aria-hidden="true"><img loading="lazy" alt="" src="' +
        escapeHtml(eeFetchProxyPath(upperUrl)) +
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
  if (chronCompare(lo, hi) >= 0) return;
  const between = timelineWeekChrono.filter((c) => {
    return (
      chronCompare(lo, c) < 0 &&
      chronCompare(c, hi) < 0 &&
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
    ensureIgnLidarHdLayer();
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

/** L’application carte n’est servie qu’aux utilisateurs authentifiés (API protégée + garde ici). */
function redirectToLogin() {
  const path = window.location.pathname + window.location.search;
  const next = path && path !== '/login.html' ? path : '/';
  window.location.replace('/login.html?next=' + encodeURIComponent(next));
}

/** @param {Record<string, string | undefined>} [q] */
async function fetchApi(path, q = {}) {
  const u = new URL(path, window.location.origin);
  const merged = Object.assign(siteQs(), q);
  Object.entries(merged).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  });
  const r = await fetch(u.pathname + u.search, { credentials: 'include' });
  if (r.status === 401) {
    redirectToLogin();
    throw new Error('Connexion requise');
  }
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

const IGN_LIDAR_PATH_DETECT_STORAGE_KEY = 'earthengine.mapbox.ignLidarPathDetect.v1';

function ignLidarPathDetectDefaults() {
  return {
    engine: 'classic',
    layer: '',
    texture_window: 5,
    context_window: 33,
    path_score_percentile: 72,
    directional_line_half_px: '',
    directional_angles: 18,
    min_major_axis_px: 32,
    simplify_m: 1.2,
    use_frangi: true,
    show_overlay: true,
    deeptrail_ndtm_radius_m: 6,
    deeptrail_prob_threshold: 50,
    deeptrail_min_cc_pixels: 50,
  };
}

function oddClampInt(n, min, max) {
  let v = Math.round(Number(n));
  if (!Number.isFinite(v)) v = min;
  v = Math.max(min, Math.min(max, v));
  if (v % 2 === 0) {
    if (v + 1 <= max) v += 1;
    else v -= 1;
  }
  return v;
}

function domToIgnLidarPathDetectCfg() {
  const d = ignLidarPathDetectDefaults();
  const g = (id) => document.getElementById(id);
  const lyr = g('ignPathLayer');
  const layer = lyr instanceof HTMLSelectElement ? lyr.value.trim() : '';
  const tw = g('ignPathTexWin');
  const ctx = g('ignPathCtxWin');
  const score = g('ignPathScorePct');
  const dh = g('ignPathDirHalf');
  const ang = g('ignPathDirAngles');
  const maj = g('ignPathMinMajor');
  const sim = g('ignPathSimplifyM');
  const fr = g('ignPathUseFrangi');
  const ov = g('ignPathShowOverlay');
  const eng = g('ignPathEngine');
  const dtr = g('ignPathDeeptrailRadiusM');
  const dtt = g('ignPathDeeptrailProbThr');
  const dtc = g('ignPathDeeptrailMinCc');
  let engine = 'classic';
  if (eng instanceof HTMLSelectElement && (eng.value === 'deeptrail' || eng.value === 'classic'))
    engine = eng.value;
  return {
    engine,
    layer: layer === 'mnt' || layer === 'mnh' || layer === 'mns' ? layer : '',
    texture_window:
      tw instanceof HTMLInputElement ? oddClampInt(tw.value, 3, 21) : d.texture_window,
    context_window:
      ctx instanceof HTMLInputElement ? oddClampInt(ctx.value, 15, 61) : d.context_window,
    path_score_percentile:
      score instanceof HTMLInputElement
        ? Math.max(50, Math.min(99.5, Number(score.value) || d.path_score_percentile))
        : d.path_score_percentile,
    directional_line_half_px:
      dh instanceof HTMLInputElement ? String(dh.value || '').trim() : '',
    directional_angles:
      ang instanceof HTMLInputElement
        ? Math.max(6, Math.min(36, parseInt(ang.value, 10) || d.directional_angles))
        : d.directional_angles,
    min_major_axis_px:
      maj instanceof HTMLInputElement
        ? Math.max(8, Math.min(200, Number(maj.value) || d.min_major_axis_px))
        : d.min_major_axis_px,
    simplify_m:
      sim instanceof HTMLInputElement
        ? Math.max(0.2, Math.min(10, Number(sim.value) || d.simplify_m))
        : d.simplify_m,
    use_frangi: fr instanceof HTMLInputElement ? fr.checked : d.use_frangi,
    show_overlay: ov instanceof HTMLInputElement ? ov.checked : d.show_overlay,
    deeptrail_ndtm_radius_m:
      dtr instanceof HTMLInputElement
        ? Math.max(1, Math.min(40, Number(dtr.value) || d.deeptrail_ndtm_radius_m))
        : d.deeptrail_ndtm_radius_m,
    deeptrail_prob_threshold:
      dtt instanceof HTMLInputElement
        ? Math.max(5, Math.min(95, parseInt(dtt.value, 10) || d.deeptrail_prob_threshold))
        : d.deeptrail_prob_threshold,
    deeptrail_min_cc_pixels:
      dtc instanceof HTMLInputElement
        ? Math.max(0, Math.min(500, parseInt(dtc.value, 10) || d.deeptrail_min_cc_pixels))
        : d.deeptrail_min_cc_pixels,
  };
}

function persistIgnLidarPathDetectCfg() {
  try {
    localStorage.setItem(
      IGN_LIDAR_PATH_DETECT_STORAGE_KEY,
      JSON.stringify(domToIgnLidarPathDetectCfg())
    );
  } catch {
    /* */
  }
}

function loadIgnLidarPathDetectCfg() {
  try {
    const raw = localStorage.getItem(IGN_LIDAR_PATH_DETECT_STORAGE_KEY);
    if (!raw) return ignLidarPathDetectDefaults();
    const j = JSON.parse(raw);
    return { ...ignLidarPathDetectDefaults(), ...j };
  } catch {
    return ignLidarPathDetectDefaults();
  }
}

function applyIgnLidarPathDetectCfgToDom(cfg) {
  const d = ignLidarPathDetectDefaults();
  const m = Object.assign({}, d, cfg);
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement)
      el.value = String(val);
  };
  const lyr = m.layer === 'mnt' || m.layer === 'mnh' || m.layer === 'mns' ? m.layer : '';
  const elLyr = document.getElementById('ignPathLayer');
  if (elLyr instanceof HTMLSelectElement) elLyr.value = lyr;
  const elEng = document.getElementById('ignPathEngine');
  if (elEng instanceof HTMLSelectElement)
    elEng.value = m.engine === 'deeptrail' ? 'deeptrail' : 'classic';
  set('ignPathTexWin', m.texture_window);
  set('ignPathCtxWin', m.context_window);
  set('ignPathScorePct', m.path_score_percentile);
  const dhEl = document.getElementById('ignPathDirHalf');
  if (dhEl instanceof HTMLInputElement) {
    const v = m.directional_line_half_px;
    dhEl.value = v === '' || v === undefined || v === null ? '' : String(v);
  }
  set('ignPathDirAngles', m.directional_angles);
  set('ignPathMinMajor', m.min_major_axis_px);
  set('ignPathSimplifyM', m.simplify_m);
  const fr = document.getElementById('ignPathUseFrangi');
  if (fr instanceof HTMLInputElement) fr.checked = !!m.use_frangi;
  const ov = document.getElementById('ignPathShowOverlay');
  if (ov instanceof HTMLInputElement)
    ov.checked = m.show_overlay !== undefined ? !!m.show_overlay : true;
  set('ignPathDeeptrailRadiusM', m.deeptrail_ndtm_radius_m);
  set('ignPathDeeptrailProbThr', m.deeptrail_prob_threshold);
  set('ignPathDeeptrailMinCc', m.deeptrail_min_cc_pixels);
}

function resolveIgnPathLayerFromDom() {
  const sel = document.getElementById('ignPathLayer');
  const mode = sel instanceof HTMLSelectElement ? sel.value.trim() : '';
  if (mode === 'mnt' || mode === 'mnh' || mode === 'mns') return mode;
  const rawLy = String(import.meta.env.VITE_IGN_LIDAR_HD_LAYER || 'mnt').trim().toLowerCase();
  return rawLy === 'mnh' || rawLy === 'mns' ? rawLy : 'mnt';
}

/** Champs pour POST `/api/map/lidar-paths/detect`. */
function domToIgnLidarPathDetectBodyApi() {
  const c = domToIgnLidarPathDetectCfg();
  const body = {
    engine: c.engine === 'deeptrail' ? 'deeptrail' : 'classic',
    texture_window: c.texture_window,
    context_window: c.context_window,
    path_score_percentile: c.path_score_percentile,
    directional_angles: c.directional_angles,
    min_major_axis_px: c.min_major_axis_px,
    simplify_m: c.simplify_m,
    use_frangi: c.use_frangi,
    deeptrail_ndtm_radius_m: c.deeptrail_ndtm_radius_m,
    deeptrail_prob_threshold: c.deeptrail_prob_threshold,
    deeptrail_min_cc_pixels: c.deeptrail_min_cc_pixels,
  };
  const dh = String(c.directional_line_half_px || '').trim();
  if (dh !== '' && dh.toLowerCase() !== 'auto') {
    const n = parseInt(dh, 10);
    if (Number.isFinite(n)) body.directional_line_half_px = Math.max(4, Math.min(32, n));
  }
  return body;
}

let _ignPathDetPersistT = 0;
function schedulePersistIgnLidarPathDetect() {
  window.clearTimeout(_ignPathDetPersistT);
  _ignPathDetPersistT = window.setTimeout(() => persistIgnLidarPathDetectCfg(), 320);
}

function syncIgnLidarPathsLayerVisibility() {
  if (!map || !map.getLayer(IGN_LIDAR_PATHS_LAYER)) return;
  const el = document.getElementById('ignPathShowOverlay');
  const on = !(el instanceof HTMLInputElement) || el.checked;
  try {
    map.setLayoutProperty(IGN_LIDAR_PATHS_LAYER, 'visibility', on ? 'visible' : 'none');
  } catch {
    /* */
  }
}

function wireIgnLidarPathDetectUi() {
  applyIgnLidarPathDetectCfgToDom(loadIgnLidarPathDetectCfg());
  const onCh = () => schedulePersistIgnLidarPathDetect();
  const onChVis = () => {
    schedulePersistIgnLidarPathDetect();
    syncIgnLidarPathsLayerVisibility();
  };
  for (const id of [
    'ignPathEngine',
    'ignPathLayer',
    'ignPathTexWin',
    'ignPathCtxWin',
    'ignPathScorePct',
    'ignPathDirHalf',
    'ignPathDirAngles',
    'ignPathMinMajor',
    'ignPathSimplifyM',
    'ignPathUseFrangi',
    'ignPathDeeptrailRadiusM',
    'ignPathDeeptrailProbThr',
    'ignPathDeeptrailMinCc',
  ]) {
    document.getElementById(id)?.addEventListener('input', onCh);
    document.getElementById(id)?.addEventListener('change', onCh);
  }
  document.getElementById('ignPathShowOverlay')?.addEventListener('change', onChVis);
  document.getElementById('ignPathShowOverlay')?.addEventListener('input', onChVis);
  document.getElementById('ignPathDetectReset')?.addEventListener('click', () => {
    applyIgnLidarPathDetectCfgToDom(ignLidarPathDetectDefaults());
    persistIgnLidarPathDetectCfg();
    syncIgnLidarPathsLayerVisibility();
  });
  document.getElementById('ignLidarDetectPaths')?.addEventListener('click', () => {
    void runIgnLidarPathDetection();
  });
}

function collectUserMapPayload() {
  const auxVisibility = {};
  auxTogglesEl?.querySelectorAll('input[type=checkbox]').forEach((cb) => {
    if (!(cb instanceof HTMLInputElement) || !cb.id.startsWith('aux-layer-')) return;
    auxVisibility[cb.id.slice('aux-layer-'.length)] = cb.checked;
  });
  const slo = document.getElementById('studyLon');
  const sla = document.getElementById('studyLat');
  const sbu = document.getElementById('studyBufferM');
  return {
    version: 1,
    year: yearEl instanceof HTMLSelectElement ? yearEl.value : '',
    deltaLayerId: deltaLayerEl instanceof HTMLSelectElement ? deltaLayerEl.value : '',
    vmin: vminEl instanceof HTMLInputElement ? vminEl.value : '',
    vmax: vmaxEl instanceof HTMLInputElement ? vmaxEl.value : '',
    dwMin: dwMinEl instanceof HTMLInputElement ? dwMinEl.value : '',
    opacityDelta: opacityDeltaEl instanceof HTMLInputElement ? opacityDeltaEl.value : '',
    studyLon: slo instanceof HTMLInputElement ? slo.value : '',
    studyLat: sla instanceof HTMLInputElement ? sla.value : '',
    studyBufferM: sbu instanceof HTMLInputElement ? sbu.value : '',
    auxVisibility,
    cadastreVisible:
      cadastreToggleEl instanceof HTMLInputElement ? cadastreToggleEl.checked : false,
    cadastreOpacity:
      cadastreOpacityEl instanceof HTMLInputElement ? cadastreOpacityEl.value : '',
    ignLidar: {
      showBrut:
        ignLidarShowBrutEl instanceof HTMLInputElement ? ignLidarShowBrutEl.checked : false,
      showDegrade:
        ignLidarShowDegradeEl instanceof HTMLInputElement
          ? ignLidarShowDegradeEl.checked
          : false,
      opacity:
        opacityIgnLidarEl instanceof HTMLInputElement ? opacityIgnLidarEl.value : '',
      legend: domToIgnLidarLegendCfg(),
      pathDetect: domToIgnLidarPathDetectCfg(),
    },
  };
}

/** @param {Record<string, unknown>} p */
async function applyUserMapPayload(p) {
  if (!p || typeof p !== 'object') return;
  if (typeof p.year === 'string' && yearEl instanceof HTMLSelectElement) {
    const y = p.year;
    if ([...yearEl.options].some((o) => o.value === y)) yearEl.value = y;
  }
  if (typeof p.deltaLayerId === 'string' && deltaLayerEl instanceof HTMLSelectElement) {
    const id = p.deltaLayerId;
    if ([...deltaLayerEl.options].some((o) => o.value === id)) deltaLayerEl.value = id;
  }
  if (typeof p.vmin === 'string' && vminEl instanceof HTMLInputElement) vminEl.value = p.vmin;
  if (typeof p.vmax === 'string' && vmaxEl instanceof HTMLInputElement) vmaxEl.value = p.vmax;
  if (typeof p.dwMin === 'string' && dwMinEl instanceof HTMLInputElement) dwMinEl.value = p.dwMin;
  if (typeof p.opacityDelta === 'string' && opacityDeltaEl instanceof HTMLInputElement)
    opacityDeltaEl.value = p.opacityDelta;
  const slo = document.getElementById('studyLon');
  const sla = document.getElementById('studyLat');
  const sbu = document.getElementById('studyBufferM');
  if (typeof p.studyLon === 'string' && slo instanceof HTMLInputElement) slo.value = p.studyLon;
  if (typeof p.studyLat === 'string' && sla instanceof HTMLInputElement) sla.value = p.studyLat;
  if (typeof p.studyBufferM === 'string' && sbu instanceof HTMLInputElement)
    sbu.value = p.studyBufferM;
  if (p.auxVisibility && typeof p.auxVisibility === 'object') {
    for (const [id, vis] of Object.entries(
      /** @type {Record<string, boolean>} */ (p.auxVisibility)
    )) {
      const cb = document.getElementById('aux-layer-' + id);
      if (cb instanceof HTMLInputElement) cb.checked = !!vis;
    }
  }
  if (typeof p.cadastreVisible === 'boolean' && cadastreToggleEl instanceof HTMLInputElement)
    cadastreToggleEl.checked = p.cadastreVisible;
  if (typeof p.cadastreOpacity === 'string' && cadastreOpacityEl instanceof HTMLInputElement)
    cadastreOpacityEl.value = p.cadastreOpacity;
  const il = p.ignLidar && typeof p.ignLidar === 'object' ? p.ignLidar : null;
  if (il) {
    if (typeof il.showBrut === 'boolean' && ignLidarShowBrutEl instanceof HTMLInputElement)
      ignLidarShowBrutEl.checked = il.showBrut;
    if (typeof il.showDegrade === 'boolean' && ignLidarShowDegradeEl instanceof HTMLInputElement)
      ignLidarShowDegradeEl.checked = il.showDegrade;
    if (typeof il.opacity === 'string' && opacityIgnLidarEl instanceof HTMLInputElement)
      opacityIgnLidarEl.value = il.opacity;
    const leg = il.legend;
    if (leg && typeof leg === 'object')
      applyIgnLidarLegendCfgToDom(
        /** @type {Parameters<typeof applyIgnLidarLegendCfgToDom>[0]} */ (leg)
      );
    const pd = il.pathDetect;
    if (pd && typeof pd === 'object')
      applyIgnLidarPathDetectCfgToDom(/** @type {Record<string, unknown>} */ (pd));
  }
  persistIgnLidarLegend(domToIgnLidarLegendCfg());
  persistIgnLidarPathDetectCfg();
  syncIgnLidarPathsLayerVisibility();
  clearTimelineThumbCache();
  await reloadStudySiteMaps();
}

function setAccountMessage(text) {
  if (accountMsgEl) accountMsgEl.textContent = text || '';
}

async function refreshAccountStatus() {
  try {
    const r = await fetch('/api/auth/whoami', { credentials: 'include' });
    if (r.ok) {
      const j = /** @type {{ username?: string }} */ (await r.json());
      sessionUsername = (j && j.username) || null;
      if (accountStatusEl)
        accountStatusEl.textContent = sessionUsername
          ? 'Connecté : ' + sessionUsername
          : 'Connecté';
      return true;
    }
  } catch {
    /* */
  }
  sessionUsername = null;
  if (accountStatusEl) accountStatusEl.textContent = 'Non connecté';
  return false;
}

function wireAccountPanel() {
  accountSwitchEl?.addEventListener('click', async () => {
    setAccountMessage('');
    try {
      await authApi('POST', '/api/auth/logout', {});
    } catch {
      /* */
    }
    sessionUsername = null;
    const next = window.location.pathname + window.location.search || '/';
    window.location.href = '/login.html?next=' + encodeURIComponent(next || '/');
  });
  accountLogoutEl?.addEventListener('click', async () => {
    setAccountMessage('');
    try {
      await authApi('POST', '/api/auth/logout', {});
    } catch {
      /* */
    }
    sessionUsername = null;
    window.location.href = '/login.html';
  });
  accountSaveStateEl?.addEventListener('click', async () => {
    setAccountMessage('');
    const ok = await refreshAccountStatus();
    if (!ok) {
      setAccountMessage('Connectez-vous pour enregistrer.');
      return;
    }
    try {
      await authApi('PATCH', '/api/me/map-state', {
        payload: collectUserMapPayload(),
      });
      setAccountMessage('Vue enregistrée.');
    } catch (e) {
      setAccountMessage(String(e && e.message ? e.message : e));
    }
  });
  accountLoadStateEl?.addEventListener('click', async () => {
    setAccountMessage('');
    const ok = await refreshAccountStatus();
    if (!ok) {
      setAccountMessage('Connectez-vous pour restaurer.');
      return;
    }
    try {
      const r = await fetch('/api/me/map-state', { credentials: 'include' });
      if (!r.ok) throw new Error(await r.text());
      const payload = await r.json();
      await applyUserMapPayload(
        payload && typeof payload === 'object'
          ? /** @type {Record<string, unknown>} */ (payload)
          : {}
      );
      setAccountMessage('Vue restaurée.');
    } catch (e) {
      setAccountMessage(String(e && e.message ? e.message : e));
    }
  });
}

const IGN_LIDAR_LEGEND_STORAGE_KEY = 'earthengine.mapbox.ignLidarLegend.v1';

/** Modèles préréglés pour la bande de légende (indépendante du rendu IGN en niveaux de gris). */
const IGN_LIDAR_LEGEND_PRESETS = {
  terrain: { c: ['#1a4988', '#67b869', '#f7e596'], midPct: 50 },
  neutre: { c: ['#242424', '#9e9e9e', '#ececec'], midPct: 50 },
  chaud: { c: ['#2c0656', '#cf543f', '#fefebd'], midPct: 55 },
  froid: { c: ['#08306b', '#67a9cf', '#f7fcf5'], midPct: 50 },
};

/** @returns {{ v: number; c: string[]; midPct: number; lblLow: string; lblHigh: string; preset: string }} */
function ignLidarLegendDefaults() {
  const p = IGN_LIDAR_LEGEND_PRESETS.terrain;
  return {
    v: 1,
    c: p.c.slice(),
    midPct: p.midPct,
    lblLow: 'Bas relief',
    lblHigh: 'Haut relief',
    preset: 'terrain',
    vizMin: 0,
    vizMax: 100,
  };
}

/** @param {string} hex @param {string} fb */
function normalizeHexColor(hex, fb) {
  const s = String(hex || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  return fb;
}

/** @returns {{ vizMin: number; vizMax: number }} */
function clampIgnLidarVizPair(lo, hi) {
  let a = Number.isFinite(Number(lo)) ? Math.round(Number(lo)) : 0;
  let b = Number.isFinite(Number(hi)) ? Math.round(Number(hi)) : 100;
  a = Math.max(0, Math.min(98, a));
  b = Math.max(2, Math.min(100, b));
  if (a >= b) b = Math.min(100, a + 2);
  return { vizMin: a, vizMax: b };
}

/**
 * Bornes min/max de la plage (%) → couleurs min/max (c0, c2). Couleur milieu (c1) à une position fixe sur le
 * curseur « milieu » (15–85 % du volet), **sur l’intervalle affiché** [vizMin, vizMax], indépendamment de la
 * largeur de la plage — sinon, avec l’ancien calcul `(midGlobal - lo) / span`, un intervalle étroit qui ne
 * recouvre pas le % global faisait tomber c1 (deux couleurs seulement) et changeait la gamme à l’écran.
 */
function ignLidarLegendPaletteGeometry(cfg) {
  const vz = clampIgnLidarVizPair(cfg.vizMin, cfg.vizMax);
  const loPct = vz.vizMin;
  const hiPct = vz.vizMax;
  const spanPct = hiPct - loPct;
  const lo01 = loPct / 100;
  const hi01 = hiPct / 100;
  const span01 = hi01 - lo01;

  const midPctSlider = Math.min(85, Math.max(15, Number(cfg.midPct) || 50));
  const [c0, c1, c2] = cfg.c;

  if (spanPct <= 0 || span01 <= 1e-9) {
    return {
      vz,
      lo01,
      hi01,
      loPct,
      hiPct,
      spanPct,
      tMid: 0.5,
      threeStop: false,
      c0,
      c1,
      c2,
      posMidPct: (loPct + hiPct) / 2,
    };
  }

  /** Fraction [0,1] le long de l’intervalle utile : même profil que le curseur milieu (15 → 0, 85 → 1). */
  const tMid = (midPctSlider - 15) / (85 - 15);
  const eps = 0.018;
  const threeStop = tMid > eps && tMid < 1 - eps;
  let posMidPct = loPct + tMid * spanPct;
  posMidPct = Math.min(hiPct - 0.05, Math.max(loPct + 0.05, posMidPct));

  return {
    vz,
    lo01,
    hi01,
    loPct,
    hiPct,
    spanPct,
    tMid,
    threeStop,
    c0,
    c1,
    c2,
    posMidPct,
  };
}

/** Couleur transparente pour masquer la luminance hors plage (`raster-color` sur domaine [0,1]). */
const IGN_LIDAR_RASTER_TRANSPARENT = 'rgba(0, 0, 0, 0)';

/**
 * Largeur des fronts aux bornes min/max (évite un léger fondu linéaire vers la zone utile).
 * @param {number} lo01
 * @param {number} hi01
 */
function ignLidarRasterMaskEps(lo01, hi01) {
  const span01 = hi01 - lo01;
  return Math.max(1e-6, Math.min(span01 * 1e-5, lo01, 1 - hi01, 5e-5));
}

/**
 * Complète une expression `interpolate` / `raster-value` : zones [0, lo) et (hi, 1] en alpha 0.
 * Mapbox plaquait sans cela les pixels hors plage sur les couleurs min/max (bords de rampe).
 * @param {unknown[]} instr
 * @param {number} lo01
 * @param {number} hi01
 * @param {(ins: unknown[]) => void} innerStops lo..hi (strictement dans [0,1])
 */
function ignLidarRasterColorPushMaskedRamp(instr, lo01, hi01, innerStops) {
  const eps = ignLidarRasterMaskEps(lo01, hi01);
  if (lo01 > eps) {
    instr.push(0, IGN_LIDAR_RASTER_TRANSPARENT, lo01 - eps, IGN_LIDAR_RASTER_TRANSPARENT);
  }
  innerStops(instr);
  if (hi01 < 1 - eps) {
    instr.push(hi01 + eps, IGN_LIDAR_RASTER_TRANSPARENT, 1, IGN_LIDAR_RASTER_TRANSPARENT);
  }
}

/** Dégradé uniquement sur la bande visible entre vizMin et vizMax (pas de zones hors plage). */
function ignLidarLegendGradientCss(cfg) {
  const g = ignLidarLegendPaletteGeometry(cfg);
  const { c0, c1, c2, threeStop, tMid } = g;
  if (!threeStop) {
    return `linear-gradient(to right, ${c0}, ${c2})`;
  }
  const pct = Math.round(tMid * 1000) / 10;
  return (
    'linear-gradient(to right, ' +
    c0 +
    ' 0%, ' +
    c1 +
    ' ' +
    pct +
    '%, ' +
    c2 +
    ' 100%)'
  );
}

function loadIgnLidarLegendCfg() {
  try {
    const raw = localStorage.getItem(IGN_LIDAR_LEGEND_STORAGE_KEY);
    if (!raw) return ignLidarLegendDefaults();
    const j = /** @type {Record<string, unknown>} */ (JSON.parse(raw));
    const d = ignLidarLegendDefaults();
    if (!Array.isArray(j.c) || j.c.length !== 3) return d;
    const c = [
      normalizeHexColor(String(j.c[0]), d.c[0]),
      normalizeHexColor(String(j.c[1]), d.c[1]),
      normalizeHexColor(String(j.c[2]), d.c[2]),
    ];
    const midPct = Number.isFinite(Number(j.midPct))
      ? Math.min(85, Math.max(15, Math.round(Number(j.midPct))))
      : d.midPct;
    const vizMin = Number.isFinite(Number(j.vizMin))
      ? Math.min(98, Math.max(0, Math.round(Number(j.vizMin))))
      : d.vizMin;
    let vizMax = Number.isFinite(Number(j.vizMax))
      ? Math.min(100, Math.max(2, Math.round(Number(j.vizMax))))
      : d.vizMax;
    if (vizMin >= vizMax) vizMax = Math.min(100, vizMin + 2);
    const lblLow =
      typeof j.lblLow === 'string' && j.lblLow.trim() !== '' ? j.lblLow.trim() : d.lblLow;
    const lblHigh =
      typeof j.lblHigh === 'string' && j.lblHigh.trim() !== '' ? j.lblHigh.trim() : d.lblHigh;
    const presetKey = typeof j.preset === 'string' ? j.preset : '';
    const preset =
      presetKey && presetKey in IGN_LIDAR_LEGEND_PRESETS ? presetKey : '';
    return { v: 1, c, midPct, lblLow, lblHigh, preset, vizMin, vizMax };
  } catch {
    return ignLidarLegendDefaults();
  }
}

/** @param {{ c: string[]; midPct: number; lblLow: string; lblHigh: string; preset: string }} cfg */
function persistIgnLidarLegend(cfg) {
  try {
    localStorage.setItem(IGN_LIDAR_LEGEND_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    /* quota / mode privé */
  }
}

function domToIgnLidarLegendCfg() {
  const d = ignLidarLegendDefaults();
  const c0 =
    ignLidarLegC0El instanceof HTMLInputElement
      ? ignLidarLegC0El.value
      : d.c[0];
  const c1 =
    ignLidarLegC1El instanceof HTMLInputElement
      ? ignLidarLegC1El.value
      : d.c[1];
  const c2 =
    ignLidarLegC2El instanceof HTMLInputElement
      ? ignLidarLegC2El.value
      : d.c[2];
  const midRaw =
    ignLidarLegMidEl instanceof HTMLInputElement
      ? Number(ignLidarLegMidEl.value)
      : d.midPct;
  const midPct = Number.isFinite(midRaw)
    ? Math.min(85, Math.max(15, Math.round(midRaw)))
    : d.midPct;
  const lblLow =
    ignLidarLblLowEl instanceof HTMLInputElement
      ? ignLidarLblLowEl.value.trim()
      : d.lblLow;
  const lblHigh =
    ignLidarLblHighEl instanceof HTMLInputElement
      ? ignLidarLblHighEl.value.trim()
      : d.lblHigh;
  const preset =
    ignLidarLegendPresetEl instanceof HTMLSelectElement
      ? String(ignLidarLegendPresetEl.value || '').trim()
      : '';
  const vz = clampIgnLidarVizPair(
    ignLidarVizMinEl instanceof HTMLInputElement
      ? Number(ignLidarVizMinEl.value)
      : d.vizMin,
    ignLidarVizMaxEl instanceof HTMLInputElement
      ? Number(ignLidarVizMaxEl.value)
      : d.vizMax
  );
  return {
    v: 1,
    c: [
      normalizeHexColor(c0, d.c[0]),
      normalizeHexColor(c1, d.c[1]),
      normalizeHexColor(c2, d.c[2]),
    ],
    midPct,
    lblLow: lblLow || d.lblLow,
    lblHigh: lblHigh || d.lblHigh,
    preset: preset in IGN_LIDAR_LEGEND_PRESETS ? preset : '',
    vizMin: vz.vizMin,
    vizMax: vz.vizMax,
  };
}

/** @param {{ c: string[]; midPct: number; lblLow: string; lblHigh: string; preset: string; vizMin?: number; vizMax?: number }} cfg */
function applyIgnLidarLegendCfgToDom(cfg) {
  const d = ignLidarLegendDefaults();
  const merged = {
    ...d,
    ...cfg,
    c:
      cfg.c && cfg.c.length === 3
        ? [
            normalizeHexColor(cfg.c[0], d.c[0]),
            normalizeHexColor(cfg.c[1], d.c[1]),
            normalizeHexColor(cfg.c[2], d.c[2]),
          ]
        : d.c.slice(),
    midPct:
      Number.isFinite(cfg.midPct)
        ? Math.min(85, Math.max(15, Math.round(Number(cfg.midPct))))
        : d.midPct,
    lblLow: cfg.lblLow || d.lblLow,
    lblHigh: cfg.lblHigh || d.lblHigh,
    preset: cfg.preset && cfg.preset in IGN_LIDAR_LEGEND_PRESETS ? cfg.preset : '',
    vizMin:
      cfg.vizMin != null && Number.isFinite(Number(cfg.vizMin))
        ? Number(cfg.vizMin)
        : d.vizMin,
    vizMax:
      cfg.vizMax != null && Number.isFinite(Number(cfg.vizMax))
        ? Number(cfg.vizMax)
        : d.vizMax,
  };
  const vzDom = clampIgnLidarVizPair(merged.vizMin, merged.vizMax);
  merged.vizMin = vzDom.vizMin;
  merged.vizMax = vzDom.vizMax;
  if (
    ignLidarLegC0El instanceof HTMLInputElement &&
    ignLidarLegC1El instanceof HTMLInputElement &&
    ignLidarLegC2El instanceof HTMLInputElement
  ) {
    ignLidarLegC0El.value = merged.c[0];
    ignLidarLegC1El.value = merged.c[1];
    ignLidarLegC2El.value = merged.c[2];
  }
  if (ignLidarLegMidEl instanceof HTMLInputElement)
    ignLidarLegMidEl.value = String(merged.midPct);
  if (ignLidarLblLowEl instanceof HTMLInputElement)
    ignLidarLblLowEl.value = merged.lblLow;
  if (ignLidarLblHighEl instanceof HTMLInputElement)
    ignLidarLblHighEl.value = merged.lblHigh;
  if (ignLidarLegendPresetEl instanceof HTMLSelectElement)
    ignLidarLegendPresetEl.value = merged.preset || '';
  if (ignLidarVizMinEl instanceof HTMLInputElement)
    ignLidarVizMinEl.value = String(merged.vizMin);
  if (ignLidarVizMaxEl instanceof HTMLInputElement)
    ignLidarVizMaxEl.value = String(merged.vizMax);
}

/**
 * Palette carte dégradée : rampe définie sur [0,1] avec hors-plage transparent (cf. `ignLidarRasterColorPushMaskedRamp`).
 * Entre lo et hi : c0 → c2 avec c1 à `tMid` (aligné sur la légende).
 */
function ignLidarHdRasterLegendPaint(cfg) {
  const g = ignLidarLegendPaletteGeometry(cfg);
  const { lo01, hi01, threeStop, c0, c1, c2, tMid } = g;
  const span01 = hi01 - lo01;
  /** @type {unknown[]} */
  const rasterColor = ['interpolate', ['linear'], ['raster-value']];
  ignLidarRasterColorPushMaskedRamp(rasterColor, lo01, hi01, (ins) => {
    if (!threeStop) {
      ins.push(lo01, c0, hi01, c2);
    } else {
      const midLum = lo01 + tMid * span01;
      ins.push(lo01, c0, midLum, c1, hi01, c2);
    }
  });
  return {
    'raster-color': rasterColor,
    'raster-color-range': [0, 1],
    'raster-color-mix': [0.2126, 0.7152, 0.0722, 0],
  };
}

/** Calque brut : N/B sur la plage ; transparent en dehors (même bornes que le dégradé). */
function ignLidarHdRasterRawPaint(cfg) {
  const vz = clampIgnLidarVizPair(cfg.vizMin, cfg.vizMax);
  const lo01 = vz.vizMin / 100;
  const hi01 = vz.vizMax / 100;
  /** @type {unknown[]} */
  const rasterColor = ['interpolate', ['linear'], ['raster-value']];
  ignLidarRasterColorPushMaskedRamp(rasterColor, lo01, hi01, (ins) => {
    ins.push(lo01, '#000000', hi01, '#ffffff');
  });
  return {
    'raster-color': rasterColor,
    'raster-color-range': [0, 1],
    'raster-color-mix': [0.2126, 0.7152, 0.0722, 0],
  };
}

function applyIgnLidarHdMapPaint() {
  if (!map) return;
  const cfg = domToIgnLidarLegendCfg();

  if (map.getLayer(IGN_LIDAR_HD_LAYER_RAW)) {
    const pr = ignLidarHdRasterRawPaint(cfg);
    map.setPaintProperty(IGN_LIDAR_HD_LAYER_RAW, 'raster-color', pr['raster-color']);
    map.setPaintProperty(IGN_LIDAR_HD_LAYER_RAW, 'raster-color-range', pr['raster-color-range']);
    map.setPaintProperty(IGN_LIDAR_HD_LAYER_RAW, 'raster-color-mix', pr['raster-color-mix']);
  }
  if (map.getLayer(IGN_LIDAR_HD_LAYER_GRADIENT)) {
    const p = ignLidarHdRasterLegendPaint(cfg);
    map.setPaintProperty(IGN_LIDAR_HD_LAYER_GRADIENT, 'raster-color', p['raster-color']);
    map.setPaintProperty(IGN_LIDAR_HD_LAYER_GRADIENT, 'raster-color-range', p['raster-color-range']);
    map.setPaintProperty(IGN_LIDAR_HD_LAYER_GRADIENT, 'raster-color-mix', p['raster-color-mix']);
  }
}

/** Met à jour bande dégradée + libellés sous la bande, persiste et applique la palette sur la carte (Mapbox `raster-color`). */
function refreshIgnLidarLegendUi() {
  const cfg = domToIgnLidarLegendCfg();
  persistIgnLidarLegend(cfg);
  const vz = clampIgnLidarVizPair(cfg.vizMin, cfg.vizMax);
  const span = Math.max(0.5, vz.vizMax - vz.vizMin);

  const gapL = document.getElementById('ignLidarLegendGapLeft');
  const gapR = document.getElementById('ignLidarLegendGapRight');
  const strip = document.getElementById('ignLidarLegendStrip');
  if (gapL instanceof HTMLElement) gapL.style.flex = '0 0 ' + vz.vizMin + '%';
  if (gapR instanceof HTMLElement) gapR.style.flex = '0 0 ' + (100 - vz.vizMax) + '%';
  if (strip instanceof HTMLElement) {
    strip.style.flex = '0 0 ' + span + '%';
    strip.style.background = ignLidarLegendGradientCss(cfg);
  }

  const readout = document.getElementById('ignLidarVizRangeReadout');
  if (readout)
    readout.textContent =
      'Min ' + cfg.vizMin + ' % · Max ' + cfg.vizMax + ' % (luminance)';
  const pl = document.getElementById('ignLidarLegendPreviewLow');
  const ph = document.getElementById('ignLidarLegendPreviewHigh');
  if (pl) pl.textContent = cfg.lblLow;
  if (ph) ph.textContent = cfg.lblHigh;
  applyIgnLidarHdMapPaint();
}

function wireIgnLidarLegendUi() {
  applyIgnLidarLegendCfgToDom(loadIgnLidarLegendCfg());
  refreshIgnLidarLegendUi();

  const markCustom = () => {
    if (ignLidarLegendPresetEl instanceof HTMLSelectElement)
      ignLidarLegendPresetEl.value = '';
    refreshIgnLidarLegendUi();
  };

  ignLidarLblLowEl?.addEventListener('input', () => refreshIgnLidarLegendUi());
  ignLidarLblHighEl?.addEventListener('input', () => refreshIgnLidarLegendUi());
  ignLidarLegC0El?.addEventListener('input', markCustom);
  ignLidarLegC1El?.addEventListener('input', markCustom);
  ignLidarLegC2El?.addEventListener('input', markCustom);
  ignLidarLegMidEl?.addEventListener('input', markCustom);

  ignLidarLegendPresetEl?.addEventListener('change', () => {
    const key =
      ignLidarLegendPresetEl instanceof HTMLSelectElement
        ? ignLidarLegendPresetEl.value.trim()
        : '';
    if (key && IGN_LIDAR_LEGEND_PRESETS[key]) {
      const p = IGN_LIDAR_LEGEND_PRESETS[key];
      if (
        ignLidarLegC0El instanceof HTMLInputElement &&
        ignLidarLegC1El instanceof HTMLInputElement &&
        ignLidarLegC2El instanceof HTMLInputElement
      ) {
        ignLidarLegC0El.value = p.c[0];
        ignLidarLegC1El.value = p.c[1];
        ignLidarLegC2El.value = p.c[2];
      }
      if (ignLidarLegMidEl instanceof HTMLInputElement)
        ignLidarLegMidEl.value = String(p.midPct);
    }
    refreshIgnLidarLegendUi();
  });

  ignLidarLegendResetEl?.addEventListener('click', () => {
    applyIgnLidarLegendCfgToDom(ignLidarLegendDefaults());
    refreshIgnLidarLegendUi();
  });

  function syncIgnLidarVizSlidersThenLegend() {
    if (
      ignLidarVizMinEl instanceof HTMLInputElement &&
      ignLidarVizMaxEl instanceof HTMLInputElement
    ) {
      const vz = clampIgnLidarVizPair(
        Number(ignLidarVizMinEl.value),
        Number(ignLidarVizMaxEl.value)
      );
      ignLidarVizMinEl.value = String(vz.vizMin);
      ignLidarVizMaxEl.value = String(vz.vizMax);
    }
    refreshIgnLidarLegendUi();
  }
  ignLidarVizMinEl?.addEventListener('input', syncIgnLidarVizSlidersThenLegend);
  ignLidarVizMaxEl?.addEventListener('input', syncIgnLidarVizSlidersThenLegend);
}

const EE_TILE_HOST = 'earthengine.googleapis.com';

/**
 * Relaie une ressource EE (tuile, getThumbURL, …) vers `/api/map/tiles/ee-fetch`
 * pour réutiliser l’OAuth serveur + cookie de session (les `<img>` ne passent pas par transformRequest Mapbox).
 */
function eeFetchProxyPath(eeHttpsUrl) {
  if (!eeHttpsUrl || typeof eeHttpsUrl !== 'string') return eeHttpsUrl;
  try {
    const parsed = new URL(eeHttpsUrl, window.location.origin);
    if (parsed.hostname === EE_TILE_HOST) {
      const prox = new URL('/api/map/tiles/ee-fetch', window.location.origin);
      prox.searchParams.set('u', eeHttpsUrl);
      return prox.pathname + prox.search;
    }
  } catch {
    /* */
  }
  return eeHttpsUrl;
}

const IGN_LIDAR_HD_SRC = 'ign-lidar-hd-src';
const IGN_LIDAR_HD_LAYER_RAW = 'ign-lidar-hd-brut';
const IGN_LIDAR_HD_LAYER_GRADIENT = 'ign-lidar-hd-degrade';

const IGN_LIDAR_HD_LAYER_IDS = {
  mnh: 'IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW',
  mnt: 'IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW',
  mns: 'IGNF_LIDAR-HD_MNS_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW',
};

/** WMTS Géoplateforme LiDAR HD (MNT sol ombré par défaut) — `tilerow` = Y tuiles XYZ/WebMercator. */
function ignLidarHdTileTemplate() {
  const raw = String(import.meta.env.VITE_IGN_LIDAR_HD_LAYER || 'mnt').trim().toLowerCase();
  const layerId = IGN_LIDAR_HD_LAYER_IDS[raw] || IGN_LIDAR_HD_LAYER_IDS.mnt;
  let u =
    'https://data.geopf.fr/wmts?' +
    'layer=' +
    encodeURIComponent(layerId) +
    '&style=normal&tilematrixset=PM_0_18' +
    '&tilematrix={z}&tilecol={x}&tilerow={y}' +
    '&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/png';
  const k = String(import.meta.env.VITE_IGN_GEOPF_API_KEY || '').trim();
  if (k) u += '&api_key=' + encodeURIComponent(k);
  return u;
}

/** Parcellaire express WMTS — style « PCI vecteur », pyramide PM (sans clé API). */
function cadastreGeopfTileTemplate() {
  const layerId = 'CADASTRALPARCELS.PARCELLAIRE_EXPRESS';
  return (
    'https://data.geopf.fr/wmts?' +
    'layer=' +
    encodeURIComponent(layerId) +
    '&style=' +
    encodeURIComponent('PCI vecteur') +
    '&tilematrixset=PM' +
    '&tilematrix={z}&tilecol={x}&tilerow={y}' +
    '&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/png'
  );
}

function syncIgnLidarHdStyle() {
  if (!map) return;
  const showBrut =
    ignLidarShowBrutEl instanceof HTMLInputElement && ignLidarShowBrutEl.checked;
  const showDeg =
    ignLidarShowDegradeEl instanceof HTMLInputElement &&
    ignLidarShowDegradeEl.checked;
  const op =
    opacityIgnLidarEl instanceof HTMLInputElement
      ? Number(opacityIgnLidarEl.value)
      : 0.72;
  const opPaint = Number.isFinite(op) ? op : 0.72;
  if (map.getLayer(IGN_LIDAR_HD_LAYER_RAW)) {
    map.setLayoutProperty(
      IGN_LIDAR_HD_LAYER_RAW,
      'visibility',
      showBrut ? 'visible' : 'none'
    );
    map.setPaintProperty(IGN_LIDAR_HD_LAYER_RAW, 'raster-opacity', opPaint);
  }
  if (map.getLayer(IGN_LIDAR_HD_LAYER_GRADIENT)) {
    map.setLayoutProperty(
      IGN_LIDAR_HD_LAYER_GRADIENT,
      'visibility',
      showDeg ? 'visible' : 'none'
    );
    map.setPaintProperty(
      IGN_LIDAR_HD_LAYER_GRADIENT,
      'raster-opacity',
      opPaint
    );
  }
}

function ignLidarHdInsertBeforeDelta() {
  return map && map.getLayer('delta-raster') ? 'delta-raster' : undefined;
}

const IGN_LIDAR_PATHS_SRC = 'ign-lidar-paths-detected';
const IGN_LIDAR_PATHS_LAYER = 'ign-lidar-paths-lines';

function ignLidarPathsInsertBefore() {
  if (!map) return undefined;
  if (map.getLayer(CADASTRE_LAYER_ID)) return CADASTRE_LAYER_ID;
  return ignLidarHdInsertBeforeDelta();
}

/** POST async Django : mosaïque WMTS LiDAR HD + détection linéaires (voir py_map/lidar_path_detect.py). */
async function runIgnLidarPathDetection() {
  if (!map) return;
  const b = map.getBounds();
  const zb = Math.round(map.getZoom());
  const z = Math.min(18, Math.max(14, zb));
  const layer = resolveIgnPathLayerFromDom();
  const body = {
    west: b.getWest(),
    south: b.getSouth(),
    east: b.getEast(),
    north: b.getNorth(),
    zoom: z,
    layer,
    ...domToIgnLidarPathDetectBodyApi(),
  };
  const btn = document.getElementById('ignLidarDetectPaths');
  if (btn instanceof HTMLButtonElement) btn.disabled = true;
  try {
    const gj = await authApi('POST', '/api/map/lidar-paths/detect', body);
    if (!gj || gj.type !== 'FeatureCollection') throw new Error('Réponse invalide');
    const src = map.getSource(IGN_LIDAR_PATHS_SRC);
    if (src && 'setData' in src) {
      src.setData(gj);
    } else {
      const ovEl = document.getElementById('ignPathShowOverlay');
      const pathsVis =
        ovEl instanceof HTMLInputElement && !ovEl.checked ? 'none' : 'visible';
      map.addSource(IGN_LIDAR_PATHS_SRC, { type: 'geojson', data: gj });
      map.addLayer(
        {
          id: IGN_LIDAR_PATHS_LAYER,
          type: 'line',
          source: IGN_LIDAR_PATHS_SRC,
          paint: {
            'line-color': '#ff8800',
            'line-width': 2.5,
            'line-opacity': 0.92,
          },
          layout: { visibility: pathsVis },
        },
        ignLidarPathsInsertBefore()
      );
    }
    raiseCadastreToTop();
    syncIgnLidarPathsLayerVisibility();
    const w = gj.properties && gj.properties.warnings;
    if (w && w.length) console.warn('ign lidar paths', w);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    alert(msg);
  } finally {
    if (btn instanceof HTMLButtonElement) btn.disabled = false;
  }
}

function sharedIgnLidarOpacity() {
  const op =
    opacityIgnLidarEl instanceof HTMLInputElement
      ? Number(opacityIgnLidarEl.value)
      : 0.72;
  return Number.isFinite(op) ? op : 0.72;
}

/** Raster IGN en N/B (`raster-color`) ; hors plage transparent comme le dégradé. */
function ignLidarHdRasterRawLayerOpts() {
  const cfg = domToIgnLidarLegendCfg();
  return {
    id: IGN_LIDAR_HD_LAYER_RAW,
    type: 'raster',
    source: IGN_LIDAR_HD_SRC,
    maxzoom: 18,
    paint: {
      ...ignLidarHdRasterRawPaint(cfg),
      'raster-opacity': sharedIgnLidarOpacity(),
    },
    layout: { visibility: 'none' },
  };
}

/** Raster IGN avec palette front (`raster-color`). */
function ignLidarHdRasterGradientLayerOpts() {
  const cfg = domToIgnLidarLegendCfg();
  const p = ignLidarHdRasterLegendPaint(cfg);
  return {
    id: IGN_LIDAR_HD_LAYER_GRADIENT,
    type: 'raster',
    source: IGN_LIDAR_HD_SRC,
    maxzoom: 18,
    paint: {
      ...p,
      'raster-opacity': sharedIgnLidarOpacity(),
    },
    layout: { visibility: 'none' },
  };
}
function ensureIgnLidarHdLayer() {
  if (!map) return;
  try {
    const want = ignLidarHdTileTemplate();
    const existing = map.getSource(IGN_LIDAR_HD_SRC);
    if (existing && existing.type === 'raster') {
      const tiles = /** @type {{ tiles?: string[] }} */ (existing).tiles;
      if (tiles?.[0] === want) {
        if (!map.getLayer(IGN_LIDAR_HD_LAYER_RAW)) {
          map.addLayer(
            ignLidarHdRasterRawLayerOpts(),
            ignLidarHdInsertBeforeDelta()
          );
        }
        if (!map.getLayer(IGN_LIDAR_HD_LAYER_GRADIENT)) {
          map.addLayer(
            ignLidarHdRasterGradientLayerOpts(),
            ignLidarHdInsertBeforeDelta()
          );
        }
        syncIgnLidarHdStyle();
        applyIgnLidarHdMapPaint();
        return;
      }
      if (map.getLayer(IGN_LIDAR_HD_LAYER_GRADIENT))
        map.removeLayer(IGN_LIDAR_HD_LAYER_GRADIENT);
      if (map.getLayer(IGN_LIDAR_HD_LAYER_RAW))
        map.removeLayer(IGN_LIDAR_HD_LAYER_RAW);
      map.removeSource(IGN_LIDAR_HD_SRC);
    }
    map.addSource(IGN_LIDAR_HD_SRC, {
      type: 'raster',
      tiles: [want],
      tileSize: 256,
      maxzoom: 18,
      attribution: '© IGN / Géoplateforme · LiDAR HD',
    });
    map.addLayer(ignLidarHdRasterRawLayerOpts(), ignLidarHdInsertBeforeDelta());
    map.addLayer(ignLidarHdRasterGradientLayerOpts(), ignLidarHdInsertBeforeDelta());
    syncIgnLidarHdStyle();
    applyIgnLidarHdMapPaint();
  } finally {
    raiseCadastreToTop();
  }
}

/**
 * Mapbox GL charge les tuiles raster via fetch/WebGL : les URL EE OAuth n’incluent pas le jeton
 * (contrairement au serveur Python). On relaie vers /api/map/tiles/ee-fetch (AuthorizedSession).
 */
function transformMapRequest(url, _resourceType) {
  const path = eeFetchProxyPath(url);
  if (path !== url) {
    return { url: path, credentials: 'include' };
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
  raiseCadastreToTop();
}

/** Déplace le cadastre au sommet de la pile (Δ, couches aux., LiDAR posées après ou avant selon ordre d’ajout). */
function raiseCadastreToTop() {
  if (!map || !map.getLayer(CADASTRE_LAYER_ID)) return;
  try {
    map.moveLayer(CADASTRE_LAYER_ID);
  } catch (_) {
    /* reorder transitoire */
  }
}

function ensureCadastreLayer() {
  if (!map) return;
  if (map.getSource(CADASTRE_SOURCE_ID)) {
    raiseCadastreToTop();
    return;
  }
  map.addSource(CADASTRE_SOURCE_ID, {
    type: 'raster',
    tiles: [cadastreGeopfTileTemplate()],
    tileSize: 256,
    attribution: '© DGFiP · IGN',
    maxzoom: 19,
  });
  map.addLayer({
    id: CADASTRE_LAYER_ID,
    type: 'raster',
    source: CADASTRE_SOURCE_ID,
    paint: {
      'raster-opacity':
        cadastreOpacityEl instanceof HTMLInputElement
          ? Number(cadastreOpacityEl.value)
          : 0.72,
    },
    layout: { visibility: 'none' },
  });
  raiseCadastreToTop();
}

function syncCadastreUi() {
  if (!map || !map.getLayer(CADASTRE_LAYER_ID)) return;
  const vis =
    cadastreToggleEl instanceof HTMLInputElement && cadastreToggleEl.checked
      ? 'visible'
      : 'none';
  map.setLayoutProperty(CADASTRE_LAYER_ID, 'visibility', vis);
  const op =
    cadastreOpacityEl instanceof HTMLInputElement
      ? Number(cadastreOpacityEl.value)
      : 0.72;
  map.setPaintProperty(
    CADASTRE_LAYER_ID,
    'raster-opacity',
    Number.isFinite(op) ? op : 0.72
  );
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
  raiseCadastreToTop();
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
    { root: timelineTrackEl, rootMargin: '120px', threshold: 0 }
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

/** Déclenche un chargement pour les puces déjà dans la zone visible (filet de sécurité si l’IO rate le premier frame). */
function unveilVisibleTimelineThumbs() {
  if (!timelineTrackEl) return;
  const nodes = timelineTrackEl.querySelectorAll('.timeline-item[data-requires-thumb="1"]');
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (!(el instanceof HTMLElement)) continue;
    if (el.dataset.mode === 'season') continue;
    if (el.classList.contains('is-nodata')) continue;
    if (!el.dataset.isoWeek) continue;
    const er = el.getBoundingClientRect();
    const tr = timelineTrackEl.getBoundingClientRect();
    const m = 120;
    const vis =
      er.width > 0 &&
      er.height > 0 &&
      er.bottom >= tr.top - m &&
      er.top <= tr.bottom + m &&
      er.right >= tr.left - m &&
      er.left <= tr.right + m;
    if (vis) void loadThumbInto(el);
  }
}

function attachThumbLoader() {
  observeTimelineThumbs(timelineTrackEl.querySelectorAll('[data-requires-thumb="1"]'));
  requestAnimationFrame(() => unveilVisibleTimelineThumbs());
}

function revokeThumbBlobsInWrap(wrap) {
  wrap.querySelectorAll('img[data-thumb-blob="1"]').forEach((node) => {
    if (node instanceof HTMLImageElement && node.src.startsWith('blob:'))
      URL.revokeObjectURL(node.src);
  });
}

/**
 * PNG miniature : même chaîne d’auth que `fetchApi` (`credentials: 'include'`).
 * Repli sur `img.src = url` si le navigateur bloque ou type inattendu.
 */
async function setThumbImgFromAuthenticatedFetch(img, proxiedPath) {
  try {
    const fr = await fetch(proxiedPath, { credentials: 'include' });
    if (fr.ok) {
      const blob = await fr.blob();
      const okType =
        !blob.type ||
        blob.type.startsWith('image/') ||
        blob.type === 'application/octet-stream';
      if (okType && blob.size > 0) {
        img.src = URL.createObjectURL(blob);
        img.dataset.thumbBlob = '1';
        return;
      }
    }
  } catch {
    /* */
  }
  img.removeAttribute('data-thumb-blob');
  img.src = proxiedPath;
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
    revokeThumbBlobsInWrap(wrap);
    wrap.textContent = '';
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    const proxied = eeFetchProxyPath(url);
    itemEl.dataset.thumbCk = ck;
    itemEl.dataset.thumbState = 'ok';
    img.addEventListener(
      'error',
      () => {
        if (img.dataset.thumbBlob === '1' && img.src.startsWith('blob:'))
          URL.revokeObjectURL(img.src);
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
    await setThumbImgFromAuthenticatedFetch(img, proxied);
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
    requestAnimationFrame(() => unveilVisibleTimelineThumbs());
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
        unveilVisibleTimelineThumbs();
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
  wireIgnLidarLegendUi();
  wireIgnLidarPathDetectUi();
  if (!token) {
    hintEl.hidden = false;
    hintEl.textContent =
      'Crée mapbox-vite/.env.local avec VITE_MAPBOX_TOKEN=sk.… (voir env.template).';
  }

  const who = await fetch('/api/auth/whoami', { credentials: 'include' });
  if (!who.ok) {
    redirectToLogin();
    return;
  }
  const whoj = /** @type {{ username?: string }} */ (await who.json());
  sessionUsername = (whoj && whoj.username) || null;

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
    const status =
      raw != null && typeof raw === 'object' && 'status' in raw
        ? Number(/** @type {{ status?: unknown }} */ (raw).status)
        : NaN;
    const low = msg.toLowerCase();
    const badTokenHint =
      low.includes('bad request') ||
      low.includes('unauthorized') ||
      low.includes('forbidden') ||
      (!Number.isNaN(status) && (status === 400 || status === 401 || status === 403));
    hintEl.hidden = false;
    let detail =
      'Erreur Mapbox « ' + msg + ' ». ';
    if (!token) {
      detail +=
        'Aucun jeton : ajoute VITE_MAPBOX_TOKEN (pk.…) dans mapbox-vite/.env ou .env.local puis redémarre Vite.';
    } else if (badTokenHint) {
      detail +=
        'Cause fréquente : jeton révoqué / inconnu, ou restrictions d’URL sur account.mapbox.com (autorise http://localhost:* et http://127.0.0.1:*, ou l’hôte exact que tu utilises). ';
      detail +=
        'Image Docker : le jeton est figé au build — définir VITE_MAPBOX_TOKEN dans la .env lue par docker compose puis docker compose build --no-cache nginx (ou service nginx). ';
    } else {
      detail +=
        'Si le fond reste vide : VITE_MAPBOX_TOKEN + redémarrage de Vite ; pare-feu / accès api.mapbox.com.';
    }
    hintEl.textContent = detail;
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
    ensureIgnLidarHdLayer();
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
    ensureCadastreLayer();
    syncCadastreUi();
    syncIgnLidarPathsLayerVisibility();
  });

  wireTimelineCarousel();
  wireAccountPanel();
  void refreshAccountStatus();

  yearEl.addEventListener('change', async () => {
    try {
      selectedTimelineYear = parseInt(yearEl.value, 10);
      const aux = await fetchApi('/api/map/tiles/aux', { year: yearEl.value });
      addAuxiliaryLayers(aux);
      buildAuxToggles(aux.layers);
      ensureIgnLidarHdLayer();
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

  ignLidarShowBrutEl?.addEventListener('change', () => syncIgnLidarHdStyle());
  ignLidarShowDegradeEl?.addEventListener('change', () => syncIgnLidarHdStyle());
  opacityIgnLidarEl?.addEventListener('input', () => syncIgnLidarHdStyle());

  cadastreToggleEl?.addEventListener('change', () => {
    ensureCadastreLayer();
    syncCadastreUi();
  });
  cadastreOpacityEl?.addEventListener('input', () => {
    ensureCadastreLayer();
    syncCadastreUi();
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
