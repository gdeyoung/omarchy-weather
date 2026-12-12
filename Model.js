// gdeyoung.weather v0.2 — pure helpers. No Quickshell imports; every function
// is deterministic given its arguments.
//
// Data: Open-Meteo (forecast + air quality, no key). One file per location in
// ~/.local/state/gdeyoung.weather/<key>.json — "here" is the device location
// (omarchy-weather-location file, else IP autodetect via empty query).

.pragma library

var STATE_DIR = ".local/state/gdeyoung.weather";
var OMARCHY_LOCATION = ".local/state/omarchy/settings/weather.json";

// Default pinned tabs, used when the widget instance predates the setting.
var DEFAULT_PINNED = '[{"name":"St. Anne IL","lat":41.02503,"lon":-87.71392}]';

// ---- locations ----------------------------------------------------------

// Pinned tabs come from plugin settings as a JSON string; "here" is special.
function parsePinned(raw) {
  var out = [];
  try {
    var arr = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (Object.prototype.toString.call(arr) !== "[object Array]")
      return out;
    for (var i = 0; i < arr.length; i++) {
      var p = arr[i];
      if (!p || !p.name)
        continue;
      var lat = Number(p.lat), lon = Number(p.lon);
      if (!isFinite(lat) || !isFinite(lon))
        continue;
      out.push({ key: slugify(p.name), name: String(p.name), lat: lat, lon: lon });
    }
  } catch (e) {}
  return out;
}

function slugify(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "loc";
}

function locationQuery(omarchyLocation) {
  if (!omarchyLocation)
    return "";
  if (omarchyLocation.latitude !== undefined && omarchyLocation.longitude !== undefined)
    return String(omarchyLocation.latitude) + "," + String(omarchyLocation.longitude);
  var name = typeof omarchyLocation === "string" ? omarchyLocation : omarchyLocation.name;
  return name ? String(name) : "";
}

function locationName(omarchyLocation, fallback) {
  if (omarchyLocation && omarchyLocation.name)
    return String(omarchyLocation.name);
  return fallback || "Here";
}

// ---- fetch URLs ---------------------------------------------------------

function imperial(units) {
  if (units === "metric")
    return false;
  return true; // imperial default; "auto" resolves to US on this machine
}

// The hourly fields: the strip (temperature, chance of rain, code) plus what
// the hour inspector reads (v0.4.0) — feels-like, rain amount, wind, gusts,
// visibility. Precipitation comes in the reader's unit: inch or mm.
function buildForecastUrl(lat, lon, units) {
  var us = imperial(units);
  var temp = us ? "fahrenheit" : "celsius";
  var wind = us ? "mph" : "kmh";
  var rain = us ? "inch" : "mm";
  return "https://api.open-meteo.com/v1/forecast"
    + "?latitude=" + encodeURIComponent(lat) + "&longitude=" + encodeURIComponent(lon)
    + "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,"
      + "wind_speed_10m,wind_gusts_10m,wind_direction_10m,surface_pressure,uv_index,dew_point_2m,precipitation"
    + "&hourly=temperature_2m,precipitation_probability,weather_code,visibility,"
      + "apparent_temperature,precipitation,wind_speed_10m,wind_gusts_10m,wind_direction_10m,relative_humidity_2m"
    + "&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max"
    + "&timezone=auto&forecast_days=7&past_hours=1"
    + "&temperature_unit=" + temp + "&wind_speed_unit=" + wind + "&precipitation_unit=" + rain;
}

function buildAirUrl(lat, lon) {
  return "https://air-quality-api.open-meteo.com/v1/air-quality"
    + "?latitude=" + encodeURIComponent(lat) + "&longitude=" + encodeURIComponent(lon)
    + "&current=us_aqi,pm2_5,pm10&timezone=auto";
}

function buildGeocodeUrl(q) {
  return "https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name="
    + encodeURIComponent(q);
}

// Open-Meteo asks clients to identify themselves, and curl's default UA is the
// first thing an API drops when it tightens access. (The stock 4.6 weather
// panel sends the same kind of UA.) Plain characters only, no quotes: the
// string is embedded in a bash command.
var OPEN_METEO_USER_AGENT = "gdeyoung-omarchy-weather (+https://github.com/gdeyoung/omarchy-weather)";

// The `curl` prefix for one Open-Meteo request: identified, failing on an
// HTTP error, capped at `seconds`. Append the URL, quoted.
function openMeteoCurl(seconds) {
  return "curl -fsS -A " + JSON.stringify(OPEN_METEO_USER_AGENT) + " --max-time " + seconds + " ";
}

