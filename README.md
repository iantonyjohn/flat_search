# Between — Ernakulam apartment finder

A mobile-first field notebook for finding an apartment between two offices. Plain JavaScript + locally bundled Leaflet, a Python discovery pipeline, and GitHub Pages. No paid service or backend is needed. Personal notes stay in your browser.

## Current readiness

- The map, editable offices, manual pins, visit forms, GPS, navigation, backups, and offline notebook are implemented.
- `config.json` starts with the two office coordinates you supplied. Change them at any time in **Office settings**.
- The published ORS/OSM dataset has **68 candidates that meet the configured commute limits**, selected from **229 residential candidates** after excluding identifiable hotels, hostels, parking areas, and other non-apartment uses. `data/apartments.geojson` contains the pins and `data/zone.geojson` contains their shared commute boundary. These are mapped buildings to investigate, not confirmed available rentals. Regenerate using the steps below after changing offices or commute settings.
- Default assumptions: car routing, a **15-minute free-flow cap** to either office, and a **5-minute maximum difference**. These can all be changed. There is no live traffic and no dedicated motorcycle profile; car routing is only an approximation for two-wheelers.

## Use it in the field

1. Open the deployed HTTPS site. Review **Office settings**. Both coordinates and labels are editable; settings are saved on this device.
2. On a phone, switch between **Map** and **Notebook** using the bottom tabs.
3. Tap **Add on map**, then tap a building, or use **Drop pin here** for a fresh GPS fix. An inaccurate GPS fix asks you to place the pin on the map. A new draft is only added when you tap **Save property**.
4. Record rent, deposit, maintenance, BHK, contact, parking, water, flood history, brokerage, plastic/bio waste, and notes. Choose **To visit**, **Shortlisted**, **Follow-up**, or **Rejected**, then save.
5. Use **Navigate** for Google Maps, **OsmAnd** for its map link, or **Call contact** when a valid phone number is present. Manually added pins are explicitly unscored.
6. Use the location target to start/stop live GPS. Sort by nearest, commute, or rent. Distances to your position are straight-line distances, not routes.
7. Regularly **Export / import → Export JSON backup**. JSON restores places and office settings; CSV opens in a spreadsheet. Import merges by ID and overwrites matching field notes. Export your current state before importing another device's copy.

**Storage:** notes belong to the current browser and website origin. Clearing site data, using private browsing, or switching devices can lose them. There is no cloud sync. Storage failures are shown explicitly and changes remain available for export in the current tab. Avoid editing the same notebook in two tabs at once.

**Offline:** after a successful online visit, a service worker caches the app and candidate dataset. Field notes can be edited while offline. Map tiles and web fonts still require connectivity or the browser's normal cache. The app never bulk downloads or prefetches OSM tiles. Google Maps/OsmAnd navigation requires the corresponding service/app.

## Run locally

```powershell
git clone https://github.com/iantonyjohn/flat_search.git
cd flat_search
python -m http.server 8000 --bind 127.0.0.1
```

Open <http://127.0.0.1:8000>. Use an HTTP server rather than opening `index.html` directly: module scripts, fetching GeoJSON, and offline caching require it. GPS works on localhost and on an HTTPS deployment. A phone visiting a plain HTTP LAN address will not get GPS permissions.

## Generate real commute-scored candidates

