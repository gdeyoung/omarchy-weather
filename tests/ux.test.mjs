#!/usr/bin/env node
// ux.test.mjs — the v0.4.0 redesign: W1 (place tabs: a close mark on every
// pinned chip with an Undo, a focused search field, an honest loading state)
// and W2 (the hour inspector: tap an hour for feels-like, wind, gusts, rain
// amount and visibility), plus the connectivity refetch.
//
// Two kinds of test live here:
//   * behavior — the pure helpers in Model.js, driven like a user would
//     (fresh cache, a cache written before 0.4.0, metric units, a removed
//     place, an undo), and
//   * structure — the wiring in the QML, pinned by the source the way the
//     deadline suite pins the fetch shape: a target that is its own MouseArea,
//     a timer that really runs for six seconds, a field that really takes the
//     focus.
//
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const qml = (name) => readFileSync(path.join(root, name), "utf8");

// Model.js is a QML JS library (`.pragma library`), not an ES module:
// evaluate it the way the QML engine does — one shared, stateless scope.
const loadLib = (name) => {
  const scope = vm.createContext({});
  vm.runInContext(
    qml(name).replace(/^\.pragma library\s*$/m, ""), scope, { filename: name });
  return scope;
};
const Model = loadLib("Model.js");
const Probe = loadLib("Probe.js");

// --- the hour inspector: one hour of a cache written by 0.4.0 ---------------
// Imperial, as the widget asks Open-Meteo for by default.
const freshHourly = () => ({
  time: ["2026-12-12T13:00", "2026-12-12T14:00", "2026-12-12T15:00"],
  temperature_2m: [44.6, 44.1, 43.2],
  precipitation_probability: [80, 60, 0],
  weather_code: [61, 2, 0],
  visibility: [9656, 16093, 24140],
  apparent_temperature: [41.3, 40.9, 39.8],
  precipitation: [0.12, 0, 0],
  wind_speed_10m: [12.4, 10.1, 8.2],
  wind_gusts_10m: [21.7, 18, 14.3],
  wind_direction_10m: [45, 40, 30],
  relative_humidity_2m: [78, 74, 70],
});
// The same hour as Open-Meteo answers it for a metric reader.
const metricHourly = () => ({
  time: ["2026-12-12T13:00"],
  temperature_2m: [7.0],
  precipitation_probability: [80],
  weather_code: [61],
  visibility: [9656],
  apparent_temperature: [5.2],
  precipitation: [3.0],
  wind_speed_10m: [20],
  wind_gusts_10m: [35],
  wind_direction_10m: [45],
  relative_humidity_2m: [78],
});
// A cache written before 0.4.0: no apparent_temperature, no precipitation,
// no wind, no gusts, no humidity in the hourly arrays.
const oldHourly = () => ({
  time: ["2026-10-18T18:00"],
  temperature_2m: [54.3],
  precipitation_probability: [10],
  weather_code: [0],
  visibility: [16093],
});
const forecast = (hourly) => ({ current: null, hourly, daily: null });

// === W2 — the hour inspector ================================================

test("hourDetail: a fresh cache reads every field the inspector shows", () => {
  const d = Model.hourDetail(forecast(freshHourly()), 0, "imperial");
  // the hour is labeled the way the strip above labels it
  assert.equal(d.time, "1PM");
  assert.equal(d.day, "Sat");
  assert.equal(d.condition, "Light rain");
  assert.equal(d.temp, "45°");
  assert.equal(d.feels, "41°");
  assert.equal(d.wind, "NE 12 mph");
  assert.equal(d.gusts, "22 mph");
  assert.equal(d.rain, "80%, 0.12 in");
  assert.equal(d.visibility, "6 mi");
  assert.equal(d.humidity, "78%");
});

test("hourDetail: a metric reader gets km/h, mm and km", () => {
  const d = Model.hourDetail(forecast(metricHourly()), 0, "metric");
  assert.equal(d.temp, "7°");
  assert.equal(d.feels, "5°");
  assert.equal(d.wind, "NE 20 km/h");
  assert.equal(d.gusts, "35 km/h");
  assert.equal(d.rain, "80%, 3 mm");
  assert.equal(d.visibility, "9.7 km");
  assert.equal(d.humidity, "78%");
});

test("hourDetail: a cache written before 0.4.0 still opens, with dashes", () => {
  const d = Model.hourDetail(forecast(oldHourly()), 0, "imperial");
  assert.equal(d.time, "6PM");
  assert.equal(d.day, "Sun");
  assert.equal(d.temp, "54°");
  assert.equal(d.visibility, "10 mi");
  // the fields 0.4.0 added are not in that file: a dash, never NaN
  assert.equal(d.feels, "—");
  assert.equal(d.wind, "—");
  assert.equal(d.gusts, "—");
  assert.equal(d.humidity, "—");
  // the chance of rain was already there: it still reads
  assert.equal(d.rain, "10%");
});

test("hourDetail: a null in an array reads as a dash, not as NaN", () => {
  const hourly = freshHourly();
  hourly.apparent_temperature = [null, 40.9, 39.8];
  hourly.wind_gusts_10m = [null, 18, 14.3];
  const d = Model.hourDetail(forecast(hourly), 0, "imperial");
  assert.equal(d.feels, "—");
  assert.equal(d.gusts, "—");
  assert.doesNotMatch(JSON.stringify(d), /NaN|undefined/);
});

test("hourDetail: an index outside the hourly arrays is all dashes", () => {
  for (const idx of [-1, 99, NaN, "x"]) {
    const d = Model.hourDetail(forecast(freshHourly()), idx, "imperial");
    assert.equal(d.temp, "—");
    assert.equal(d.feels, "—");
    assert.equal(d.wind, "—");
    assert.equal(d.rain, "—");
    assert.equal(d.visibility, "—");
    assert.equal(d.humidity, "—");
  }
  // and no forecast at all
  const none = Model.hourDetail(null, 0, "imperial");
  assert.equal(none.temp, "—");
  assert.equal(none.time, "");
});

