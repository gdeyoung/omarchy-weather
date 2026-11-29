.pragma library
// Probe.js — how the widget starts a one-shot command. Pure JS so the command
// shape and the deadlines are unit-tested without QML (tests/deadline.test.mjs).
//
// v0.3.1, marketplace review #16029: the fetches had no hard deadline, so a
// stalled curl (or anything it spawned) kept its Process "running" forever —
// and Quickshell starts a Process only once the previous run exited (a changed
// `command` applies to the next start, `running = true` on a running Process
// does nothing), so every later refresh was a no-op until a shell restart.
// Every run now goes through timeout(1):
//
//   timeout -k 1 <deadline> bash -c <curl … | jq …>
//
// timeout puts itself and the command in one process group; at the deadline the
// whole group gets SIGTERM, a second later SIGKILL — a stalled curl takes its
// children with it. The run then exits non-zero (124, or 137 after a KILL),
// its partial output is rejected by the existing parsers (nothing is applied,
// the previous state file stays) and `running` clears on process death, so
// the timer, the panel or the ⟳ that started it simply starts the next run.
//
// Deadlines sit above curl's own --max-time, which fires first for a slow
// network; only a real stall meets the outer clock. Measured on the reference
// machine: the forecast pipeline ~650 ms, each single-curl fetch ~500 ms.

var TIMEOUT = "/usr/bin/timeout"
var KILL_AFTER_S = 1

// Milliseconds a run may take before it is terminated.
var DEADLINE_MS = {
  fetch: 25000,    // forecast + air quality → <key>.json — the bar tick; two
                   // sequential curls at --max-time 10 each (20 s worst case)
  geocode: 10000,  // a stored place name → lat,lon, then a fetch; --max-time 8
  search: 10000,   // the [+] tab's city search; --max-time 8
  radar: 10000     // RainViewer frame index, popup only; --max-time 8
}

// [timeout, -k, 1, <seconds>, argv…]. The deadline rounds UP to whole seconds.
function wrap(deadlineMs, argv) {
  var out = [TIMEOUT, "-k", String(KILL_AFTER_S), String(Math.ceil(deadlineMs / 1000))]
  for (var i = 0; i < argv.length; i++) out.push(argv[i])
  return out
}

// A probe script under /bin/bash, its own arguments after the path.
function script(deadlineMs, scriptPath, args) {
  var argv = ["/bin/bash", scriptPath]
  if (args) {
    for (var i = 0; i < args.length; i++) argv.push(args[i])
  }
  return wrap(deadlineMs, argv)
}
