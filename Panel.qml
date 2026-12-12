import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui
import "Model.js" as Model
import "Probe.js" as Probe

// The gdeyoung.weather enlarged dropdown — tabbed: [Here] + pinned locations
// + [+]. "Here" follows the device location and is what the bar shows; every
// tab renders the full panel (hero, details + level bars, remaining-hours
// strip, 7-day, the hour inspector, sun, radar) from its own cached state
// file. The [+] button searches cities via Open-Meteo geocoding and pins them
// into plugin settings, so tabs survive shell restarts (shell.json backup).
//
// v0.4.0: a ✕ on every pinned chip (with a six-second undo), a search field
// that takes the focus and searches as you type, an honest "Updating…" while
// a fetch runs, an hour inspector, radar tiles pinned to one https origin,
// every response body capped, and every outside string rendered as plain text.
Panel {
  id: root

  moduleName: "gdeyoung.weather"
  ipcTarget: "gdeyoung.weather"
  manageIpc: true

  onOpenedChanged: {
    if (opened) {
      activeKey = "here";
      tabView.reload();
      maybeRefreshActive();
    }
  }

  property var anchorItem: null
  property var hostWidget: null

  readonly property color foreground: bar ? bar.foreground : Color.foreground
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  readonly property var settingsView: settings || {}
  readonly property string units: settingsView.units || "imperial"
  readonly property var pinned: Model.parsePinned(settingsView.pinnedLocations || Model.DEFAULT_PINNED)
  readonly property var omarchyLocation: hostWidget && hostWidget.omarchyLocation !== undefined ? hostWidget.omarchyLocation : null
  readonly property string stateDir: Quickshell.env("HOME") + "/" + Model.STATE_DIR

  // Text colour on an active chip — a pill filled with the foreground: the
  // bar's own background, so the name stays legible on the fill.
  readonly property color chipInk: bar && bar.background ? bar.background : Color.bar.background

  // tabs: here first, then pinned
  readonly property var tabs: {
    var t = [{ key: "here", name: Model.locationName(omarchyLocation, "Here"), pinned: false }];
    for (var i = 0; i < pinned.length; i++)
      t.push({ key: pinned[i].key, name: pinned[i].name, pinned: true, lat: pinned[i].lat, lon: pinned[i].lon });
    return t;
  }
  property string activeKey: "here"
  readonly property var activeTab: {
    for (var i = 0; i < tabs.length; i++)
      if (tabs[i].key === activeKey)
        return tabs[i];
    return tabs[0];
  }

  // ---- active tab data (its own file) ------------------------------------

  property var tabData: null

  FileView {
    id: tabView
    path: root.stateDir + "/" + root.activeKey + ".json"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.tabData = root.hostWidget ? root.hostWidget.parseState(text()) : root.parseTab(text())
    onLoadFailed: root.tabData = null
  }

  function parseTab(txt) {
    try {
      return txt ? JSON.parse(txt) : null;
    } catch (e) {
      return null;
    }
  }

  onActiveKeyChanged: {
    tabView.reload();
    maybeRefreshActive();
  }

  function maybeRefreshActive() {
    if (!hostWidget || typeof hostWidget.fetchKey !== "function")
      return;
    var t = activeTab;
    if (!t)
      return;
    var stale = true;
    if (tabData && tabData.fetchedAt) {
      var age = Date.now() - new Date(tabData.fetchedAt).getTime();
      stale = !(age >= 0 && age < 15 * 60000);
    }
    if (stale)
      hostWidget.fetchKey(t.key, t.lat, t.lon);
  }

  readonly property var j: tabData && tabData.forecast ? tabData.forecast : null
  readonly property var air: tabData && tabData.air ? tabData.air : null
  readonly property var cur: j ? j.current : null
  readonly property var daily: j && j.daily ? j.daily : null
  readonly property string todayStr: new Date().toISOString().slice(0, 10)
  readonly property var hours: Model.remainingHours(j, 12)
  readonly property string heroIcon: cur
    ? Model.glyph(cur.weather_code, cur.is_day === 0 || cur.is_day === false)
    : "🌡️"

  function muted(alpha) {
    return Qt.rgba(foreground.r, foreground.g, foreground.b, alpha === undefined ? 0.55 : alpha);
  }

  // Scriptable tab switching (also used for automated verification).
  IpcHandler {
    target: "gdeyoung.weather.tab"
    function switchTab(key: string): void {
      for (var i = 0; i < root.tabs.length; i++) {
        if (root.tabs[i].key === key) {
          root.activeKey = key;
          return;
        }
      }
    }
  }

  // ---- probe lifecycle (v0.3.1) -------------------------------------------
  // Every one-shot command runs under a hard deadline (Probe.js). Last exit
  // code per command: 0 = clean, 124/137 = the run hit its deadline, 65 = a
  // body reached its byte cap (v0.4.0). A run that did not exit cleanly
  // leaves the previous state in place (its output is incomplete and
  // rejected), and `running` clears on process death, so the timer or the ⟳
  // that started it simply starts the next run.
  property int searchProbeExit: -1
  property int radarProbeExit: -1
  readonly property int radarProbeDeadlineMs: Probe.DEADLINE_MS.radar
  property int probeFailures: 0      // non-zero exits since load
  property int probeDeadlines: 0     // of those, runs killed at their deadline
  property int probeOversized: 0     // of those, runs cut off at a body cap

  function noteProbeExit(which: string, code: int) {
    if (which === "search") {
      root.searchProbeExit = code;
      root.searchError = code !== 0;
    } else
      root.radarProbeExit = code;
    if (code !== 0)
      root.probeFailures++;
    if (code === 124 || code === 137)
      root.probeDeadlines++;
    if (code === Model.OVERSIZED_EXIT)
      root.probeOversized++;
  }

  // ---- geocode search (the [+] tab) ---------------------------------------

  property bool searching: false
  property string searchText: ""
  property var searchResults: []
  property string searchQuery: ""     // the text the results on screen belong to
  property string searchPending: ""   // a query that arrived while one ran
  property bool searchError: false
  readonly property bool searchBusy: searchProc.running || searchPending !== ""

  readonly property string searchStatusText: Model.searchStatus({
    text: root.searchText,
    query: root.searchQuery,
    busy: root.searchBusy,
    error: root.searchError,
    results: root.searchResults.length
  })

  // The field takes the focus the moment the search opens (v0.4.0) — one
  // turn later, after the row's visibility binding has made it focusable.
  onSearchingChanged: if (searching) Qt.callLater(function() { searchInput.forceActiveFocus(); })

  function runSearch() {
    var q = String(searchText || "").trim();
    if (q.length < 2)
      return;
    // one search at a time: a keystroke during a run waits for it
    if (searchProc.running) {
      root.searchPending = q;
      return;
    }
    searchProc.command = Probe.wrap(Probe.DEADLINE_MS.search, ["bash", "-c",
      Model.CAP_PREAMBLE + Model.openMeteoCurl(8) + JSON.stringify(Model.buildGeocodeUrl(q))
        + " | cap " + Model.BODY_CAP.geocode
        + " | jq -c '[.results[]? | {name, admin1, country_code, latitude, longitude}]'"]);
    root.searchQuery = q;
    searchProc.running = true;
  }

  // A run ended: if a keystroke arrived while it ran, that search starts now.
  function searchRunEnded() {
    if (searchProc.running)
      return;
    if (root.searchPending !== "") {
      root.searchPending = "";
      root.runSearch();
    }
  }

  function closeSearch() {
    root.searching = false;
    root.searchText = "";
    root.searchResults = [];
    root.searchQuery = "";
    root.searchPending = "";
    root.searchError = false;
  }

  Process {
    id: searchProc
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        try {
          root.searchResults = JSON.parse(text);
        } catch (e) {
          root.searchResults = [];
        }
      }
    }
    stderr: StdioCollector {}
    onExited: function (code) { root.noteProbeExit("search", code) }
    onRunningChanged: if (!running) Qt.callLater(root.searchRunEnded)
  }

  // As you type: 300 ms after the last keystroke (v0.4.0).
  Timer {
    id: searchDebounce
    interval: 300
    onTriggered: root.runSearch()
  }

  // ---- the pinned places ---------------------------------------------------

  // The place a ✕ removed, and where it was — the undo bar's whole state.
  property var removedPlace: null
  property int removedIndex: -1

  function addPinned(place) {
    var list = pinned.slice();
    var name = place.name + (place.admin1 ? " · " + place.admin1 : "");
    list.push({ name: name, lat: place.latitude, lon: place.longitude });
    root.writePinned(list);
    closeSearch();
    var key = Model.slugify(place.name);
    var lat = place.latitude, lon = place.longitude;
    Qt.callLater(function() {
      root.activeKey = key;
      if (root.hostWidget && typeof root.hostWidget.fetchKey === "function")
        root.hostWidget.fetchKey(key, lat, lon);
    });
  }

  // The ✕ on a chip: remove that one place, and offer it back for six
  // seconds. The chip body only switches tabs.
  function removePinned(key) {
    var idx = -1;
    for (var i = 0; i < pinned.length; i++)
      if (pinned[i].key === key)
        idx = i;
    if (idx < 0)
      return;
    root.removedPlace = pinned[idx];
    root.removedIndex = idx;
    root.writePinned(Model.removePinned(pinned, key));
    if (activeKey === key)
      activeKey = "here";
    undoTimer.restart();
  }

  function undoRemove() {
    var place = root.removedPlace;
    if (!place)
      return;
    var r = { place: place, pins: Model.restorePinned(pinned, place, root.removedIndex) };
    root.writePinned(r.pins);
    root.forgetRemoved();
    activeKey = r.place.key;
    if (root.hostWidget && typeof root.hostWidget.fetchKey === "function" && isFinite(Number(r.place.lat)))
      root.hostWidget.fetchKey(r.place.key, r.place.lat, r.place.lon);
  }

  function forgetRemoved() {
    root.removedPlace = null;
    root.removedIndex = -1;
  }

  // Pinned places live in plugin settings; the widget writes them through the
  // bar's settings facade (v0.4.0: `setSetting` was never defined by a shell).
  function writePinned(list) {
    if (root.hostWidget && typeof root.hostWidget.saveSettings === "function")
      root.hostWidget.saveSettings({ pinnedLocations: Model.pinnedSetting(list) });
  }

  Timer {
    id: undoTimer
    interval: 6000
    onTriggered: root.forgetRemoved()
  }

  // ---- the hour inspector (v0.4.0) ----------------------------------------

  // The tapped cell of the hours strip (NOW until you tap one) and the hour
  // it points at in the forecast's own arrays.
  property int hourIndex: 0
  readonly property int selHourIdx: {
    if (hourIndex < 0 || hourIndex >= hours.length)
      return -1;
    var h = hours[hourIndex];
    return h && h.index !== undefined ? Number(h.index) : -1;
  }
  readonly property var hourDetail: Model.hourDetail(root.j, root.selHourIdx, root.units)

  readonly property var inspectorCells: {
    var d = root.hourDetail;
    if (!d)
      return [];
    return [
      { label: "Wind", value: d.wind },
      { label: "Gusts", value: d.gusts },
      { label: "Rain", value: d.rain },
      { label: "Visibility", value: d.visibility },
      { label: "Humidity", value: d.humidity }
    ];
  }

  // ---- inline radar (RainViewer frame + dark basemap tiles) ---------------

  // Active-tab coordinates: pinned tab lat/lon, else the device location.
  readonly property var radarLatLon: {
    var t = activeTab;
    if (t && t.lat !== undefined && isFinite(Number(t.lat)))
      return [Number(t.lat), Number(t.lon)];
    if (omarchyLocation && omarchyLocation.latitude !== undefined
      && isFinite(Number(omarchyLocation.latitude)))
      return [Number(omarchyLocation.latitude), Number(omarchyLocation.longitude)];
    return null;
  }

  // 2×2 tile window at zoom 7 (~500 km square) centered on the point.
  readonly property var radarWin: radarLatLon
    ? Model.radarTileWindow(radarLatLon[0], radarLatLon[1], 7, 2, 2)
    : null

  // The frame the index named, after Model.radarFrame() checked it against
  // the pinned tile origin (v0.4.0): null while no frame may load.
  property var radarFrameInfo: null
  property bool radarFrameRejected: false
  readonly property string radarFrame: radarFrameInfo ? String(radarFrameInfo.path) : ""
  readonly property real radarFrameTime: radarFrameInfo ? Number(radarFrameInfo.time) || 0 : 0

  // The frame index is location-independent; only tile coords change per tab.
  // A new run is a new start: the caption goes back to "loading" while it runs.
  function fetchRadar() {
    radarProbeExit = -1;
    radarFrameRejected = false;
    radarProc.command = Probe.wrap(Probe.DEADLINE_MS.radar, ["bash", "-c",
      Model.CAP_PREAMBLE
        + "curl -fsS --max-time 8 https://api.rainviewer.com/public/weather-maps.json"
        + " | cap " + Model.BODY_CAP.radar
        + " | jq -c '{host: .host, path: (.radar.past[-1].path // \"\"), time: (.radar.past[-1].time // 0)}'"]);
    radarProc.running = true;
  }

  Process {
    id: radarProc
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var r = root.parseTab(text);
        if (!r)
          return;
        // The index supplies the path, never the host: only the pinned
        // RainViewer origin may be loaded, and the caption says so when the
        // answer named anything else (v0.4.0).
        var frame = Model.radarFrame(r.host, r.path, r.time);
        if (!frame) {
          root.radarFrameRejected = true;
          root.radarFrameInfo = null;
          return;
        }
        root.radarFrameRejected = false;
        root.radarFrameInfo = frame;
      }
    }
    stderr: StdioCollector {}
    onExited: function (code) { root.noteProbeExit("radar", code) }
  }

  // Fetch on open and every 5 min while open (frames update ~10 min).
  Timer {
    interval: 5 * 60000
    running: root.opened && !root.searching
    repeat: true
    triggeredOnStart: true
    onTriggered: root.fetchRadar()
  }

  function openRadarWeb() {
    var ll = radarLatLon;
    if (ll)
      Qt.openUrlExternally(Model.radarUrl(ll[0], ll[1]));
  }

  // =========================================================================

  KeyboardPanel {
    id: panel
    anchorItem: root.anchorItem
    owner: root  // framework KeyboardPanel.close() needs owner.close(); a
                 // widget-owner without close() makes it assign open=false
                 // statically, severing the open binding on the first
                 // dismiss-overlay close (panel then wedges until reload).
    bar: root.bar
    open: root.opened
    contentWidth: panel.fittedContentWidth(Style.space(600))
    contentHeight: Math.round(panel.fittedContentHeight(column.implicitHeight))

    focusTarget: keyCatcher

    PanelKeyCatcher {
      id: keyCatcher
      onCloseRequested: root.close()
    }

    Flickable {
      id: flick
      anchors.fill: parent
      contentWidth: width
      contentHeight: column.implicitHeight
      clip: true

      Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        spacing: Style.spacing.panelGap

        // ---- tab row ------------------------------------------------------

        Row {
          id: tabBar
          width: parent.width
          spacing: Style.spacing.sm

          Repeater {
            model: root.tabs

            Rectangle {
              id: tabChip
              required property var modelData
              readonly property var tab: modelData
              readonly property bool isActive: root.activeKey === tab.key
              readonly property bool isPinned: !!(tab && tab.pinned)
              // a pinned chip is wider: room for its own ✕ target
              width: chipRow.implicitWidth + 16 + (isPinned ? 12 : 0)
              height: 26
              radius: 13
              color: isActive ? root.foreground : "transparent"
              border.width: 1
              border.color: isActive ? root.foreground : root.muted(0.35)

              Row {
                id: chipRow
                anchors.left: parent.left
                anchors.leftMargin: 8
                anchors.verticalCenter: parent.verticalCenter
                spacing: 4

                Text {
                  text: tabChip.tab ? tabChip.tab.name : ""
                  textFormat: Text.PlainText
                  color: tabChip.isActive ? root.chipInk : root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.8
                  font.weight: tabChip.isActive ? Font.DemiBold : Font.Normal
                }

                // the close mark: on every pinned chip, and only ever as its
                // own target — the chip body just switches tabs
                Text {
                  id: chipCloseText
                  visible: tabChip.isPinned
                  text: "✕"
                  textFormat: Text.PlainText
                  // a control glyph, not text (WCAG 1.4.11 asks 3:1): 0.55 at
                  // rest, 0.9 under the pointer; on the active chip, 0.75 of
                  // the bar background
                  color: tabChip.isActive
                    ? Qt.alpha(root.chipInk, chipCloseArea.containsMouse ? 1 : 0.75)
                    : root.muted(chipCloseArea.containsMouse ? 0.9 : 0.55)
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.8
                }
              }

              MouseArea {
                id: chipBody
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.activeKey = tabChip.tab.key
              }

              MouseArea {
                id: chipCloseArea
                visible: tabChip.isPinned
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                width: 22
                height: 26
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.removePinned(tabChip.tab.key)
              }
            }
          }

          Rectangle {
            width: 26
            height: 26
            radius: 13
            color: root.searching ? root.foreground : "transparent"
            border.width: 1
            border.color: root.searching ? root.foreground : root.muted(0.35)
            visible: !root.searching

            Text {
              anchors.centerIn: parent
              text: "＋"
              textFormat: Text.PlainText
              color: root.searching ? root.chipInk : root.muted(0.8)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.85
            }

            MouseArea {
              anchors.fill: parent
              cursorShape: Qt.PointingHandCursor
              onClicked: root.searching = true
            }
          }
        }

        // ---- removed: undo for six seconds --------------------------------

        Rectangle {
          width: parent.width
          height: 28
          radius: Style.cornerRadius
          visible: root.removedPlace !== null
          color: Qt.alpha(root.foreground, 0.10)

          Text {
            anchors.left: parent.left
            anchors.leftMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            text: root.removedPlace ? "Removed " + root.removedPlace.name : ""
            textFormat: Text.PlainText
            color: root.muted(0.8)
            font.family: root.fontFamily
            font.pixelSize: Style.font.body * 0.85
          }

          Text {
            id: undoLabel
            anchors.right: parent.right
            anchors.rightMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            text: "Undo"
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.body * 0.85
            font.weight: Font.DemiBold

            MouseArea {
              id: undoMouse
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.undoRemove()
            }
          }
        }

        // ---- search row ---------------------------------------------------

        Column {
          width: parent.width
          visible: root.searching
          spacing: Style.spacing.sm

          Row {
            width: parent.width
            spacing: Style.spacing.sm

            Rectangle {
              width: parent.width - cancelSearch.implicitWidth - Style.spacing.sm
              height: 30
              radius: 6
              color: root.muted(0.08)
              border.width: 1
              border.color: searchInput.activeFocus ? root.foreground : root.muted(0.25)

              // A TextInput has no rich-text mode (no textFormat property at
              // all): what the user types is all it can ever show.
              TextInput {
                id: searchInput
                anchors.fill: parent
                anchors.margins: 6
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.body * 0.9
                verticalAlignment: TextInput.AlignVCenter
                clip: true
                text: root.searchText
                onTextChanged: {
                  root.searchText = text;
                  searchDebounce.restart();
                }
                onAccepted: root.runSearch()
                Keys.onEscapePressed: root.closeSearch()

                Text {
                  visible: !searchInput.text
                  text: "Search city…"
                  textFormat: Text.PlainText
                  color: root.muted(0.7)
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.9
                }
              }
            }

            Text {
              id: cancelSearch
              text: "✕ close"
              color: root.muted(0.8)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.8
              anchors.verticalCenter: parent.verticalCenter

              MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: root.closeSearch()
              }
            }
          }

          Text {
            visible: root.searchStatusText !== ""
            text: root.searchStatusText
            textFormat: Text.PlainText
            color: root.muted(0.7)
            font.family: root.fontFamily
            font.pixelSize: Style.font.body * 0.85
          }

          Repeater {
            model: root.searchResults

            Rectangle {
              width: parent.width
              height: 30
              radius: 6
              color: resultMouse.containsMouse ? root.muted(0.12) : "transparent"
              required property var modelData
              readonly property var place: modelData

              Row {
                anchors.verticalCenter: parent.verticalCenter
                anchors.left: parent.left
                anchors.leftMargin: 8
                spacing: 6

                Text {
                  text: place ? place.name : ""
                  textFormat: Text.PlainText
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.85
                  font.weight: Font.DemiBold
                }
                Text {
                  text: place ? [place.admin1, place.country_code].filter(Boolean).join(", ") : ""
                  textFormat: Text.PlainText
                  color: root.muted(0.7)
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.8
                }
              }

              MouseArea {
                id: resultMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.addPinned(place)
              }
            }
          }
        }

        // ---- header: place · updated · radar · refresh ---------------------

        Item {
          width: parent.width
          implicitHeight: headerLeft.implicitHeight
          visible: !root.searching

          Row {
            id: headerLeft
            anchors.left: parent.left
            spacing: 8

            Text {
              text: root.activeTab ? root.activeTab.name : ""
              textFormat: Text.PlainText
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 1.05
              font.weight: Font.DemiBold
              anchors.verticalCenter: parent.verticalCenter
            }

            Text {
              text: root.tabFetchStatus
              textFormat: Text.PlainText
              color: root.muted(0.7)
              visible: root.tabFetchStatus !== ""
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.9
              anchors.verticalCenter: parent.verticalCenter
            }
          }

          Row {
            anchors.right: parent.right
            spacing: 8

            Text {
              text: root.tabFetching
                ? "Updating…"
                : (root.tabData && root.tabData.fetchedAt ? "updated " + Model.relativeAge(root.tabData.fetchedAt) : "")
              textFormat: Text.PlainText
              color: root.tabFetching && root.cur ? root.foreground : root.muted(0.75)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.82
              anchors.verticalCenter: parent.verticalCenter
            }

            Text {
              text: "Radar ↗"
              textFormat: Text.PlainText
              color: radarMouse.containsMouse ? root.foreground : root.muted(0.8)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.82
              anchors.verticalCenter: parent.verticalCenter

              MouseArea {
                id: radarMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.openRadarWeb()
              }
            }

            Text {
              text: "⟳"
              textFormat: Text.PlainText
              color: refreshMouse.containsMouse ? root.foreground : root.muted(0.8)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              anchors.verticalCenter: parent.verticalCenter

              MouseArea {
                id: refreshMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                  var t = root.activeTab;
                  if (t && root.hostWidget)
                    root.hostWidget.fetchKey(t.key, t.lat, t.lon);
                  root.fetchRadar();
                }
              }
            }
          }
        }

        // ---- hero ----------------------------------------------------------

        Row {
          spacing: Style.spacing.xl
          visible: !root.searching

          Text {
            text: root.heroIcon
            textFormat: Text.PlainText
            font.family: root.fontFamily
            font.pixelSize: Style.font.body * 3.4
            anchors.verticalCenter: parent.verticalCenter
          }

          Column {
            spacing: 2
            anchors.verticalCenter: parent.verticalCenter

            Text {
              text: root.cur ? Model.temp(root.cur.temperature_2m) : "--°"
              textFormat: Text.PlainText
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 3.2
              font.weight: Font.DemiBold
            }

            Text {
              text: root.cur ? Model.condText(root.cur.weather_code) : ""
              textFormat: Text.PlainText
              color: root.muted(0.75)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 1.05
            }
          }

          Column {
            spacing: 2
            anchors.verticalCenter: parent.verticalCenter

            Text {
              text: root.cur ? "Feels " + Model.temp(root.cur.apparent_temperature) : ""
              textFormat: Text.PlainText
              color: root.muted(0.75)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.95
            }

            Text {
              text: root.daily && root.daily.temperature_2m_max
                ? "H " + Model.temp(root.daily.temperature_2m_max[0]) + "  L " + Model.temp(root.daily.temperature_2m_min[0])
                : ""
              textFormat: Text.PlainText
              color: root.muted(0.75)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.95
            }
          }
        }

        PanelSeparator { visible: !root.searching }

        // ---- details grid with level bars -----------------------------------

        PanelSectionHeader { text: "Details"; visible: !root.searching }

        Grid {
          width: parent.width
          columns: 4
          columnSpacing: Style.spacing.md
          rowSpacing: Style.spacing.md
          visible: !root.searching

          Repeater {
            model: root.detailCells

            Column {
              spacing: 1
              required property var modelData
              readonly property var cell: modelData

              Text {
                text: cell && cell.label ? cell.label : ""
                textFormat: Text.PlainText
                color: root.muted(0.7)
                font.family: root.fontFamily
                font.pixelSize: Style.font.body * 0.78
              }
              Text {
                text: cell && cell.value ? cell.value : ""
                textFormat: Text.PlainText
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.body * 0.98
                font.weight: Font.DemiBold
                elide: Text.ElideRight
                width: (parent.parent ? parent.parent.width : 200) / 4 - Style.spacing.md
              }
              Rectangle {
                visible: cell && cell.level !== undefined && cell.level >= 0
                width: (parent.parent ? parent.parent.width : 200) / 4 - Style.spacing.md
                height: 3
                radius: 1.5
                color: root.muted(0.2)
                Rectangle {
                  anchors.left: parent.left
                  anchors.top: parent.top
                  anchors.bottom: parent.bottom
                  width: parent.width * Math.max(0, Math.min(1, (cell ? Number(cell.level) : 0)))
                  radius: 1.5
                  color: root.foreground
                }
              }
            }
          }
        }

        PanelSeparator { visible: !root.searching }

        // ---- remaining hours strip ------------------------------------------

        PanelSectionHeader { text: "Next hours"; visible: !root.searching }

        Row {
          id: hoursRow
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.leftMargin: Style.spacing.md
          anchors.rightMargin: Style.spacing.md
          spacing: 4
          visible: !root.searching

          Repeater {
            model: root.hours

            Rectangle {
              id: hourCell
              required property var modelData
              required property int index
              readonly property var h: modelData
              readonly property bool chosen: root.hourIndex === hourCell.index
              // flex: divide the row width evenly across the hour cells
              width: (parent.width - (Math.max(1, root.hours.length) - 1) * hoursRow.spacing) / Math.max(1, root.hours.length)
              height: hoursCol.implicitHeight + 8
              radius: Style.cornerRadius
              color: chosen ? Qt.alpha(root.foreground, 0.10) : "transparent"

              Column {
                id: hoursCol
                anchors.centerIn: parent
                spacing: 1

                Text {
                  text: h && h.isNow ? "NOW" : Model.hourLabel(h ? h.time : "")
                  textFormat: Text.PlainText
                  color: hourCell.chosen || (h && h.isNow) ? root.foreground : root.muted(0.7)
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.75
                  font.weight: hourCell.chosen || (h && h.isNow) ? Font.DemiBold : Font.Normal
                  anchors.horizontalCenter: parent.horizontalCenter
                }
                Text {
                  text: h ? Model.glyph(h.code, false) : ""
                  textFormat: Text.PlainText
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 1.15
                  anchors.horizontalCenter: parent.horizontalCenter
                }
                Text {
                  text: h ? Model.temp(h.temp) : ""
                  textFormat: Text.PlainText
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.85
                  font.weight: hourCell.chosen ? Font.DemiBold : Font.Normal
                  anchors.horizontalCenter: parent.horizontalCenter
                }
                Text {
                  text: h && Number(h.pop) >= 20 ? "💧" + h.pop + "%" : ""
                  textFormat: Text.PlainText
                  color: root.muted(0.7)
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.7
                  anchors.horizontalCenter: parent.horizontalCenter
                }
              }

              MouseArea {
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.hourIndex = hourCell.index
              }
            }
          }
        }

        PanelSeparator { visible: !root.searching }

        // ---- 7-day + radar side by side --------------------------------------

        Row {
          id: forecastRow
          width: parent.width
          spacing: Style.spacing.lg
          visible: !root.searching

          Column {
            id: dailyCol
            width: parent.width - radarCol.width - forecastRow.spacing
            spacing: Style.spacing.sm

            PanelSectionHeader { text: "7-Day Forecast" }

            Repeater {
              model: root.daily && root.daily.time ? root.daily.time : []

              Row {
                width: parent.width
                spacing: 10
                required property var modelData
                required property int index
                readonly property int dayIndex: index
                property string dateStr: modelData

                Text {
                  text: dateStr === root.todayStr ? "Today" : Model.shortDay(dateStr)
                  textFormat: Text.PlainText
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.92
                  font.weight: dateStr === root.todayStr ? Font.DemiBold : Font.Normal
                  width: 52
                  anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                  text: root.daily && root.daily.weather_code ? Model.glyph(root.daily.weather_code[dayIndex], false) : ""
                  textFormat: Text.PlainText
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 1.1
                  anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                  text: root.daily && root.daily.temperature_2m_max ? Model.temp(root.daily.temperature_2m_max[dayIndex]) : ""
                  textFormat: Text.PlainText
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.92
                  font.weight: Font.DemiBold
                  anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                  text: root.daily && root.daily.temperature_2m_min ? Model.temp(root.daily.temperature_2m_min[dayIndex]) : ""
                  textFormat: Text.PlainText
                  color: root.muted(0.7)
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.92
                  anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                  text: root.daily && root.daily.weather_code ? Model.condText(root.daily.weather_code[dayIndex]) : ""
                  textFormat: Text.PlainText
                  color: root.muted(0.7)
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body * 0.82
                  elide: Text.ElideRight
                  width: parent.width - 160
                  anchors.verticalCenter: parent.verticalCenter
                }
              }
            }

            // ---- hour inspector (v0.4.0): the tapped hour, under the list ----

            Rectangle {
              id: inspector
              width: parent.width
              height: inspectorCol.implicitHeight + Style.space(20)
              visible: root.selHourIdx >= 0
              radius: Style.cornerRadius
              color: Qt.alpha(root.foreground, 0.06)

              Column {
                id: inspectorCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Style.space(10)
                spacing: Style.space(4)

                Row {
                  spacing: 6

                  Text {
                    text: root.hourDetail ? root.hourDetail.time + " · " + root.hourDetail.day : ""
                    textFormat: Text.PlainText
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.body * 0.95
                    font.weight: Font.DemiBold
                  }

                  Text {
                    text: root.hourDetail ? root.hourDetail.glyph + " " + root.hourDetail.condition : ""
                    textFormat: Text.PlainText
                    color: root.muted(0.75)
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.body * 0.95
                  }
                }

                Row {
                  spacing: 8

                  Text {
                    text: root.hourDetail ? root.hourDetail.temp : "—"
                    textFormat: Text.PlainText
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.body * 1.3
                    font.weight: Font.DemiBold
                  }

                  Text {
                    text: root.hourDetail && root.hourDetail.feels !== "—" ? "feels " + root.hourDetail.feels : ""
                    textFormat: Text.PlainText
                    color: root.muted(0.75)
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.body * 0.95
                    anchors.bottom: parent.bottom
                  }
                }

                Grid {
                  width: parent.width
                  columns: 3
                  columnSpacing: Style.spacing.md
                  rowSpacing: Style.spacing.sm

                  Repeater {
                    model: root.inspectorCells

                    Column {
                      spacing: 1
                      required property var modelData
                      readonly property var cell: modelData

                      Text {
                        text: cell ? cell.label : ""
                        textFormat: Text.PlainText
                        color: root.muted(0.7)
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body * 0.78
                      }
                      Text {
                        text: cell ? cell.value : ""
                        textFormat: Text.PlainText
                        color: root.foreground
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body * 0.92
                        font.weight: Font.DemiBold
                      }
                    }
                  }
                }
              }
            }
          }

          Column {
            id: radarCol
            width: Math.round(Math.min(forecastRow.width * 0.42, Style.space(258)) / 2) * 2
            spacing: Style.spacing.xs

            PanelSectionHeader { text: "Radar" }

            Item {
              id: radarMap
              width: radarCol.width
              height: width
              visible: root.radarWin !== null
              clip: true

              // exact point position as pixel fractions of the window
              readonly property real mx: root.radarWin ? (width / root.radarWin.cols) * root.radarWin.px : 0
              readonly property real my: root.radarWin ? (height / root.radarWin.rows) * root.radarWin.py : 0

              Repeater {
                model: root.radarWin ? root.radarWin.cols * root.radarWin.rows : 0

                Item {
                  id: cellItem
                  required property int index
                  readonly property int col: cellItem.index % 2
                  readonly property int rowIdx: Math.floor(cellItem.index / 2)
                  x: col * radarMap.width / 2
                  y: rowIdx * radarMap.height / 2
                  // +1 overlap on the top/left cell hides sub-pixel seams
                  width: radarMap.width / 2 + (col === 0 ? 1 : 0)
                  height: radarMap.height / 2 + (rowIdx === 0 ? 1 : 0)

                  Image {
                    anchors.fill: parent
                    source: root.radarWin
                      ? Model.radarBaseTileUrl(root.radarWin.z, root.radarWin.x0 + col, root.radarWin.y0 + rowIdx)
                      : ""
                    fillMode: Image.PreserveAspectCrop
                    asynchronous: true
                  }
                  Image {
                    anchors.fill: parent
                    visible: root.radarFrame !== ""
                    source: root.radarWin
                      ? Model.radarFrameTileUrl(root.radarFrameInfo, root.radarWin.z,
                          root.radarWin.x0 + col, root.radarWin.y0 + rowIdx)
                      : ""
                    fillMode: Image.PreserveAspectCrop
                    asynchronous: true
                    cache: false
                  }
                  // labels sit above radar echoes so cities stay readable
                  Image {
                    anchors.fill: parent
                    source: root.radarWin
                      ? Model.radarLabelTileUrl(root.radarWin.z, root.radarWin.x0 + col, root.radarWin.y0 + rowIdx)
                      : ""
                    fillMode: Image.PreserveAspectCrop
                    asynchronous: true
                  }
                }
              }

              // location marker: ring + dot on the exact point
              Rectangle {
                x: radarMap.mx - 5
                y: radarMap.my - 5
                width: 10
                height: 10
                radius: 5
                color: "transparent"
                border.width: 1.5
                border.color: root.foreground
              }
              Rectangle {
                x: radarMap.mx - 1.5
                y: radarMap.my - 1.5
                width: 3
                height: 3
                radius: 1.5
                color: root.foreground
              }

              MouseArea {
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.openRadarWeb()
              }
            }

            Text {
              visible: root.radarWin === null
              text: "no location for radar"
              textFormat: Text.PlainText
              color: root.muted(0.7)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.8
            }

            Text {
              // "radar loading…" only while no run has finished (v0.3.1): a run
              // killed at its deadline — or one that failed — says so instead,
              // and names a retry that exists (⟳, and the 5-minute timer).
              text: root.radarFrame
                ? (root.radarFrameTime
                    ? Model.relativeAge(new Date(root.radarFrameTime * 1000).toISOString()) + " · "
                    : "")
                  + "© Esri · RainViewer"
                : root.radarProbeExit === -1
                  ? "radar loading…"
                  : root.radarFrameRejected
                    ? "radar frame from an unexpected host — ignored"
                    : (root.radarProbeExit === 124 || root.radarProbeExit === 137)
                      ? "radar hit its " + (root.radarProbeDeadlineMs / 1000) + " s limit — ⟳ retries"
                      : root.radarProbeExit === Model.OVERSIZED_EXIT
                        ? "radar answer too large — ⟳ retries"
                        : "radar unavailable — ⟳ retries"
              textFormat: Text.PlainText
              color: root.muted(0.7)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body * 0.68
            }
          }
        }

        PanelSeparator { visible: !root.searching }

        // ---- sun + credit ------------------------------------------------------

        Row {
          width: parent.width
          spacing: Style.spacing.xl
          visible: !root.searching

          Text {
            text: root.daily && root.daily.sunrise ? "🌅 Sunrise " + String(root.daily.sunrise[0]).slice(11, 16) : "🌅 --"
            textFormat: Text.PlainText
            color: root.muted(0.75)
            font.family: root.fontFamily
            font.pixelSize: Style.font.body * 0.92
          }
          Text {
            text: root.daily && root.daily.sunset ? "🌇 Sunset " + String(root.daily.sunset[0]).slice(11, 16) : "🌇 --"
            textFormat: Text.PlainText
            color: root.muted(0.75)
            font.family: root.fontFamily
            font.pixelSize: Style.font.body * 0.92
          }
          Text {
            text: root.daily && root.daily.sunrise ? "☀ " + Model.daylightLength(root.daily.sunrise[0], root.daily.sunset[0]) : ""
            textFormat: Text.PlainText
            color: root.muted(0.75)
            font.family: root.fontFamily
            font.pixelSize: Style.font.body * 0.92
          }
        }

        Text {
          text: "Open-Meteo · bar follows this device · ✕ removes a pinned place"
          textFormat: Text.PlainText
          color: root.muted(0.7)
          font.family: root.fontFamily
          font.pixelSize: Style.font.body * 0.72
          visible: !root.searching
        }
      }
    }
  }

  // What the panel says about the active tab's forecast (v0.4.0): "Updating
  // forecast…" while its fetch runs, otherwise why the last one failed.
  readonly property bool tabFetching: hostWidget && typeof hostWidget.isFetching === "function"
    ? hostWidget.isFetching(activeKey) : false
  readonly property string tabFetchOutcome: hostWidget && typeof hostWidget.fetchOutcome === "function"
    ? hostWidget.fetchOutcome(activeKey) : ""
  readonly property string tabFetchStatus: Model.forecastStatus(root.cur !== null, root.tabFetching,
    root.tabFetchOutcome === "failed", root.tabFetchOutcome)

  // Details grid data — level bars where a 0..1 ratio exists.
  readonly property var detailCells: {
    var c = root.cur;
    var cells = [];
    var us = root.units !== "metric";
    function add(label, value, level) { cells.push({ label: label, value: value, level: level }); }
    if (!c)
      return cells;
    add("Wind", Model.windDir(c.wind_direction_10m) + " " + Math.round(Number(c.wind_speed_10m)) + (us ? " mph" : " km/h"));
    add("Gusts", Number(c.wind_gusts_10m) > 0 ? Math.round(Number(c.wind_gusts_10m)) + (us ? " mph" : " km/h") : "—");
    add("Humidity", Math.round(Number(c.relative_humidity_2m)) + "%", Number(c.relative_humidity_2m) / 100);
    add("Pressure", Math.round(Number(c.surface_pressure)) + " hPa");
    add("UV", Math.round(Number(c.uv_index) * 10) / 10 + " " + Model.uvCategory(c.uv_index), Math.min(1, Number(c.uv_index) / 11));
    add("Dew pt", Model.temp(c.dew_point_2m));
    if (root.air && root.air.us_aqi !== undefined)
      add("AQI", Math.round(Number(root.air.us_aqi)) + " " + Model.aqiCategory(root.air.us_aqi), Math.min(1, Number(root.air.us_aqi) / 300));
    if (root.hours.length > 0 && root.hours[0].pop !== undefined)
      add("Rain now", root.hours[0].pop + "%", Number(root.hours[0].pop) / 100);
    return cells;
  }
}