test("hourDetail: rain shows the chance, the amount, or both", () => {
  const hourly = freshHourly();
  hourly.precipitation_probability = [null, 60, 0];
  hourly.precipitation = [0.12, 0, 0];
  const both = Model.hourDetail(forecast(hourly), 0, "imperial");
  assert.equal(both.rain, "0.12 in");
  const chance = Model.hourDetail(forecast(hourly), 1, "imperial");
  assert.equal(chance.rain, "60%");
  const neither = Model.hourDetail(forecast(oldHourly()), 0, "imperial");
  assert.equal(neither.rain, "10%");
});

test("buildForecastUrl asks for the hourly fields the inspector reads", () => {
  const url = Model.buildForecastUrl(38.98, -94.67, "imperial");
  for (const field of ["apparent_temperature", "precipitation", "wind_speed_10m",
    "wind_gusts_10m", "relative_humidity_2m", "wind_direction_10m"]) {
    assert.ok(url.includes(field), `hourly field missing: ${field}`);
  }
  // the fields the panel already read are still asked for
  for (const field of ["temperature_2m", "precipitation_probability", "weather_code", "visibility"]) {
    assert.ok(url.includes(field), `hourly field lost: ${field}`);
  }
  assert.match(url, /&precipitation_unit=inch/, "imperial precipitation is inches");
  assert.match(url, /&temperature_unit=fahrenheit/);
  assert.match(url, /&wind_speed_unit=mph/);
  assert.match(url, /&timezone=auto&forecast_days=7&past_hours=1/);
});

test("buildForecastUrl asks for millimetres and km/h for a metric reader", () => {
  const url = Model.buildForecastUrl(38.98, -94.67, "metric");
  assert.match(url, /&precipitation_unit=mm/);
  assert.match(url, /&temperature_unit=celsius/);
  assert.match(url, /&wind_speed_unit=kmh/);
});

test("daylightLength reads the time out of the ISO date Open-Meteo sends", () => {
  // daily.sunrise arrives as "2026-12-12T07:28" — a date, then the local time.
  // Read as a bare "HH:MM", it never matched and the sun row showed "☀ " alone.
  assert.equal(Model.daylightLength("2026-12-12T07:28", "2026-12-12T16:56"), "9h 28m");
  // the bare "HH:MM" it always took still reads
  assert.equal(Model.daylightLength("07:28", "16:56"), "9h 28m");
  // something that is not a time says nothing
  assert.equal(Model.daylightLength("", "16:56"), "");
  assert.equal(Model.daylightLength("2026-12-12", "2026-12-12T16:56"), "");
});

// === W1 — the pinned places =================================================

test("removePinned drops one place and leaves the others alone", () => {
  const pins = [
    { key: "here", name: "Here" },
    { key: "st-anne-il", name: "St. Anne IL" },
    { key: "paris", name: "Paris" },
  ];
  // (Model.js runs in another realm: copy its arrays before a strict compare)
  const keys = (list) => [...list].map((p) => p.key);
  const out = Model.removePinned(pins, "st-anne-il");
  assert.deepEqual(keys(out), ["here", "paris"]);
  // the list it was given is not touched
  assert.equal(pins.length, 3);
  // an unknown key changes nothing
  assert.deepEqual(keys(Model.removePinned(pins, "nope")), ["here", "st-anne-il", "paris"]);
  assert.deepEqual([...Model.removePinned([], "x")], []);
  assert.deepEqual([...Model.removePinned(null, "x")], []);
});

test("restorePinned puts the removed place back where it was", () => {
  const rest = [{ key: "here", name: "Here" }, { key: "paris", name: "Paris" }];
  const place = { key: "st-anne-il", name: "St. Anne IL" };
  const out = Model.restorePinned(rest, place, 1);
  assert.deepEqual(out.map((p) => p.key), ["here", "st-anne-il", "paris"]);
  // an index past the end appends
  assert.deepEqual(Model.restorePinned(rest, place, 9).map((p) => p.key), ["here", "paris", "st-anne-il"]);
  // a negative index clamps to the front
  assert.deepEqual(Model.restorePinned(rest, place, -3).map((p) => p.key), ["st-anne-il", "here", "paris"]);
});

test("restorePinned never pins the same place twice", () => {
  const pins = [{ key: "here", name: "Here" }, { key: "st-anne-il", name: "St. Anne IL" }];
  const out = Model.restorePinned(pins, { key: "st-anne-il", name: "St. Anne IL" }, 0);
  assert.equal(out.filter((p) => p.key === "st-anne-il").length, 1);
  assert.deepEqual(out.map((p) => p.key), ["here", "st-anne-il"]);
});

test("pinnedSetting writes the shape the panel has always written", () => {
  const pins = [{ key: "st-anne-il", name: "St. Anne IL", lat: 41.02503, lon: -87.71392 }];
  const raw = Model.pinnedSetting(pins);
  assert.equal(raw, '[{"name":"St. Anne IL","lat":41.02503,"lon":-87.71392}]');
  // and it reads back as the same tab
  const back = Model.parsePinned(raw);
  assert.equal(back.length, 1);
  assert.equal(back[0].key, "st-anne-il");
  assert.equal(back[0].name, "St. Anne IL");
  assert.equal(back[0].lat, 41.02503);
  assert.equal(back[0].lon, -87.71392);
});

test("existing pinned-place values still parse the way they always did", () => {
  // the value 0.3.x wrote, and the one the manifest ships as the default
  const old = Model.parsePinned('[{"name":"St. Anne IL","lat":41.02503,"lon":-87.71392}]');
  assert.equal(old.length, 1);
  assert.equal(old[0].key, "st-anne-il");
  // a value that also carries the key it was stored with
  const withKey = Model.parsePinned('[{"name":"St. Anne IL","lat":41.02503,"lon":-87.71392,"key":"st-anne-il"}]');
  assert.equal(withKey[0].key, "st-anne-il");
  // the default fallback
  assert.equal(Model.parsePinned(Model.DEFAULT_PINNED)[0].key, "st-anne-il");
});

