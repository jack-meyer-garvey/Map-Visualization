/**
 * script.js — Dashboard controller
 *
 * ── LAYER ARCHITECTURE ───────────────────────────────────────────────────────
 *  Leaflet owns the basemap tiles, pan, and zoom.
 *  The D3 SVG lives inside Leaflet's own overlayPane — the same pane that
 *  Leaflet CSS-transforms during pan.  This means tract paths move in perfect
 *  sync with tiles during pan with zero JavaScript involvement.
 *
 *  During zoom Leaflet hides the <g class="leaflet-zoom-hide"> to avoid
 *  showing paths in the wrong position mid-animation.  On zoomend/moveend
 *  the paths are fully reprojected using the fresh Leaflet coordinate space.
 *
 *  Result: no lag during pan; clean snap on zoom.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/* ─── State colors ───────────────────────────────────────── */
const STATE_COLORS = {
  s1: '#c97b7b',   // dusty rose
  s2: '#7aab85',   // sage green
  s3: '#7a9fc4',   // sky blue
};
const INACTIVE_FILL   = 'transparent';
const INACTIVE_STROKE = 'rgba(120, 100, 72, 0.3)';
const ACTIVE_STROKE   = '#9a8a72';
const ACTIVE_OPACITY  = 0.55;

/* ─── Tile sources ───────────────────────────────────────── */
const TILE_SOURCES = {
  voyager: {
    url:         'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}{r}.png',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/">CARTO</a>',
    maxZoom:     19,
  },
  satellite: {
    url:         'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © <a href="https://www.esri.com/">Esri</a> — Esri, DigitalGlobe, GeoEye, Earthstar Geographics, USDA, USGS, AeroGRID, IGN',
    maxZoom:     19,
  },
};

/* ─── DOM refs ───────────────────────────────────────────── */
const betaSlider  = document.getElementById('beta-slider');
const betaValue   = document.getElementById('beta-value');
const betaMax     = document.getElementById('beta-max');
const statusDot   = document.querySelector('.status-dot');
const statusText  = document.getElementById('status-text');
const mapOverlay  = document.getElementById('map-overlay');
const overlayMsg  = document.getElementById('overlay-message');
const tractInfoEl = document.getElementById('tract-info');

/* ─── App state ──────────────────────────────────────────── */
let currentBeta       = 0;
let simData           = null;
let geoData           = null;
let leafletMap        = null;
let tileLayer         = null;   // current Leaflet tile layer (swappable)
let svgSelection      = null;   // D3 selection of the SVG inside overlayPane
let zoomLayer         = null;   // D3 <g> holding all tract paths
let pathSelection     = null;
let maskPathSelection = null;   // paths inside SVG mask for outside-county overlay

/* ─── Utilities ──────────────────────────────────────────── */

function setStatus(state, message) {
  statusDot.className    = `status-dot ${state}`;
  statusText.textContent = message;
}

function setOverlay(visible, message = '') {
  if (message) overlayMsg.textContent = message;
  mapOverlay.classList.toggle('hidden', !visible);
}

function featureGEOID(feature) {
  const p = feature.properties;
  return String(p.GEOID ?? p.GEOID20 ?? p.GEOID10 ?? '');
}

function classifyStates(states) {
  if (!states) return { active: [], fill: INACTIVE_FILL, stroke: INACTIVE_STROKE };
  const active = states
    .map((val, i) => ({ key: `s${i + 1}`, val }))
    .filter(s => s.val > 0);
  if (!active.length) return { active: [], fill: INACTIVE_FILL, stroke: INACTIVE_STROKE };
  if (active.length === 1) return { active, fill: STATE_COLORS[active[0].key], stroke: ACTIVE_STROKE };
  return { active, fill: `url(#stripe-${active.map(s => s.key).join('-')})`, stroke: ACTIVE_STROKE };
}

/* ─── D3 ↔ Leaflet projection ────────────────────────────── */

/**
 * Returns a d3.geoTransform that maps GeoJSON [lng, lat] to Leaflet layer
 * pixel coordinates for the current map view.  Must be called fresh each
 * time the view changes (pan or zoom) to reflect the new coordinate space.
 */
function makeLeafletProjection() {
  return d3.geoTransform({
    point: function(x, y) {
      const pt = leafletMap.latLngToLayerPoint(L.latLng(y, x));
      this.stream.point(pt.x, pt.y);
    }
  });
}

