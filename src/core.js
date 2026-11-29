export const STATUSES = {
  to_visit: { label: 'To visit', color: '#73818d' },
  shortlisted: { label: 'Shortlisted', color: '#16836b' },
  follow_up: { label: 'Follow-up', color: '#337ac6' },
  rejected: { label: 'Rejected', color: '#c75958' },
};
export const STORAGE_KEY = 'flat-search:v1';
export const TEXT_FIELDS = ['name', 'contact', 'phone', 'bhk', 'rent', 'deposit', 'maintenance', 'water', 'parking', 'flood', 'brokerage', 'plasticWaste', 'bioWaste', 'notes'];

export function validCoordinates(lat, lng) {
  return typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

export function validConfig(config) {
  return config && ['officeA', 'officeB'].every(key => config[key] && typeof config[key].name === 'string' && config[key].name.trim() && validCoordinates(config[key].lat, config[key].lng)) &&
    ['driving-car', 'cycling-regular', 'foot-walking'].includes(config.profile) &&
    Number.isFinite(config.maxMinutes) && config.maxMinutes > 0 && config.maxMinutes <= 20 &&
    Number.isFinite(config.fairnessMinutes) && config.fairnessMinutes >= 0 && config.fairnessMinutes <= 20;
}

export function validateFeature(feature) {
  if (!feature || feature.type !== 'Feature' || feature.geometry?.type !== 'Point') throw new Error('Each property must be a GeoJSON Point.');
  const coords = feature.geometry.coordinates;
  if (!Array.isArray(coords) || coords.length < 2 || !validCoordinates(coords[1], coords[0])) throw new Error('Invalid property coordinates.');
  const p = feature.properties;
  if (!p || typeof p.id !== 'string' || !/^[a-zA-Z0-9:_-]{1,160}$/.test(p.id)) throw new Error('Every property needs a valid, unique ID.');
  const properties = { id: p.id, status: Object.hasOwn(STATUSES, p.status) ? p.status : 'to_visit' };
  for (const key of TEXT_FIELDS) properties[key] = String(p[key] ?? '').slice(0, key === 'notes' ? 10000 : 500);
  for (const key of ['commuteA', 'commuteB']) properties[key] = typeof p[key] === 'number' && Number.isFinite(p[key]) && p[key] >= 0 ? p[key] : null;
  properties.source = p.source === 'osm' ? 'osm' : 'manual';
  properties.updatedAt = typeof p.updatedAt === 'string' ? p.updatedAt.slice(0, 40) : '';
  return { type: 'Feature', geometry: { type: 'Point', coordinates: coords.slice(0, 2) }, properties };
}

export function validateCollection(data) {
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Choose an exported GeoJSON backup.');
  if (data.features.length > 10000) throw new Error('This file exceeds the 10,000-property limit.');
  const features = data.features.map(validateFeature);
  if (new Set(features.map(f => f.properties.id)).size !== features.length) throw new Error('The file contains duplicate property IDs.');
  return features;
}

export function mergeFeatures(base, local) {
  const result = new Map(base.map(f => [f.properties.id, f]));
  for (const feature of local) {
    const previous = result.get(feature.properties.id);
    // Fresh pipeline results own routing values; the phone owns visit notes.
    result.set(feature.properties.id, previous ? {
      ...previous,
      properties: { ...feature.properties, source: previous.properties.source, commuteA: previous.properties.commuteA, commuteB: previous.properties.commuteB },
    } : { ...feature, properties: { ...feature.properties, commuteA: null, commuteB: null } });
  }
  return [...result.values()];
}

export function distanceKm(origin, feature) {
  const [lng, lat] = feature.geometry.coordinates;
  const radians = Math.PI / 180;
  const a = Math.sin((lat - origin.lat) * radians / 2) ** 2 + Math.cos(lat * radians) * Math.cos(origin.lat * radians) * Math.sin((lng - origin.lng) * radians / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function filteredFeatures(features, { status = 'all', search = '', sort = 'balanced', location = null } = {}) {
  const query = search.trim().toLowerCase();
  const rank = f => Number.isFinite(f.properties.commuteA) && Number.isFinite(f.properties.commuteB) ? Math.max(f.properties.commuteA, f.properties.commuteB) + Math.abs(f.properties.commuteA - f.properties.commuteB) / 100 : Infinity;
  return features.filter(f => (status === 'all' || f.properties.status === status) && `${f.properties.name} ${f.properties.notes} ${f.properties.contact}`.toLowerCase().includes(query)).sort((a, b) => {
    if (sort === 'nearest' && location) return distanceKm(location, a) - distanceKm(location, b);
    if (sort === 'rent') return (Number(a.properties.rent) || Infinity) - (Number(b.properties.rent) || Infinity);
    return rank(a) - rank(b) || a.properties.name.localeCompare(b.properties.name);
  });
}

function csvCell(value) {
  let text = String(value ?? '');
  // Prevent spreadsheet formula execution when opening field notes in Excel.
  if (/^[\s]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function toCSV(features) {
  const headers = ['id', ...TEXT_FIELDS, 'status', 'commuteA', 'commuteB', 'latitude', 'longitude', 'source', 'updatedAt'];
  return '\uFEFF' + [headers.map(csvCell).join(','), ...features.map(f => headers.map(key => csvCell(key === 'latitude' ? f.geometry.coordinates[1] : key === 'longitude' ? f.geometry.coordinates[0] : f.properties[key])).join(','))].join('\r\n');
}

export function makeManualFeature(lat, lng) {
  return validateFeature({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: {
    id: `manual:${crypto.randomUUID()}`, name: 'New field pin', source: 'manual', status: 'to_visit', updatedAt: new Date().toISOString(),
  } });
}
