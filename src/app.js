import { STATUSES, STORAGE_KEY, TEXT_FIELDS, validConfig, validateFeature, validateCollection, mergeFeatures, filteredFeatures, distanceKm, toCSV, makeManualFeature } from './core.js';

const $ = selector => document.querySelector(selector);
const state = { base: [], edits: [], config: null, datasetConfig: null, datasetMessage: '', zone: null, map: null, markers: null, offices: null, zoneLayer: null, location: null, gpsMarker: null, accuracyCircle: null, watch: null, selected: null, adding: false, status: 'all', storageOK: true, dataOK: false };
let toastTimer;
function toast(message, error = false) {
  $('#toast').textContent = message;
  $('#toast').classList.toggle('error', error);
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, error ? 10000 : 5000);
}

function readSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    state.edits = validateCollection({ type: 'FeatureCollection', features: saved.features });
    if (validConfig(saved.config)) state.config = saved.config;
  } catch {
    state.storageOK = false;
    $('#save-state').textContent = 'Storage needs attention';
    toast('Saved data could not be read. Export any visible notes; existing storage will not be overwritten.', true);
  }
}

function persist() {
  if (!state.storageOK) {
    toast('Browser storage is unavailable. Export a JSON backup to keep these changes.', true);
    return false;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, features: state.edits, config: state.config }));
    $('#save-state').textContent = 'Saved on this device';
    return true;
  } catch {
    $('#save-state').textContent = 'Unsaved — export backup';
    toast('Unable to save to browser storage. Export a JSON backup before closing this page.', true);
    return false;
  }
}

function matchingConfig() {
  const a = state.config, b = state.datasetConfig;
  return validConfig(a) && validConfig(b) && ['officeA', 'officeB'].every(k => a[k].lat === b[k].lat && a[k].lng === b[k].lng) && a.profile === b.profile && a.maxMinutes === b.maxMinutes && a.fairnessMinutes === b.fairnessMinutes;
}

function allFeatures() {
  const features = mergeFeatures(state.base, state.edits);
  // Settings changes invalidate scores immediately; stale numbers must not look current.
  return matchingConfig() ? features : features.map(f => ({ ...f, properties: { ...f.properties, commuteA: null, commuteB: null } }));
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function statusTag(status) {
  const tag = node('span', 'status-tag');
  tag.append(node('i', `dot ${status}`), document.createTextNode(STATUSES[status].label));
  return tag;
}
function minutes(value) { return Number.isFinite(value) ? `${value.toFixed(1)} min` : 'Not scored'; }
function currency(value) { return value !== '' && value != null && Number.isFinite(Number(value)) ? `₹${Number(value).toLocaleString('en-IN')}` : null; }
function visibleFeatures() { return filteredFeatures(allFeatures(), { status: state.status, search: $('#search').value, sort: $('#sort').value, location: state.location }); }

function render() {
  const all = allFeatures(), visible = visibleFeatures();
  $('#total-count').textContent = `${all.length} ${all.length === 1 ? 'place' : 'places'}`;
  $('#results-count').textContent = `${visible.length} ${visible.length === 1 ? 'place' : 'places'} shown`;
  for (const button of $('#filters').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.status === state.status));
    button.querySelector('span').textContent = button.dataset.status === 'all' ? all.length : all.filter(f => f.properties.status === button.dataset.status).length;
  }
  const list = $('#property-list');
  list.replaceChildren();
  if (!state.dataOK) list.append(node('p', 'notice', 'Candidate data could not be loaded. Your saved field notes are still available; reconnect and reload to retry.'));
  if (matchingConfig() && !state.base.length) list.append(node('p', 'notice', state.datasetMessage || 'No candidates met the current commute limits. Try adjusting the settings and regenerating.'));
  if (state.datasetConfig && !matchingConfig()) list.append(node('p', 'notice', 'Office or routing settings changed. Regenerate the dataset to refresh the search boundary and commute scores.'));
  if (!visible.length) {
    const empty = node('div', 'empty-state');
    empty.append(node('div', 'empty-icon', '⌖'), node('h3', '', all.length ? 'No matching places' : 'Your search starts here.'), node('p', '', all.length ? 'Try another status or search term.' : 'Spot a promising building? Add a pin and keep the details. Run the pipeline when you’re ready for commute-scored candidates.'));
    const action = node('button', 'secondary', all.length ? 'Clear filters' : '＋ Add your first place');
    action.addEventListener('click', () => { if (all.length) { state.status = 'all'; $('#search').value = ''; render(); } else startPinMode(); });
    empty.append(action);
    list.append(empty);
  }
  for (const feature of visible) {
    const p = feature.properties;
    const card = node('button', 'property-card');
    card.type = 'button';
    const top = node('div', 'card-top');
    top.append(node('h3', '', p.name || 'Unnamed apartment'), statusTag(p.status));
    const meta = [p.bhk, currency(p.rent) ? `${currency(p.rent)} / month` : '', state.location ? `${distanceKm(state.location, feature).toFixed(1)} km away` : p.source === 'osm' ? 'OSM candidate · availability unverified' : 'Added in the field'].filter(Boolean).join(' · ');
    const commute = node('div', 'card-commute');
    commute.append(node('span', '', `A · ${minutes(p.commuteA)}`), node('span', '', `B · ${minutes(p.commuteB)}`));
    card.append(top, node('div', 'card-meta', meta), commute);
    card.addEventListener('click', () => openEditor(feature.properties.id));
    list.append(card);
  }
  renderMap(visible);
}