/**
 * Stroke width scaled to the current zoom level so tract boundaries stay
 * legible at all scales — thin at county overview, thicker when zoomed in.
 */
function scaledStrokeWidth() {
  return Math.max(0.3, 0.6 * Math.pow(1.5, leafletMap.getZoom() - 10));
}

/* ─── SVG stripe patterns ────────────────────────────────── */

function defineStripePatterns(svgEl) {
  const defs = svgEl.append('defs');
  const combos = [
    ['s1','s2'], ['s1','s3'], ['s2','s3'],
    ['s1','s2','s3'],
  ];
  combos.forEach(keys => {
    const pattern = defs.append('pattern')
      .attr('id',               `stripe-${keys.join('-')}`)
      .attr('patternUnits',     'userSpaceOnUse')
      .attr('width',  8).attr('height', 8)
      .attr('patternTransform', 'rotate(45)');
    const h = 8 / keys.length;
    keys.forEach((key, i) => {
      pattern.append('rect')
        .attr('y', i * h).attr('width', 8).attr('height', h)
        .attr('fill', STATE_COLORS[key]);
    });
  });
}

/* ─── Reproject ──────────────────────────────────────────── */

/**
 * Reproject all tract paths to the current Leaflet view.
 *
 * The SVG is sized to the viewport with padding so paths aren't clipped
 * at the edges during a pan before the next reproject fires.  The <g>
 * is offset to compensate for the SVG's top-left position.
 *
 * Called on: zoomend, moveend, viewreset.
 * NOT called during pan — Leaflet's CSS transform on the overlayPane
 * handles that automatically.
 */
function reproject() {
  if (!pathSelection) return;

  // Expand beyond the visible viewport so paths aren't clipped mid-pan
  const bounds = leafletMap.getBounds().pad(0.5);
  const nw     = leafletMap.latLngToLayerPoint(bounds.getNorthWest());
  const se     = leafletMap.latLngToLayerPoint(bounds.getSouthEast());

  svgSelection
    .style('left',   `${nw.x}px`)
    .style('top',    `${nw.y}px`)
    .attr('width',  `${se.x - nw.x}`)
    .attr('height', `${se.y - nw.y}`);

  // Shift the <g> so D3 layer-point coordinates land correctly inside the SVG
  zoomLayer.attr('transform', `translate(${-nw.x},${-nw.y})`);

  const pathGen = d3.geoPath().projection(makeLeafletProjection());
  pathSelection
    .attr('d',            pathGen)
    .attr('stroke-width', scaledStrokeWidth());

  // Keep mask paths in sync so the outside-county overlay stays aligned
  if (maskPathSelection) {
    maskPathSelection.attr('d', pathGen);
  }
}

/* ─── Map update (β change) ──────────────────────────────── */

function updateMap(beta) {
  if (!pathSelection) return;
  console.time('updateMap');

  pathSelection
    .attr('fill', feature => {
      const states = simData[featureGEOID(feature)]?.[beta] ?? null;
      return classifyStates(states).fill;
    })
    .attr('fill-opacity', feature => {
      const states = simData[featureGEOID(feature)]?.[beta] ?? null;
      return classifyStates(states).active.length ? ACTIVE_OPACITY : 1;
    })
    .attr('stroke', feature => {
      const states = simData[featureGEOID(feature)]?.[beta] ?? null;
      return classifyStates(states).stroke;
    });

  console.timeEnd('updateMap');
}

/* ─── Tract info panel ───────────────────────────────────── */

function showTractInfo(feature, beta) {
  const geoid  = featureGEOID(feature);
  const p      = feature.properties;
  const states = simData[geoid]?.[beta] ?? null;
  const { active } = classifyStates(states);

  const statusLabel = !states       ? 'No sim data'
    : !active.length                ? 'Inactive'
    : active.length === 1           ? `Active (${active[0].key})`
    : `Multi-state (${active.map(s => s.key).join(', ')})`;

  tractInfoEl.innerHTML = [
    { k: 'GEOID',  v: geoid                        },
    { k: 'Tract',  v: p.TRACTCE ?? p.TRACT ?? '—' },
    { k: 'Name',   v: p.NAME    ?? '—'             },
    { k: 'β',      v: beta                         },
    { k: 's₁',    v: states ? states[0] : '—'     },
    { k: 's₂',    v: states ? states[1] : '—'     },
    { k: 's₃',    v: states ? states[2] : '—'     },
    { k: 'Status', v: statusLabel                  },
  ].map(r =>
    `<div class="tract-info-row">
       <span class="tract-info-key">${r.k}</span>
       <span class="tract-info-val">${r.v}</span>
     </div>`
  ).join('');
}

