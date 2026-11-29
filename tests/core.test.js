import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCollection, validateFeature, validConfig, mergeFeatures, toCSV, filteredFeatures, distanceKm } from '../src/core.js';

function fixture(id = 'osm:way:1', extras = {}) {
  return validateFeature({ type: 'Feature', geometry: { type: 'Point', coordinates: [76.36, 10.11] }, properties: { id, name: 'Test apartment', status: 'to_visit', source: 'osm', commuteA: 12, commuteB: 14, ...extras } });
}

test('imports reject malformed coordinates and duplicate IDs before mutation', () => {
  const invalid = fixture(); invalid.geometry.coordinates = [190, 10];
  assert.throws(() => validateCollection({ type: 'FeatureCollection', features: [invalid] }), /coordinates/);
  assert.throws(() => validateCollection({ type: 'FeatureCollection', features: [fixture(), fixture()] }), /duplicate/);
  assert.throws(() => validateCollection({ type: 'FeatureCollection', features: [{ ...fixture(), properties: { id: '../invalid' } }] }), /ID/);
});

test('import sanitizes unknown fields and status without interpreting HTML', () => {
  const feature = fixture('manual:abc', { name: '<img src=x onerror=alert(1)>', status: '__proto__', unexpected: 'discarded' });
  assert.equal(feature.properties.name, '<img src=x onerror=alert(1)>');
  assert.equal(feature.properties.status, 'to_visit');
  assert.equal(feature.properties.unexpected, undefined);
});

test('new routing results retain phone notes while updating commute estimates', () => {
  const merged = mergeFeatures([fixture('osm:way:1', { commuteA: 10 })], [fixture('osm:way:1', { notes: 'Flood history checked', status: 'shortlisted', commuteA: 15 }), fixture('manual:one')]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].properties.notes, 'Flood history checked');
  assert.equal(merged[0].properties.status, 'shortlisted');
  assert.equal(merged[0].properties.commuteA, 10);
  assert.equal(merged[1].properties.commuteA, null);
  assert.equal(merged[1].properties.commuteB, null);
});

test('visited candidates absent from a refreshed dataset keep notes but lose old scores', () => {
  const visited = fixture('osm:way:retired', { notes: 'Keep this contact', commuteA: 12, commuteB: 13 });
  const result = mergeFeatures([], [visited]);
  assert.equal(result[0].properties.notes, 'Keep this contact');
  assert.equal(result[0].properties.commuteA, null);
  assert.equal(result[0].properties.commuteB, null);
});

test('CSV escapes quotes, newlines, commas and spreadsheet formulas', () => {
  const output = toCSV([fixture('manual:a', { name: '=HYPERLINK("bad")', notes: 'one,two\nthree', phone: '+919999999999' })]);
  assert.ok(output.startsWith('\uFEFF'));
  assert.ok(output.includes('"\'=HYPERLINK(""bad"")"'));
  assert.ok(output.includes('"one,two\nthree"'));
  assert.ok(output.includes('"\'+919999999999"'));
});

test('filtering and sorting put unknown rent and unscored routes last', () => {
  const a = fixture('osm:1', { rent: '', commuteA: null, commuteB: null });
  const b = fixture('osm:2', { rent: '18000', status: 'shortlisted', notes: 'KWA water' });
  assert.equal(filteredFeatures([a, b], { sort: 'rent' })[0].properties.id, 'osm:2');
  assert.equal(filteredFeatures([a, b])[0].properties.id, 'osm:2');
  assert.equal(filteredFeatures([a, b], { search: 'kwa', status: 'shortlisted' }).length, 1);
  assert.equal(distanceKm({ lat: 10.11, lng: 76.36 }, a), 0);
});

test('configuration rejects missing coordinates, invalid profiles and excessive caps', () => {
  const config = { officeA: { name: 'A', lat: 10, lng: 76 }, officeB: { name: 'B', lat: 10.1, lng: 76.1 }, profile: 'driving-car', maxMinutes: 15, fairnessMinutes: 5 };
  assert.ok(validConfig(config));
  assert.ok(!validConfig({ ...config, maxMinutes: 21 }));
  assert.ok(!validConfig({ ...config, officeA: { lat: null, lng: 76 } }));
  assert.ok(!validConfig({ ...config, profile: 'motorbike' }));
});
