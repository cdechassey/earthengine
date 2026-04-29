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

let map = null;
let auxLayerIds = [];
let debounceId = 0;
/** Référence semaine sélectionnée : null = fenêtre « printemps » comme le script EE. */
let selectedIsoWeek = null;

/** Valeurs suivies pour régénérer les miniatures lors d’un changement de couche / stretch. */
const thumbCtx = () => ({
  year: yearEl.value,
  layerId: deltaLayerEl.value,
  vmin: vminEl.value,
  vmax: vmaxEl.value,
  dwMin: dwMinEl.value,
});

function fitMapFromBounds(boundsLike) {
  if (!map || !boundsLike || boundsLike.length !== 2) return;
  const sw = [boundsLike[0][1], boundsLike[0][0]];
  const ne = [boundsLike[1][1], boundsLike[1][0]];
  map.fitBounds([sw, ne], { padding: 48, duration: 0 });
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

/** @param {Record<string, string | undefined>} [q] */
async function fetchApi(path, q = {}) {
  const u = new URL(path, window.location.origin);
  Object.entries(q).forEach(([k, v]) => {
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
  let isoWeek = opt.isoWeek !== undefined ? opt.isoWeek : selectedIsoWeek;
  if (isoWeek != null && Number.isFinite(isoWeek)) q.isoWeek = String(isoWeek);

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
      await refreshDelta(yearEl.value, deltaLayerEl.value, { isoWeek: selectedIsoWeek });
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
    if (mode === 'season') on = selectedIsoWeek === null;
    else if (w != null && w !== '') {
      const n = parseInt(w, 10);
      on = selectedIsoWeek != null && n === selectedIsoWeek;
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

function attachThumbLoader() {
  const io = new IntersectionObserver(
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
  timelineTrackEl.querySelectorAll('[data-requires-thumb="1"]').forEach((n) => io.observe(n));
}

function clearTimelineThumbCache() {
  timelineTrackEl.querySelectorAll('.timeline-item').forEach((n) => {
    if (!(n instanceof HTMLElement)) return;
    delete n.dataset.thumbCk;
    delete n.dataset.thumbState;
  });
}

/**
 * Charge la miniature EE pour une puce `.timeline-item` (sans la puce saison).
 */
async function loadThumbInto(itemEl) {
  const iso = itemEl.dataset.isoWeek;
  if (!iso) return;
  const ctx = thumbCtx();
  const ck =
    iso + '_' + ctx.year + '_' + ctx.layerId + '_' + ctx.vmin + '_' + ctx.vmax + '_' + ctx.dwMin;
  if (itemEl.dataset.thumbCk === ck && itemEl.dataset.thumbState === 'ok') return;
  if (itemEl.dataset.thumbCk === ck && itemEl.dataset.thumbState === 'nodata') return;
  const wrap = itemEl.querySelector('.thumb-wrap');
  if (!(wrap instanceof HTMLElement)) return;
  itemEl.dataset.thumbState = '';
  itemEl.disabled = false;
  itemEl.classList.remove('is-nodata');
  itemEl.removeAttribute('aria-disabled');
  itemEl.title = '';
  if (!wrap.querySelector('.thumb-skel')) {
    wrap.insertAdjacentHTML(
      'afterbegin',
      '<span class="thumb-skel" aria-hidden="true"></span>'
    );
  }
  try {
    const thumb = await fetchApi('/api/map/tiles/delta/thumb', {
      year: ctx.year,
      layerId: ctx.layerId,
      vmin: ctx.vmin,
      vmax: ctx.vmax,
      dwMin: ctx.dwMin,
      isoWeek: iso,
    });
    const url = typeof thumb.thumbUrl === 'string' ? thumb.thumbUrl.trim() : '';
    if (!url) {
      applyTimelineWeekNoSatellite(itemEl, wrap, ck);
      itemEl.dataset.thumbState = 'nodata';
      return;
    }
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
        applyTimelineWeekNoSatellite(itemEl, wrap, ck);
        itemEl.dataset.thumbState = 'nodata';
      },
      { once: true }
    );
    wrap.appendChild(img);
  } catch (e) {
    console.warn('Miniature Δ', iso, e);
    applyTimelineWeekNoSatellite(itemEl, wrap, ck);
    itemEl.dataset.thumbState = 'nodata';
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
  setTimelineHint(cfg);
  try {
    const meta = await fetchApi('/api/map/timeline/weeks', { year: yearEl.value });
    const yr = parseInt(yearEl.value, 10);
    /** @type {{ printempsDeb?: string; printempsFinExcl?: string }} */
    const season = meta.season && typeof meta.season === 'object' ? meta.season : {};
    const pb = season.printempsDeb || `${yr}-04-01`;
    const pf = season.printempsFinExcl || `${yr}-04-29`;
    const defaultDates = formatInclusiveDateRangeUtc(pb, pf);
    const bt = document.createElement('button');
    bt.type = 'button';
    bt.className = 'timeline-item' + (selectedIsoWeek === null ? ' is-active' : '');
    bt.classList.add('is-default');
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
      syncTimelineActiveStates();
      try {
        await refreshDelta(yearEl.value, deltaLayerEl.value, { isoWeek: null });
      } catch (e) {
        metaEl.textContent = String(e && e.message ? e.message : e);
      }
    });
    timelineTrackEl.appendChild(bt);

    const weeks = Array.isArray(meta.weeks) ? meta.weeks : [];
    for (let i = 0; i < weeks.length; i++) {
      const w = weeks[i];
      const iw = typeof w.isoWeek === 'number' ? w.isoWeek : parseInt(String(w.isoWeek), 10);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'timeline-item' + (selectedIsoWeek === iw ? ' is-active' : '');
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
        selectedIsoWeek = iw;
        syncTimelineActiveStates();
        try {
          await refreshDelta(yearEl.value, deltaLayerEl.value, { isoWeek: iw });
        } catch (e) {
          metaEl.textContent = String(e && e.message ? e.message : e);
        }
      });
      timelineTrackEl.appendChild(b);
    }
    attachThumbLoader();
  } catch (e) {
    console.error(e);
    timelineTrackEl.innerHTML =
      '<p class="muted small" style="padding:8px">Frise semaines indisponible.</p>';
  }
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
  /** Référencée par la frise (réinitialisation). */
  const appCfg = cfg;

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
  opacityDeltaEl.value = String(first.opacity != null ? first.opacity : 0.92);

  const center = [cfg.lon, cfg.lat];

  /** Mercator évite rendus vides avec certains fonds lorsque le globe est actif sous GL JS ≥3. */
  const mapOptsCommon = {
    container: 'map',
    projection: 'mercator',
    center,
    zoom: 11,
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

  map.on('load', async () => {
    ensureSize();
    const aux = await fetchApi('/api/map/tiles/aux', { year: yearEl.value });
    addAuxiliaryLayers(aux);
    buildAuxToggles(aux.layers);
    fitMapFromBounds(aux.bounds);
    map.jumpTo({ center: [aux.center[1], aux.center[0]], zoom: aux.zoom });

    const def = currentDefaultsForLayer(cfg.legend, deltaLayerEl.value);
    vminEl.value = String(def.defaultMin);
    vmaxEl.value = String(def.defaultMax);
    await rebuildTimeline(appCfg);
    await refreshDelta(yearEl.value, deltaLayerEl.value, { isoWeek: selectedIsoWeek });
  });

  yearEl.addEventListener('change', async () => {
    try {
      const aux = await fetchApi('/api/map/tiles/aux', { year: yearEl.value });
      addAuxiliaryLayers(aux);
      buildAuxToggles(aux.layers);
      fitMapFromBounds(aux.bounds);
      clearTimelineThumbCache();
      await rebuildTimeline(appCfg);
      await refreshDelta(yearEl.value, deltaLayerEl.value, { isoWeek: selectedIsoWeek });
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
    void rebuildTimeline(appCfg).then(() => scheduleDelta());
  });
}

boot().catch((e) => {
  console.error(e);
  metaEl.textContent = 'Erreur init : ' + (e && e.message ? e.message : e);
});
