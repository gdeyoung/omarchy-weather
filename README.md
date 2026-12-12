# WeatherX (gdeyoung.weather)

Extended weather for the Omarchy bar: current temperature in the bar, a large
tabbed dropdown panel, and a live radar map — all keyless.

## Features

- **Bar widget** — weather glyph + current temperature for this device's
  location (from Omarchy's configured location). Right-click cycles the bar
  label mode. Refetches the moment the network comes back.
- **Tabbed panel** (left-click):
  - **[Here]** follows this device; pinned places get their own tabs.
  - **[+] tab** searches any city by name: the field takes the focus when the
    tab opens and searches as you type (300 ms after the last keystroke).
  - Every pinned tab carries its own **✕**. Removing one shows
    `Removed <name>  Undo` for six seconds; Undo puts the tab back where it
    was.
  - Current conditions with feels-like, high/low, an "Updating…" line while a
    fetch runs and an "updated N ago" stamp otherwise.
  - Details grid with level bars: wind, gusts, humidity, pressure, UV, dew
    point, AQI, chance of rain now.
  - Remaining-hours strip starting at NOW. **Tap an hour** to open the hour
    inspector under the 7-day list: that hour's temperature, feels-like, wind,
    gusts, rain chance and amount, visibility and humidity.
  - 7-day forecast.
  - Sunrise / sunset.
- **Live radar map** beside the 7-day — Esri dark basemap and labels with a
  RainViewer precipitation overlay, centered on the active tab's location,
  refreshed from the latest public radar frame. ⟳ refetches; the radar button
  opens the full interactive view on windy.com.

## Data sources (no API keys)

- Forecast + air quality: [Open-Meteo](https://open-meteo.com/)
- Geocoding: Open-Meteo geocoding API
- Radar frames: [RainViewer](https://www.rainviewer.com/) public weather maps
- Basemap + labels: Esri World Dark Gray (Canvas tiles)

Fetches run through a per-location file bus (`~/.local/state/gdeyoung.weather/`)
— the bar label and panel can never disagree.

## What the plugin runs

Every network request is a `curl` started by `bash -c`, under
`timeout -k 1 <deadline>`. Each response body is read through a byte cap:
a body that reaches its cap is discarded, the run exits `65`, and the panel
says the answer was too large — nothing is buffered past the cap. File writes
go to `<key>.json.tmp` and are renamed into place only when a run succeeds.

| Request | Origin | Sent | When | Deadline | Body cap |
|---|---|---|---|---|---|
| Forecast | `api.open-meteo.com` | lat, lon, unit names | timer / open / ⟳ | 25 s | 256 KiB |
| Air quality | `air-quality-api.open-meteo.com` | lat, lon | with the forecast (same run) | 25 s | 64 KiB |
| Geocode (a device location given by name) | `geocoding-api.open-meteo.com` | the place name | before the forecast | 10 s | 64 KiB |
| City search ([+] tab) | `geocoding-api.open-meteo.com` | the typed text | as you type | 10 s | 64 KiB |
| Radar frame index | `api.rainviewer.com` | nothing | panel open, every 5 min | 10 s | 64 KiB |
| Radar tiles | `tilecache.rainviewer.com` | tile z/x/y (derived from the location) | with the frame | image loader | — |
| Basemap + labels | `server.arcgisonline.com` | tile z/x/y (derived from the location) | with the frame | image loader | — |
| Interactive radar (browser) | `www.windy.com` | lat, lon | only on click | — | — |

Notes a reviewer can check against the code:

- Every Open-Meteo request is built by `Model.openMeteoCurl()`:
  `curl -fsS -A "gdeyoung-omarchy-weather (+https://github.com/gdeyoung/omarchy-weather)" --max-time N`.
  The `github.com` address is contact information in the user agent; nothing
  is requested from it.
- The three deadlines above are the outer ones (`Probe.js`); each `curl`
  inside also has `--max-time 10` (forecast, air) or `--max-time 8` (geocode,
  search, radar).
- The caps are `Model.BODY_CAP`; the reader is `Model.CAP_PREAMBLE` (`cap N`
  reads at most N+1 bytes and exits `Model.OVERSIZED_EXIT` = 65 past that).
- **Radar tiles load from one origin.** The frame index supplies a path; the
  URL is built here from the fixed `https://tilecache.rainviewer.com`. The
  host in the answer is only accepted when it equals that origin exactly, and
  the path must be a plain `/v2/…/…` frame token. Anything else drops the
  frame and the caption reads `radar frame from an unexpected host — ignored`.
- Air quality is best-effort: if that body fails, times out or is oversized,
  the forecast is still written and the AQI cell simply does not show.

## What's new

- **v0.4.0** — Place tabs and the hour inspector, plus the answers to the
  Omarchy plugin marketplace review (issue #16202, maintainer HANCORE-linux,
  2026-12-03, at f8bd977):

  - **Place tabs (W1).** A ✕ on every pinned chip, each its own click target
    (the chip body only switches tabs — the undocumented double-click removal
    is gone), with a six-second `Removed … Undo` bar. The [+] search field
    takes the focus when it opens and searches as you type. The header says
    `Updating…` while a fetch runs and names the real reason when one failed
    (too large, too slow, network) instead of guessing at the network.
    Pinned places and the bar label mode are now actually saved: they are
    written through the bar's settings facade (`updateEntryInline`),
    replacing a `setSetting` call that no shell defines. Existing
    `pinnedLocations` values keep their shape and keep working.
  - **Hour inspector (W2).** Tap an hour in the strip for feels-like, wind,
    gusts, rain chance and amount, visibility and humidity — in the space
    under the 7-day list. The forecast request now asks for those hourly
    fields, so cache files grow; a file written by 0.3.x still opens and shows
    a dash for the fields it does not carry.
  - **Connectivity.** The widget refetches when the link comes back after a
    loss it saw: it remembers a confirmed "no link", and the next full link
    fetches at once. The first "full" of a cold start is not a regain — the
    cold start has already fetched — and "not found out yet" is not a loss.
  - **Review, 1 — radar origin (Medium).** Tile requests are pinned to
    `https://tilecache.rainviewer.com`: the API's host is checked against an
    exact allowlist and never concatenated into a URL; the path must match a
    strict frame-token pattern. A frame naming an unexpected host is dropped
    and said so in the panel.
  - **Review, 2 — byte caps (Medium).** Every response body (bar widget
    forecast, air, geocode; panel search and radar metadata) is capped at a
    fixed budget; an oversized body is discarded and reported, not buffered.
    `Model.openMeteoCurl()` stays on every Open-Meteo request and the
    `Probe.js` deadlines are unchanged.
  - **Review, 3 — plain text (Low).** Geocoder results and every other
    externally-sourced string render with `textFormat: Text.PlainText`.

  - **Sunrise / sunset** now carry the day's daylight length again: the ISO
    time Open-Meteo sends (`2026-12-12T07:28`) was never parsed, so the row
    has read empty since 0.3.2.

  Tests: `tests/ux.test.mjs` (W1/W2 helpers and QML wiring, the origin
  allowlist with hostile hosts and paths, the cap on the real commands with
  oversized and small bodies, plain-text pins, the connectivity rule, this
  table against the code) and `tests/deadline.test.mjs` (its assertions are
  unchanged; its copy of the four pipelines now mirrors the capped commands
  the plugin runs, so the live run measures the real ones).

- **v0.3.2** — Every Open-Meteo request now identifies the plugin
  (`curl -A "gdeyoung-omarchy-weather (+https://github.com/gdeyoung/omarchy-weather)"`),
  the user agent Open-Meteo asks clients to send. Ported from the stock 4.6
  weather panel as hardening: the bare curl agent was still accepted on
  2026-12-12, so nothing changes until Open-Meteo tightens access. One
  builder (`Model.openMeteoCurl()`) serves the bar widget's forecast, air
  and geocode fetches and the panel's city search; the radar (RainViewer)
  is untouched. Test: `tests/deadline.test.mjs` pins the builder, that no
  bare curl remains on an Open-Meteo URL, and that the agent arrives in
  bash as one argument.

- **v0.3.1** — Every fetch now has a hard deadline. Each one-shot run starts
  under `timeout(1)` (`Probe.js`: 25 s for the forecast + air-quality
  pipeline — two sequential curls at `--max-time 10` each; 10 s each for the
  geocode lookup, the [+] tab's city search and the radar frame — each a
  single curl at `--max-time 8`), so a stalled `curl` — or anything it
  spawned — is terminated with all of its descendants and the next refresh,
  panel open, ⟳ or Enter starts a fresh run; before, one stalled fetch kept
  its `Process` "running" forever and every later trigger was a no-op until a
  shell restart. A run that hit its deadline applies nothing (the previous
  state file stays) and the radar caption says so instead of showing "radar
  loading…" forever. Each fetch's last exit code (124/137 = deadline hit) and
  the failure / deadline counters stay on the widget and the panel
  (`*ProbeExit`, `probeFailures`, `probeDeadlines`). Tests:
  `tests/deadline.test.mjs` (wrapper shape, a stalled `bash -c | jq` pipeline
  killed with its descendants, the real fetches inside their deadlines, the
  outer deadline above every inner `--max-time`, no bare one-shot `Process`
  command left in the QML). From the marketplace review, #16029.

## Settings

Configured via the plugin's gear/settings entry (or `~/.config/omarchy/shell.json`):

| Key | Default | Meaning |
|---|---|---|
| `barExtra` | `temp` | Bar label mode: temp / icon+temp / icon |
| `refreshMin` | `15` | Forecast refresh interval (min 5) |
| `units` | `imperial` | `imperial` or `metric` |
| `pinnedLocations` | St. Anne IL | JSON array of `{name, lat, lon}` |

## Install

    omarchy plugin add https://github.com/gdeyoung/omarchy-weather.git --enable

## License

MIT — see [LICENSE](LICENSE). Radar imagery © RainViewer; basemap © Esri.
