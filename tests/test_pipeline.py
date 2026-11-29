import copy
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from shapely.geometry import Polygon, mapping
from generate_apartments import acceptable, extract_candidates, generate, load_api_key, score_candidates, validate_config

CONFIG = {
    "officeA": {"name": "A", "lat": 10.11, "lng": 76.35},
    "officeB": {"name": "B", "lat": 10.12, "lng": 76.39},
    "profile": "driving-car", "maxMinutes": 15, "fairnessMinutes": 5,
}


class FakeClient:
    def __init__(self):
        self.calls = []

    def request(self, service, endpoint, payload):
        self.calls.append((service, endpoint, payload))
        if endpoint.startswith("isochrones"):
            poly = Polygon([(76.3, 10), (76.5, 10), (76.5, 10.2), (76.3, 10.2)])
            return {"features": [{"geometry": mapping(poly)}]}
        if service == "overpass":
            return {"elements": [
                {"type": "way", "id": 1, "center": {"lat": 10.1, "lon": 76.4}, "tags": {"name": "Test Apartments"}},
                {"type": "node", "id": 2, "lat": 9, "lon": 75},
            ]}
        return {"durations": [[600, 720]]}


class PipelineTests(unittest.TestCase):
    def test_local_key_loading_preserves_equals_and_environment_precedence(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"ORS_API_KEY": ""}):
            path = Path(directory) / ".env"
            path.write_text('# Local settings\nIGNORED=anything\nORS_API_KEY="test-token=="\n', encoding="utf-8")
            self.assertEqual(load_api_key(path), "test-token==")
            os.environ["ORS_API_KEY"] = "environment-token"
            self.assertEqual(load_api_key(path), "environment-token")

    def test_missing_placeholder_and_masked_keys_fail_without_disclosing_values(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"ORS_API_KEY": ""}):
            path = Path(directory) / ".env"
            with self.assertRaisesRegex(ValueError, "not configured"):
                load_api_key(path)
            for invalid in ("paste_your_ors_key_here", "secret***masked", "secret with spaces"):
                path.write_text(f"ORS_API_KEY={invalid}\n", encoding="utf-8")
                with self.assertRaises(ValueError) as error:
                    load_api_key(path)
                self.assertNotIn(invalid, str(error.exception))

    def test_limits_use_seconds_without_rounding(self):
        self.assertTrue(acceptable([600, 900], 15, 5))
        self.assertFalse(acceptable([600, 900.01], 15, 5))
        self.assertFalse(acceptable([599.99, 900], 15, 5))
        self.assertFalse(acceptable([600, None], 15, 5))
        self.assertFalse(acceptable([float("nan"), 0], 15, 5))
        self.assertFalse(acceptable([-1, 0], 15, 5))

    def test_full_pipeline_routes_toward_offices_and_excludes_outside_candidates(self):
        client = FakeClient()
        apartments, zone = generate(client, CONFIG)
        self.assertEqual(len(apartments["features"]), 1)
        self.assertEqual(apartments["features"][0]["properties"]["commuteB"], 12)
        self.assertEqual(len(zone["features"]), 1)
        for _, endpoint, payload in client.calls:
            if endpoint.startswith("isochrones"):
                self.assertEqual(payload["location_type"], "destination")
            if endpoint.startswith("matrix"):
                self.assertEqual(payload["sources"], ["0"])
                self.assertEqual(payload["destinations"], ["1", "2"])
                self.assertEqual(payload["locations"][1], [76.35, 10.11])

    def test_polygon_holes_are_not_candidates_and_osm_ids_are_deduplicated(self):
        zone = Polygon([(0, 0), (4, 0), (4, 4), (0, 4)], holes=[[(1, 1), (3, 1), (3, 3), (1, 3)]])
        element = {"type": "node", "id": 1, "lat": .5, "lon": .5}
        data = {"elements": [element, element, {"type": "node", "id": 2, "lat": 2, "lon": 2}]}
        self.assertEqual(len(extract_candidates(data, zone)), 1)

    def test_nonresidential_name_matches_are_excluded_before_scoring(self):
        zone = Polygon([(0, 0), (4, 0), (4, 4), (0, 4)])
        tags = [
            {"name": "Anna Residency", "tourism": "hotel"},
            {"name": "Anna residency parking", "amenity": "parking"},
            {"name": "Hotel JP Park", "building": "residential"},
            {"name": "Green Enclave - Mens Hostel", "building": "residential"},
            {"name": "Munnus Home Stay", "residential": "apartments"},
            {"name": "Retirement Home", "building": "residential"},
            {"name": "Apsara Apartment", "residential": "apartments"},
            {"name": "Periyar Residency", "building": "apartments"},
            {"name": "Hotel Road Apartments", "building": "apartments", "name:en": "Hotel Road Apartments"},
        ]
        data = {"elements": [{"type": "node", "id": i, "lat": 2, "lon": 2, "tags": tag} for i, tag in enumerate(tags)]}
        actual = extract_candidates(data, zone)
        self.assertEqual([f["properties"]["name"] for f in actual], ["Apsara Apartment", "Periyar Residency", "Hotel Road Apartments"])

    def test_bad_configuration_fails_before_network(self):
        config = copy.deepcopy(CONFIG)
        config["officeA"]["lat"] = None
        with self.assertRaises(ValueError):
            validate_config(config)
        config["officeA"]["lat"] = True
        with self.assertRaises(ValueError):
            validate_config(config)

    def test_matrix_shape_error_does_not_silently_drop_properties(self):
        class InvalidMatrix:
            def request(self, *args):
                return {"durations": []}
        candidate = {"geometry": {"coordinates": [76.4, 10.1]}, "properties": {"id": "x"}}
        with self.assertRaises(RuntimeError):
            score_candidates(InvalidMatrix(), CONFIG, [candidate])

    def test_disjoint_isochrones_produce_valid_empty_dataset(self):
        class Disjoint(FakeClient):
            def request(self, service, endpoint, payload):
                self.calls.append((service, endpoint, payload))
                offset = 0 if len(self.calls) == 1 else 3
                return {"features": [{"geometry": mapping(Polygon([(offset, 0), (offset + 1, 0), (offset + 1, 1), (offset, 1)]))}]}
        client = Disjoint()
        apartments, zone = generate(client, CONFIG)
        self.assertEqual(apartments["features"], [])
        self.assertEqual(zone["features"], [])
        self.assertEqual(len(client.calls), 2)


if __name__ == "__main__":
    unittest.main()
