#!/usr/bin/env python3
"""Generate inbound, balanced-commute apartment candidates from ORS and OSM.

The API key is read from ORS_API_KEY in the environment or the local .env file.
It is never written to output, cache, logs, command line, or website.
Run --help for configuration options.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
from pathlib import Path
import sys
import tempfile
import time
from datetime import datetime, timezone

import requests
from shapely.geometry import Point, mapping, shape
from shapely import make_valid
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent
ORS_URL = "https://api.heigit.org/openrouteservice/v2"
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
PROFILES = {"driving-car", "cycling-regular", "foot-walking"}
USER_AGENT = "BetweenApartmentFinder/1.0 (+https://github.com/iantonyjohn/flat_search)"


def load_api_key(env_path=None):
    """Read only the known ORS variable; never execute or print file contents."""
    key = os.environ.get("ORS_API_KEY", "").strip()
    if not key:
        path = Path(env_path) if env_path is not None else ROOT / ".env"
        if path.is_file():
            for line in path.read_text(encoding="utf-8-sig").splitlines():
                name, separator, value = line.strip().partition("=")
                if separator and name.strip() == "ORS_API_KEY":
                    key = value.strip()
                    if len(key) >= 2 and key[0] == key[-1] and key[0] in ("'", '"'):
                        key = key[1:-1].strip()
                    break
    if not key or key == "paste_your_ors_key_here":
        raise ValueError("ORS key is not configured. Copy your key from https://account.heigit.org/ into ORS_API_KEY in the local .env file, or set the environment variable. Never put it in config.json or chat.")
    if any(character.isspace() for character in key) or "*" in key:
        raise ValueError("The ORS key contains whitespace or masking characters. Use the dashboard's Copy button to copy the full key; the value has not been logged.")
    return key


def finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_config(config):
    if not isinstance(config, dict):
        raise ValueError("Configuration must be a JSON object.")
    for key in ("officeA", "officeB"):
        office = config.get(key, {})
        if not isinstance(office, dict):
            raise ValueError(f"{key} must contain a name, lat, and lng.")
        lat, lng = office.get("lat"), office.get("lng")
        if not finite_number(lat) or not finite_number(lng) or not (-90 <= lat <= 90 and -180 <= lng <= 180):
            raise ValueError(f"Set valid latitude and longitude for {key}.")
        if not isinstance(office.get("name"), str) or not office["name"].strip():
            raise ValueError(f"Set a name for {key}.")
    if config.get("profile") not in PROFILES:
        raise ValueError("Choose driving-car, cycling-regular, or foot-walking.")
    cap, delta = config.get("maxMinutes"), config.get("fairnessMinutes")
    if not finite_number(cap) or not 0 < cap <= 20:
        raise ValueError("maxMinutes must be greater than zero and at most 20.")
    if not finite_number(delta) or not 0 <= delta <= 20:
        raise ValueError("fairnessMinutes must be between 0 and 20.")
    return config


def atomic_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, suffix=".tmp", delete=False) as handle:
        temporary = Path(handle.name)
        json.dump(data, handle, ensure_ascii=False, indent=2, allow_nan=False)
        handle.write("\n")
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


class APIClient:
    def __init__(self, key, cache_dir, refresh=False):
        self.key = key
        self.cache_dir = Path(cache_dir)
        self.refresh = refresh
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": USER_AGENT})
        self.last_request = 0.0

    def request(self, service, endpoint, payload):
        # API credentials are deliberately excluded from the cache key and files.
        identity = json.dumps([service, endpoint, payload], sort_keys=True).encode()
        cache_path = self.cache_dir / f"{hashlib.sha256(identity).hexdigest()}.json"
        if not self.refresh and cache_path.exists() and time.time() - cache_path.stat().st_mtime < 86400:
            try:
                return json.loads(cache_path.read_text(encoding="utf-8"))
            except (ValueError, OSError):
                pass
        for attempt in range(4):
            time.sleep(max(0, 2.1 - (time.monotonic() - self.last_request)))
            self.last_request = time.monotonic()
            try:
                if service == "ors":
                    response = self.session.post(f"{ORS_URL}/{endpoint}", json=payload, headers={"Authorization": self.key}, timeout=(15, 120))
                else:
                    response = self.session.post(OVERPASS_URL, data={"data": payload}, timeout=(15, 150))
            except requests.RequestException:
                if attempt == 3:
                    raise RuntimeError(f"{service} connection failed. Check your network and retry; completed requests are cached.") from None
                time.sleep(2 ** (attempt + 1))
                continue
            if response.status_code in (429, 500, 502, 503, 504) and attempt < 3:
                try:
                    delay = min(60, max(2 ** (attempt + 1), float(response.headers.get("Retry-After", 0))))
                except ValueError:
                    delay = 2 ** (attempt + 1)
                print(f"{service}: temporary HTTP {response.status_code}; retrying in {delay:g}s.")
                time.sleep(delay)
                continue
            if not response.ok:
                message = "Check your ORS key and account quota." if response.status_code in (401, 403, 429) else "Try again later or check the service status."
                raise RuntimeError(f"{service} returned HTTP {response.status_code}. {message}")
            try:
                data = response.json()
            except ValueError:
                raise RuntimeError(f"{service} returned invalid JSON; no dataset was replaced.") from None
            if isinstance(data, dict) and (data.get("error") or data.get("remark")):
                raise RuntimeError(f"{service} reported an incomplete or failed result; no dataset was replaced.")
            atomic_json(cache_path, data)
            return data
        raise RuntimeError(f"{service} could not complete the request.")


def polygonal(geometry):
    if geometry.is_empty:
        return geometry
    geometry = make_valid(geometry)
    if geometry.geom_type in ("Polygon", "MultiPolygon"):
        return geometry
    if hasattr(geometry, "geoms"):
        return unary_union([polygonal(g) for g in geometry.geoms if g.geom_type in ("Polygon", "MultiPolygon", "GeometryCollection")])
    return shape({"type": "Polygon", "coordinates": []})


def shared_zone(client, config):
    polygons = []
    for key in ("officeA", "officeB"):
        office = config[key]
        print(f"Calculating inbound isochrone for {key}…")
        data = client.request("ors", f"isochrones/{config['profile']}", {
            "locations": [[office["lng"], office["lat"]]],
            "location_type": "destination",
            "range": [config["maxMinutes"] * 60],
            "range_type": "time",
        })
        if not data.get("features"):
            raise RuntimeError(f"No isochrone returned for {key}. Check that the office is near a routable road.")
        polygons.append(polygonal(unary_union([shape(f["geometry"]) for f in data["features"]])))
    return polygonal(polygons[0].intersection(polygons[1]))


def overpass_query(zone):
    west, south, east, north = zone.bounds
    bbox = f"({south:.7f},{west:.7f},{north:.7f},{east:.7f})"
    # Bounding-box retrieval keeps complex/multipart isochrones out of Overpass
    # URLs. Exact intersection membership (including holes) is checked locally.
    return f'''[out:json][timeout:120];
(
 nwr["building"~"^(apartments|residential)$"]{bbox};
 nwr["residential"="apartments"]{bbox};
 nwr["name"~"Flats|Apartments|Towers|Heights|Residency|Enclave|Villas",i]{bbox};
);
out center tags;'''


def excluded_use(tags):
    """Reject explicit non-rental uses caught by broad OSM/name matching."""
    if tags.get("tourism") in {"hotel", "motel", "hostel", "guest_house", "camp_site", "caravan_site"}:
        return True
    if tags.get("amenity") in {"parking", "parking_entrance", "place_of_worship", "school", "college", "university", "hospital", "nursing_home", "social_facility"}:
        return True
    if tags.get("building") in {"hotel", "commercial", "retail", "office", "industrial", "school", "church", "hospital", "garage", "garages", "parking"}:
        return True
    # Some local hotel/hostel records are tagged only building=residential.
    names = f"{tags.get('name', '')} {tags.get('name:en', '')}"
    if re.search(r"\bapartments?\b", names, re.IGNORECASE):
        return False
    return bool(re.search(r"\b(hotel|fabhotel|motel|hostel|home\s*stay|guest\s*house|parking|convent|retirement\s+home|oyo)\b", names, re.IGNORECASE))


def extract_candidates(data, zone):
    if not isinstance(data.get("elements"), list):
        raise RuntimeError("Overpass response has no elements array.")
    candidates = {}
    for element in data["elements"]:
        center = element if element.get("type") == "node" else element.get("center", {})
        lat, lng = center.get("lat"), center.get("lon")
        if not finite_number(lat) or not finite_number(lng) or not zone.covers(Point(lng, lat)):
            continue
        identifier = f"osm:{element['type']}:{element['id']}"
        tags = element.get("tags", {})
        if excluded_use(tags):
            continue
        name = tags.get("name:en") or tags.get("name") or "Unnamed residential building"
        candidates[identifier] = {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [lng, lat]},
            "properties": {"id": identifier, "name": name, "source": "osm", "status": "to_visit", "notes": "", "commuteA": None, "commuteB": None},
        }
    return list(candidates.values())


def acceptable(durations, cap, delta):
    return len(durations) == 2 and all(finite_number(t) and t >= 0 for t in durations) and max(durations) <= cap * 60 and abs(durations[0] - durations[1]) <= delta * 60


def score_candidates(client, config, candidates, batch_size=50):
    offices = [[config[key]["lng"], config[key]["lat"]] for key in ("officeA", "officeB")]
    accepted = []
    unreachable = 0
    for start in range(0, len(candidates), batch_size):
        batch = candidates[start:start + batch_size]
        print(f"Scoring properties {start + 1}–{start + len(batch)} of {len(candidates)}…")
        data = client.request("ors", f"matrix/{config['profile']}", {
            "locations": [f["geometry"]["coordinates"] for f in batch] + offices,
            "sources": [str(i) for i in range(len(batch))],
            "destinations": [str(len(batch)), str(len(batch) + 1)],
            "metrics": ["duration"],
        })
        rows = data.get("durations", [])
        if len(rows) != len(batch) or any(not isinstance(row, list) or len(row) != 2 for row in rows):
            raise RuntimeError("Matrix response dimensions do not match the requested routes.")
        for feature, row in zip(batch, rows):
            if not all(finite_number(t) and t >= 0 for t in row):
                unreachable += 1
            if acceptable(row, config["maxMinutes"], config["fairnessMinutes"]):
                # Filtering uses full-precision seconds, never rounded UI minutes.
                feature["properties"]["commuteA"] = row[0] / 60
                feature["properties"]["commuteB"] = row[1] / 60
                accepted.append(feature)
    accepted.sort(key=lambda f: (max(f["properties"]["commuteA"], f["properties"]["commuteB"]), f["properties"]["id"]))
    return accepted, unreachable


def generate(client, config, max_candidates=1000):
    zone = shared_zone(client, config)
    candidates = []
    if not zone.is_empty:
        print("Finding mapped residential buildings inside the shared zone…")
        candidates = extract_candidates(client.request("overpass", "interpreter", overpass_query(zone)), zone)
    if len(candidates) > max_candidates:
        raise RuntimeError(f"Found {len(candidates)} candidates, above the {max_candidates} safety limit. Reduce the cap or explicitly increase --max-candidates within your API quota.")
    accepted, unreachable = score_candidates(client, config, candidates)
    metadata = {
        "state": "generated", "generatedAt": datetime.now(timezone.utc).isoformat(), "config": config,
        "candidateCount": len(candidates), "acceptedCount": len(accepted), "unreachableCount": unreachable,
        "routingDirection": "apartment-to-office", "traffic": "free-flow; no live traffic",
        "attribution": "© OpenStreetMap contributors (ODbL); routing by openrouteservice / HeiGIT",
        "message": "No shared commute zone. Adjust offices or the time cap." if zone.is_empty else "No mapped candidates met the current commute limits. Adjust settings or add field pins." if not accepted else "OSM candidates; rental availability and building use require field verification.",
    }
    apartments = {"type": "FeatureCollection", "metadata": metadata, "features": accepted}
    boundary = {"type": "FeatureCollection", "metadata": metadata, "features": [] if zone.is_empty else [{"type": "Feature", "properties": {"name": "Shared inbound commute zone"}, "geometry": mapping(zone)}]}
    return apartments, boundary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=ROOT / "config.json", help="JSON file; download one from the app's Office settings")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "data")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / ".cache")
    parser.add_argument("--max-candidates", type=int, default=1000)
    parser.add_argument("--refresh", action="store_true", help="Ignore the 24-hour API response cache")
    args = parser.parse_args(argv)
    try:
        config = validate_config(json.loads(args.config.read_text(encoding="utf-8-sig")))
        if args.max_candidates < 1:
            raise ValueError("--max-candidates must be positive.")
        key = load_api_key()
        apartments, boundary = generate(APIClient(key, args.cache_dir, args.refresh), config, args.max_candidates)
        # No output is replaced until all network calls and validations succeed.
        atomic_json(args.output_dir / "zone.geojson", boundary)
        atomic_json(args.output_dir / "apartments.geojson", apartments)
        print(f"Saved {len(apartments['features'])} candidates to {args.output_dir.resolve()}.")
        print("These are free-flow estimates, not live traffic or confirmed rental listings.")
        return 0
    except (OSError, ValueError, RuntimeError, KeyError, TypeError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