function initMap() {
  if (!window.L) {
    $('#map').append(node('div', 'map-unavailable', 'Map library unavailable. Your notebook and backups still work. Reload to retry.'));
    $('#add-map').disabled = true;
    return;
  }
  const L = window.L;
  state.map = L.map('map', { zoomControl: false }).setView([10.1155, 76.3742], 13);
  L.control.zoom({ position: 'topright' }).addTo(state.map);
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' }).addTo(state.map);
  let tileErrorShown = false;
  tiles.on('tileerror', () => { if (!tileErrorShown) { toast('Some map tiles are unavailable. Notes remain usable; reconnect to load the map.'); tileErrorShown = true; } });
  state.markers = L.layerGroup().addTo(state.map);
  state.offices = L.layerGroup().addTo(state.map);
  state.map.on('click', event => { if (state.adding) addProperty(event.latlng.lat, event.latlng.lng); });
  new ResizeObserver(() => state.map.invalidateSize()).observe($('#map'));
}

function renderMap(features) {
  if (!state.map) return;
  const L = window.L;
  state.markers.clearLayers();
  features.forEach(feature => {
    const p = feature.properties, [lng, lat] = feature.geometry.coordinates;
    const icon = L.divIcon({ className: '', html: `<div class="marker-pin" style="--pin-color:${STATUSES[p.status].color}"><span>⌂</span></div>`, iconSize: [30, 36], iconAnchor: [15, 33] });
    const marker = L.marker([lat, lng], { icon, title: p.name || 'Unnamed apartment', alt: p.name || 'Apartment' }).addTo(state.markers);
    marker.bindTooltip(node('span', '', p.name || 'Unnamed apartment'));
    marker.on('click', () => { if (!state.adding) openEditor(p.id); });
  });
}

function renderSettings() {
  const config = state.config;
  if (!validConfig(config)) return;
  $('#office-a-name').textContent = config.officeA.name;
  $('#office-b-name').textContent = config.officeB.name;
  $('#cap-label').textContent = `${config.maxMinutes} min`;
  $('#fairness-label').textContent = `${config.fairnessMinutes} min`;
  $('#settings-button span').textContent = 'Office settings';
  $('#map-subtitle').textContent = matchingConfig() ? 'Shared commute zone · free-flow estimates' : 'Offices set · add places as you explore';
  if (state.offices) {
    state.offices.clearLayers();
    ['officeA', 'officeB'].forEach((key, index) => {
      const office = config[key];
      const marker = L.marker([office.lat, office.lng], { icon: L.divIcon({ className: '', html: `<div class="office-marker ${index ? 'b' : ''}">${index ? 'B' : 'A'}</div>`, iconSize: [34, 34] }), title: office.name, alt: office.name }).addTo(state.offices);
      marker.bindTooltip(node('span', '', office.name));
    });
  }
  if (state.zoneLayer) { state.map.removeLayer(state.zoneLayer); state.zoneLayer = null; }
  if (state.map && state.zone && matchingConfig()) state.zoneLayer = L.geoJSON(state.zone, { style: { color: '#377f65', weight: 2, dashArray: '7 6', fillColor: '#8cb970', fillOpacity: .13 }, interactive: false }).addTo(state.map);
}

