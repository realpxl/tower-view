"""Serves the page with live flights on http://127.0.0.1:8080. Needs only Python 3."""
import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
PUBLIC = HERE.parent / "public"
SOURCES = {  # the tower, and a radius of 40 nautical miles
    "adsb.fi": "https://opendata.adsb.fi/api/v3/lat/47.37/lon/8.60/dist/40",
    "adsb.lol": "https://api.adsb.lol/v2/point/47.37/8.60/40",
}
SOURCE = os.environ.get("SOURCE", "adsb.fi")
EVERY = int(os.environ.get("EVERY", "10"))  # seconds between two requests to the source
HEADERS = {"User-Agent": "flight-viewer"}
if SOURCE == "adsb.lol" and os.environ.get("ADSB_LOL_KEY"):
    HEADERS["x-api-key"] = os.environ["ADSB_LOL_KEY"]

# Start and destination are not in the position data. adsbdb.com knows the usual route of an airline callsign
ROUTE_URL = "https://api.adsbdb.com/v0/callsign/"
AIRLINE = re.compile(r"[A-Z]{3}[0-9][A-Z0-9]{0,4}")  # SWR40, but not a registration such as HBKVP
routes = {}  # callsign -> route, or None when it is unknown. Only in memory: the data may not be copied
wanted = []  # callsigns to look up, nearest aircraft first
failed = {}  # callsign -> when its last lookup failed

lock = threading.Lock()
cache = {"ac": [], "at": 0.0, "next": 0.0, "error": "no data yet"}


def callsign(ac):
    return (ac.get("flight") or "").strip()


def airport(a):
    return {"code": a["iata_code"] or a["icao_code"], "city": a["municipality"] or a["name"],
            "lat": a["latitude"], "lon": a["longitude"]}


def miles(a, b):
    """Nautical miles between two things with lat and lon."""
    p, q = math.radians(a["lat"]), math.radians(b["lat"])
    c = math.sin(p) * math.sin(q) + math.cos(p) * math.cos(q) * math.cos(math.radians(a["lon"] - b["lon"]))
    return 3440 * math.acos(max(-1.0, min(1.0, c)))


def fits(ac, route):
    """False when the aircraft is far off the route, or low with neither airport near: the entry is wrong or old."""
    if ac.get("lat") is None or ac.get("lon") is None:
        return True
    a, b = miles(ac, route["from"]), miles(ac, route["to"])
    direct = miles(route["from"], route["to"])
    alt = ac.get("alt_baro")
    low = alt == "ground" or isinstance(alt, (int, float)) and alt < 8000
    return a + b - direct <= max(150, 0.2 * direct) and not (low and min(a, b) > 80)


def look_up_routes():
    """Runs in the background: one request per second at most, and each callsign only once.
    One that failed goes to the end of the queue, so that it does not hold up the others."""
    global wanted
    while True:
        time.sleep(1)
        name = min((c for c in wanted if c not in routes), key=lambda c: failed.get(c, 0.0), default=None)
        if not name:
            continue
        try:
            request = urllib.request.Request(ROUTE_URL + name, headers={"User-Agent": "flight-viewer"})
            with urllib.request.urlopen(request, timeout=8) as answer:
                r = json.load(answer)["response"]["flightroute"]
            routes[name] = {"from": airport(r["origin"]), "to": airport(r["destination"])}
        except Exception as e:
            if isinstance(e, urllib.error.HTTPError) and e.code == 404:
                routes[name] = None
            elif isinstance(e, (KeyError, TypeError)):
                routes[name] = None
                print(f"adsbdb.com: unexpected answer for {name}")
            else:
                failed[name] = time.monotonic()
                print(f"adsbdb.com: {name}: {e}, next try in 60 s")
                time.sleep(60)


def flights():
    """The last answer, fetched again when it is too old. The lock keeps it to one request at a time."""
    global wanted
    with lock:
        if time.monotonic() >= cache["next"]:
            wait = EVERY
            try:
                request = urllib.request.Request(SOURCES[SOURCE], headers=HEADERS)
                with urllib.request.urlopen(request, timeout=8) as answer:
                    cache.update(ac=json.load(answer)["ac"], at=time.monotonic(), error=None)
                near = sorted(cache["ac"], key=lambda ac: ac.get("dst", 999))
                wanted = [c for c in map(callsign, near) if AIRLINE.fullmatch(c)]
            except Exception as e:
                wait = 60  # refused requests count towards the limit too
                if isinstance(e, urllib.error.HTTPError):
                    retry = e.headers.get("Retry-After", "")
                    wait = max(wait, int(retry) if retry.isdigit() else 0)
                cache["error"] = str(e)
                print(f"{SOURCE}: {e}, next try in {wait} s")
            cache["next"] = time.monotonic() + wait
        known = {}
        for ac in cache["ac"]:
            c = callsign(ac)
            if routes.get(c):
                if fits(ac, routes[c]):
                    known[c] = routes[c]
                else:
                    print(f"{c}: {routes[c]['from']['code']}-{routes[c]['to']['code']} does not fit its position, not shown")
                    routes[c] = None
        return {"source": SOURCE, "error": cache["error"], "age": time.monotonic() - cache["at"], "ac": cache["ac"],
                "routes": known}


# The weather report of Zurich airport, new every 30 minutes
METAR_URL = "https://aviationweather.gov/api/data/metar?ids=LSZH&format=json"
weather_lock = threading.Lock()
weather_cache = {"raw": None, "time": 0, "next": 0.0}


def weather():
    with weather_lock:
        if time.monotonic() >= weather_cache["next"]:
            weather_cache["next"] = time.monotonic() + 600
            try:
                request = urllib.request.Request(METAR_URL, headers={"User-Agent": "flight-viewer"})
                with urllib.request.urlopen(request, timeout=8) as answer:
                    report = json.load(answer)[0]
                weather_cache.update(raw=report["rawOb"], time=report["obsTime"])
            except Exception as e:
                print(f"aviationweather.gov: {e}, next try in 600 s")
        fresh = time.time() - weather_cache["time"] < 7200
        return {"raw": weather_cache["raw"] if fresh else None, "time": weather_cache["time"]}


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/flights":
            self.reply("application/json", json.dumps(flights()))
        elif path == "/api/weather":
            self.reply("application/json", json.dumps(weather()))
        elif path in ("/live.js", "/weather.js"):
            self.reply("text/javascript; charset=utf-8", (HERE / path[1:]).read_text("utf-8"))
        elif path == "/":
            page = (PUBLIC / "index.html").read_text("utf-8")
            self.reply("text/html; charset=utf-8", page.replace("</body>", '<script src="/weather.js"></script>\n<script src="/live.js"></script>\n</body>'))
        else:
            super().do_GET()

    def reply(self, kind, text):
        body = text.encode()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


print(f"http://127.0.0.1:8080, flights from {SOURCE} every {EVERY} s")
threading.Thread(target=look_up_routes, daemon=True).start()
ThreadingHTTPServer(("127.0.0.1", 8080), partial(Handler, directory=PUBLIC)).serve_forever()