/* ─── County mask (dark outside-county overlay) ──────────── */

/**
 * Creates a warm sepia overlay that darkens everything outside San Diego
 * County, making the county itself stand out against the basemap.
 *
 * Technique: SVG mask where the county tracts punch transparent "holes"
 * in a world-covering dark rect.
 *   - Mask white  = show the dark overlay
 *   - Mask black  = hide the dark overlay (inside county tracts)
 */
function setupCountyMask(geojson) {
  const defs = svgSelection.select('defs');

  const mask = defs.append('mask')
    .attr('id',           'county-mask')
    .attr('maskUnits',    'userSpaceOnUse');

  // White background — dark overlay visible everywhere by default
  mask.append('rect')
    .attr('x', -200000).attr('y', -200000)
    .attr('width', 400000).attr('height', 400000)
    .attr('fill', 'white');

  // Black paths for each tract — punches holes in the overlay over the county
  maskPathSelection = mask.selectAll('.mask-path')
    .data(geojson.features)
    .enter()
    .append('path')
    .attr('class', 'mask-path')
    .attr('fill',  'black');

  // The dark overlay rect — warm sepia, covers the whole world
  // Inserted as first child of zoomLayer so it renders below tract fills
  zoomLayer.insert('rect', ':first-child')
    .attr('id',     'county-overlay')
    .attr('x',      -200000).attr('y', -200000)
    .attr('width',   400000).attr('height', 400000)
    .attr('fill',   'rgba(45, 30, 10, 0.50)')
    .attr('mask',   'url(#county-mask)');
}

/* ─── Map render (first draw) ────────────────────────────── */

function renderMap(geojson) {
  console.time('render');
  setOverlay(true, 'Rendering tracts…');

  // Draw all tract paths — rendering only, no event handlers here
  pathSelection = zoomLayer.selectAll('.tract')
    .data(geojson.features)
    .enter()
    .append('path')
    .attr('class',  'tract')
    .attr('fill',   INACTIVE_FILL)
    .attr('stroke', INACTIVE_STROKE);

  // Dark sepia overlay outside the county
  setupCountyMask(geojson);

  // Build a fast GEOID → DOM element lookup so Leaflet event handlers
  // can reach the correct D3 path without searching the whole selection
  const pathByGeoid = new Map();
  pathSelection.each(function(feature) {
    pathByGeoid.set(featureGEOID(feature), this);
  });

  // Transparent Leaflet GeoJSON layer — invisible but sits on top of the D3
  // SVG and receives all mouse events reliably through Leaflet's own system.
  // fillOpacity: 0.001 (not 0) so Leaflet creates a fill hit area over the
  // whole polygon, not just the stroke.
  L.geoJSON(geojson, {
    style: () => ({
      fillColor:   'transparent',
      fillOpacity: 0.001,
      color:       'transparent',
      weight:      8,       // generous invisible stroke for easier clicking
      opacity:     0.001,
    }),
    onEachFeature: (feature, layer) => {
      const geoid = featureGEOID(feature);

      layer.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        showTractInfo(feature, currentBeta);
      });

      layer.on('mouseover', () => {
        const el = pathByGeoid.get(geoid);
        if (!el) return;
        const states = simData[geoid]?.[currentBeta] ?? null;
        const { active } = classifyStates(states);
        d3.select(el).attr('stroke-width', scaledStrokeWidth() * 2.5);
        if (active.length) {
          d3.select(el).attr('fill-opacity', ACTIVE_OPACITY * 0.55);
        } else {
          d3.select(el).attr('fill', 'rgba(45, 30, 10, 0.12)').attr('fill-opacity', 1);
        }
      });

      layer.on('mouseout', () => {
        const el = pathByGeoid.get(geoid);
        if (!el) return;
        const states = simData[geoid]?.[currentBeta] ?? null;
        const { fill, active } = classifyStates(states);
        d3.select(el)
          .attr('stroke-width', scaledStrokeWidth())
          .attr('fill',         fill)
          .attr('fill-opacity', active.length ? ACTIVE_OPACITY : 1);
      });
    },
  }).addTo(leafletMap);

  // Fit Leaflet view to the GeoJSON bounds, then reproject D3 paths
  leafletMap.fitBounds(L.geoJSON(geojson).getBounds(), { padding: [10, 10] });
  reproject();
  updateMap(currentBeta);

  const total   = geojson.features.length;
  const matched = geojson.features.filter(f => simData[featureGEOID(f)]).length;
  console.timeEnd('render');
  console.timeEnd('ready');
  setOverlay(false);
  setStatus('ready', `${total} tracts · ${matched} with sim data`);
}