function fitMap() {
  if (!state.map) return;
  // On mobile the notebook opens first. Leaflet cannot fit bounds into a
  // hidden, zero-sized map; wait until its tab is actually visible.
  const size = $('#map').getBoundingClientRect();
  if (size.width <= 0 || size.height <= 0) { state.needsMapFit = true; return; }
  const points = visibleFeatures().map(f => [...f.geometry.coordinates].reverse());
  if (validConfig(state.config)) points.push(...['officeA', 'officeB'].map(k => [state.config[k].lat, state.config[k].lng]));
  if (state.location) points.push([state.location.lat, state.location.lng]);
  if (points.length) state.map.fitBounds(points, { padding: [65, 100], maxZoom: 15 });
  state.needsMapFit = false;
}

function setView(map) {
  document.body.classList.toggle('show-map', map);
  $('#map-tab').setAttribute('aria-pressed', String(map));
  $('#list-tab').setAttribute('aria-pressed', String(!map));
  if (map && state.map) requestAnimationFrame(() => { state.map.invalidateSize(); if (state.needsMapFit) fitMap(); });
}
function startPinMode() {
  if (!state.map) return toast('Map unavailable. Use “Drop pin here” to add a property from GPS.', true);
  setView(true);
  state.adding = true;
  $('#pin-mode').hidden = false;
  $('#map').style.cursor = 'crosshair';
}
function cancelPinMode() { state.adding = false; $('#pin-mode').hidden = true; $('#map').style.cursor = ''; }
function addProperty(lat, lng) {
  cancelPinMode();
  const feature = makeManualFeature(lat, lng);
  // A new draft is persisted only when the user saves it.
  openEditor(feature.properties.id, feature);
}

function openEditor(id, draft = null) {
  const feature = draft || allFeatures().find(f => f.properties.id === id);
  if (!feature) return;
  state.selected = feature;
  const p = feature.properties, form = $('#property-form');
  form.reset();
  TEXT_FIELDS.forEach(key => {
    const input = form.elements.namedItem(key);
    if (input.tagName === 'SELECT' && p[key] && ![...input.options].some(o => o.value === p[key])) input.add(new Option(p[key], p[key]));
    input.value = p[key];
  });
  form.elements.namedItem('status').value = p.status;
  $('#editor-title').textContent = p.name || 'Unnamed apartment';
  $('#editor-source').textContent = p.source === 'osm' ? 'OSM CANDIDATE · VERIFY AVAILABILITY' : 'YOUR FIELD NOTE';
  const [lng, lat] = feature.geometry.coordinates;
  $('#editor-coordinates').textContent = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  $('#navigate').href = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
  $('#osmand').href = `https://osmand.net/map/?pin=${lat},${lng}#16/${lat}/${lng}`;
  updateCall(p.phone);
  const summary = $('#editor-commute'); summary.replaceChildren();
  if (Number.isFinite(p.commuteA) && Number.isFinite(p.commuteB)) {
    for (const [label, value] of [['Office A · free-flow', p.commuteA], ['Office B · free-flow', p.commuteB]]) { const part = node('div', '', label); part.append(node('strong', '', minutes(value))); summary.append(part); }
  } else summary.append(node('p', '', 'Commute not scored for the current settings. Check both office journeys before shortlisting.'));
  $('#edit-save-status').textContent = 'Changes save when you tap Save.';
  if (state.map) state.map.setView([lat, lng], Math.max(15, state.map.getZoom()));
  $('#editor').showModal();
}
function updateCall(phone) {
  const clean = String(phone).replace(/[^+\d]/g, '');
  $('#call').hidden = !/^\+?\d{6,15}$/.test(clean);
  $('#call').href = `tel:${clean}`;
}

