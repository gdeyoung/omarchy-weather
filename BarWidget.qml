import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Networking
import qs.Commons
import qs.Ui
import "Model.js" as Model
import "Probe.js" as Probe

// Bar entry for gdeyoung.weather: weather icon + current temperature for the
// DEVICE location ("here"). Left click opens the tabbed panel (here + pinned
// locations); right click cycles the label mode. Data flows through per-
// location state files written by fetchKey() — the render path never touches
// the network, so bar label and panel can never disagree.
BarWidget {
  id: root

  moduleName: "gdeyoung.weather"

  property var anchorItem: null
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  readonly property color foreground: bar ? bar.foreground : Color.foreground
  readonly property var settingsView: root.settings || {}
  readonly property string barExtra: settingsView.barExtra || "temp"
  readonly property string units: settingsView.units || "imperial"
  readonly property int refreshMin: Math.max(5, parseInt(settingsView.refreshMin, 10) || 15)
  readonly property var pinned: Model.parsePinned(settingsView.pinnedLocations || Model.DEFAULT_PINNED)
  readonly property string stateDir: Quickshell.env("HOME") + "/" + Model.STATE_DIR

  // ---- device location ---------------------------------------------------

  property var omarchyLocation: null

  FileView {
    id: omarchyLocationView
    path: Quickshell.env("HOME") + "/" + Model.OMARCHY_LOCATION
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      root.omarchyLocation = root.parseState(text())
      root.fetchKey("here")
    }
    onLoadFailed: root.omarchyLocation = null
  }

  function parseState(txt) {
    try {
      return txt ? JSON.parse(txt) : null;
    } catch (e) {
      return null;
    }
  }

  // "here" resolves to stored lat,lon; a stored name geocodes first; with no
  // configured location the widget stays a placeholder (no fake data).
  function hereLatLon() {
    var loc = omarchyLocation;
    if (!loc)
      return null;
    if (loc.latitude !== undefined && loc.longitude !== undefined
        && isFinite(Number(loc.latitude)) && isFinite(Number(loc.longitude)))
      return [Number(loc.latitude), Number(loc.longitude)];
    var name = typeof loc === "string" ? loc : loc.name;
    return name ? { name: String(name) } : null;
  }

  // ---- per-location state files (file bus) -------------------------------

  property var wxData: null // "here" data — drives the bar label

  FileView {
    id: hereView
    path: root.stateDir + "/here.json"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.wxData = root.parseState(text())
    onLoadFailed: root.wxData = null
  }

  function stateFile(key) {
    return stateDir + "/" + key + ".json";
  }

  // One run at a time: Quickshell starts a Process only once the previous run
  // exited. While one runs, the next place waits here (the latest request
  // wins) and starts when the run ends. The panel asks `isFetching` and
  // `fetchOutcome` what to say for a tab (v0.4.0).
  property string fetchingKey: ""
  property var fetchQueue: null       // { key, lat, lon } waiting for the run
  property var fetchOutcomes: ({})    // key → "ok" | "failed" | "deadline" | "oversized"
  readonly property bool fetching: fetchProc.running || fetchQueue !== null

  function isFetching(key) {
    return (fetchProc.running && fetchingKey === key)
      || (fetchQueue !== null && fetchQueue.key === key);
  }

  // How the last fetch for a place ended: "" until one has run.
  function fetchOutcome(key) {
    return fetchOutcomes[key] || "";
  }

  function fetchTried(key) {
    return fetchOutcome(key) !== "";
  }

  // One bash pipeline per location: open-meteo forecast + air quality merged
  // into <key>.json with a fetchedAt stamp. Atomic via tmp+mv. Every body is
  // read through `cap` (Model.CAP_PREAMBLE): a body that reaches its budget
  // ends the run with Model.OVERSIZED_EXIT and nothing is written.
  function fetchKey(key, lat, lon) {
    if (key === "here") {
      var ll = hereLatLon();
      if (!ll)
        return;
      if (Object.prototype.toString.call(ll) === "[object Array]") {
        lat = ll[0];
        lon = ll[1];
      } else {
        geocodeThenFetch(ll.name, key);
        return;
      }
    }
    if (lat === undefined || lon === undefined || String(lat) === "" || String(lon) === "")
      return;
    if (fetchProc.running) {
      root.fetchQueue = { key: key, lat: lat, lon: lon };
      return;
    }
    var fUrl = Model.buildForecastUrl(lat, lon, units);
    var aUrl = Model.buildAirUrl(lat, lon);
    var file = stateFile(key);
    var stamp = new Date().toISOString();
    fetchProc.command = Probe.wrap(Probe.DEADLINE_MS.fetch, [
      "bash",
      "-c",
      Model.CAP_PREAMBLE
        + "mkdir -p " + JSON.stringify(stateDir)
        + " ; f=$(" + Model.openMeteoCurl(10) + JSON.stringify(fUrl)
        + " | cap " + Model.BODY_CAP.forecast + ") || exit"
        + " ; a=$(" + Model.openMeteoCurl(10) + JSON.stringify(aUrl)
        + " | cap " + Model.BODY_CAP.air
        + " | jq '.current // {}' 2>/dev/null || echo '{}')"
        + " ; jq -n --argjson f \"$f\" --argjson a \"$a\" --arg s " + JSON.stringify(stamp)
        + " '{forecast: $f, air: $a, fetchedAt: $s}' > " + JSON.stringify(file + ".tmp")
        + " && mv " + JSON.stringify(file + ".tmp") + " " + JSON.stringify(file)
    ]);
    root.fetchingKey = key;
    fetchProc.running = true;
  }

  // The run is over and its exit code is in the ledger: the place it ran for
  // gets its outcome, the next queued place starts.
  function fetchRunEnded() {
    if (!fetchProc.running)
      root.fetchingKey = "";
    var q = root.fetchQueue;
    root.fetchQueue = null;
    if (q && !fetchProc.running)
      root.fetchKey(q.key, q.lat, q.lon);
  }

  property string pendingGeocodeKey: ""

  function geocodeThenFetch(name, key) {
    geocodeProc.command = Probe.wrap(Probe.DEADLINE_MS.geocode, ["bash", "-c",
      Model.CAP_PREAMBLE + Model.openMeteoCurl(8) + JSON.stringify(Model.buildGeocodeUrl(name))
        + " | cap " + Model.BODY_CAP.geocode
        + " | jq -c '{lat: .results[0].latitude, lon: .results[0].longitude}'"]);
    geocodeProc.running = true;
    pendingGeocodeKey = key;
  }

  // ---- probe lifecycle (v0.3.1) -------------------------------------------
  // Every one-shot command runs under a hard deadline (Probe.js). Last exit
  // code per command: 0 = clean, 124/137 = the run hit its deadline, 65 = a
  // body reached its byte cap (v0.4.0). A run that did not exit cleanly
  // leaves the previous state file in place (its output is incomplete and
  // rejected), and `running` clears on process death, so the timer, the panel
  // or the ⟳ that started it simply starts the next.
  property int fetchProbeExit: -1
  property int geocodeProbeExit: -1
  property int probeFailures: 0      // non-zero exits since load
  property int probeDeadlines: 0     // of those, runs killed at their deadline
  property int probeOversized: 0     // of those, runs cut off at a body cap

  function noteProbeExit(which: string, code: int) {
    if (which === "fetch") {
      root.fetchProbeExit = code;
      root.noteFetchOutcome(code);
    } else
      root.geocodeProbeExit = code;
    if (code !== 0)
      root.probeFailures++;
    if (code === 124 || code === 137)
      root.probeDeadlines++;
    if (code === Model.OVERSIZED_EXIT)
      root.probeOversized++;
  }

  function noteFetchOutcome(code) {
    if (root.fetchingKey === "")
      return;
    var next = {};
    for (var k in root.fetchOutcomes)
      next[k] = root.fetchOutcomes[k];
    next[root.fetchingKey] = Model.fetchOutcome(code);
    root.fetchOutcomes = next;
  }

  Process {
    id: fetchProc
    stdout: StdioCollector {}
    stderr: StdioCollector {}
    onExited: function (code) { root.noteProbeExit("fetch", code) }
    onRunningChanged: if (!running) Qt.callLater(root.fetchRunEnded)
  }

  Process {
    id: geocodeProc
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var p = root.parseState(String(text));
        if (p && p.lat !== undefined && root.pendingGeocodeKey !== "")
          root.fetchKey(root.pendingGeocodeKey, p.lat, p.lon);
      }
    }
    stderr: StdioCollector {}
    onExited: function (code) { root.noteProbeExit("geocode", code) }
  }

  Timer {
    id: refreshTimer
    interval: root.refreshMin * 60000
    running: true
    repeat: true
    onTriggered: root.fetchKey("here")
  }

  // The network coming back is the moment "no route" ends (laptop waking,
  // Wi-Fi rejoining): fetch at once instead of waiting for the next tick.
  readonly property bool online: Networking.connectivity === NetworkConnectivity.Full

  // Whether a link that was down has been seen. The widget remembers it so
  // that the link coming back is a regain — but "unknown" is not a loss, and
  // the first "full" of a cold start is not a regain either: the cold start
  // has already fetched.
  property bool linkLossSeen: false

  // The rule in one place: Model.connectivityStep decides, this fetches.
  function connectivityChanged(state) {
    var step = Model.connectivityStep(root.linkLossSeen,
      state === NetworkConnectivity.Full,
      state === NetworkConnectivity.Unknown);
    root.linkLossSeen = step.lossSeen;
    if (step.refetch)
      root.fetchKey("here");
  }

  // The raw state, not the "online" boolean: a derived boolean cannot tell
  // "not found out yet" from "no link".
  Connections {
    target: Networking
    function onConnectivityChanged() {
      root.connectivityChanged(Networking.connectivity);
    }
  }

  Component.onCompleted: {
    omarchyLocationView.reload();
    hereView.reload();
    // A shell that starts while the link is known down has lost it already:
    // the link coming back is a regain.
    var c = Networking.connectivity;
    root.linkLossSeen = c !== NetworkConnectivity.Full && c !== NetworkConnectivity.Unknown;
    // Cold start or cache older than one interval: refresh now; stale data
    // renders meanwhile.
    var stale = true;
    if (root.wxData && root.wxData.fetchedAt) {
      var age = Date.now() - new Date(root.wxData.fetchedAt).getTime();
      stale = !(age >= 0 && age < root.refreshMin * 60000);
    }
    if (stale)
      root.fetchKey("here");
  }

  // ---- label -------------------------------------------------------------

  readonly property var cur: wxData && wxData.forecast ? wxData.forecast.current : null
  readonly property string label: Model.barLabel(barExtra, wxData && wxData.forecast ? wxData.forecast : null)
  readonly property string iconGlyph: cur
    ? Model.glyph(cur.weather_code, cur.is_day === 0 || cur.is_day === false)
    : "🌡️"

  // ---- panel -------------------------------------------------------------

  function injectPanel() {
    var target = panelLoader.item;
    if (!target)
      return;
    if ("bar" in target)
      target.bar = root.bar;
    if ("settings" in target)
      target.settings = root.settings;
    if ("anchorItem" in target)
      target.anchorItem = button;
    if ("hostWidget" in target)
      target.hostWidget = root;
  }

  function togglePanel() {
    if (panelLoader.item && panelLoader.item.toggle)
      panelLoader.item.toggle();
  }

  // Settings are written the way the stock panels write them: the whole
  // entry — its id, every key it already had, the changed keys — handed to
  // the bar's facade, which rewrites the layout entry and saves shell.json.
  // Applied locally first, so the tabs change at once. (v0.4.0: this replaces
  // a `setSetting` call that no shell defines — pinned places and the label
  // mode were never actually saved.)
  function saveSettings(patch) {
    var entry = { id: root.moduleName };
    for (var existing in root.settings)
      if (existing !== "id")
        entry[existing] = root.settings[existing];
    for (var key in patch)
      entry[key] = patch[key];
    root.settings = entry;
    if (bar && bar.shell && typeof bar.shell.updateEntryInline === "function")
      bar.shell.updateEntryInline(root.moduleName, entry);
  }

  function cycleBarMode() {
    root.saveSettings({ barExtra: Model.nextBarMode(barExtra) });
  }

  Loader {
    id: panelLoader
    source: "Panel.qml"
    active: true
    onLoaded: root.injectPanel()
  }

  onBarChanged: injectPanel()
  onSettingsChanged: injectPanel()

  visible: true
  implicitWidth: buttonRow.implicitWidth + 8
  implicitHeight: bar && bar.contentHeight !== undefined ? bar.contentHeight : 24

  Row {
    id: buttonRow
    anchors.centerIn: parent
    spacing: 5

    Text {
      text: root.iconGlyph
      textFormat: Text.PlainText
      font.family: root.fontFamily
      font.pixelSize: Style.font.iconLarge
      anchors.verticalCenter: parent.verticalCenter
    }

    Text {
      text: root.label
      textFormat: Text.PlainText
      visible: root.label !== ""
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
      anchors.verticalCenter: parent.verticalCenter
    }
  }

  MouseArea {
    id: button
    anchors.fill: parent
    hoverEnabled: true
    acceptedButtons: Qt.LeftButton | Qt.RightButton
    onClicked: mouse => {
      if (mouse.button === Qt.RightButton)
        root.cycleBarMode();
      else
        root.togglePanel();
    }
  }
}