1. Create a free [HeiGIT account](https://account.heigit.org/) for openrouteservice, complete email verification if requested, and use the dashboard's **Copy** button to obtain the full API key. Do not copy the masked display text. Check your account's current free quota. This project never makes paid requests or needs an OpenAI key.
2. In the app, change **Office settings** if necessary and select **Download config**. Save `config.local.json` in the repository root, or use the tracked `config.json` defaults. Download reads the current form; tap **Save offices** separately to persist it on your phone.
3. Install the Python dependencies in a local virtual environment:

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python -m pip install -r requirements.txt
   ```

4. Copy `.env.example` to `.env` if `.env` does not already exist. In your editor, replace `paste_your_ors_key_here` with the full key and save. The real `.env` is Git-ignored and excluded from the Pages artifact. Then run:

   ```powershell
   .\.venv\Scripts\python generate_apartments.py --config config.json
   ```

   Alternatively, keep the key only in this terminal session. An environment variable takes precedence over `.env`. PowerShell's masked prompt avoids writing it to command history:

   ```powershell
   $orsSecret = Read-Host 'ORS API key' -AsSecureString
   $env:ORS_API_KEY = [System.Net.NetworkCredential]::new('', $orsSecret).Password
   .\.venv\Scripts\python generate_apartments.py --config config.json
   Remove-Item Env:ORS_API_KEY
   ```

   Use `--config config.local.json` for downloaded settings. Never commit the key, put it in the frontend, or send it in chat. `config.local.json`, `.env` (but not the empty `.env.example` template), backups, and `.cache/` are ignored by Git.

5. Inspect `data/apartments.geojson` and `data/zone.geojson`. Commit those files and push to `main` to update the hosted app. If changing the shared default offices, also update `config.json`; browser-saved settings take precedence on each device.

The pipeline computes **destination isochrones**: places that can reach each office. It intersects those polygons with Shapely, requests residential tags and apartment-like names through Overpass, and filters the results against the exact geometry (including holes and disconnected areas). It then requests a matrix from each apartment **to both offices** and checks `max(T_A,T_B) <= cap` and `abs(T_A-T_B) <= tolerance` using unrounded seconds. Unroutable candidates are excluded.

Requests are batched and paced, with bounded retries for temporary errors and a 24-hour local response cache. `--refresh` bypasses the cache. A candidate-count guard defaults to 1,000; adjust `--max-candidates` deliberately within your ORS allowance. Existing data is not replaced on network or scoring failures. Each file is written atomically after successful computation.

**Limits:** OSM is incomplete, apartment-name matches can include nonresidential buildings, and mapped buildings are not confirmed rentals. Overpass way/relation centers approximate building locations and may need manual correction. Isochrones are approximations; matrix estimates improve scoring but do not model live congestion. A 15-minute cap is a conservative planning choice, not a guarantee of 20 minutes in Kochi rush-hour traffic. Test both commutes at your actual travel times. Changing offices, travel profile, cap, or fairness limit invalidates existing scores and hides the old boundary until you regenerate matching data.

## GitHub Pages

The included workflow tests the JavaScript and Python code on pushes to `main`. Deployment is disabled until the repository variable `PAGES_ENABLED` is set to `true`, so a private repository without Pages eligibility still gets passing checks.

In the repository, open **Settings → Pages → Build and deployment → Source → GitHub Actions**. The repository must be eligible for free GitHub Pages (for example, a public repository on GitHub Free). The owner chose a public repository for free Pages hosting. The source and default office coordinates are public; field notes remain private in the browser. No paid plan is required.

Once eligible, enable Pages and set **Settings → Secrets and variables → Actions → Variables → PAGES_ENABLED** to `true`. Then run **Actions → Test and deploy to GitHub Pages → Run workflow**, or push a commit. Alternatively, `python scripts/github_pages.py --enable` uses the existing Git credential to enable Pages and that variable without printing or saving credentials. Visibility changes require the separate explicit `--make-public` flag; the script never changes account plans.

Expected URL after a successful deployment: <https://iantonyjohn.github.io/flat_search/>.

Only curated candidate data and office defaults are published. Your field notes, personal contacts, exports, API key, and cache are not included in the Pages artifact. Office coordinates in `config.json` and generated GeoJSON are public if the repository/site is public.

## Verification

```powershell
node --test tests/core.test.js
.\.venv\Scripts\python -m unittest discover -s tests -p 'test_*.py' -v
```

Tests cover exact commute limits, inbound routing direction, geometry holes, invalid input, matrix failures, disjoint search zones, backup validation, note-preserving merges, sorting, and CSV formula protection. Python tests use fake service responses and spend no API quota.

Before a field trip, verify on your actual phone: location permission and accuracy, adding/saving a place, reopening after refresh, JSON export/restore, and navigation/call links. Desktop browser checks cannot prove phone GPS or native app handoffs.

## Project layout

| File | Purpose |
| --- | --- |
| `index.html`, `styles.css`, `src/` | Buildless responsive application; separate source files keep review and tests manageable |
| `generate_apartments.py` | Reusable spatial discovery pipeline |
| `config.json` | Editable shared office defaults and commute limits |
| `data/` | Generated candidate points and shared boundary |
| `vendor/` | Leaflet 1.9.4 and its license, kept local for offline app loading |
| `sw.js` | Same-origin app caching; excludes third-party tiles |
| `.github/workflows/pages.yml` | Tests and GitHub Pages deployment |

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL. Respect the [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/). Routing by [openrouteservice / HeiGIT](https://openrouteservice.org/). Leaflet's license is in `vendor/LICENSE.leaflet`; project license is in `LICENSE`. Relevant API references: [isochrones](https://giscience.github.io/openrouteservice/api-reference/endpoints/isochrones/) and [matrix](https://giscience.github.io/openrouteservice/api-reference/endpoints/matrix/).