// ---- WMO weather codes ----------------------------------------------------

var WMO = {
  0: ["☀️", "Clear"], 1: ["🌤️", "Mostly clear"], 2: ["⛅", "Partly cloudy"],
  3: ["☁️", "Overcast"], 45: ["🌫️", "Fog"], 48: ["🌫️", "Freezing fog"],
  51: ["🌦️", "Light drizzle"], 53: ["🌦️", "Drizzle"], 55: ["🌧️", "Heavy drizzle"],
  56: ["🌧️", "Freezing drizzle"], 57: ["🌧️", "Freezing drizzle"],
  61: ["🌦️", "Light rain"], 63: ["🌧️", "Rain"], 65: ["🌧️", "Heavy rain"],
  66: ["🌧️", "Freezing rain"], 67: ["🌧️", "Freezing rain"],
  71: ["🌨️", "Light snow"], 73: ["🌨️", "Snow"], 75: ["❄️", "Heavy snow"],
  77: ["🌨️", "Snow grains"],
  80: ["🌦️", "Light showers"], 81: ["🌧️", "Showers"], 82: ["🌧️", "Heavy showers"],
  85: ["🌨️", "Snow showers"], 86: ["❄️", "Heavy snow showers"],
  95: ["⛈️", "Thunderstorm"], 96: ["⛈️", "Hail storm"], 99: ["⛈️", "Hail storm"]
};

function glyph(code, isNight) {
  if (Number(code) === 0)
    return isNight ? "🌙" : "☀️";
  var e = WMO[Number(code)];
  return e ? e[0] : "🌡️";
}

function condText(code) {
  var e = WMO[Number(code)];
  return e ? e[1] : "";
}

// ---- formatting -----------------------------------------------------------

function temp(v) {
  if (v === undefined || v === null || !isFinite(Number(v)))
    return "--°";
  return Math.round(Number(v)) + "°";
}

function windDir(deg) {
  var d = Number(deg);
  if (!isFinite(d))
    return "";
  var pts = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return pts[Math.round(((d % 360) / 22.5)) % 16];
}

function hourLabel(iso) {
  var m = /T(\d{2}):(\d{2})/.exec(String(iso || ""));
  if (!m)
    return "";
  var h = parseInt(m[1], 10);
  var ampm = h >= 12 ? "PM" : "AM";
  var h12 = h % 12;
  if (h12 === 0)
    h12 = 12;
  return h12 + ampm;
}

