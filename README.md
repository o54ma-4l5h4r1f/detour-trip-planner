# Detour

Detour turns the places you have starred in Google Maps into a day-by-day trip: pick a country, a city or a type of place, set where you sleep, and it lays out each day (when to leave, what to walk, when you are back) on a map. It is a static web app: no account, no backend, nothing to install.

Live: https://o54ma-4l5h4r1f.github.io/detour-trip-planner/

## Privacy

- **Your file stays in your browser.** `Saved Places.json` is read locally and never uploaded. Nothing is sent to a server run by this project (there is none).
- **Trip data lives in `sessionStorage`** and disappears with the browser session. Only the light/dark preference is kept in `localStorage`. Saving a trip file or copying a share link is something you do explicitly; a share link carries the trip in the URL fragment, which browsers do not send to servers. If a trip is too large for `sessionStorage`, Detour says so and asks you to save it to a file.
- **Public services receive part of your data.** Detour only contacts the hosts below, never any other (the page enforces this with a Content-Security-Policy). Lookups cover **only the places inside the countries and cities you select** (nothing is looked up before you select a country), plus saved-by-name places you explicitly ask it to find ("Find these on the map").

### What is sent, and to whom

| Host | Used for | What it receives |
| --- | --- | --- |
| `nominatim.openstreetmap.org` (OpenStreetMap) | City names, matching a place to OpenStreetMap, finding saved-by-name places, Discover | Coordinates of selected places; the **name** of a selected place that Wikipedia and Wikidata did not recognise (a name search in a ~300 m box around it), and of a saved-by-name place you asked to find |
| `overpass-api.de`, `overpass.private.coffee`, `overpass.kumi.systems` (Overpass mirrors) | Optional extra for opening hours and Discover (never required, silently skipped when the mirrors are down) | Coordinates (a small search radius around selected places or your stay). Names are not sent: matching happens in your browser |
| `*.wikipedia.org`, `www.wikidata.org`, `query.wikidata.org`, `commons.wikimedia.org`, `upload.wikimedia.org` | Photos, articles, nearby landmarks (Discover) | Coordinates of selected places (small-radius lookups) and Wikipedia/Wikidata/Commons identifiers of matched places; for Discover the coordinates of your stay. Photos are loaded from Wikimedia as images |
| `routing.openstreetmap.de`, `valhalla1.openstreetmap.de` (FOSSGIS) | Walking and driving times | Coordinates of your stays and of the places in your plan |
| `api.open-meteo.com`, `archive-api.open-meteo.com` | Weather per day | Your stays' coordinates (rounded to 2 decimals) and the trip dates |
| `api.frankfurter.dev` | Exchange rates for the taxi estimate | The currency code only |
| `tile.openstreetmap.de`, `*.tile.openstreetmap.fr`, `tile.openstreetmap.org`, `server.arcgisonline.com` (last fallback) | Map tiles | The map tiles (area and zoom) you are looking at, plus your IP address and browser details, as for any website. Tile servers see the map area being viewed |

Every host also sees your IP address. Overpass mirrors: Detour used to list `maps.mail.ru` as a fourth mirror. It was **removed** so that coordinates of personal places are not sent to a server run by a Russian company; the three mirrors listed above remain.

- **Turning lookups off.** Trip menu → **Look up place details online** (a switch; on by default, but nothing is looked up until you answer the one-time notice in the Explore panel with **OK**; **Turn off** there disables lookups). Open the app with `?enrich=off` to force it off for the session. Until you answer the notice, and when off, no request to Nominatim, Overpass, Wikidata, Wikipedia or Commons is made for your saved places, and saved places show no photos. Discover is an explicit action that searches around your stay, so it still contacts those services (and says so in its panel). Routes, weather, exchange rates and map tiles have no switch: they only receive coordinates, dates or a currency as listed above.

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
