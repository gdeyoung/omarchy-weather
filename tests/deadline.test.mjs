#!/usr/bin/env node
// deadline.test.mjs — every fetch has a hard deadline (v0.3.1).
//
// Marketplace review (#16029), on a sibling plugin: "recurring probe processes
// have no hard deadline, output cap, or timeout cleanup. A stalled local helper
// leaves that probe permanently running; the refresh guards then prevent
// recovery." The same shape was here: all four fetches were started bare, and
// Quickshell starts a Process only once the previous run exited (a changed
// `command` applies to the next start, `running = true` on a running Process
// does nothing), so one stalled curl froze the bar refresh, the panel refresh,
// the [+] search or the radar until a shell restart. These tests pin the
// contract that fixes it:
//   1. no fetch starts without timeout(1) in front of it,
//   2. a stalled helper is TERM'd at its deadline and KILL'd a second later,
//      together with every descendant it spawned — in the bash -c | jq shape
//      the plugin really starts,
//   3. a run that hit its deadline never looks like a success (non-zero exit),
//   4. the outer deadline sits above curl's own --max-time, so a slow network
//      fails inside curl first and only a real stall meets the outer clock,
//   5. the real fetches finish far inside their deadlines, unchanged,
//   6. the radar's "loading…" line never outlives a dead run.
// Run: node --test tests/deadline.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TIMEOUT = "/usr/bin/timeout";
const qml = (name) => readFileSync(path.join(root, name), "utf8");

// Probe.js and Model.js are QML JS libraries (`.pragma library`), not ES
// modules: evaluate them the way the QML engine does — one shared, stateless
// scope each.
const loadLib = (name) => {
  const scope = vm.createContext({});
  vm.runInContext(
    qml(name).replace(/^\.pragma library\s*$/m, ""), scope, { filename: name });
  return scope;
};
const Model = loadLib("Model.js");

