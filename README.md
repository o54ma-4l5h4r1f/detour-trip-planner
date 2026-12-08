# Detour

Detour turns the places you have starred in Google Maps into a day-by-day trip: pick a country, a city or a type of place, set where you sleep, and it lays out each day (when to leave, what to walk, when you are back) on a map. It is a static web app: no account, no backend, nothing to install.

Live: https://o54ma-4l5h4r1f.github.io/detour-trip-planner/

## Privacy

- **Your file stays in your browser.** `Saved Places.json` is parsed locally and never uploaded.
- **Trip data lives in `sessionStorage`** and disappears with the browser session. (Only the light/dark preference is kept in `localStorage`.) Saving a trip file or copying a share link is something you do explicitly; a share link carries the trip in the URL fragment, which browsers do not send to servers.
- **Place names and coordinates do go to public services** so Detour can add place types, opening hours, photos, travel times and weather. Nothing is sent to a server run by this project. The services are:
  - map tiles: [OpenStreetMap tile servers](https://operations.osmfoundation.org/policies/tiles/) (tile.openstreetmap.de, OSM France, tile.openstreetmap.org), with Esri's public street map as a last fallback;
  - routes: [OSRM and Valhalla by FOSSGIS](https://routing.openstreetmap.de/) (routing.openstreetmap.de, valhalla1.openstreetmap.de);
  - weather: [Open-Meteo](https://open-meteo.com/) (coordinates and dates);
  - exchange rates: [Frankfurter](https://frankfurter.dev/) (only the currency code);
  - addresses and place lookup by name: [Nominatim](https://nominatim.org/);
  - opening hours, types and nearby places: [Overpass API](https://overpass-api.de/) and public mirrors (kumi.systems, private.coffee, maps.mail.ru);
  - photos, articles and nearby landmarks: [Wikipedia](https://www.wikipedia.org/), [Wikidata](https://www.wikidata.org/) and [Wikimedia Commons](https://commons.wikimedia.org/).
- **Turning background enrichment off.** Open the app with `?enrich=off`, for example `https://o54ma-4l5h4r1f.github.io/detour-trip-planner/?enrich=off`. The choice is remembered for the browser session. Types, hours and photos are then not looked up in the background. Map tiles, routes, weather and exchange rates are still requested when you use those screens, and Discover still queries the services above.

## What is real and what is approximate

- **Taxi and transport costs are rough estimates** from a per-country tariff table and straight-line or routed distances. Treat them as an order of magnitude.
- **Popularity is notability, not ratings.** It comes from Wikipedia/Wikidata presence and tourism tags; there are no star ratings or review counts.
- **Opening hours exist only where OpenStreetMap has them.** Places without hours are planned without opening-time constraints.
- Walking and driving times are real road times when the routing servers answer, otherwise straight-line estimates.

## Getting your Takeout file

1. Open [takeout.google.com](https://takeout.google.com/) and deselect everything.
2. Tick **Saved** and **Maps (your places)**, then export.
3. Unzip and use **Saved Places.json**.

## Development

```sh
npm install
npm run dev                    # web app at http://localhost:5173
npx vitest run                 # unit tests
npm run typecheck              # all workspaces
npm run build -w @detour/web   # production build
npx playwright test            # end-to-end (about 8 minutes; first run: npx playwright install chromium)
E2E_PREVIEW=1 npx playwright test   # built site under the GitHub Pages sub-path
```

The end-to-end specs open the app with `?enrich=off` unless they test enrichment. `design/Trip Planner.html` is the fixed visual reference; its CSS is copied verbatim into `apps/web/src/styles/prototype.css`.

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/web` | The React 19 + TypeScript + Vite + Leaflet + Zustand app |
| `apps/worker` | Optional Cloudflare Worker backend. Not deployed and not needed by the web app |
| `packages/shared` | Shared types and helpers |
| `packages/planner` | Day planner |
| `packages/providers` | Clients for the public services above |
| `e2e` | Playwright specs |
| `design` | Visual source of truth |

## Data and licences

- Map data and tiles: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the Open Database Licence (ODbL).
- Country borders: [Natural Earth](https://www.naturalearthdata.com/), public domain.
- Photos and articles: Wikimedia Commons files carry their own licences (each photo links to its file page); Wikipedia text is CC BY-SA, Wikidata is CC0.