// === W1 — what the panel says while it works =================================

test("forecastStatus: updating while a fetch runs, unavailable after a failure", () => {
  assert.equal(Model.forecastStatus(true, false, false), "", "data on screen: nothing to say");
  assert.equal(Model.forecastStatus(true, true, false), "", "data on screen: nothing to say");
  assert.equal(Model.forecastStatus(false, true, false), "Updating forecast…");
  assert.equal(Model.forecastStatus(false, false, true), "Weather unavailable — check network");
  assert.equal(Model.forecastStatus(false, false, false), "", "never fetched: no verdict yet");
});

test("searchStatus: searching, no results, a failed search, a short query", () => {
  const state = (o) => Object.assign({ text: "", query: "", busy: false, error: false, results: 0 }, o);
  assert.equal(Model.searchStatus(state({})), "");
  assert.equal(Model.searchStatus(state({ text: "P" })), "", "one letter is not a search");
  assert.equal(Model.searchStatus(state({ text: "Par", query: "Par", busy: true })), "Searching…");
  assert.equal(Model.searchStatus(state({ text: "Par", query: "Pa", busy: true })), "Searching…");
  assert.equal(Model.searchStatus(state({ text: "Par", query: "Pa", busy: false })), "Searching…");
  assert.equal(Model.searchStatus(state({ text: "Par", query: "Par", error: true })),
    "Search unavailable — check network");
  assert.equal(Model.searchStatus(state({ text: "Par", query: "Par", results: 0 })),
    "No places found for “Par”");
  assert.equal(Model.searchStatus(state({ text: "Par", query: "Par", results: 3 })), "");
});

// === the QML wiring =========================================================

// Every `Text { … }` block of a file, by brace matching.
const blocks = (text, type) => {
  const out = [];
  const re = new RegExp(`\\b${type}\\s*\\{`, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) break;
    }
    out.push(text.slice(m.index, i + 1));
  }
  return out;
};