// The libraries are evaluated in their own realm, so their arrays carry
// another Array.prototype; copy them into this one before a strict deepEqual.
const argv = (a) => [...a];
const run = (argv_, opts = {}) =>
  spawnSync(argv_[0], argv_.slice(1), { encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL", ...opts });

// Survivors of a killed run, by the process's own argv[0] / command line —
// never `pgrep -f` against a string this test file also contains.
const survivors = (re) => spawnSync("/usr/bin/ps", ["-eo", "args"], { encoding: "utf8" }).stdout
  .split("\n").filter((l) => re.test(l));
const goneWithin = (re) => {
  for (let i = 0; i < 20; i++) {
    if (survivors(re).length === 0) return [];
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return survivors(re);
};

// The four bash pipelines, built exactly as the QML builds them (BarWidget:
// fetchKey / geocodeThenFetch, Panel: runSearch / fetchRadar). The QML side
// is pinned separately below, including the curl --max-time values reused here.
const deviceLocation = () => {
  const file = path.join(process.env.HOME || "", ".local/state/omarchy/settings/weather.json");
  try {
    const loc = JSON.parse(readFileSync(file, "utf8"));
    if (loc && isFinite(Number(loc.latitude)) && isFinite(Number(loc.longitude))) return loc;
  } catch {}
  return { name: "Overland Park, Kansas", latitude: 38.98223, longitude: -94.67079 };
};
const loc = deviceLocation();
// The four commands the plugin starts, as BarWidget.qml and Panel.qml build
// them — caps included since 0.4.0 — so the live run below measures the real
// pipelines under their deadlines, not a copy that drifted from them.
const pipelines = (stateDir, units = "imperial") => ({
  fetch: Model.CAP_PREAMBLE + "mkdir -p " + JSON.stringify(stateDir)
    + " ; f=$(" + Model.openMeteoCurl(10) + JSON.stringify(Model.buildForecastUrl(loc.latitude, loc.longitude, units))
    + " | cap " + Model.BODY_CAP.forecast + ") || exit"
    + " ; a=$(" + Model.openMeteoCurl(10) + JSON.stringify(Model.buildAirUrl(loc.latitude, loc.longitude))
    + " | cap " + Model.BODY_CAP.air + " | jq '.current // {}' 2>/dev/null || echo '{}')"
    + " ; jq -n --argjson f \"$f\" --argjson a \"$a\" --arg s " + JSON.stringify(new Date().toISOString())
    + " '{forecast: $f, air: $a, fetchedAt: $s}' > " + JSON.stringify(stateDir + "/here.json.tmp")
    + " && mv " + JSON.stringify(stateDir + "/here.json.tmp") + " " + JSON.stringify(stateDir + "/here.json"),
  geocode: Model.CAP_PREAMBLE + Model.openMeteoCurl(8) + JSON.stringify(Model.buildGeocodeUrl(loc.name))
    + " | cap " + Model.BODY_CAP.geocode
    + " | jq -c '{lat: .results[0].latitude, lon: .results[0].longitude}'",
  search: Model.CAP_PREAMBLE + Model.openMeteoCurl(8) + JSON.stringify(Model.buildGeocodeUrl("Kansas City"))
    + " | cap " + Model.BODY_CAP.geocode
    + " | jq -c '[.results[]? | {name, admin1, country_code, latitude, longitude}]'",
  radar: Model.CAP_PREAMBLE + "curl -fsS --max-time 8 https://api.rainviewer.com/public/weather-maps.json"
    + " | cap " + Model.BODY_CAP.radar
    + " | jq -c '{host: .host, path: (.radar.past[-1].path // \"\"), time: (.radar.past[-1].time // 0)}'",
});
const wrapped = (Probe, key, script, opts) =>
  run(Probe.wrap(Probe.DEADLINE_MS[key], ["bash", "-c", script]), opts);

// --- the commands the widget starts ---------------------------------------------
test("Probe.wrap: timeout(1) with --kill-after goes in front of the argv", () => {
  const Probe = loadLib("Probe.js");
  assert.deepEqual(argv(Probe.wrap(3000, ["bash", "-c", "curl -fsS https://x | jq -c ."])),
    [TIMEOUT, "-k", "1", "3", "bash", "-c", "curl -fsS https://x | jq -c ."]);
  // whole seconds, rounded up: a 2.5 s deadline must not shorten to 2
  assert.deepEqual(argv(Probe.wrap(2500, ["curl", "-fsS", "https://x"])),
    [TIMEOUT, "-k", "1", "3", "curl", "-fsS", "https://x"]);
});

test("Probe.script: /bin/bash, the script path, then the probe's own arguments", () => {
  const Probe = loadLib("Probe.js");
  assert.deepEqual(argv(Probe.script(3000, "/p/probe.sh", ["--verbose"])),
    [TIMEOUT, "-k", "1", "3", "/bin/bash", "/p/probe.sh", "--verbose"]);
});

test("every deadline is a whole number of seconds of at least 2 s, one per fetch", () => {
  const { DEADLINE_MS } = loadLib("Probe.js");
  assert.deepEqual(Object.keys(DEADLINE_MS).sort(), ["fetch", "geocode", "radar", "search"]);
  for (const [probe, ms] of Object.entries(DEADLINE_MS)) {
    assert.ok(Number.isInteger(ms) && ms >= 2000 && ms % 1000 === 0, `${probe}: ${ms} ms`);
  }
});

// --- the deadline itself --------------------------------------------------------
test("a stalled bash -c command is terminated at its deadline, with every descendant, and reports failure", () => {
  const Probe = loadLib("Probe.js");
  const marker = `weather-deadline-test-${process.pid}`;
  const t0 = Date.now();
  const r = run(Probe.wrap(1000, ["bash", "-c",
    `# a curl that hangs, with a child of its own hanging alongside\nexec -a ${marker} /usr/bin/sleep 30 &\nwait\n`]));
  const ms = Date.now() - t0;
  assert.equal(r.status, 124, `exit ${r.status} signal ${r.signal}: a stalled run must not look like a success`);
  assert.ok(ms >= 900 && ms < 5000, `deadline 1 s + 1 s grace, the run took ${ms} ms`);
  // The TERM lands on the whole process group. Allow a moment for the reap.
  const left = goneWithin(new RegExp(`^${marker}\\b`));
  assert.deepEqual(left, [], `a descendant of the stalled run survived: ${left.join(" | ")}`);
});

test("the real radar pipeline, behind a curl that never answers, is killed at its deadline — curl and jq both", () => {
  const Probe = loadLib("Probe.js");
  const marker = `weather-deadline-curl-${process.pid}`;
  const dir = mkdtempSync(path.join(tmpdir(), "weather-deadline-stub-"));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  // a curl that hangs the way a black-holed connect does; argv[0] is the marker
  writeFileSync(path.join(bin, "curl"), `#!/bin/bash\nexec -a ${marker} /usr/bin/sleep 30\n`);
  chmodSync(path.join(bin, "curl"), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  try {
    // the real pipeline, the real wrapper; a 1 s deadline so the test is quick
    const t0 = Date.now();
    const r = run(Probe.wrap(1000, ["bash", "-c", pipelines(dir).radar]), { env });
    const ms = Date.now() - t0;
    assert.equal(r.status, 124, `exit ${r.status} signal ${r.signal}`);
    assert.ok(ms >= 900 && ms < 5000, `deadline 1 s + 1 s grace, the run took ${ms} ms`);
    assert.equal(r.stdout, "", "a killed run emitted nothing a parser could take for a frame");
    const curlLeft = goneWithin(new RegExp(`^${marker}\\b`));
    assert.deepEqual(curlLeft, [], `the stalled curl survived: ${curlLeft.join(" | ")}`);
    const jqLeft = goneWithin(/^jq -c \{host: \.host/);
    assert.deepEqual(jqLeft, [], `the jq behind the stalled curl survived: ${jqLeft.join(" | ")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a healthy command passes through untouched: same output, same stderr, exit 0", () => {
  const Probe = loadLib("Probe.js");
  const r = run(Probe.wrap(3000, ["bash", "-c", "echo '{\"lat\":38.98,\"lon\":-94.67}'; printf 'a note' >&2"]));
  assert.equal(r.status, 0, `exit ${r.status} signal ${r.signal}`);
  assert.equal(r.stdout, "{\"lat\":38.98,\"lon\":-94.67}\n");
  assert.equal(r.stderr, "a note");
});

// --- inner bound vs outer deadline, from the QML --------------------------------
// The body of `function <name>(…) {…}` in a QML file: up to the next member.
const fnBody = (text, name) => {
  const at = text.indexOf(`function ${name}(`);
  assert.ok(at > 0, `${name}: function not found`);
  const rest = text.slice(at + 1);
  const end = Math.min(...["\n  function ", "\n  Process {", "\n  property "].map((s) => {
    const i = rest.indexOf(s);
    return i < 0 ? Infinity : i;
  }));
  assert.ok(Number.isFinite(end), `${name}: end of function not found`);
  return rest.slice(0, end);
};
// A curl is either the Open-Meteo builder (identified + bounded) or a bare
// `curl -fsS … --max-time N` (the radar host). Either way it carries a bound.
const curlStarts = (body) => (body.match(/Model\.openMeteoCurl\(|curl -fsS/g) || []);
const curlBounds = (body) => [...body.matchAll(/--max-time (\d+)|Model\.openMeteoCurl\((\d+)\)/g)]
  .map((m) => Number(m[1] || m[2]) * 1000);

test("every curl carries its own --max-time, below the outer deadline that wraps the same fetch", () => {
  const { DEADLINE_MS } = loadLib("Probe.js");
  const plan = [
    ["BarWidget.qml", "fetchKey", "fetch"],
    ["BarWidget.qml", "geocodeThenFetch", "geocode"],
    ["Panel.qml", "runSearch", "search"],
    ["Panel.qml", "fetchRadar", "radar"],
  ];
  for (const [file, fn, key] of plan) {
    const body = fnBody(qml(file), fn);
    // the fetch is built through the wrapper, with this deadline (the argv
    // may be laid out over several lines, as fetchKey's is)
    assert.match(body, new RegExp(`\\.command = Probe\\.wrap\\(Probe\\.DEADLINE_MS\\.${key}, \\[\\s*"bash",\\s*"-c"`), `${fn}: not wrapped`);
    // every curl in it has an inner bound
    const curls = curlStarts(body).length;
    assert.ok(curls > 0, `${fn}: no curl`);
    assert.equal(curlBounds(body).length, curls, `${fn}: a curl without --max-time`);
    // and the outer clock never preempts the inner one: the sum of a
    // pipeline's sequential curls (worst case, both slow but recovering)
    // stays under the outer deadline with room to spare.
    const inner = curlBounds(body).reduce((a, b) => a + b, 0);
    assert.ok(inner * 1.25 <= DEADLINE_MS[key],
      `${fn}: inner --max-time sums to ${inner} ms, outer deadline ${DEADLINE_MS[key]} ms (want >= 1.25x)`);
  }
});

// --- the real fetches, through the wrapper --------------------------------------
const online = () => {
  const r = spawnSync("curl", ["-sS", "-o", "/dev/null", "--connect-timeout", "2", "--max-time", "4",
    "https://api.open-meteo.com/"], { encoding: "utf8", timeout: 6000 });
  return r.status === 0;
};

test("the real fetches finish well inside their deadlines, for real, and come back unchanged",
  { skip: !online() && "no route to api.open-meteo.com (offline test environment)" }, () => {
    const Probe = loadLib("Probe.js");
    const D = Probe.DEADLINE_MS;
    const dir = mkdtempSync(path.join(tmpdir(), "weather-deadline-real-"));
    const P = pipelines(dir);
    const within = (key) => {
      const t0 = Date.now();
      const r = wrapped(Probe, key, P[key]);
      const ms = Date.now() - t0;
      assert.notEqual(r.status, 124, `${key}: hit its ${D[key]} ms deadline`);
      assert.notEqual(r.status, 137, `${key}: had to be KILLed`);
      assert.equal(r.signal, null, `${key}: died on ${r.signal}`);
      assert.equal(r.status, 0, `${key}: exit ${r.status}: ${r.stderr}`);
      assert.ok(ms * 5 < D[key], `${key}: ${ms} ms against a ${D[key]} ms deadline (want >= 5x headroom)`);
      return r;
    };
    try {
      const g = within("geocode");
      const lat = JSON.parse(g.stdout);
      assert.ok(isFinite(lat.lat) && isFinite(lat.lon), "geocode: lat/lon");
      // bare and wrapped produce the same bytes
      assert.equal(g.stdout, run(["bash", "-c", P.geocode]).stdout);
      const s = within("search");
      const results = JSON.parse(s.stdout);
      assert.ok(Array.isArray(results) && results.length > 0 && results[0].name, "search: results");
      const rd = within("radar");
      const frame = JSON.parse(rd.stdout);
      assert.ok(typeof frame.host === "string" && /^\/\w+\/radar\/\w+/.test(frame.path), `radar: frame path ${JSON.stringify(frame)}`);
      // the forecast pipeline writes its file; nothing lands on stdout
      const f = within("fetch");
      assert.equal(f.stdout, "");
      const state = JSON.parse(readFileSync(path.join(dir, "here.json"), "utf8"));
      assert.ok(state.forecast && isFinite(Number(state.forecast.current.temperature_2m)), "fetch: forecast.current");
      assert.ok(state.air && typeof state.air === "object", "fetch: air");
      assert.ok(!isNaN(new Date(state.fetchedAt).getTime()), "fetch: fetchedAt");
      assert.ok(!existsSync(path.join(dir, "here.json.tmp")), "fetch: tmp file moved into place");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

// --- the widget side -------------------------------------------------------------
test("no QML file starts a one-shot Process command without the deadline wrapper", () => {
  const bare = [];
  for (const file of readdirSync(root).filter((f) => f.endsWith(".qml"))) {
    qml(file).split("\n").forEach((line, i) => {
      if (!/\bcommand\s*[:=]\s*\[\s*/.test(line)) return;
      if (/\/\/\s*(long-lived|unwrapped):/.test(line)) return;
      bare.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(bare, [], "build every Process command through Probe.js; bare:\n  " + bare.join("\n  "));
});

test("BarWidget.qml and Panel.qml import Probe.js the way Qt 6.12 accepts", () => {
  for (const file of ["BarWidget.qml", "Panel.qml"]) {
    const text = qml(file);
    // plain `import`, the form every stock plugin uses; Qt 6.12 rejects `.import`
    assert.match(text, /^import "Probe\.js" as Probe$/m, `${file}: Probe import`);
    assert.doesNotMatch(text, /^\.import /m, `${file}: .import is rejected by Qt 6.12`);
  }
});

test("every Open-Meteo request identifies the plugin", () => {
  // Open-Meteo asks clients to send a UA that names them; curl's default is
  // the first thing an API drops when it tightens access (stock 4.6 weather does this).
  assert.equal(Model.openMeteoCurl(8),
    "curl -fsS -A " + JSON.stringify(Model.OPEN_METEO_USER_AGENT) + " --max-time 8 ");
  assert.match(Model.OPEN_METEO_USER_AGENT, /^gdeyoung-omarchy-weather \(\+https:\/\/github\.com\/gdeyoung\/omarchy-weather\)$/);
  assert.doesNotMatch(Model.OPEN_METEO_USER_AGENT, /["'\\\n]/, "the UA must stay a plain quoted word for bash");
  for (const [file, fns] of [["BarWidget.qml", ["fetchKey", "geocodeThenFetch"]], ["Panel.qml", ["runSearch"]]]) {
    for (const fn of fns) {
      const body = fnBody(qml(file), fn);
      assert.ok(body.includes("Model.openMeteoCurl("), `${file} ${fn}: does not use the identified curl`);
      assert.doesNotMatch(body, /curl -fsS --max-time/, `${file} ${fn}: a bare curl remains`);
    }
  }
  // the built command is valid bash and the UA arrives as ONE argument: a shell
  // function standing in for curl prints the argv it was given (no network).
  const r = run(["bash", "-c", "curl() { printf '%s\\n' \"$@\"; }\n" + Model.openMeteoCurl(8) + "https://example.invalid/"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split("\n"),
    ["-fsS", "-A", Model.OPEN_METEO_USER_AGENT, "--max-time", "8", "https://example.invalid/", ""]);
});

// Every `Process { … }` block of a file, by brace matching (they nest
// StdioCollector blocks).
const processBlocks = (text) => {
  const out = [];
  const re = /\bProcess \{/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    let depth = 0;
    let i = m.index + "Process ".length;
    for (; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) break;
    }
    out.push(text.slice(m.index, i + 1));
  }
  return out;
};

test("every Process runs through Probe and records its exit code", () => {
  const plan = [
    ["BarWidget.qml", { fetchProc: "fetch", geocodeProc: "geocode" }],
    ["Panel.qml", { searchProc: "search", radarProc: "radar" }],
  ];
  let reported = 0;
  for (const [file, procs] of plan) {
    const text = qml(file);
    const blocks = processBlocks(text);
    assert.equal(blocks.length, Object.keys(procs).length, `${file}: one entry per Process block`);
    for (const [id, key] of Object.entries(procs)) {
      const block = blocks.find((b) => new RegExp(`\\bid: ${id}\\b`).test(b));
      assert.ok(block, `${file}: Process ${id} not found`);
      // the command is assigned where the fetch starts, through the wrapper (pinned per function above);
      // here: the formal-parameter exit handler, and that it reports to the ledger
      assert.match(block, /onExited: function \(code\) \{ root\.noteProbeExit\("([a-z]+)", code\) \}/,
        `${id}: no onExited with a formal exit code reporting to the ledger`);
      assert.equal(block.match(/noteProbeExit\("([a-z]+)"/)[1], key, `${id}: reports under the wrong key`);
      reported++;
    }
    // the ledger itself: last exit per fetch, failure and deadline counters
    for (const [id, key] of Object.entries(procs))
      assert.match(text, new RegExp(`property int ${key}ProbeExit: -1`), `${file}: ${key}ProbeExit`);
    assert.match(text, /property int probeFailures: 0/);
    assert.match(text, /property int probeDeadlines: 0/);
    assert.match(text, /if \(code !== 0\)\s*\n?\s*root\.probeFailures\+\+/);
    assert.match(text, /if \(code === 124 \|\| code === 137\)\s*\n?\s*root\.probeDeadlines\+\+/);
  }
  assert.equal(reported, 4, "every Process reports its exit code");
});

test("the radar's loading line never outlives a dead run, and the ⟳ it names does retry", () => {
  const panel = qml("Panel.qml");
  assert.match(panel, /readonly property int radarProbeDeadlineMs: Probe\.DEADLINE_MS\.radar/);
  // the caption: "radar loading…" only while no run has finished (exit -1);
  // a run killed at its deadline says so with the limit; any other failed
  // run says the radar is unavailable — both name a retry that exists.
  const at = panel.indexOf("// \"radar loading…\" only while no run has finished");
  assert.ok(at > 0, "no radar caption comment");
  // The slice ends at the caption's own `textFormat` line — a boundary that
  // does not move with the colour. (It used to end at `muted(0.35)`; when the
  // caption moved to 0.7 for contrast, indexOf returned -1 and the slice
  // silently grew to cover the rest of the file.)
  const end = panel.indexOf("textFormat: Text.PlainText", at);
  assert.ok(end > at, "the caption's textFormat line follows its text");
  const caption = panel.slice(at, end);
  assert.match(caption, /radarProbeExit === -1\s*\n?\s*\?\s*"radar loading…"/);
  assert.match(caption, /radarProbeExit === 124 \|\| root\.radarProbeExit === 137/);
  assert.match(caption, /radarProbeDeadlineMs \/ 1000/);
  assert.match(caption, / s limit — ⟳ retries/);
  assert.match(caption, /"radar unavailable — ⟳ retries"/);
  // a new run is a new start: the caption goes back to loading while it runs
  assert.match(fnBody(panel, "fetchRadar"), /radarProbeExit = -1;/);
  // the claim "⟳ retries": the header's ⟳ click calls fetchRadar(), and the
  // 5-minute timer while open does too.
  assert.match(panel, /id: refreshMouse[\s\S]*?onClicked: \{[\s\S]*?root\.fetchRadar\(\);/);
  assert.match(panel, /triggeredOnStart: true\s*\n\s*onTriggered: root\.fetchRadar\(\)/);
});
