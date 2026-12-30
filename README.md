# Tower view

The view from the Loorenkopf tower near Zurich in the browser: a rendered panorama by day, at dusk and at night, with aircraft on their way to and from Zurich Airport. Their strobes, beacons and landing lights flash with the timing of each aircraft type.

[![An airliner with flashing strobes and a red beacon approaches the lit runway of Zurich Airport at dusk, above the lights of the city](docs/screenshot.jpg)](https://sky.pxl.ch)

Live at [sky.pxl.ch](https://sky.pxl.ch) (also at `tower.pxl.ch`, the first name).

**All flights on the public site are simulated.** You can run the page with real flights on your own computer, see [Real flights](#real-flights). That needs a small backend of your own, because the free flight data services cannot be used from a browser or from Cloudflare.

- [Quick start](#quick-start)
- [Architecture](#architecture)
- [Real flights](#real-flights)
- [Render the landscape](#render-the-landscape)
- [Convert the aircraft models](#convert-the-aircraft-models)
- [Deploy](#deploy)
- [Sources and licences](#sources-and-licences)

## Quick start

Needs Node.js 22.19 or newer, and a browser with WebGL 2.

```bash
npm ci          # once: installs the locked wrangler version
npm run dev     # http://localhost:8790
npm test        # spacing of the aircraft, landings, missing files, the interface for other flights
```

The address can set the height of the sun in degrees: `?sun=42` shows day, `?sun=-4` dusk, `?sun=-14` night. Without it, the page follows the real sun over Zurich, and by day it stays at dusk.

| Key | | Key | |
|---|---|---|---|
| Arrows | Look around | `T` | Street lamps |
| `+` `-` | Zoom | `W` | Waves and twinkling stars |
| `F` | Follow aircraft | `L` | Long exposure |
| `N` | Names of stars and planets | `M` | Sound |
| `D` | Day | `S` | Save picture |

## Architecture

The site is static. There is no server code, no build step, no framework and no library: `public/` is served as it is. The heavy work, rendering the landscape, happens once, offline.

```mermaid
flowchart LR
  subgraph offline["Offline, on a Mac"]
    maps["swisstopo, City of Zurich,<br>OpenStreetMap"] --> tower["tower/<br>Python and Blender"]
    fr24["Flightradar24 and<br>FlightGear models"] --> models["models/<br>Python and Blender"]
  end
  subgraph static["public/, static files"]
    pictures["pictures/"]
    glb["models/"]
    settings["settings/"]
    js["tower.js"]
  end
  tower --> pictures
  models --> glb
  pictures --> js
  glb --> js
  settings --> js
  sim["Simulated flights<br>(built in)"] --> hook["useFlights()"]
  own["Your own script<br>(optional)"] -.-> hook
  hook --> js
  js --> canvas["WebGL 2 canvas"]
```

### Files

| Path | Content |
|---|---|
| `public/index.html` | Page, controls and styles |
| `public/tower.js` | Everything that runs: loading, drawing, camera, simulated flights, sound |
| `public/pictures/` | Rendered landscape. `manifest.json` names the dated folder in use |
| `public/models/` | 35 aircraft models as `.glb` |
| `public/settings/aircraft.json` | Model and lamp positions of each ICAO type |
| `public/settings/light-timings.json` | Flash timing of each aircraft family |
| `public/fonts/` | Archivo, latin letters only |
| `public/_headers` | Security policy and caching on Cloudflare |
| `local/` | Small backend and script for real flights on your own computer or home server, not part of the public site |
| `tower/` | Scripts that render the landscape. `scene.toml` holds viewpoint, light and sizes |
| `models/` | Sources of the aircraft models and the scripts that convert them |
| `docs/` | The picture in this README |
| `test/` | Tests, run with Node's own test runner |
| `wrangler.jsonc` | Cloudflare configuration |

### The landscape is a picture with a distance for every direction

The view goes all the way round, from 10° above to 46° below the horizon. For day, dusk and night there is a picture of 16384 × 2560 pixels in eight tiles. `distance.webp` stores how far away the land is in each direction, and which parts are water.

The distance image lets moving things fit into a still picture: an aircraft disappears behind the Uetliberg because the hill is nearer in that direction. The page uses the same values for street lamps, lit windows, waves and the glow of the towns at night.

Dusk and night are always loaded and blended by the height of the sun. The day picture is only loaded when someone chooses it.

### Coordinates

All positions are metres from the eye on the tower: x is true east, y true north, z up. `fromTower(lat, lon, height)` converts a position and includes the curvature of the earth and the refraction of light. The scripts in `tower/` use the same system, so aircraft and landscape line up.

### What happens in each frame

`frame()` in `tower.js` does this:

1. `stepAircraft()` asks the current source of flights to move its aircraft, then switches the runway lights.
2. `stepCamera()` turns the camera towards the followed aircraft.
3. `needsDrawing()` checks whether anything visible has changed. If not, the last picture stays, which saves power.
4. `draw()` draws the sky and stars, the landscape, the lamps, then the aircraft from far to near.
5. Labels and texts are ordinary HTML and a 2D canvas on top.

Aircraft types without a model get a simple shape, and so does a model that is still loading or fails to load.

### Where the flights come from

`tower.js` does not care whether flights are simulated or real. It calls an object with a few functions, and `useFlights(source)` swaps that object:

| Member | Needed | Purpose |
|---|---|---|
| `list()` | yes | The aircraft to draw, made by `newAircraft(id, key)` |
| `step(dt, now)` | yes | Moves them. `dt` in seconds, `now` in milliseconds |
| `clock(now)` | yes | Seconds, for how long the runway lights stay on |
| `caption(ac)` | yes | `{ cls, html }`, the line below the type. The HTML must be escaped |
| `short(ac)` | no | Name in the list of aircraft in view. Without it there is no list |
| `status()` | no | A message for the top bar |
| `title(ac)` | no | Title of the page |
| `reminders()` | no | What the menu button points out |
| `oneRunway` | no | Light only the runway of the latest arrival |

The built-in source is the object `simulation` in the same file.

## Real flights

Two community services offer free positions in the same JSON format: [adsb.fi](https://adsb.fi) and [adsb.lol](https://adsb.lol). **You need a private backend on your own computer or home server, so that the requests come from your own internet connection.** Adding a `fetch()` to `tower.js` does not work, and neither does a Cloudflare Worker:

| | adsb.fi | adsb.lol |
|---|---|---|
| From the browser | No: sends no CORS header | No: sends no CORS header |
| From a Cloudflare Worker | **Blocked**, answers 403 | Not blocked, but answered 429 at once: the daily limit counts per IP address, and Workers share theirs with other customers |
| From your own connection | Works | Works |
| Limit | 1 request per second | 500 requests a day per IP address without a key, more with a free one |
| Too many requests | 429. Refused requests count too, and many of them get the address blocked for a while | 429 with `Retry-After` |
| Terms | Personal, non-commercial use only. Name and link required | Data under the ODbL 1.0 |
| Documentation | [adsbfi/opendata](https://github.com/adsbfi/opendata) | [API and limits](https://www.adsb.lol/docs/open-data/api/) |

Tested in December 2026. Limits and terms change, so read theirs before you start. adsb.lol with a key from a Worker is untested. So are other cloud servers.

```mermaid
flowchart LR
  browser["Browser<br>tower.js + live.js"] -- "/api/flights<br>every 5 s" --> backend["server.py<br>on your computer"]
  backend -- "at most every 10 s" --> source["adsb.fi or adsb.lol"]
  worker["Cloudflare Worker"] -. "403 or 429" .-x source
```

The backend does three things: it makes the requests from your own IP address, it keeps the last answer so that several tabs cause only one request, and it waits after an error. It also serves the page itself, so browser and backend share one address, and neither CORS nor the security policy gets in the way.

### Start it

| File | What it does |
|---|---|
| [`local/server.py`](local/server.py) | The backend, Python 3 without packages. Adds `weather.js` and `live.js` to the page as it serves it |
| [`local/live.js`](local/live.js) | Turns the answers into aircraft and calls `useFlights()` |
| [`local/weather.js`](local/weather.js) | Draws the reported weather, by changing the shaders of `tower.js` in memory |

All three are outside `public/`, so `npm run deploy` never publishes them. Start the backend and open http://127.0.0.1:8080:

```bash
python3 local/server.py
```

For adsb.lol instead of adsb.fi:

```bash
SOURCE=adsb.lol EVERY=30 python3 local/server.py
```

If you have a key for adsb.lol, put it into the environment variable `ADSB_LOL_KEY`. It stays in the backend and never reaches the browser.

### Routes and weather

**Routes** come from [adsbdb.com](https://www.adsbdb.com), looked up by callsign: each one once, at most one per second, kept in memory only. It is the usual route of that callsign, not the flight plan. Routes that do not fit the position of the aircraft are not shown. Private aircraft have none. The route data [may not be copied, published or put into other databases](https://github.com/mrjackwills/adsbdb#readme).

**Weather** comes from the report (METAR) of Zurich airport, by way of [aviationweather.gov](https://aviationweather.gov/data/api/), asked for every 10 minutes at most. Amount and height of the clouds, wind, visibility, rain and snow are as reported. The shapes of the clouds are made up. The landscape stays the rendered picture, so there is no snow on the ground.

### Stay within the limits

- **adsb.fi:** one request every 10 seconds is far below the limit. Faster gains little, because `live.js` moves the aircraft on between two answers.
- **adsb.lol without a key:** 500 requests are used up after 83 minutes at one every 10 seconds, or after about 4 hours at one every 30 seconds.
- A hidden tab stops asking, and without a visible page the backend asks for nothing.
- After an error the backend waits at least 60 seconds, longer if the service says so. Do not shorten this for adsb.fi, where refused requests count.
- Every program behind your internet connection shares the same limit.

### Keep it private

`server.py` only listens on `127.0.0.1`, so no other device can reach it. If it runs on a home server, open a tunnel with `ssh -L 8080:127.0.0.1:8080 you@server` and then http://127.0.0.1:8080 on your computer. adsb.fi allows personal use only: do not put its data on a public site. The routes from adsbdb.com may not be published either, whichever service the positions come from. If you want to reach your backend from elsewhere, put a login in front of it. And keep the name and link of the service on the page, `live.js` sets both.

### Write your own feed

Any source works, for example your own ADS-B receiver: `useFlights()` only needs the members [listed above](#where-the-flights-come-from). A few things to know:

- Load your script after `tower.js`. Both share one scope, so do not declare a name that `tower.js` already uses.
- Each aircraft needs `P` (from `fromTower()`), `hdg` in degrees, `alt` in feet, `gs` in knots, `vr` in feet per minute, and `fade` from 0 to 1. Call `attitude()` and `setLamps()` for it in every step.
- `alt_geom` is the height above the WGS84 ellipsoid. Subtract `GEOID_FT` to get the height above sea level around Zurich.
- `alt_baro` is the text `"ground"` for aircraft on the ground.
- Take the age of a position into account (`seen_pos` plus the age of the answer), otherwise aircraft lag behind.

## Render the landscape

Only needed to change the pictures. Needs a Mac with Blender 5.3 in `/Applications` and [uv](https://docs.astral.sh/uv/). The first run downloads about 2 GB of map data. All data and results stay in `~/tower-cache/`.

```bash
uv run tower/build.py all --quality draft     # about 2 min once the map data is there; final: about 25 min and 21 GB of memory
uv run tower/build.py render --only day       # one light only, then pack
uv run tower/build.py pack                    # only haze, brightness and tiles
```

| Step | What it does |
|---|---|
| `fetch` | Downloads terrain, houses, aerial pictures, roads and lamps |
| `scene` | Prepares terrain, houses, forest and lamps |
| `render` | Day, dusk, night and distance images in Blender |
| `pack` | Haze, tiles, lamp list and `manifest.json`, in `~/tower-cache/out/` |

To use new pictures, copy the new dated folder (without `preview/`) from `~/tower-cache/out/` to `public/pictures/`, replace `manifest.json` there and remove the old folder. Files in dated folders are cached for a year, so never change one in place.

`TOWER`, `PICTURE_LIGHT` and `DAY_LIGHT` in `tower.js` repeat values of `scene.toml`: change both.

## Convert the aircraft models

Only needed to change the models. Needs Blender 5.3. Results go to `public/models/`.

```bash
python3 models/models.py               # all
python3 models/models.py a320 b789     # just these
```

A new type also needs an entry in `public/settings/aircraft.json`.

## Deploy

The site runs on Cloudflare Workers static assets, without Worker code. Any other host for static files works too, but `_headers` is specific to Cloudflare. For your own copy, change the addresses in `wrangler.jsonc` first. [`AGENTS.md`](AGENTS.md) has the steps in detail, also for coding agents.

```bash
npm ci
npm run deploy     # goes live at once, without asking
```

The security policy in `public/_headers` only allows requests to the site itself and to Cloudflare's visitor statistics. A page that gets flights from another address needs that address in `connect-src`.

## Sources and licences

Copyright (C) 2026 realpxl. The code in this repo is free software under the GNU General Public License, version 2 only (`LICENSE`), without any warranty. These parts come from others and keep their own terms:

- **Aircraft models** (`models/`, `public/models/`): [Flightradar24/fr24-3d-models](https://github.com/Flightradar24/fr24-3d-models), made from FlightGear models, GPL 2 (`public/models/LICENSE`). Changed: real size, one direction, fewer triangles, no textures.
- **Landscape:** made from data by swisstopo, the City of Zurich and [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). `lamps.json` and the runway lamps in `tower.js` (`RUNWAYS`) contain data derived from OpenStreetMap and are available under the ODbL. Lamp brightness and many lamps outside the city are invented.
- **Font** (`public/fonts/`): Archivo, SIL Open Font License (`public/fonts/OFL.txt`).
- **Flight data:** none in this repo. If you add adsb.fi or adsb.lol, their terms apply to you.