// Minutes into the day of a time given as "HH:MM" or as the start of an ISO
// date-time — the shape Open-Meteo's daily sun times arrive in
// ("2026-12-12T07:28"). -1 when there is no time to read.
function timeToMinutes(hhmm) {
  var m = /(?:^|T)(\d{1,2}):(\d{2})/.exec(String(hhmm || ""));
  if (!m)
    return -1;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function daylightLength(sunrise, sunset) {
  var a = timeToMinutes(sunrise), b = timeToMinutes(sunset);
  if (a < 0 || b < 0)
    return "";
  var d = b - a;
  var hh = Math.floor(d / 60), mm = d % 60;
  return hh + "h " + (mm < 10 ? "0" : "") + mm + "m";
}

function isNight(sunrise, sunset) {
  var a = timeToMinutes(sunrise), b = timeToMinutes(sunset);
  if (a < 0 || b < 0)
    return false;
  var now = new Date();
  var cur = now.getHours() * 60 + now.getMinutes();
  return cur < a || cur > b;
}

function uvCategory(v) {
  var n = Number(v);
  if (isNaN(n))
    return "";
  if (n < 3) return "Low";
  if (n < 6) return "Moderate";
  if (n < 8) return "High";
  if (n < 11) return "Very High";
  return "Extreme";
}

function aqiCategory(v) {
  var n = Number(v);
  if (isNaN(n))
    return "";
  if (n <= 50) return "Good";
  if (n <= 100) return "Moderate";
  if (n <= 150) return "Unhealthy (sens)";
  if (n <= 200) return "Unhealthy";
  if (n <= 300) return "Very Unhealthy";
  return "Hazardous";
}

function shortDay(dateStr) {
  var d = new Date(String(dateStr) + "T12:00:00");
  if (isNaN(d.getTime()))
    return String(dateStr);
  var names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return names[d.getDay()];
}

function relativeAge(isoUtc) {
  var then = new Date(isoUtc);
  if (isNaN(then.getTime()))
    return "";
  var mins = Math.max(0, Math.round((Date.now() - then.getTime()) / 60000));
  if (mins < 1)
    return "just now";
  if (mins < 60)
    return mins + " min ago";
  return Math.round(mins / 60) + "h ago";
}

// ---- hourly: remaining hours of today, NOW first --------------------------

// Array of {index, time, temp, pop, code, isNow} starting at the hour block
// that contains "now" (labeled NOW), spanning forward across midnight when the
// local day runs short so the strip never collapses late at night. `index` is
// the hour's place in the forecast's own hourly arrays — what the inspector
// reads (v0.4.0).
function remainingHours(j, count) {
  var out = [];
  if (!j || !j.hourly || !j.hourly.time)
    return out;
  var times = j.hourly.time;
  var nowMs = Date.now();
  var startIdx = -1;
  for (var i = 0; i < times.length; i++) {
    var t = new Date(times[i]).getTime();
    if (!isNaN(t) && t + 3599999 >= nowMs) {
      startIdx = i;
      break;
    }
  }
  if (startIdx < 0)
    return out;
  var take = count || 12;
  for (var k = 0; k < take && startIdx + k < times.length; k++) {
    var idx = startIdx + k;
    out.push({
      index: idx,
      time: times[idx],
      temp: j.hourly.temperature_2m[idx],
      pop: j.hourly.precipitation_probability ? j.hourly.precipitation_probability[idx] : undefined,
      code: j.hourly.weather_code ? j.hourly.weather_code[idx] : undefined,
      isNow: k === 0
    });
  }
  return out;
}

function barLabel(mode, j) {
  if (!j || !j.current)
    return "";
  if (mode === "icon")
    return "";
  if (mode === "tempcondition")
    return temp(j.current.temperature_2m) + " " + condText(j.current.weather_code).split(" ").slice(0, 2).join(" ");
  return temp(j.current.temperature_2m);
}

function nextBarMode(mode) {
  return mode === "temp" ? "tempcondition" : mode === "tempcondition" ? "icon" : "temp";
}

// Radar deep-link for the open tab (Windy radar layer, keyless web view).
function radarUrl(lat, lon) {
  return "https://www.windy.com/?radar," + Number(lat).toFixed(3) + "," + Number(lon).toFixed(3) + ",8";
}

// ---- v0.4.0: the hour inspector -------------------------------------------
// One hour of the forecast as the inspector shows it. A field the cache does
// not carry — a file written before 0.4.0 — reads as a dash, never as NaN,
// so an old cache still opens. Values arrive in the reader's units; only
// visibility (always metres) is converted here.
function hourDetail(j, index, units) {
  var d = { time: "", day: "", glyph: "", condition: "", temp: "—", feels: "—", wind: "—",
    gusts: "—", rain: "—", visibility: "—", humidity: "—" };
  if (!j || !j.hourly || !j.hourly.time)
    return d;
  var i = Math.round(Number(index));
  if (!isFinite(i) || i < 0 || i >= j.hourly.time.length)
    return d;
  var h = j.hourly;
  var us = imperial(units);
  var speedUnit = us ? " mph" : " km/h";
  function at(name) {
    var arr = h[name];
    var v = arr ? arr[i] : undefined;
    if (v === undefined || v === null || v === "" || !isFinite(Number(v)))
      return null;
    return Number(v);
  }
  d.time = hourLabel(h.time[i]);
  d.day = shortDay(String(h.time[i]).slice(0, 10));
  var code = at("weather_code");
  if (code !== null) {
    d.condition = condText(code);
    d.glyph = glyph(code, false);
  }
  var t = at("temperature_2m");
  if (t !== null)
    d.temp = temp(t);
  var feels = at("apparent_temperature");
  if (feels !== null)
    d.feels = temp(feels);
  var speed = at("wind_speed_10m");
  if (speed !== null) {
    var dir = at("wind_direction_10m");
    d.wind = (dir !== null ? windDir(dir) + " " : "") + Math.round(speed) + speedUnit;
  }
  var gust = at("wind_gusts_10m");
  if (gust !== null)
    d.gusts = Math.round(gust) + speedUnit;
  // the chance of rain, the amount that hour, or both
  var chance = at("precipitation_probability");
  var amount = at("precipitation");
  var rain = [];
  if (chance !== null)
    rain.push(Math.round(chance) + "%");
  if (amount !== null && amount > 0)
    rain.push(String(us ? Math.round(amount * 100) / 100 : Math.round(amount * 10) / 10)
      + (us ? " in" : " mm"));
  if (rain.length)
    d.rain = rain.join(", ");
  var vis = at("visibility");
  if (vis !== null)
    d.visibility = us
      ? Math.round(vis / 1609.344) + " mi"
      : Math.round(vis / 100) / 10 + " km";
  var hum = at("relative_humidity_2m");
  if (hum !== null)
    d.humidity = Math.round(hum) + "%";
  return d;
}

// ---- v0.4.0: what the panel says ------------------------------------------

// The line beside the place name. Nothing to say while data is on screen;
// "Updating forecast…" while a fetch runs; why the last one failed, when it
// did — never a guess that blames the network for a run that was cut short.
function forecastStatus(hasCurrent, fetching, failed, outcome) {
  if (hasCurrent)
    return "";
  if (fetching)
    return "Updating forecast…";
  var o = outcome || "";
  if (o === "oversized")
    return "Forecast answer too large — ⟳ retries";
  if (o === "deadline")
    return "Forecast took too long — ⟳ retries";
  if (failed)
    return "Weather unavailable — check network";
  return "";
}

// The line under the search field. `query` is the text the results on screen
// belong to: while it lags behind the field, a search is on its way.
function searchStatus(s) {
  var text = String((s && s.text) || "").trim();
  if (text.length < 2 || !s)
    return "";
  if (s.busy || String(s.query || "").trim() !== text)
    return "Searching…";
  if (s.error)
    return "Search unavailable — check network";
  if (!s.results)
    return "No places found for “" + text + "”";
  return "";
}

// ---- v0.4.0: the network, and when a fetch is worth it --------------------

// One step of the refetch rule, as a pure function so it can be tested
// without a network. `lossSeen` is what the widget remembers (the link was
// down at some point), `usable` says the link works now, `unknown` says the
// link's state has not been figured out yet — which is not a loss.
//
// A cold start reads "unknown" and then "full"; the cold start has already
// fetched, so that first "full" must not fetch again. A confirmed loss (the
// link was down) followed by a usable link is a regain: fetch at once.
function connectivityStep(lossSeen, usable, unknown) {
  if (usable)
    return { lossSeen: false, refetch: lossSeen === true };
  if (!unknown)
    return { lossSeen: true, refetch: false };
  return { lossSeen: lossSeen === true, refetch: false };
}

// ---- v0.4.0: the pinned places --------------------------------------------
// Tabs live in plugin settings as a JSON string of {name, lat, lon}. These
// three keep that shape exactly, so a value written by 0.3.x still reads and
// a value written now still reads there. None of them touches the list it
// was given.

// The list without one place.
function removePinned(pins, key) {
  var out = [];
  var list = pins || [];
  for (var i = 0; i < list.length; i++)
    if (!list[i] || list[i].key !== key)
      out.push(list[i]);
  return out;
}

// The list with a removed place back where it was. A place that is pinned
// already is left alone: an undo never doubles a tab.
function restorePinned(pins, place, index) {
  var list = pins || [];
  if (!place)
    return list.slice();
  for (var i = 0; i < list.length; i++)
    if (list[i] && list[i].key === place.key)
      return list.slice();
  var out = list.slice();
  var at = isFinite(Number(index)) ? Math.round(Number(index)) : out.length;
  at = Math.max(0, Math.min(out.length, at));
  out.splice(at, 0, place);
  return out;
}

// The setting, in the shape it has always had: name, lat, lon — no key, no
// extra fields.
function pinnedSetting(pins) {
  var out = [];
  var list = pins || [];
  for (var i = 0; i < list.length; i++) {
    var lat = Number(list[i].lat), lon = Number(list[i].lon);
    if (!list[i].name || !isFinite(lat) || !isFinite(lon))
      continue;
    out.push({ name: String(list[i].name), lat: lat, lon: lon });
  }
  return JSON.stringify(out);
}

// ---- inline radar tiles (CARTO dark basemap + RainViewer overlay, no key) --

// Fractional slippy-tile coordinates for lat/lon at zoom z.
function tileFraction(lat, lon, z) {
  var la = Number(lat) * Math.PI / 180;
  if (!isFinite(la) || Math.abs(la) > Math.PI / 2 - 1e-9)
    return null;
  var n = Math.pow(2, z);
  return {
    fx: (Number(lon) + 180) / 360 * n,
    fy: (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * n
  };
}

// Tile window (x0,y0 .. +cols,+rows) that keeps the point centered, plus the
// exact offset of the point inside the window as tile fractions (0..1).
function radarTileWindow(lat, lon, z, cols, rows) {
  var f = tileFraction(lat, lon, z);
  if (!f)
    return null;
  var x0 = Math.round(f.fx - cols / 2);
  var y0 = Math.round(f.fy - rows / 2);
  return { z: z, x0: x0, y0: y0, cols: cols, rows: rows, px: f.fx - x0, py: f.fy - y0 };
}

// Dark basemap tiles: Esri World Dark Gray (keyless; note Esri's z/y/x order).
function radarBaseTileUrl(z, x, y) {
  return "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/"
    + z + "/" + y + "/" + x;
}

// Matching label/reference layer (cities, state lines) — stacked above radar.
function radarLabelTileUrl(z, x, y) {
  return "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/"
    + z + "/" + y + "/" + x;
}

// ---- v0.4.0: where radar tiles may come from -------------------------------
// Marketplace review #16202: the frame index used to supply the host the
// tiles were loaded from, so a tampered answer could point location-derived
// tile requests at any origin. The origin is now fixed here.

// The one origin radar tiles load from — RainViewer's public tile cache.
var RADAR_TILE_ORIGIN = "https://tilecache.rainviewer.com";

// The hosts the frame index may name, exactly (scheme and all). Anything
// else — another scheme, a look-alike, a userinfo trick — drops the frame.
var RADAR_TILE_HOSTS = ["https://tilecache.rainviewer.com"];

// A frame path: slash-separated runs of letters, digits, "_" and "-". No
// scheme, no "//", no dot, no "%", "@" or "?" — nothing that could steer
// the request to another host or out of the tile tree.
var RADAR_FRAME_PATH = /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)+$/;

// The frame the index named, checked: {host, path, time} when it may load,
// null when it may not (the panel then says so instead of guessing). The
// host in the answer is only ever compared against the allowlist; the one
// returned is the hard-coded origin.
function radarFrame(host, path, time) {
  var h = String(host === undefined || host === null ? "" : host);
  var p = String(path === undefined || path === null ? "" : path);
  var allowed = false;
  for (var i = 0; i < RADAR_TILE_HOSTS.length; i++)
    if (RADAR_TILE_HOSTS[i] === h)
      allowed = true;
  if (!allowed || !RADAR_FRAME_PATH.test(p))
    return null;
  return { host: RADAR_TILE_ORIGIN, path: p, time: Number(time) || 0 };
}

// RainViewer radar overlay: color scheme 4 (TWC blue→red), smoothed, snow on.
// Built on the pinned origin, from a frame that cleared radarFrame(); any
// other frame builds no request at all.
function radarFrameTileUrl(frame, z, x, y) {
  if (!frame || frame.host !== RADAR_TILE_ORIGIN || !RADAR_FRAME_PATH.test(String(frame.path || "")))
    return "";
  return RADAR_TILE_ORIGIN + frame.path + "/256/" + z + "/" + x + "/" + y + "/4/1_1.png";
}

// ---- v0.4.0: byte caps (marketplace review #16202) ------------------------
// The runs were bounded in time but read whole bodies. Each body now has a
// budget: `cap <bytes>` reads at most that much of it and passes it on
// unchanged; a body that reaches the budget is cut off there — nothing after
// it is read — and the run exits OVERSIZED_EXIT, keeping nothing.

// The exit code of a run whose body reached its budget.
var OVERSIZED_EXIT = 65;

// How many bytes of a body a fetch reads, by body. The forecast — seven days
// of hourly arrays — is ~50 KB, so these leave several times what it needs.
var BODY_CAP = { forecast: 262144, air: 65536, geocode: 65536, radar: 65536 };

// First lines of every capped script. `cap N` is the pipeline stage after a
// curl; pipefail makes its exit code the pipeline's, so the caller sees it.
var CAP_PREAMBLE = "set -o pipefail\n"
  + "cap() { local n=$1 t s; t=$(mktemp) || exit 70; head -c $(($n + 1)) > \"$t\";"
  + " s=$(wc -c < \"$t\"); if [ \"$s\" -gt \"$n\" ]; then rm -f \"$t\"; exit " + OVERSIZED_EXIT + "; fi;"
  + " cat \"$t\"; rm -f \"$t\"; }\n";

// How a run ended, from its exit code: "ok", "deadline" (timeout's 124/137),
// "oversized" (a body reached its budget) or "failed". "" for no run at all.
function fetchOutcome(code) {
  var c = Number(code);
  if (!isFinite(c) || c < 0)
    return "";
  if (c === 0)
    return "ok";
  if (c === 124 || c === 137)
    return "deadline";
  if (c === OVERSIZED_EXIT)
    return "oversized";
  return "failed";
}