function geolocationError(error) {
  return { 1: 'Location permission denied. Allow location in browser settings, or use Add on map.', 2: 'Location is unavailable. Try outdoors or use Add on map.', 3: 'Location timed out. Try again or use Add on map.' }[error.code] || 'Unable to get your location.';
}
function ensureGPS() {
  if (!window.isSecureContext || !navigator.geolocation) { toast('GPS needs HTTPS or localhost and a supported browser. You can still add pins on the map.', true); return false; }
  return true;
}
function updateLocation(position) {
  const { latitude: lat, longitude: lng, accuracy } = position.coords;
  state.location = { lat, lng, accuracy };
  if (state.map) {
    if (!state.gpsMarker) { state.gpsMarker = L.circleMarker([lat, lng], { radius: 7, color: '#fff', weight: 3, fillColor: '#337ac6', fillOpacity: 1 }).addTo(state.map); state.accuracyCircle = L.circle([lat, lng], { radius: accuracy, color: '#337ac6', weight: 1, fillOpacity: .06 }).addTo(state.map); }
    else { state.gpsMarker.setLatLng([lat, lng]); state.accuracyCircle.setLatLng([lat, lng]).setRadius(accuracy); }
  }
  render();
}
function stopTracking() { if (state.watch !== null) navigator.geolocation.clearWatch(state.watch); state.watch = null; $('#gps-button').setAttribute('aria-pressed', 'false'); $('#gps-button').setAttribute('aria-label', 'Start live location'); }
function toggleTracking() {
  if (state.watch !== null) { stopTracking(); toast('Live location stopped.'); return; }
  if (!ensureGPS()) return;
  let first = true;
  state.watch = navigator.geolocation.watchPosition(position => { updateLocation(position); if (first) { state.map?.setView([state.location.lat, state.location.lng], 16); first = false; } }, error => { stopTracking(); toast(geolocationError(error), true); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  $('#gps-button').setAttribute('aria-pressed', 'true');
  $('#gps-button').setAttribute('aria-label', 'Stop live location');
  toast('Finding your location…');
}
function dropPin() {
  if (!ensureGPS()) return;
  $('#drop-pin').disabled = true;
  toast('Getting a fresh GPS position…');
  navigator.geolocation.getCurrentPosition(position => {
    $('#drop-pin').disabled = false;
    updateLocation(position);
    if (position.coords.accuracy > 100) { toast(`GPS accuracy is ±${Math.round(position.coords.accuracy)} m. Tap the map to place the building precisely.`, true); state.map?.setView([state.location.lat, state.location.lng], 17); startPinMode(); return; }
    addProperty(state.location.lat, state.location.lng);
  }, error => { $('#drop-pin').disabled = false; toast(geolocationError(error), true); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}

function openSettings() {
  const form = $('#settings-form'), config = state.config;
  if (validConfig(config)) {
    for (const key of ['officeA', 'officeB']) for (const suffix of ['Name', 'Lat', 'Lng']) form.elements.namedItem(key + suffix).value = config[key][suffix.toLowerCase()];
    ['profile', 'maxMinutes', 'fairnessMinutes'].forEach(k => form.elements.namedItem(k).value = config[k]);
  }
  $('#settings').showModal();
}
function configFromForm() {
  const form = $('#settings-form');
  if (!form.reportValidity()) return null;
  const value = key => form.elements.namedItem(key).value;
  const config = { profile: value('profile'), maxMinutes: Number(value('maxMinutes')), fairnessMinutes: Number(value('fairnessMinutes')) };
  ['officeA', 'officeB'].forEach(key => config[key] = { name: value(key + 'Name').trim(), lat: Number(value(key + 'Lat')), lng: Number(value(key + 'Lng')) });
  if (!validConfig(config)) { toast('Check your office coordinates and commute limits.', true); return null; }
  return config;
}
function download(name, contents, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = node('a'); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function backupData() { return { type: 'FeatureCollection', metadata: { version: 1, exportedAt: new Date().toISOString(), config: state.config, datasetConfig: matchingConfig() ? state.datasetConfig : null }, features: allFeatures() }; }

async function loadJSON(path) {
  // Revalidate our published datasets so an earlier empty file is not held
  // in the HTTP cache. The service worker still provides offline fallback.
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`Cannot load ${path}`);
  return response.json();
}

async function boot() {
  readSaved();
  for (const [key, status] of Object.entries(STATUSES)) {
    const label = node('label'); const radio = node('input'); radio.type = 'radio'; radio.name = 'status'; radio.value = key;
    const text = node('span'); text.append(node('i', `dot ${key}`), document.createTextNode(status.label)); label.append(radio, text); $('#status-options').append(label);
  }
  const responses = await Promise.allSettled([loadJSON('./data/apartments.geojson'), loadJSON('./data/zone.geojson'), loadJSON('./config.json')]);
  if (responses[0].status === 'fulfilled') {
    try { const data = responses[0].value; state.base = validateCollection(data); state.datasetConfig = validConfig(data.metadata?.config) ? data.metadata.config : null; state.datasetMessage = String(data.metadata?.message || ''); state.dataOK = true; } catch (e) { toast(`Candidate dataset is invalid: ${e.message}`, true); }
  }
  if (responses[1].status === 'fulfilled') state.zone = responses[1].value;
  if (!state.config) state.config = state.datasetConfig || (responses[2].status === 'fulfilled' && validConfig(responses[2].value) ? responses[2].value : null);
  initMap(); renderSettings(); render(); fitMap();
  $('#search').addEventListener('input', render);
  $('#filters').addEventListener('click', event => { const button = event.target.closest('button'); if (button) { state.status = button.dataset.status; render(); } });
  $('#sort').addEventListener('change', () => { if ($('#sort').value === 'nearest' && !state.location) { toast('Turn on live location to sort nearby places.'); toggleTracking(); } render(); });
  $('#fit-map').addEventListener('click', fitMap);
  $('#gps-button').addEventListener('click', toggleTracking);
  $('#drop-pin').addEventListener('click', dropPin);
  $('#add-map').addEventListener('click', startPinMode);
  $('#mobile-add').addEventListener('click', startPinMode);
  $('#cancel-pin').addEventListener('click', cancelPinMode);
  $('#map-tab').addEventListener('click', () => setView(true));
  $('#list-tab').addEventListener('click', () => setView(false));
  $('#settings-button').addEventListener('click', openSettings);
  $('#commute-settings').addEventListener('click', openSettings);
  $('#backup-button').addEventListener('click', () => $('#backup').showModal());
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => document.getElementById(button.dataset.close).close()));
  $('#property-form').elements.namedItem('phone').addEventListener('input', event => updateCall(event.target.value));
  $('#property-form').addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    const feature = validateFeature({ ...state.selected, properties: { ...state.selected.properties, ...values, updatedAt: new Date().toISOString() } });
    state.edits = [...state.edits.filter(f => f.properties.id !== feature.properties.id), feature];
    const saved = persist(); render(); $('#editor').close(); if (saved) toast('Property saved on this device.');
  });
  $('#settings-form').addEventListener('submit', event => { event.preventDefault(); const config = configFromForm(); if (!config) return; state.config = config; const saved = persist(); renderSettings(); render(); fitMap(); $('#settings').close(); if (saved) toast('Offices saved. Run the pipeline to refresh commute-scored candidates.'); });
  $('#download-config').addEventListener('click', () => { const config = configFromForm(); if (config) download('config.local.json', JSON.stringify(config, null, 2)); });
  $('#export-json').addEventListener('click', () => download(`between-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backupData(), null, 2)));
  $('#export-csv').addEventListener('click', () => download(`between-properties-${new Date().toISOString().slice(0, 10)}.csv`, toCSV(allFeatures()), 'text/csv;charset=utf-8'));
  $('#import-file').addEventListener('change', async event => {
    const file = event.target.files[0]; if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Choose a file smaller than 10 MB.');
      const data = JSON.parse(await file.text()); const imported = validateCollection(data);
      const config = data.metadata?.config;
      if (config != null && !validConfig(config)) throw new Error('The backup has invalid office settings.');
      const merged = new Map(state.edits.map(f => [f.properties.id, f]));
      imported.forEach(f => merged.set(f.properties.id, f));
      state.edits = [...merged.values()];
      if (config) state.config = config;
      const saved = persist(); renderSettings(); render(); fitMap();
      $('#import-result').textContent = `Imported ${imported.length} places.${saved ? ' Saved on this device.' : ' Browser storage failed; export a backup.'}`;
    } catch (error) { $('#import-result').textContent = `Import failed: ${error.message}`; }
    event.target.value = '';
  });
  window.addEventListener('pagehide', stopTracking);
  window.addEventListener('storage', event => { if (event.key === STORAGE_KEY) toast('Notes changed in another tab. Export unsaved work, then reload before editing further.', true); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => toast('Offline app caching is unavailable. Keep this tab open while in the field.'));
}
boot().catch(() => toast('The app could not finish loading. Reload to retry; saved browser data has not been removed.', true));
