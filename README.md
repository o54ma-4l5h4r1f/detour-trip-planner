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
| `commons.wikimedia.org` (GeoSearch) | A photo for places Wikipedia/Wikidata do not know | **Coordinates** of selected places (a search of photos geotagged within a few hundred metres; places in the same ~300 m cell share one request). The request carries an `Api-User-Agent` header naming the app |
| `api.openverse.org` | Fallback photo search (CC-licensed) for places with a distinctive name | The **place name and city** (one request per place, at most 40 a session; stops on 401/429). Openverse images are loaded from `api.openverse.org` |
| `server.arcgisonline.com` (Esri World Imagery) | "Aerial view" picture when no photo is found (switch below) | The **tile containing the place** (a HEAD request and an image load), like a basemap tile. Loads without the lookup notice, but only for places of your trip |
| `routing.openstreetmap.de`, `valhalla1.openstreetmap.de` (FOSSGIS) | Walking and driving times | Coordinates of your stays and of the places in your plan |
| `api.open-meteo.com`, `archive-api.open-meteo.com` | Weather per day | Your stays' coordinates (rounded to 2 decimals) and the trip dates |
| `api.frankfurter.dev` | Exchange rates for the taxi estimate | The currency code only |
| `tile.openstreetmap.de`, `*.tile.openstreetmap.fr`, `tile.openstreetmap.org`, `server.arcgisonline.com` (last fallback) | Map tiles | The map tiles (area and zoom) you are looking at, plus your IP address and browser details, as for any website. Tile servers see the map area being viewed |

Every host also sees your IP address. Overpass mirrors: Detour used to list `maps.mail.ru` as a fourth mirror. It was **removed** so that coordinates of personal places are not sent to a server run by a Russian company; the three mirrors listed above remain.

- **Photos, in this order:** the Wikidata / Wikipedia picture of a confidently matched place; a Commons photo that names the place within 400 m; an Openverse photo whose title and tags name the place and its city; a photo taken near the place (labelled **Nearby**, never passed off as the place); an Esri **Aerial view** of the spot (labelled, desaturated, with a pin). Commons and Openverse photos show author, licence and source behind the (i) link; the aerial view credits "Esri, Maxar, Earthstar Geographics, and the GIS User Community". Trip menu → **Use aerial views when no photo is found** switches the last step off.
- **Turning lookups off.** Trip menu → **Look up place details online** (a switch; on by default, but nothing is looked up until you answer the one-time notice in the Explore panel with **OK**; **Turn off** there disables lookups). Open the app with `?enrich=off` to force it off for the session. Until you answer the notice, and when off, no request to Nominatim, Overpass, Wikidata, Wikipedia or Commons is made for your saved places, and saved places show no photos. Discover is an explicit action that searches around your stay, so it still contacts those services (and says so in its panel). Routes, weather, exchange rates and map tiles have no switch: they only receive coordinates, dates or a currency as listed above.

## Google ratings (optional)

Off by default and invisible: no Google script is loaded and no Google host is contacted unless the site is built with **both** `VITE_GOOGLE_CLIENT_ID` and `VITE_GOOGLE_PROJECT_ID` (public identifiers, not secrets; no API key is ever published).

When configured, the Trip menu shows **Google ratings → Sign in with Google**. The owner signs in with their Google account in the browser (Google Identity Services, token model); the app then calls the Places API (New) directly from the browser with that short-lived access token, **billed to the owner's own Google Cloud project**, to show star ratings, rating counts, price level, opening hours and photos in Discover and for saved places. The token is kept in memory only: a reload means signing in again, and Sign out revokes it. Rating, price, Google hours and photos are session content: they are never written to a trip file, a share link or storage, and they are removed on sign-out. The first Google lookup of a kind asks for confirmation ("Look up N places on Google? About N requests."), and a session never sends more than 300 requests. Hosts added to the Content-Security-Policy for this: `accounts.google.com` (script, frame, connect) and `places.googleapis.com` (connect).

### Setup (once)

1. Create a Google Cloud project and note its **project id**.
2. Enable **billing** for it and add a **budget alert** (Billing, Budgets and alerts). Ratings, prices and hours are Enterprise-tier Places fields, so every lookup is billed.
3. Enable **Places API (New)** (APIs and services, Library).
4. **OAuth consent screen**: user type External, publishing status Testing, add yourself as a **test user**. Add the scope `https://www.googleapis.com/auth/cloud-platform`.
5. **Credentials, Create OAuth client ID, Web application**. Authorised JavaScript origins: `https://o54ma-4l5h4r1f.github.io` and `http://localhost:5173`.
6. Set the two repository variables (Settings, Secrets and variables, Actions, Variables, or with the GitHub CLI) and re-run the deploy:

```sh
gh variable set GOOGLE_CLIENT_ID --body "<id>.apps.googleusercontent.com"
gh variable set GOOGLE_PROJECT_ID --body "<your-project-id>"
```

For local use put `VITE_GOOGLE_CLIENT_ID=...` and `VITE_GOOGLE_PROJECT_ID=...` in `apps/web/.env.local`.

Problems are explained in the menu: not a test user, API not enabled, billing not enabled, budget reached, or the 300-request session cap.

## Take the plan with you

Nothing is uploaded; every output is built in your browser from the plan on screen.

- **Open day in Google Maps**: each day (Plan overview, day detail, board column) has a directions link built from coordinates (start stay, stops as waypoints, end stay; walking when every leg is walked). Google's URL form accepts 9 waypoints, so longer days become "Part 1 / Part 2" links that share their split point. Each leg in the day timeline has a Navigate icon.
- **Print / save as PDF** (Trip menu, or Plan overview): a compact black-on-white itinerary with no map; use the browser's "Save as PDF".
- **Add to calendar (.ics)**: one event per stop (floating local times on the trip dates) and an all-day event per day.
- **Copy itinerary as text**: plain text for a chat message.

Google ratings, prices and Google-sourced opening hours are session content and are left out of all of these, and out of trip files and share links.

## What is real and what is approximate

- **Taxi and transport costs are rough estimates** from a per-country tariff table and straight-line or routed distances. Treat them as an order of magnitude.
- **Popularity is notability, not ratings.** It comes from Wikipedia/Wikidata presence and tourism tags; there are no star ratings or review counts.
- **Opening hours exist only where OpenStreetMap has them.** Places without hours are planned without opening-time constraints.
- Walking and driving times are real road times when the routing servers answer, otherwise straight-line estimates.

## Getting your Takeout file

1. Open [takeout.google.com](https://takeout.google.com/) and deselect everything.
2. Tick **Saved** and **Maps (your places)**, then export.
3. Drop the whole **.zip** (or the unzipped `Saved` folder, or single files) on the import screen. Detour reads only `Saved Places.json` (starred places), `Saved/*.csv` (one file per list: Want to go, Favourites, Travel plans, your own lists) and `Labeled places.json`; every other file in the archive is ignored unread. List files carry no coordinates, so those places are located by name on request ("Find these on the map", about one per second, nothing starts by itself).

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