test("W1: every pinned chip carries its own ✕ target", () => {
  const panel = qml("Panel.qml");
  const calls = panel.match(/root\.removePinned\(/g) || [];
  assert.equal(calls.length, 1, "exactly one place removes a pinned place: the ✕ target");
  const at = panel.indexOf("root.removePinned(");
  const target = panel.slice(Math.max(0, at - 1200), at);
  assert.match(target, /id: chipCloseArea/, "the ✕ has its own MouseArea");
  assert.match(target, /width: 22/, "the ✕ target is 22 units wide");
  assert.match(target, /height: 26/, "the ✕ target is 26 units tall");
  assert.match(target, /cursorShape: Qt\.PointingHandCursor/);
  // the chip body only switches tabs — the old double-click removal is gone
  const body = panel.slice(panel.indexOf("id: chipBody"), panel.indexOf("id: chipCloseArea"));
  assert.ok(body.length > 0, "the chip body is still there");
  assert.doesNotMatch(body, /removePinned/, "the chip body does not remove the place");
  assert.match(body, /root\.activeKey = tabChip\.tab\.key/, "the chip body switches tabs");
  // and the ✕ is drawn on every pinned chip, not only the active one
  assert.match(panel, /id: chipCloseText[\s\S]{0,400}?visible: tabChip\.isPinned/,
    "the ✕ shows on every pinned chip");
});

test("W1: the Undo bar offers the removed place back for six seconds", () => {
  const panel = qml("Panel.qml");
  assert.match(panel, /Timer \{\s*id: undoTimer\s*interval: 6000/, "the undo timer runs for six seconds");
  assert.match(panel, /function removePinned\(key\)/);
  assert.match(panel, /function undoRemove\(\)/);
  assert.match(panel, /"Removed "/, "the bar says what was removed");
  assert.match(panel, /text: "Undo"/);
  assert.match(panel, /onClicked: root\.undoRemove\(\)/, "Undo is a target");
  // undo puts the place back, switches to it and fetches it again
  const undo = panel.slice(panel.indexOf("function undoRemove("), panel.indexOf("function undoRemove(") + 700);
  assert.match(undo, /restorePinned\(/, "the place is pinned again");
  assert.match(undo, /activeKey = r\.place\.key/, "and the panel switches to it");
  assert.match(undo, /fetchKey\(/, "and its forecast is fetched again");
});

test("W1: the search field takes the focus when it opens, Escape cancels it", () => {
  const panel = qml("Panel.qml");
  assert.match(panel, /onSearchingChanged[\s\S]{0,240}?forceActiveFocus\(\)/,
    "the field takes the focus when the search opens");
  assert.match(panel, /Keys\.onEscapePressed[\s\S]{0,200}?closeSearch\(\)/,
    "Escape in the field cancels the search");
  assert.match(panel, /function closeSearch\(\)/);
  // the placeholder is the short one, and it stays visible while the field is empty
  assert.match(panel, /text: "Search city…"/);
  assert.match(panel, /visible: !searchInput\.text/, "the placeholder does not vanish under the cursor");
});

test("W1: the city search runs as you type, 300 ms after the last keystroke", () => {
  const panel = qml("Panel.qml");
  assert.match(panel, /Timer \{\s*id: searchDebounce\s*interval: 300/, "the debounce is 300 ms");
  assert.match(panel, /onTextChanged[\s\S]{0,200}?searchDebounce\.restart\(\)/,
    "every keystroke restarts the debounce");
  assert.match(panel, /onAccepted: root\.runSearch\(\)/, "Enter runs the search at once");
  assert.match(panel, /function runSearch\(\)/);
});

test("W1: the header says what is going on instead of guessing", () => {
  const panel = qml("Panel.qml");
  assert.match(panel, /Model\.forecastStatus\(/, "the left status comes from the helper");
  assert.match(panel, /"Updating…"/, "the right rail says Updating… while a fetch runs");
  assert.match(panel, /"updated " \+ Model\.relativeAge\(/, "and the age of the data otherwise");
  assert.doesNotMatch(panel, /Weather unavailable — check network/,
    "the old guess is not spelled out in the panel any more");
});

test("W1: the pinned places are written through the bar's settings facade", () => {
  const bar = qml("BarWidget.qml");
  const panel = qml("Panel.qml");
  // `setSetting` does not exist in this shell — nothing defines it — so the
  // pinned places were never actually written.
  for (const file of ["BarWidget.qml", "Panel.qml"]) {
    assert.doesNotMatch(qml(file), /setSetting\(/, `${file}: the dead settings API is gone`);
  }
  assert.match(bar, /function saveSettings\(patch\)/, "the widget owns the settings write");
  assert.match(bar, /bar\.shell\.updateEntryInline\(root\.moduleName, entry\)/,
    "and it writes through the bar facade");
  assert.match(panel, /hostWidget\.saveSettings\(/, "the panel asks the widget to write");
});

test("W2: an hour cell is a target, and the chosen one is tinted", () => {
  const panel = qml("Panel.qml");
  assert.match(panel, /required property int index/, "the hour delegate declares its index");
  assert.match(panel, /onClicked: root\.hourIndex = hourCell\.index/, "tapping an hour selects it");
  assert.match(panel, /readonly property bool chosen: root\.hourIndex === hourCell\.index/);
  assert.match(panel, /Qt\.alpha\(root\.foreground, 0\.10\)/, "the chosen cell is filled with the foreground at 10%");
});

test("W2: the inspector sits under the 7-day list and reads the hour", () => {
  const panel = qml("Panel.qml");
  const col = panel.indexOf("id: dailyCol");
  const inspector = panel.indexOf("id: inspector");
  assert.ok(col > 0 && inspector > col, "the inspector is in the 7-day column");
  assert.match(panel, /Model\.hourDetail\(root\.j, root\.selHourIdx, root\.units\)/,
    "the inspector reads the selected hour");
  for (const label of ["Wind", "Gusts", "Rain", "Visibility", "Humidity"]) {
    assert.ok(panel.includes(`label: "${label}"`), `the inspector shows ${label}`);
  }
});

// A step of the refetch rule, copied out of the vm realm for a strict compare.
const step = (lossSeen, usable, unknown) => {
  const s = Model.connectivityStep(lossSeen, usable, unknown);
  return { lossSeen: s.lossSeen, refetch: s.refetch };
};

test("connectivityStep: the first \"full\" of a cold start is not a regain", () => {
  // a cold start reports "unknown", then "full"; the cold start has already
  // fetched, so that first "full" must not fetch again
  assert.deepEqual(step(false, false, true), { lossSeen: false, refetch: false });
  assert.deepEqual(step(false, true, false), { lossSeen: false, refetch: false });
});

test("connectivityStep: a confirmed loss, then the link back, is one regain", () => {
  assert.deepEqual(step(false, false, false), { lossSeen: true, refetch: false }, "the loss is remembered, nothing is fetched while down");
  assert.deepEqual(step(true, true, false), { lossSeen: false, refetch: true }, "the link back fetches at once");
  assert.deepEqual(step(false, true, false), { lossSeen: false, refetch: false }, "and a second \"full\" changes nothing");
});

test("connectivityStep: a remembered loss survives a reading of \"not found out yet\"", () => {
  // a laptop waking can report unknown between "none" and "full"
  assert.deepEqual(step(true, false, true), { lossSeen: true, refetch: false });
  assert.deepEqual(step(true, true, false), { lossSeen: false, refetch: true });
});

// The four commands the plugin starts, checked for syntax only: `bash -n`
// parses a script without running it. A command that bash cannot parse fails
// at run time, hours later, in the user's bar.
test("every command the plugin builds is valid bash", () => {
  const plans = [
    ["BarWidget.qml", "fetchProc", {
      Probe, Model, JSON,
      stateDir: path.join(capDir, "state"),
      fUrl: "https://api.open-meteo.com/v1/forecast?latitude=38.98&longitude=-94.67",
      aUrl: "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=38.98&longitude=-94.67",
      stamp: "2026-12-12T00:00:00.000Z",
      file: path.join(capDir, "state", "here.json"),
    }],
    ["BarWidget.qml", "geocodeProc", { Probe, Model, JSON, name: "Overland Park" }],
    ["Panel.qml", "searchProc", { Probe, Model, JSON, q: "Paris" }],
    ["Panel.qml", "radarProc", { Probe, Model, JSON }],
  ];
  for (const [file, proc, vars] of plans) {
    const argv = commandOf(file, proc, vars);
    const at = argv.indexOf("bash");
    assert.ok(at > 0, `${proc}: not wrapped in bash -c`);
    const script = argv[at + 2];
    assert.ok(script.length > 0, `${proc}: no script`);
    const r = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
    assert.equal(r.status, 0, `${proc}: bash cannot parse it:\n${script}\n${r.stderr}`);
  }
});

test("the connectivity refetch is wired to the widget's fetch", () => {
  const bar = qml("BarWidget.qml");
  assert.match(bar, /^import Quickshell\.Networking$/m, "the widget watches the network");
  assert.match(bar, /readonly property bool online: Networking\.connectivity === NetworkConnectivity\.Full/);
  assert.doesNotMatch(bar, /triggeredOnStart: true/,
    "the refresh timer has no triggeredOnStart: the handler fetches directly");
  // The raw state is what is watched: a derived "online" boolean cannot tell
  // "not found out yet" from "no link", so it would miss a link that comes up
  // after the shell started offline.
  assert.match(bar, /Connections \{\s*target: Networking\s*function onConnectivityChanged\(\) \{\s*root\.connectivityChanged\(Networking\.connectivity\);\s*\}/,
    "every connectivity change reaches the widget's own rule");
  assert.doesNotMatch(bar, /onOnlineChanged: if \(online\) root\.fetchKey\("here"\)/,
    "fetching on every flip to online would refetch at every cold start (unknown → full)");
  const at = bar.indexOf("function connectivityChanged(");
  assert.ok(at > 0, "the widget has a rule of its own for a connectivity change");
  const body = bar.slice(at, bar.indexOf("\n  }\n", at));
  assert.match(body, /NetworkConnectivity\.Full/, "a usable link is recognised");
  assert.match(body, /NetworkConnectivity\.Unknown/, "\"not found out yet\" is told apart from a loss");
  assert.match(body, /Model\.connectivityStep\(/, "the decision is the tested rule in Model.js");
  assert.match(body, /root\.fetchKey\("here"\)/, "a regain fetches at once, directly");
});

test("a shell that starts with the link known down counts the next \"full\" as a regain", () => {
  const bar = qml("BarWidget.qml");
  const at = bar.indexOf("Component.onCompleted");
  assert.ok(at > 0, "the widget has a cold start");
  const body = bar.slice(at, bar.indexOf("\n  }\n", at));
  assert.match(body, /root\.linkLossSeen = /, "the cold start seeds its memory of a loss");
  assert.match(body, /!== NetworkConnectivity\.Full &&/, "…not when the link is already up");
  assert.match(body, /!== NetworkConnectivity\.Unknown/, "…and not when nothing is known yet");
});

test("the widget tells the panel what it is fetching", () => {
  const bar = qml("BarWidget.qml");
  assert.match(bar, /readonly property bool fetching:/, "the widget knows it is fetching");
  assert.match(bar, /function isFetching\(key\)/, "and for which place");
  assert.match(bar, /function fetchTried\(key\)/, "and whether a fetch was already tried");
});

// === the cross-cutting contrast rule ========================================

test("every secondary text in the panel meets AA, except the ✕ glyph", () => {
  const panel = qml("Panel.qml");
  const offenders = [];
  for (const block of blocks(panel, "Text")) {
    const id = (/id: (\w+)/.exec(block) || [])[1] || "(unnamed)";
    // the ✕ is a control glyph, not text: WCAG 1.4.11 asks for 3:1, and it
    // brightens under the pointer.
    if (id === "chipCloseText") continue;
    for (const line of block.split("\n")) {
      if (!/^\s*color:/.test(line)) continue;
      for (const m of line.matchAll(/root\.muted\((0?\.\d+|\d+)\)/g)) {
        if (Number(m[1]) < 0.7) offenders.push(`${id}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "secondary text below 0.7 alpha:\n  " + offenders.join("\n  "));
});

// === the marketplace review (#16202) =======================================
// Three findings from the Omarchy plugin marketplace review, answered in
// 0.4.0: radar tiles must load from one pinned https origin, every response
// body needs a byte cap, and externally-sourced strings must render as plain
// text. Each answer is pinned here the way the deadline suite pins the fetch
// shape — and the capped commands are the real ones, read out of the QML.

// --- radar tiles: one pinned origin ----------------------------------------

test("radarFrame: RainViewer's exact https tile host is the one origin tiles load from", () => {
  const frame = Model.radarFrame("https://tilecache.rainviewer.com", "/v2/radar/9991ef2d7156", 1797106800);
  assert.ok(frame, "the frame is accepted");
  assert.equal(Model.RADAR_TILE_ORIGIN, "https://tilecache.rainviewer.com");
  assert.equal(frame.host, Model.RADAR_TILE_ORIGIN, "the origin is the hard-coded one, never the answer's");
  assert.equal(frame.path, "/v2/radar/9991ef2d7156");
  assert.equal(frame.time, 1797106800);
  assert.equal(Model.radarFrameTileUrl(frame, 7, 32, 21),
    "https://tilecache.rainviewer.com/v2/radar/9991ef2d7156/256/7/32/21/4/1_1.png");
  // a numeric frame path (the older shape) is still a plain token
  assert.ok(Model.radarFrame("https://tilecache.rainviewer.com", "/v2/radar/1700000000", 1700000000));
});

test("radarFrame: a frame index naming another host builds no tile request", () => {
  const hostile = [
    "https://evil.example",                            // another host
    "http://tilecache.rainviewer.com",                 // the right host, the wrong scheme
    "https://tilecache.rainviewer.com.evil.example",   // a suffix look-alike
    "https://tileca....com@evil.example",              // a userinfo trick
    "https://evil.example/#https://tilecache.rainviewer.com",
    "//tilecache.rainviewer.com",                      // no scheme
    "tilecache.rainviewer.com",
    "https://tilecache.rainviewer.com/",               // not an exact match
    "HTTPS://TILECACHE.RAINVIEWER.COM",
    " https://tilecache.rainviewer.com",
    "", undefined, null, 0,
  ];
  for (const host of hostile) {
    const frame = Model.radarFrame(host, "/v2/radar/9991ef2d7156", 1797106800);
    assert.equal(frame, null, `host accepted: ${String(host)}`);
    assert.equal(Model.radarFrameTileUrl(frame, 7, 32, 21), "", `a request was built for ${String(host)}`);
  }
  // the panel says so, and drops the frame instead of guessing
  const panel = qml("Panel.qml");
  assert.match(panel, /radar frame from an unexpected host — ignored/);
  assert.match(panel, /property bool radarFrameRejected/);
});

test("radarFrame: a path that is not a plain frame token builds no tile request", () => {
  const bad = [
    "https://evil.example/v2/radar/1", "//evil.example/v2/radar/1",
    "/v2/radar/../../secret", "/v2/radar/1?x=1", "/v2/radar/1#f",
    "/v2//radar/1", "v2/radar/1", "", "/v2/radar/1 x", "/v2/radar/1\n",
    "/v2/radar/1@evil.example", "/v2/radar/%2e%2e", "/v2/radar/1\\x",
    "/v2/radar/1:80", undefined, null, 0,
  ];
  for (const p of bad) {
    const frame = Model.radarFrame("https://tilecache.rainviewer.com", p, 1);
    assert.equal(frame, null, `path accepted: ${JSON.stringify(p)}`);
    assert.equal(Model.radarFrameTileUrl(frame, 7, 32, 21), "", `a request was built for ${JSON.stringify(p)}`);
  }
  // a frame that is not a frame builds nothing, whatever it is
  for (const nothing of [null, undefined, {}, { path: "/v2/radar/1" }, { host: "https://evil.example", path: "/v2/radar/1" }]) {
    assert.equal(Model.radarFrameTileUrl(nothing, 7, 32, 21), "");
  }
});

test("the panel builds every radar tile URL through the fixed origin", () => {
  const panel = qml("Panel.qml");
  // no host from the answer reaches a URL: the old `radarHost` is gone
  assert.doesNotMatch(panel, /radarHost/, "the answer's host is not kept");
  assert.doesNotMatch(panel, /r\.host\s*\+/, "the answer's host is never concatenated into a URL");
  assert.match(panel, /Model\.radarFrame\(r\.host, r\.path, r\.time\)/,
    "the index answer is checked before anything loads");
  // the overlay's source is the helper's, built from the frame it cleared
  const overlay = panel.slice(panel.indexOf("visible: root.radarFrame"),
    panel.indexOf("cache: false", panel.indexOf("visible: root.radarFrame")));
  assert.match(overlay, /Model\.radarFrameTileUrl\(root\.radarFrameInfo/, "the overlay loads from the helper");
  // and the basemap and the label layer were never API-provided
  assert.match(panel, /Model\.radarBaseTileUrl\(/);
  assert.match(panel, /Model\.radarLabelTileUrl\(/);
});

// --- byte caps -------------------------------------------------------------

// The command a Process starts, read out of the QML source and evaluated the
// way the QML engine evaluates it — so the test runs the real pipeline.
const commandOf = (file, procId, vars) => {
  const text = qml(file);
  const head = procId + ".command = ";
  const at = text.indexOf(head);
  assert.ok(at > 0, `${file}: ${head} not found`);
  let i = text.indexOf("(", at);
  let depth = 0;
  for (; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) break;
  }
  return vm.runInNewContext(text.slice(at + head.length, i + 1), vars);
};

// A curl stand-in. It answers with $STUB_BODY (or $STUB_AIR for the air
// quality URL); with $STUB_BYTES set it streams that many bytes instead and
// records in $STUB_WROTE how many it managed to write before the reader
// closed the pipe.
const capDir = fs.mkdtempSync(path.join(os.tmpdir(), "wx-cap-"));
const curlStub = path.join(capDir, "curl");
fs.writeFileSync(curlStub, [
  "#!/bin/bash",
  "if [ -n \"$STUB_BYTES\" ]; then",
  "  trap '' PIPE",
  "  chunk=\"$(head -c 65536 /dev/zero | tr '\\0' x)\"",
  "  n=0",
  "  while [ \"$n\" -lt \"$STUB_BYTES\" ]; do",
  "    if ! printf '%s' \"$chunk\" 2>/dev/null; then break; fi",
  "    n=$((n + ${#chunk}))",
  "  done",
  "  printf '%s' \"$n\" > \"${STUB_WROTE:-/dev/null}\"",
  "  exit 0",
  "fi",
  "case \"$*\" in",
  "  *air-quality*) printf '%s' \"$STUB_AIR\" ;;",
  "  *) printf '%s' \"$STUB_BODY\" ;;",
  "esac",
  "",
].join("\n"));
fs.chmodSync(curlStub, 0o755);
const withStub = (env) => Object.assign({}, process.env, { PATH: capDir + ":" + process.env.PATH }, env);
const run = (argv, env) => spawnSync(argv[0], argv.slice(1),
  { encoding: "utf8", timeout: 40000, env: withStub(env) });

const stateFile = () => path.join(capDir, "state", "here.json");
const fetchVars = () => ({
  Probe, Model, JSON,
  stateDir: path.join(capDir, "state"),
  fUrl: "https://api.open-meteo.com/v1/forecast?latitude=38.98&longitude=-94.67",
  aUrl: "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=38.98&longitude=-94.67",
  file: stateFile(),
  stamp: "2026-12-12T20:00:00.000Z",
});

test("CAP_PREAMBLE: a body under the cap passes through byte for byte", () => {
  const body = JSON.stringify({ results: [{ name: "München", latitude: 48.1, longitude: 11.5 }] });
  const r = run(["bash", "-c", Model.CAP_PREAMBLE + "printf '%s' \"$BODY\" | cap \"$CAP\""],
    { BODY: body, CAP: String(Model.BODY_CAP.geocode) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, body, "nothing is lost, nothing is added");
  assert.match(Model.CAP_PREAMBLE, /^set -o pipefail\n/);
  assert.ok(Model.CAP_PREAMBLE.includes("exit " + Model.OVERSIZED_EXIT));
});

test("CAP_PREAMBLE: the cap is exact — N bytes pass, N+1 are cut off and the run exits 65", () => {
  const cap = 4096;
  const fits = run(["bash", "-c", Model.CAP_PREAMBLE + "printf '%s' \"$BODY\" | cap \"$CAP\""],
    { BODY: "x".repeat(cap), CAP: String(cap) });
  assert.equal(fits.status, 0, fits.stderr);
  assert.equal(fits.stdout.length, cap);
  const over = run(["bash", "-c", Model.CAP_PREAMBLE + "printf '%s' \"$BODY\" | cap \"$CAP\""],
    { BODY: "x".repeat(cap + 1), CAP: String(cap) });
  assert.equal(over.status, Model.OVERSIZED_EXIT, "one byte more is reported as oversized");
  assert.equal(over.stdout, "", "and none of it is kept");
  assert.equal(Model.OVERSIZED_EXIT, 65);
});

test("the real forecast command discards an oversized body and reports it", () => {
  const argv = commandOf("BarWidget.qml", "fetchProc", fetchVars());
  const r = run(argv, { STUB_BYTES: "4194304" });
  assert.equal(r.status, Model.OVERSIZED_EXIT, r.stderr);
  // nothing was written: not the state file, not a leftover tmp
  assert.equal(fs.existsSync(stateFile()), false, "the state file was not written");
  assert.equal(fs.existsSync(stateFile() + ".tmp"), false, "the tmp file was not left behind");
  assert.equal(r.stdout, "");
});

test("a capped reader stops reading: a 4 MB body is cut at the cap", () => {
  const argv = commandOf("BarWidget.qml", "fetchProc", fetchVars());
  const wrote = path.join(capDir, "wrote");
  const total = 8 * 1024 * 1024;
  const r = run(argv, { STUB_BYTES: String(total), STUB_WROTE: wrote });
  assert.equal(r.status, Model.OVERSIZED_EXIT, r.stderr);
  const n = Number(fs.readFileSync(wrote, "utf8"));
  // the reader stopped at the forecast cap (plus one pipe buffer), nowhere
  // near the 8 MB the "server" was sending
  assert.ok(n <= Model.BODY_CAP.forecast + 262144, `the reader took ${n} bytes`);
  assert.ok(n < total / 4, `the reader took ${n} of ${total} bytes`);
});

test("the real geocode, search and radar commands discard an oversized body", () => {
  const jobs = [
    ["BarWidget.qml", "geocodeProc", { name: "Paris" }],
    ["Panel.qml", "searchProc", { q: "Paris" }],
    ["Panel.qml", "radarProc", {}],
  ];
  for (const [file, procId, vars] of jobs) {
    const argv = commandOf(file, procId, Object.assign({ Probe, Model, JSON }, vars));
    const r = run(argv, { STUB_BYTES: "2097152" });
    assert.equal(r.status, Model.OVERSIZED_EXIT, `${procId}: ${r.stderr}`);
    assert.equal(r.stdout, "", `${procId}: nothing of the body reached the panel`);
  }
});

test("small bodies still pass through the capped commands unchanged", () => {
  const forecast = JSON.stringify({ current: { temperature_2m: 49.6, weather_code: 3 },
    hourly: { time: ["2026-12-12T13:00"], temperature_2m: [44.6] } });
  const air = JSON.stringify({ current: { us_aqi: 42 } });
  const geocode = JSON.stringify({ results: [{ name: "Paris", admin1: "Île-de-France",
    country_code: "FR", latitude: 48.85, longitude: 2.35 }] });
  const radar = JSON.stringify({ host: "https://tilecache.rainviewer.com",
    radar: { past: [{ path: "/v2/radar/9991ef2d7156", time: 1797106800 }] } });

  // the forecast pipeline: merged, stamped, written to its file
  const f = run(commandOf("BarWidget.qml", "fetchProc", fetchVars()), { STUB_BODY: forecast, STUB_AIR: air });
  assert.equal(f.status, 0, f.stderr);
  const state = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
  assert.equal(state.forecast.current.temperature_2m, 49.6);
  // the air answer is stored as its `.current` object (the shape 0.3.x wrote)
  assert.equal(state.air.us_aqi, 42);
  assert.equal(state.air.current, undefined);
  assert.equal(state.fetchedAt, "2026-12-12T20:00:00.000Z");

  const g = run(commandOf("BarWidget.qml", "geocodeProc",
    { Probe, Model, JSON, name: "Paris" }), { STUB_BODY: geocode });
  assert.equal(g.status, 0, g.stderr);
  assert.deepEqual(JSON.parse(g.stdout), { lat: 48.85, lon: 2.35 });

  const s = run(commandOf("Panel.qml", "searchProc",
    { Probe, Model, JSON, q: "Paris" }), { STUB_BODY: geocode });
  assert.equal(s.status, 0, s.stderr);
  assert.equal(JSON.parse(s.stdout)[0].name, "Paris");

  const d = run(commandOf("Panel.qml", "radarProc", { Probe, Model, JSON }), { STUB_BODY: radar });
  assert.equal(d.status, 0, d.stderr);
  const frame = JSON.parse(d.stdout);
  assert.equal(frame.host, "https://tilecache.rainviewer.com");
  assert.ok(Model.radarFrame(frame.host, frame.path, frame.time), "the frame clears the origin check");
});

test("every body the plugin reads has a budget", () => {
  const jobs = [
    ["BarWidget.qml", "fetchProc", fetchVars()],
    ["BarWidget.qml", "geocodeProc", { Probe, Model, JSON, name: "Paris" }],
    ["Panel.qml", "searchProc", { Probe, Model, JSON, q: "Paris" }],
    ["Panel.qml", "radarProc", { Probe, Model, JSON }],
  ];
  const budgets = Object.values(Model.BODY_CAP).map(String);
  for (const [file, procId, vars] of jobs) {
    const script = commandOf(file, procId, vars).at(-1);
    assert.match(script, /^set -o pipefail\n/, `${procId}: the preamble comes first`);
    const curls = (script.match(/\bcurl -fsS\b/g) || []).length;
    const caps = [...script.matchAll(/\| cap (\d+)/g)].map((m) => m[1]);
    assert.ok(curls > 0, `${procId}: a curl is there`);
    assert.equal(caps.length, curls, `${procId}: every curl's body is capped`);
    for (const c of caps)
      assert.ok(budgets.includes(c), `${procId}: cap ${c} is not one of the fixed budgets`);
  }
  // the budgets themselves: fixed, and roomy enough for a real answer
  assert.equal(Model.BODY_CAP.forecast, 262144);
  assert.equal(Model.BODY_CAP.air, 65536);
  assert.equal(Model.BODY_CAP.geocode, 65536);
  assert.equal(Model.BODY_CAP.radar, 65536);
});

test("fetchOutcome: how a run ended, from its exit code", () => {
  assert.equal(Model.fetchOutcome(0), "ok");
  assert.equal(Model.fetchOutcome(124), "deadline");
  assert.equal(Model.fetchOutcome(137), "deadline");
  assert.equal(Model.fetchOutcome(Model.OVERSIZED_EXIT), "oversized");
  assert.equal(Model.fetchOutcome(22), "failed");
  assert.equal(Model.fetchOutcome(6), "failed");
  assert.equal(Model.fetchOutcome(-1), "");
});

test("an oversized answer is counted and named", () => {
  for (const file of ["BarWidget.qml", "Panel.qml"]) {
    const text = qml(file);
    assert.match(text, /property int probeOversized: 0/, `${file}: the ledger counts it`);
    assert.match(text, /probeOversized\+\+/, `${file}: and increments it`);
  }
  const panel = qml("Panel.qml");
  assert.match(panel, /radar answer too large — ⟳ retries/, "the radar caption names it");
  assert.equal(Model.forecastStatus(false, false, true, "oversized"),
    "Forecast answer too large — ⟳ retries");
  assert.equal(Model.forecastStatus(false, false, true, "deadline"),
    "Forecast took too long — ⟳ retries");
});

// --- plain text ------------------------------------------------------------

// Is a `text:` expression a plain string literal?
const isLiteral = (expr) => /^"(?:[^"\\]|\\.)*"$/.test(expr.trim());

test("every text that is not a literal renders as plain text", () => {
  for (const file of ["Panel.qml", "BarWidget.qml"]) {
    const text = qml(file);
    for (const block of blocks(text, "Text")) {
      const id = (/id: (\w+)/.exec(block) || [])[1] || "(unnamed)";
      const line = block.split("\n").find((l) => /^\s+text:/.test(l)) || "";
      const expr = line.replace(/^\s+text:\s*/, "");
      if (isLiteral(expr)) continue;
      assert.match(block, /textFormat: Text\.PlainText/,
        `${file}: Text ${id} renders "${expr.slice(0, 40)}" — it must be plain text`);
    }
    // The field the user types into is a Qt Quick TextInput, which has no
    // rich-text mode at all — the engine rejects a textFormat on it — so it
    // can only ever show plain text. A TextEdit, which does render markup,
    // must not take its place.
    assert.equal(blocks(text, "TextEdit").length, 0, `${file}: no TextEdit — it can render markup`);
  }
  assert.equal(blocks(qml("Panel.qml"), "TextInput").length, 1, "Panel.qml: the search field is a TextInput");
});

// === the README: what the plugin runs ======================================

test("README: \"What the plugin runs\" names every origin, deadline and cap the code uses", () => {
  const readme = qml("README.md");
  const table = readme.slice(readme.indexOf("## What the plugin runs"),
    readme.indexOf("## ", readme.indexOf("## What the plugin runs") + 3));
  assert.ok(table.length > 0, "the table is there");
  // every https origin the code can reach
  const code = ["Model.js", "Panel.qml", "BarWidget.qml"].map(qml).join("\n");
  const origins = [...new Set([...code.matchAll(/https:\/\/[A-Za-z0-9.-]+/g)].map((m) => m[0]))];
  assert.ok(origins.length >= 6, "the scan found the origins");
  for (const origin of origins)
    assert.ok(table.includes(origin.replace("https://", "")), `origin missing from the table: ${origin}`);
  // every deadline, and the byte caps
  for (const ms of Object.values(Probe.DEADLINE_MS))
    assert.ok(table.includes(ms / 1000 + " s"), `deadline missing from the table: ${ms} ms`);
  for (const bytes of Object.values(Model.BODY_CAP))
    assert.ok(table.includes(bytes / 1024 + " KiB"), `cap missing from the table: ${bytes}`);
  // and the three answers to the review, in the release note
  const note = readme.slice(readme.indexOf("0.4.0"));
  assert.match(note, /unexpected host|allowlist|pinned https/);
  assert.match(note, /byte cap|oversized/i);
  assert.match(note, /plain text|PlainText/i);
});

// === the live forecast ======================================================

const online = () => {
  const r = spawnSync("curl", ["-sS", "-o", "/dev/null", "--connect-timeout", "2", "--max-time", "4",
    "https://api.open-meteo.com/"], { encoding: "utf8", timeout: 6000 });
  return r.status === 0;
};

test("the live forecast carries the hourly fields the inspector reads",
  { skip: !online() && "no route to api.open-meteo.com (offline test environment)" }, () => {
    const url = Model.buildForecastUrl(38.98223, -94.67079, "imperial");
    const r = spawnSync("bash", ["-c", Model.openMeteoCurl(10) + JSON.stringify(url)],
      { encoding: "utf8", timeout: 20000 });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    for (const field of ["apparent_temperature", "precipitation", "wind_speed_10m",
      "wind_gusts_10m", "relative_humidity_2m", "wind_direction_10m"]) {
      assert.ok(Array.isArray(j.hourly[field]), `hourly.${field} missing from the live answer`);
      assert.equal(j.hourly[field].length, j.hourly.time.length, `hourly.${field} length`);
    }
    // Open-Meteo keys hourly_units by variable name, so the unit asked for is
    // what came back — the inspector's rain amount depends on it.
    assert.equal(j.hourly_units.precipitation, "inch", "imperial precipitation is inches");
    assert.equal(j.hourly_units.wind_speed_10m, "mp/h");
    // the inspector turns one of those hours into strings
    const d = Model.hourDetail(j, 12, "imperial");
    assert.notEqual(d.temp, "—", "the hour reads");
    assert.notEqual(d.feels, "—", "feels-like reads");
    assert.match(d.rain, /%|in$/);
    assert.notEqual(d.visibility, "—", "visibility reads");
  });