/* ─── Leaflet init ───────────────────────────────────────── */

function initLeaflet() {
  // Bounds covering Mankato + surrounding region.  Allows enough viewport
  // room at minZoom to prevent Leaflet's auto-pan bounce-back.
  const mankatoBounds = L.latLngBounds(
    L.latLng(43.5, -94.8),   // SW
    L.latLng(44.7, -93.2)    // NE
  );

  leafletMap = L.map('leaflet-map', {
    center:             [44.16, -93.99],   // Mankato, MN
    zoom:               12,
    minZoom:            10,
    maxZoom:            16,
    maxBounds:          mankatoBounds,
    maxBoundsViscosity: 1.0,
    zoomAnimation:      false,
  });

  const src = TILE_SOURCES.voyager;
  tileLayer = L.tileLayer(src.url, {
    attribution: src.attribution,
    maxZoom:     src.maxZoom,
  }).addTo(leafletMap);

  // Map style dropdown
  document.getElementById('map-style-select').addEventListener('change', function() {
    const chosen = TILE_SOURCES[this.value];
    if (!chosen) return;
    leafletMap.removeLayer(tileLayer);
    tileLayer = L.tileLayer(chosen.url, {
      attribution: chosen.attribution,
      maxZoom:     chosen.maxZoom,
    }).addTo(leafletMap);
  });

  // ── Create the D3 SVG inside Leaflet's overlayPane ──────────────────────
  // The overlayPane is CSS-translated by Leaflet during pan, so everything
  // inside it moves with the tiles automatically — no JS event handler needed
  // for pan alignment.
  svgSelection = d3.select(leafletMap.getPanes().overlayPane)
    .append('svg')
    .style('position', 'absolute');

  defineStripePatterns(svgSelection);

  // No leaflet-zoom-hide class — with zoomAnimation:false there is no
  // animation window during which paths would show at wrong positions.
  zoomLayer = svgSelection.append('g');

  // Reproject paths whenever the view settles after pan or zoom
  leafletMap.on('zoomend moveend viewreset', reproject);
}

/* ─── Geometry load ──────────────────────────────────────── */

async function loadGeoJSON() {
  console.time('ready');
  setStatus('loading', 'Loading geometry…');
  setOverlay(true, 'Loading local geometry file (geometry.json)…');

  try {
    console.time('fetch');
    const resp = await fetch('./geometry.json');
    if (!resp.ok) throw new Error(`HTTP ${resp.status} — is geometry.json in the project folder?`);
    console.timeEnd('fetch');

    setOverlay(true, 'Loading tract boundaries…');
    console.time('parse');
    const raw = await resp.json();
    console.timeEnd('parse');

    // geometry.json is pre-filtered by run_once_get_geometry_mankato.py
    // to contain only the requested tracts, so no client-side filter needed.
    console.log(`[load] ${raw.features.length} tracts in geometry.json`);

    if (!raw.features.length) throw new Error('geometry.json contains no features');

    geoData = raw;
    renderMap(geoData);

  } catch (err) {
    console.error('[loadGeoJSON] failed:', err);
    setStatus('error', `Load failed: ${err.message}`);
    setOverlay(true, `⚠ ${err.message}`);
  }
}

/* ─── Slider ─────────────────────────────────────────────── */

betaSlider.addEventListener('input', () => {
  currentBeta = parseInt(betaSlider.value, 10);
  betaValue.textContent = currentBeta;
  updateMap(currentBeta);
});

/* ─── Boot ───────────────────────────────────────────────── */

(function boot() {
  console.time('boot');

  if (!window.SIM_DATA?.tracts) {
    setStatus('error', 'SIM_DATA missing — check data.js');
    setOverlay(true, '⚠ window.SIM_DATA not found. Ensure data.js loads before script.js.');
    return;
  }

  simData = window.SIM_DATA.tracts;
  const P = window.SIM_DATA.meta?.P ?? 50;

  betaSlider.max        = P;
  betaSlider.value      = 0;
  betaValue.textContent = 0;
  betaMax.textContent   = `/ ${P}`;

  console.timeEnd('boot');

  initLeaflet();
  loadGeoJSON();
})();
