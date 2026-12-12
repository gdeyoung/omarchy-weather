# WeatherX (gdeyoung.weather)

Extended weather for the Omarchy bar: current temperature in the bar, a large
tabbed dropdown panel, and a live radar map — all keyless.

## Features

- **Bar widget** — weather glyph + current temperature for this device's
  location (from Omarchy's configured location). Right-click cycles the bar
  label mode.
- **Tabbed panel** (left-click):
  - **[Here]** follows this device; pinned places get their own tabs.
  - **[+] tab** adds any city by name via Open-Meteo geocoding. Click a pinned
    tab twice to remove it.
  - Current conditions with feels-like, high/low, and an "updated N ago" stamp.
  - Details grid with level bars: wind, gusts, humidity, pressure, UV, dew
    point, AQI, chance of rain now.
  - Remaining-hours strip starting at NOW.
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

### What's new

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
