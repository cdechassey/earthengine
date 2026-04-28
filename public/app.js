(function () {
  'use strict';

  const metaEl = document.getElementById('meta');
  const errEl = document.getElementById('error');
  const statusEl = document.getElementById('status');

  /** @typedef {{ meta: Record<string, unknown>, center: [number, number], zoom: number, bounds: [[number,number],[number,number]], layers: Array<{ id:string, name:string, tileUrl:string, opacity:number, visible:boolean, zIndex:number }> }} Session */

  async function loadSession() {
    const r = await fetch('/api/session');
    const j = /** @type {Session | { error?: string }} */ (await r.json());
    if (!r.ok) {
      throw new Error((j && 'error' in j && j.error) || r.statusText);
    }
    return /** @type {Session} */ (j);
  }

  function setBusy(on) {
    statusEl.classList.toggle('busy', on);
  }

  function buildMap(session) {
    const map = L.map('map', { zoomControl: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);

    const southWest = L.latLng(session.bounds[0][0], session.bounds[0][1]);
    const northEast = L.latLng(session.bounds[1][0], session.bounds[1][1]);
    map.fitBounds(L.latLngBounds(southWest, northEast), { padding: [24, 24] });

    const overlays = {};
    const layerEntries = [];
    session.layers.forEach(function (spec) {
      const layer = L.tileLayer(spec.tileUrl, {
        opacity: spec.opacity,
        maxZoom: 22,
        zIndex: spec.zIndex,
        attribution: '© Google Earth Engine'
      });
      overlays[spec.name] = layer;
      layerEntries.push({ spec: spec, layer: layer });
    });

    layerEntries.forEach(function (entry) {
      if (entry.spec.visible) {
        entry.layer.addTo(map);
      }
    });

    L.control.layers(null, overlays, { collapsed: false }).addTo(map);

    const m = session.meta;
    metaEl.textContent =
      'Période ' +
      (Array.isArray(m.period) ? m.period.join(' → ') : '') +
      ' · buffer ' +
      (m.bufferMeters != null ? m.bufferMeters + ' m' : '') +
      (m.userAsset ? ' · asset perso' : '');
  }

  setBusy(true);
  loadSession()
    .then(function (session) {
      buildMap(session);
      errEl.hidden = true;
    })
    .catch(function (e) {
      errEl.hidden = false;
      errEl.textContent = 'Impossible de charger les couches : ' + (e && e.message ? e.message : e);
    })
    .finally(function () {
      setBusy(false);
    });
})();
