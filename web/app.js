import init, {
  add_stop_json,
  add_stop_photo_json,
  compute_stats_json,
  decode_share_token,
  default_journey_json,
  encode_share_token,
  remove_stop_json,
  remove_stop_photo_json,
  update_stop_coords_json,
  update_stop_travel_json,
} from "./pkg/backpacker.js";

const STORAGE_KEY = "backpacker.journey.v1";
const el = (id) => document.getElementById(id);

const TRAVEL_MODES = {
  plane: { label: "Plane", icon: "✈️", color: "#38bdf8", dashArray: "8 8", weight: 2.6, curved: true },
  train: { label: "Train", icon: "🚆", color: "#a78bfa", dashArray: "10 4", weight: 3.2, curved: false },
  bus: { label: "Bus", icon: "🚌", color: "#fb923c", dashArray: "5 5", weight: 3, curved: false },
  ferry: { label: "Ferry", icon: "⛴️", color: "#2dd4bf", dashArray: "2 6", weight: 3, curved: true },
  car: { label: "Car / Van", icon: "🚗", color: "#facc15", dashArray: null, weight: 2.8, curved: false },
  hike: { label: "Walk / Hike", icon: "🥾", color: "#4ade80", dashArray: "3 5", weight: 2.8, curved: false },
  default: { label: "Route", icon: "➡️", color: "#94a3b8", dashArray: "6 6", weight: 2.2, curved: false },
};

let journeyJson = "";
let selectedStopId = null;
let pickingMode = false;
let assigningStopId = null;
let previewCoords = null;
let statusTimer = null;
let lightboxContext = null;

// Leaflet state (OpenStreetMap only)
let leafletMap = null;
let routeLayerGroup = null;
let previewMarker = null;
const markerById = new Map();
let hasAutoFitted = false;

function setStatus(msg) {
  const toast = el("status-msg");
  toast.textContent = msg;
  toast.classList.toggle("visible", Boolean(msg));
  clearTimeout(statusTimer);
  if (msg) {
    statusTimer = setTimeout(() => {
      toast.classList.remove("visible");
    }, 3800);
  }
}

function saveLocal() {
  localStorage.setItem(STORAGE_KEY, journeyJson);
}

function escapeHtml(str) {
  return String(str).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function hasCoords(stop) {
  return (
    typeof stop.lat === "number" &&
    Number.isFinite(stop.lat) &&
    typeof stop.lon === "number" &&
    Number.isFinite(stop.lon)
  );
}

function haversineKm(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const r = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}

function getTravelStyle(mode) {
  return TRAVEL_MODES[mode] || TRAVEL_MODES.default;
}

function validateGooglePhotoUrlClient(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: "" };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return { ok: false, error: "Google Photos URL must start with https://" };
    }
    const host = parsed.hostname.toLowerCase();
    const isGooglePhotoHost =
      host === "photos.google.com" ||
      host === "photos.app.goo.gl" ||
      /^lh\d+\.googleusercontent\.com$/.test(host);
    if (!isGooglePhotoHost) {
      return {
        ok: false,
        error: "Only Google Photos URLs (photos.google.com, photos.app.goo.gl, or lh3.googleusercontent.com) are allowed.",
      };
    }
    return { ok: true, value: trimmed };
  } catch {
    return { ok: false, error: "Enter a valid https:// Google Photos URL." };
  }
}

function buildLegGeometry(a, b, curved) {
  if (!curved) {
    return {
      points: [
        [a.lat, a.lon],
        [b.lat, b.lon],
      ],
      midpoint: [(a.lat + b.lat) / 2, (a.lon + b.lon) / 2],
    };
  }

  const dLat = b.lat - a.lat;
  const dLon = b.lon - a.lon;
  const dist = Math.hypot(dLat, dLon);
  const offset = Math.min(22, dist * 0.22);
  const ctrlLat = Math.max(-82, Math.min(82, (a.lat + b.lat) / 2 + offset));
  const ctrlLon = (a.lon + b.lon) / 2;

  const points = [];
  const steps = 28;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const inv = 1 - t;
    const lat = inv * inv * a.lat + 2 * inv * t * ctrlLat + t * t * b.lat;
    const lon = inv * inv * a.lon + 2 * inv * t * ctrlLon + t * t * b.lon;
    points.push([lat, lon]);
  }
  const mid = points[Math.floor(steps / 2)];
  return { points, midpoint: mid };
}

function loadInitialJourney() {
  const hash = location.hash;
  if (hash.startsWith("#j=")) {
    try {
      const decoded = decode_share_token(hash.slice(3));
      setStatus("Loaded shared journey from URL.");
      return decoded;
    } catch {
      setStatus("Could not decode shared URL; loaded local journey.");
    }
  }
  const saved = localStorage.getItem(STORAGE_KEY);
  if (!saved || isOriginalSampleJourney(saved)) return default_journey_json();
  return updateVerifiedPhotoStops(saved);
}

function updateVerifiedPhotoStops(raw) {
  try {
    const journey = JSON.parse(raw);
    const singapore = journey.stops.find(
      (stop) =>
        stop.name === "Singapore" &&
        stop.country === "Singapore" &&
        stop.date === "" &&
        stop.notes === "Visit reported by traveler; date not present in the provided flight records." &&
        stop.route_break_before === true
    );
    if (singapore) {
      singapore.date = "2025-02-01";
      singapore.notes = "Jewel Changi Airport, identified in a Google Photos image dated Feb 1, 2025.";
      return JSON.stringify(journey);
    }
  } catch {
    return raw;
  }
  return raw;
}

function isOriginalSampleJourney(raw) {
  const sampleStops = [
    ["Lisbon", "city", "Portugal", "2026-03-14", "Alfama hills, tram 28, and ocean breeze before flying south.", 38.7223, -9.1393, null],
    ["Marrakech", "city", "Morocco", "2026-03-21", "Medina souks and Atlas Mountain trailhead.", 31.6295, -7.9811, "plane"],
    ["Chefchaouen", "town", "Morocco", "2026-03-26", "Overnight coach through the Rif Mountains to the blue pearl.", 35.1688, -5.2636, "bus"],
    ["Cusco", "city", "Peru", "2026-04-02", "Acclimatized and stocked up on trail gear.", -13.5319, -71.9675, "plane"],
    ["Ollantaytambo", "town", "Peru", "2026-04-05", "Inca terraces and early morning train to Machu Picchu.", -13.2584, -72.2633, "train"],
    ["Ella", "town", "Sri Lanka", "2026-05-18", "Tea plantations, Nine Arch Bridge, and misty morning hikes.", 6.8667, 81.0466, "plane"],
    ["Kyoto", "city", "Japan", "2026-06-04", "Bamboo groves, shrine trails, and overnight hostels.", 35.0116, 135.7681, "plane"],
  ];

  try {
    const journey = JSON.parse(raw);
    return (
      Object.keys(journey).sort().join(",") === "next_id,stops,title,traveler" &&
      journey.title === "World Backpacker Trail" &&
      journey.traveler === "Alex" &&
      journey.next_id === 8 &&
      Array.isArray(journey.stops) &&
      journey.stops.length === sampleStops.length &&
      journey.stops.every((stop, index) => {
        const [name, kind, country, date, notes, lat, lon, travelMode] = sampleStops[index];
        const stopKeys = Object.keys(stop).sort().join(",");
        return (
          (stopKeys === "country,date,id,kind,lat,lon,name,notes,photo_urls,travel_mode" ||
            stopKeys === "country,date,id,kind,lat,lon,name,notes,photo_urls,route_break_before,travel_mode") &&
          stop.id === index + 1 &&
          stop.name === name &&
          stop.kind === kind &&
          stop.country === country &&
          stop.date === date &&
          stop.notes === notes &&
          stop.lat === lat &&
          stop.lon === lon &&
          (stop.travel_mode ?? null) === travelMode &&
          Array.isArray(stop.photo_urls) &&
          stop.photo_urls.length === 0 &&
          stop.route_break_before !== true
        );
      })
    );
  } catch {
    return false;
  }
}

function switchTab(tab) {
  const tabs = ["stops", "add", "photos"];
  tabs.forEach((name) => {
    const active = name === tab;
    el(`tab-${name}`).classList.toggle("active", active);
    el(`tab-${name}`).setAttribute("aria-selected", String(active));
    el(`panel-${name}`).classList.toggle("active", active);
  });
}

function setPickingMode(active, stopToAssign = null) {
  pickingMode = active;
  assigningStopId = active ? stopToAssign : null;
  el("pick-pin-btn").classList.toggle("active", active);
  document.querySelector(".map-stage").classList.toggle("picking-mode", active);
  if (active && stopToAssign === null) {
    setStatus("Click anywhere on OpenStreetMap to pick coordinates.");
  }
}

function createPinIcon(label, kind, isSelected = false, isPreview = false) {
  const classes = ["map-pin", `kind-${kind}`];
  if (isSelected) classes.push("selected");
  if (isPreview) classes.push("preview");
  return window.L.divIcon({
    className: "pin-wrapper",
    html: `<div class="${classes.join(" ")}"><div class="map-pin-head"><span>${escapeHtml(label)}</span></div></div>`,
    iconSize: [30, 38],
    iconAnchor: [15, 38],
    popupAnchor: [0, -34],
  });
}

function createTravelBadgeIcon(style) {
  return window.L.divIcon({
    className: "travel-badge-wrapper",
    html: `<div class="travel-link-badge" style="border-color:${style.color}" title="${escapeHtml(style.label)}">${style.icon}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

function buildPopupHtml(stop, index) {
  const photos = Array.isArray(stop.photo_urls) ? stop.photo_urls : [];
  const thumbs = photos.length
    ? `<div class="pin-popup-thumbs">${photos
        .map(
          (url, pIdx) =>
            `<img src="${escapeHtml(url)}" referrerpolicy="no-referrer" alt="${escapeHtml(stop.name)} photo" data-popup-photo="${stop.id}:${pIdx}" />`
        )
        .join("")}</div>`
    : "";

  return `
    <div class="pin-popup">
      <div class="pin-popup-head">
        <span class="pin-popup-title">${index}. ${escapeHtml(stop.name)}</span>
        <span class="badge ${escapeHtml(stop.kind)}">${escapeHtml(stop.kind)}</span>
      </div>
      <div class="pin-popup-meta">${escapeHtml(stop.country)} · ${escapeHtml(stop.date)}</div>
      <div class="pin-popup-coords">${stop.lat.toFixed(4)}, ${stop.lon.toFixed(4)}</div>
      ${stop.notes ? `<p class="pin-popup-notes">${escapeHtml(stop.notes)}</p>` : ""}
      ${thumbs}
    </div>
  `;
}

function initLeafletMap() {
  if (typeof window.L === "undefined") {
    return false;
  }

  leafletMap = window.L.map("global-map", {
    center: [20, 10],
    zoom: 2,
    minZoom: 2,
    maxZoom: 18,
    worldCopyJump: true,
    zoomControl: true,
  });

  window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  }).addTo(leafletMap);

  routeLayerGroup = window.L.layerGroup().addTo(leafletMap);

  leafletMap.on("click", (e) => {
    const isAddTabActive = el("panel-add").classList.contains("active");
    if (!pickingMode && !isAddTabActive) return;
    handleMapCoordinatePick(e.latlng.lat, e.latlng.lng);
  });

  leafletMap.on("popupopen", (ev) => {
    const popupEl = ev.popup.getElement();
    if (!popupEl) return;
    popupEl.querySelectorAll("[data-popup-photo]").forEach((img) => {
      img.addEventListener("error", () => {
        img.replaceWith(
          Object.assign(document.createElement("span"), {
            className: "stop-mini-badge",
            textContent: "Google Photo",
          })
        );
      });
      img.addEventListener("click", () => {
        const [stopIdStr, idxStr] = img.dataset.popupPhoto.split(":");
        openLightboxForStopPhoto(Number(stopIdStr), Number(idxStr));
      });
    });
  });

  return true;
}

function handleMapCoordinatePick(rawLat, rawLon) {
  const lat = Math.max(-85, Math.min(85, Number(rawLat.toFixed(4))));
  const lon = ((((rawLon + 180) % 360) + 360) % 360) - 180;
  const normalizedLon = Number(lon.toFixed(4));

  if (assigningStopId !== null) {
    const targetId = assigningStopId;
    journeyJson = update_stop_coords_json(journeyJson, BigInt(targetId), lat, normalizedLon);
    selectedStopId = targetId;
    setPickingMode(false, null);
    saveLocal();
    render({ fitToPins: false });
    focusStopOnMap(targetId);
    setStatus(`Pinned stop at ${lat.toFixed(2)}, ${normalizedLon.toFixed(2)}.`);
    return;
  }

  previewCoords = { lat, lon: normalizedLon };
  el("stop-lat-input").value = String(lat);
  el("stop-lon-input").value = String(normalizedLon);
  switchTab("add");
  renderPreviewMarker();
  if (!leafletMap) {
    renderFallbackSvgMap(JSON.parse(journeyJson).stops);
  }
  setStatus(`Selected ${lat.toFixed(2)}, ${normalizedLon.toFixed(2)} for new stop.`);
}

function renderPreviewMarker() {
  if (!leafletMap) return;
  if (previewMarker) {
    leafletMap.removeLayer(previewMarker);
    previewMarker = null;
  }
  if (!previewCoords) return;

  previewMarker = window.L.marker([previewCoords.lat, previewCoords.lon], {
    icon: createPinIcon("+", "city", true, true),
    draggable: true,
  }).addTo(leafletMap);

  previewMarker.bindTooltip("New stop location (drag to adjust)", { direction: "top", offset: [0, -34] });
  previewMarker.on("dragend", (ev) => {
    const pos = ev.target.getLatLng();
    previewCoords = { lat: Number(pos.lat.toFixed(4)), lon: Number(pos.lng.toFixed(4)) };
    el("stop-lat-input").value = String(previewCoords.lat);
    el("stop-lon-input").value = String(previewCoords.lon);
  });
}

function fitMapToStops(stops) {
  const pinned = stops.filter(hasCoords);
  if (!leafletMap) return;
  if (pinned.length === 0) {
    leafletMap.setView([20, 10], 2);
    return;
  }
  if (pinned.length === 1) {
    leafletMap.flyTo([pinned[0].lat, pinned[0].lon], 6, { duration: 0.8 });
    return;
  }
  const bounds = window.L.latLngBounds(pinned.map((s) => [s.lat, s.lon]));
  leafletMap.fitBounds(bounds, { padding: [56, 56], maxZoom: 6 });
}

function focusStopOnMap(stopId) {
  const journey = JSON.parse(journeyJson);
  const stop = journey.stops.find((s) => s.id === stopId);
  if (!stop || !hasCoords(stop)) return;

  if (leafletMap) {
    const targetZoom = Math.max(leafletMap.getZoom(), 5);
    leafletMap.flyTo([stop.lat, stop.lon], targetZoom, { duration: 0.75 });
    const marker = markerById.get(stopId);
    if (marker) {
      setTimeout(() => marker.openPopup(), 250);
    }
  }
}

function renderLeafletPinsAndLinks(stops, fitToPins) {
  routeLayerGroup.clearLayers();
  markerById.clear();

  for (let i = 1; i < stops.length; i += 1) {
    const prev = stops[i - 1];
    const curr = stops[i];
    if (curr.route_break_before || !hasCoords(prev) || !hasCoords(curr)) continue;
    const style = getTravelStyle(curr.travel_mode);
    const { points, midpoint } = buildLegGeometry(prev, curr, style.curved);
    const dist = Math.round(haversineKm(prev, curr));

    window.L.polyline(points, {
      color: style.color,
      weight: style.weight + 2,
      opacity: 0.2,
    }).addTo(routeLayerGroup);

    const legLine = window.L.polyline(points, {
      color: style.color,
      weight: style.weight,
      dashArray: style.dashArray || undefined,
      opacity: 0.92,
    }).addTo(routeLayerGroup);

    const legLabel = `${style.icon} ${escapeHtml(prev.name)} → ${escapeHtml(curr.name)} · ${escapeHtml(
      style.label
    )} (${dist.toLocaleString()} km)`;
    legLine.bindTooltip(legLabel, { sticky: true });

    const midMarker = window.L.marker(midpoint, {
      icon: createTravelBadgeIcon(style),
      zIndexOffset: 200,
    }).addTo(routeLayerGroup);
    midMarker.bindPopup(
      `<div class="pin-popup"><strong>${style.icon} ${escapeHtml(style.label)}</strong><div class="pin-popup-meta">${escapeHtml(
        prev.name
      )} → ${escapeHtml(curr.name)}</div><div class="pin-popup-coords">${dist.toLocaleString()} km</div></div>`
    );
  }

  let pinNumber = 0;
  stops.forEach((stop) => {
    if (!hasCoords(stop)) return;
    pinNumber += 1;
    const isSelected = stop.id === selectedStopId;
    const marker = window.L.marker([stop.lat, stop.lon], {
      icon: createPinIcon(String(pinNumber), stop.kind, isSelected),
      draggable: true,
      zIndexOffset: isSelected ? 500 : 0,
    });

    marker.bindPopup(buildPopupHtml(stop, pinNumber));
    marker.on("click", () => {
      selectedStopId = stop.id;
      highlightSelectedStopInList();
    });
    marker.on("dragend", (ev) => {
      const pos = ev.target.getLatLng();
      const lat = Number(pos.lat.toFixed(4));
      const lon = Number(pos.lng.toFixed(4));
      journeyJson = update_stop_coords_json(journeyJson, BigInt(stop.id), lat, lon);
      selectedStopId = stop.id;
      saveLocal();
      render({ fitToPins: false });
      setStatus(`Moved ${stop.name} pin to ${lat.toFixed(2)}, ${lon.toFixed(2)}.`);
    });

    marker.addTo(routeLayerGroup);
    markerById.set(stop.id, marker);
  });

  renderPreviewMarker();

  if (fitToPins || !hasAutoFitted) {
    fitMapToStops(stops);
    hasAutoFitted = true;
  }
}

// Offline SVG world fallback if Leaflet CDN cannot load
const WORLD_POLYGONS = [
  "-168,65 -140,70 -95,72 -78,63 -55,52 -66,44 -76,35 -81,25 -88,21 -83,9 -78,8 -92,15 -105,20 -114,31 -125,40 -132,54 -152,60",
  "-79,9 -68,12 -50,1 -35,-6 -38,-14 -41,-22 -53,-33 -65,-42 -68,-55 -74,-52 -72,-36 -70,-18 -81,-5",
  "-10,36 -9,43 -2,43 2,51 8,55 6,61 16,69 29,71 42,67 52,55 44,44 29,41 23,37 16,38 12,44 5,43 -4,36",
  "-17,15 -12,28 -5,36 10,37 24,32 33,31 43,12 51,11 40,-10 35,-24 27,-34 18,-34 14,-20 12,-5 8,4 -8,5",
  "27,41 44,44 60,55 68,69 105,76 142,70 175,66 162,55 142,45 130,36 121,31 109,20 103,2 98,16 90,22 77,8 68,24 57,26 48,29 36,34",
  "114,-22 130,-12 142,-11 153,-26 150,-38 138,-35 129,-32 115,-34",
  "172,-35 178,-38 171,-44 167,-46",
];

function renderFallbackSvgMap(stops) {
  const container = el("global-map");
  const project = (lat, lon) => [((lon + 180) / 360) * 1000, ((90 - lat) / 180) * 500];

  const continents = WORLD_POLYGONS.map((poly) => {
    const pts = poly
      .split(" ")
      .map((pair) => {
        const [lon, lat] = pair.split(",").map(Number);
        return project(lat, lon).map((v) => v.toFixed(1)).join(",");
      })
      .join(" ");
    return `<polygon points="${pts}" fill="#172844" stroke="#29436e" stroke-width="1" />`;
  }).join("");

  const graticule =
    Array.from({ length: 5 }, (_, i) => {
      const y = ((i + 1) * 500) / 6;
      return `<line x1="0" y1="${y}" x2="1000" y2="${y}" stroke="#13223a" stroke-width="1" />`;
    }).join("") +
    Array.from({ length: 11 }, (_, i) => {
      const x = ((i + 1) * 1000) / 12;
      return `<line x1="${x}" y1="0" x2="${x}" y2="500" stroke="#13223a" stroke-width="1" />`;
    }).join("");

  const pinned = stops.filter(hasCoords);
  const projected = pinned.map((s, idx) => ({ ...s, index: idx + 1, xy: project(s.lat, s.lon) }));

  let legMarkup = "";
  for (let i = 1; i < projected.length; i += 1) {
    const a = projected[i - 1];
    const b = projected[i];
    if (b.route_break_before) continue;
    const style = getTravelStyle(b.travel_mode);
    const [x1, y1] = a.xy;
    const [x2, y2] = b.xy;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2 - (style.curved ? Math.min(45, Math.hypot(x2 - x1, y2 - y1) * 0.2) : 0);
    const d = style.curved ? `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}` : `M ${x1} ${y1} L ${x2} ${y2}`;
    const dash = style.dashArray ? `stroke-dasharray="${style.dashArray}"` : "";
    const badgeY = style.curved ? (y1 + 2 * my + y2) / 4 : my;
    legMarkup += `<path d="${d}" fill="none" stroke="${style.color}" stroke-width="2.2" ${dash} opacity="0.9" />`;
    legMarkup += `<circle cx="${mx}" cy="${badgeY}" r="9" fill="#0f172a" stroke="${style.color}" stroke-width="1.5" />`;
    legMarkup += `<text x="${mx}" y="${badgeY + 3.5}" font-size="10" text-anchor="middle">${style.icon}</text>`;
  }

  const colorMap = { city: "#38bdf8", town: "#34d399", country: "#fbbf24" };
  const pins = projected
    .map((p) => {
      const [x, y] = p.xy;
      const color = colorMap[p.kind] || "#38bdf8";
      const ring =
        p.id === selectedStopId
          ? `<circle cx="${x}" cy="${y - 12}" r="14" fill="none" stroke="${color}" stroke-width="2" opacity="0.7" />`
          : "";
      return `
        <g class="svg-pin" data-stop-id="${p.id}" style="cursor:pointer">
          ${ring}
          <path d="M ${x} ${y} C ${x - 9} ${y - 8}, ${x - 10} ${y - 20}, ${x} ${y - 22} C ${x + 10} ${y - 20}, ${x + 9} ${y - 8}, ${x} ${y} Z" fill="${color}" stroke="#061424" stroke-width="1.6" />
          <text x="${x}" y="${y - 11}" fill="#061424" font-size="9" font-weight="800" text-anchor="middle">${p.index}</text>
          <text x="${x + 12}" y="${y - 9}" fill="#e2e8f0" font-size="11" font-weight="600">${escapeHtml(p.name)}</text>
        </g>
      `;
    })
    .join("");

  let previewSvg = "";
  if (previewCoords) {
    const [px, py] = project(previewCoords.lat, previewCoords.lon);
    previewSvg = `<circle cx="${px}" cy="${py}" r="7" fill="#f472b6" stroke="#fff" stroke-width="2" />`;
  }

  container.innerHTML = `
    <svg id="fallback-svg" class="svg-fallback" viewBox="0 0 1000 500" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Global journey map">
      <rect width="1000" height="500" fill="#081224" />
      ${graticule}
      ${continents}
      ${legMarkup}
      ${pins}
      ${previewSvg}
    </svg>
  `;

  const svg = el("fallback-svg");
  svg.addEventListener("click", (e) => {
    const pinEl = e.target.closest("[data-stop-id]");
    if (pinEl) {
      selectedStopId = Number(pinEl.dataset.stopId);
      highlightSelectedStopInList();
      renderFallbackSvgMap(stops);
      return;
    }
    const isAddTabActive = el("panel-add").classList.contains("active");
    if (!pickingMode && !isAddTabActive) return;
    const rect = svg.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    const lon = relX * 360 - 180;
    const lat = 90 - relY * 180;
    handleMapCoordinatePick(lat, lon);
  });
}

function highlightSelectedStopInList() {
  document.querySelectorAll(".stop-item").forEach((item) => {
    item.classList.toggle("selected", Number(item.dataset.id) === selectedStopId);
  });
}

function collectAllPhotos(stops) {
  const items = [];
  stops.forEach((stop) => {
    const urls = Array.isArray(stop.photo_urls) ? stop.photo_urls : [];
    urls.forEach((url, index) => {
      items.push({ stop, url, index });
    });
  });
  return items;
}

function renderGooglePhotoMedia(container, url, altText, fallbackHint) {
  container.innerHTML = "";
  const img = document.createElement("img");
  img.src = url;
  img.alt = altText;
  img.referrerPolicy = "no-referrer";
  img.loading = "lazy";
  img.addEventListener("error", () => {
    container.innerHTML = `<div class="showcase-link-fallback"><span>Google Photos Link<br/><small>${escapeHtml(
      fallbackHint
    )}</small></span></div>`;
  });
  container.appendChild(img);
}

function openLightboxForStopPhoto(stopId, photoIndex) {
  const journey = JSON.parse(journeyJson);
  const stop = journey.stops.find((s) => s.id === stopId);
  const url = stop?.photo_urls?.[photoIndex];
  if (!stop || !url) return;

  lightboxContext = { stopId, url };
  el("lightbox-title").textContent = `${stop.name}, ${stop.country}`;
  el("lightbox-meta").textContent = `${stop.date}${stop.notes ? ` · ${stop.notes}` : ""}`;
  el("lightbox-open").href = url;
  el("lightbox-fly").disabled = !hasCoords(stop);

  const media = el("lightbox-media");
  media.innerHTML = "";
  const img = document.createElement("img");
  img.src = url;
  img.alt = `${stop.name} Google Photo`;
  img.referrerPolicy = "no-referrer";
  img.addEventListener("error", () => {
    media.innerHTML = `
      <div class="lightbox-link-card">
        <strong>Google Photos Share Link</strong>
        <p class="stop-meta">This URL points to a Google Photos page rather than a direct image asset. Open it directly or paste a <code>lh3.googleusercontent.com/...</code> image address for inline preview.</p>
        <a class="btn primary" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open in Google Photos ↗</a>
      </div>
    `;
  });
  media.appendChild(img);

  el("photo-lightbox").classList.remove("hidden");
}

function renderPhotoShowcase(stops) {
  const allPhotos = collectAllPhotos(stops);
  el("photos-count-badge").textContent = allPhotos.length;
  el("showcase-hud-count").textContent = allPhotos.length;

  // Populate stop select in Photos tab
  const select = el("photo-stop-select");
  const prevVal = select.value;
  select.innerHTML = stops.length
    ? stops.map((s) => `<option value="${s.id}">${escapeHtml(s.name)} (${escapeHtml(s.country)})</option>`).join("")
    : `<option value="">Add a stop first</option>`;
  if (prevVal && stops.some((s) => String(s.id) === prevVal)) {
    select.value = prevVal;
  } else if (selectedStopId && stops.some((s) => s.id === selectedStopId)) {
    select.value = String(selectedStopId);
  }

  // Sidebar Photos grid
  const grid = el("photos-grid");
  if (allPhotos.length === 0) {
    grid.innerHTML = `<p class="panel-hint" style="grid-column: 1 / -1;">No Google Photos linked yet. Select a stop above and paste a Google Photos link.</p>`;
  } else {
    grid.innerHTML = allPhotos
      .map(
        ({ stop, index }) => `
        <article class="photo-tile">
          <div class="photo-tile-media" data-open-photo="${stop.id}:${index}"></div>
          <div class="photo-tile-footer">
            <span class="photo-tile-title" title="${escapeHtml(stop.name)}">${escapeHtml(stop.name)}</span>
            <button class="photo-remove-btn" type="button" data-remove-photo="${stop.id}:${index}" title="Unlink photo">&times;</button>
          </div>
        </article>
      `
      )
      .join("");

    grid.querySelectorAll(".photo-tile-media").forEach((box, idx) => {
      const { stop, url } = allPhotos[idx];
      renderGooglePhotoMedia(box, url, `${stop.name} photo`, "Click to open");
    });
  }

  // Floating map showcase drawer strip
  const strip = el("showcase-strip");
  if (allPhotos.length === 0) {
    strip.innerHTML = `<div class="showcase-empty">No Google Photos linked yet. Click <strong>+ Link Photo</strong> to showcase photos directly from Google Photos.</div>`;
  } else {
    strip.innerHTML = allPhotos
      .map(
        ({ stop, index }) => `
        <div class="showcase-card" data-showcase-photo="${stop.id}:${index}">
          <div class="showcase-thumb-slot"></div>
          <div class="showcase-card-meta">
            <strong>${escapeHtml(stop.name)}</strong>
            <span>${escapeHtml(stop.country)} · ${escapeHtml(stop.date)}</span>
          </div>
        </div>
      `
      )
      .join("");

    strip.querySelectorAll(".showcase-thumb-slot").forEach((slot, idx) => {
      const { stop, url } = allPhotos[idx];
      slot.innerHTML = "";
      const img = document.createElement("img");
      img.className = "showcase-thumb";
      img.src = url;
      img.alt = `${stop.name} Google Photo`;
      img.referrerPolicy = "no-referrer";
      img.loading = "lazy";
      img.addEventListener("error", () => {
        slot.innerHTML = `<div class="showcase-link-fallback"><span>Google Photos ↗<br/><small>Click to open</small></span></div>`;
      });
      slot.appendChild(img);
    });
  }
}

function render(options = { fitToPins: false }) {
  const journey = JSON.parse(journeyJson);
  const stats = JSON.parse(compute_stats_json(journeyJson));

  el("journey-title").value = journey.title;
  el("traveler-name").value = journey.traveler;
  el("stat-countries").textContent = stats.countries;
  el("stat-cities").textContent = stats.cities;
  el("stat-towns").textContent = stats.towns;
  el("stat-stops").textContent = stats.total_stops;
  el("stat-distance").textContent = stats.distance_km;
  el("stops-count-badge").textContent = journey.stops.length;

  const pinnedCount = journey.stops.filter(hasCoords).length;
  el("pin-summary").textContent = `${pinnedCount} of ${journey.stops.length} ${
    journey.stops.length === 1 ? "stop" : "stops"
  } pinned`;

  let pinIndex = 0;
  const list = el("stops-list");
  if (journey.stops.length === 0) {
    list.innerHTML = `<li class="stop-meta">No stops yet. Click <strong>+ Add</strong> or <strong>+ Drop Pin</strong> on OpenStreetMap to begin.</li>`;
  } else {
    list.innerHTML = journey.stops
      .map((s, idx) => {
        const prev = idx > 0 ? journey.stops[idx - 1] : null;
        const pinned = hasCoords(s);
        if (pinned) pinIndex += 1;
        const badgeNum = pinned ? pinIndex : "•";
        const photos = Array.isArray(s.photo_urls) ? s.photo_urls : [];

        let legHtml = "";
        if (prev && !s.route_break_before) {
          const distLabel =
            hasCoords(prev) && hasCoords(s) ? `${Math.round(haversineKm(prev, s)).toLocaleString()} km` : "Leg";
          const modeVal = s.travel_mode || "";
          legHtml = `
            <li class="leg-connector">
              <span>${escapeHtml(prev.name)} → ${escapeHtml(s.name)} · ${distLabel}</span>
              <select data-travel="${s.id}" aria-label="Travel mode from ${escapeHtml(prev.name)} to ${escapeHtml(s.name)}">
                <option value="" ${modeVal === "" ? "selected" : ""}>Unspecified</option>
                <option value="plane" ${modeVal === "plane" ? "selected" : ""}>✈️ Plane</option>
                <option value="train" ${modeVal === "train" ? "selected" : ""}>🚆 Train</option>
                <option value="bus" ${modeVal === "bus" ? "selected" : ""}>🚌 Bus</option>
                <option value="ferry" ${modeVal === "ferry" ? "selected" : ""}>⛴️ Ferry</option>
                <option value="car" ${modeVal === "car" ? "selected" : ""}>🚗 Car</option>
                <option value="hike" ${modeVal === "hike" ? "selected" : ""}>🥾 Hike</option>
              </select>
            </li>
          `;
        }

        const photoStrip = photos.length
          ? `<div class="stop-photo-strip">${photos
              .map(
                (url, pIdx) =>
                  `<img class="stop-mini-thumb" src="${escapeHtml(
                    url
                  )}" referrerpolicy="no-referrer" alt="Google Photo" data-stop-thumb="${s.id}:${pIdx}" />`
              )
              .join("")}</div>`
          : "";

        return `
          ${legHtml}
          <li class="stop-item ${s.id === selectedStopId ? "selected" : ""}" data-id="${s.id}">
            <div class="stop-main">
              <div class="stop-title-line">
                <span class="stop-index ${escapeHtml(s.kind)}">${badgeNum}</span>
                <strong>${escapeHtml(s.name)}</strong>
                <span class="badge ${escapeHtml(s.kind)}">${escapeHtml(s.kind)}</span>
              </div>
              <div class="stop-meta">
                ${escapeHtml(s.country)} · ${escapeHtml(s.date)}${
                  pinned ? ` · ${s.lat.toFixed(2)}, ${s.lon.toFixed(2)}` : " · No coordinates"
                }
              </div>
              ${s.notes ? `<p class="stop-notes">${escapeHtml(s.notes)}</p>` : ""}
              ${photoStrip}
            </div>
            <div class="stop-actions">
              ${!pinned ? `<button class="pin-missing-btn" type="button" data-pin="${s.id}">Pin on map</button>` : ""}
              <button class="btn small danger" type="button" data-remove="${s.id}">Remove</button>
            </div>
          </li>
        `;
      })
      .join("");

    list.querySelectorAll("[data-stop-thumb]").forEach((img) => {
      img.addEventListener("error", () => {
        img.replaceWith(
          Object.assign(document.createElement("span"), {
            className: "stop-mini-badge",
            textContent: "Google Photo",
          })
        );
      });
    });
  }

  renderPhotoShowcase(journey.stops);

  if (leafletMap) {
    renderLeafletPinsAndLinks(journey.stops, options.fitToPins);
  } else {
    renderFallbackSvgMap(journey.stops);
  }
}

async function locatePlace() {
  const name = el("stop-name-input").value.trim();
  const country = el("stop-country-input").value.trim();
  const query = [name, country].filter(Boolean).join(", ");
  if (!query) {
    setStatus("Enter a place name or country first.");
    return;
  }

  const btn = el("locate-btn");
  btn.disabled = true;
  btn.textContent = "...";
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q=${encodeURIComponent(
      query
    )}`;
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error("Lookup failed");
    const results = await res.json();
    if (!results.length) {
      setStatus(`No coordinates found for "${query}". Click OpenStreetMap to drop a pin.`);
      return;
    }
    const match = results[0];
    const lat = Number(parseFloat(match.lat).toFixed(4));
    const lon = Number(parseFloat(match.lon).toFixed(4));
    el("stop-lat-input").value = String(lat);
    el("stop-lon-input").value = String(lon);
    if (!country && match.address?.country) {
      el("stop-country-input").value = match.address.country;
    }
    previewCoords = { lat, lon };
    renderPreviewMarker();
    if (leafletMap) {
      leafletMap.flyTo([lat, lon], 6, { duration: 0.75 });
    } else {
      renderFallbackSvgMap(JSON.parse(journeyJson).stops);
    }
    setStatus(`Located ${query} (${lat.toFixed(2)}, ${lon.toFixed(2)}).`);
  } catch {
    setStatus("Place lookup unavailable; click OpenStreetMap to set coordinates.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Locate";
  }
}

async function main() {
  await init();
  journeyJson = loadInitialJourney();
  saveLocal();

  initLeafletMap();
  render({ fitToPins: true });

  el("tab-stops").addEventListener("click", () => switchTab("stops"));
  el("tab-add").addEventListener("click", () => switchTab("add"));
  el("tab-photos").addEventListener("click", () => switchTab("photos"));

  el("fit-pins-btn").addEventListener("click", () => {
    const journey = JSON.parse(journeyJson);
    fitMapToStops(journey.stops);
  });

  el("world-view-btn").addEventListener("click", () => {
    if (leafletMap) {
      leafletMap.flyTo([20, 10], 2, { duration: 0.75 });
    }
  });

  el("pick-pin-btn").addEventListener("click", () => {
    const next = !pickingMode;
    setPickingMode(next, null);
    if (next) switchTab("add");
  });

  el("toggle-showcase-btn").addEventListener("click", () => {
    const drawer = el("showcase-drawer");
    const hidden = drawer.classList.toggle("hidden");
    el("toggle-showcase-btn").classList.toggle("active", !hidden);
  });

  el("showcase-close-btn").addEventListener("click", () => {
    el("showcase-drawer").classList.add("hidden");
    el("toggle-showcase-btn").classList.remove("active");
  });

  el("showcase-add-shortcut").addEventListener("click", () => {
    switchTab("photos");
    el("photo-url-input").focus();
  });

  el("locate-btn").addEventListener("click", locatePlace);

  el("clear-preview-btn").addEventListener("click", () => {
    el("stop-lat-input").value = "";
    el("stop-lon-input").value = "";
    previewCoords = null;
    renderPreviewMarker();
    if (!leafletMap) renderFallbackSvgMap(JSON.parse(journeyJson).stops);
  });

  const syncPreviewFromInputs = () => {
    const lat = Number(el("stop-lat-input").value);
    const lon = Number(el("stop-lon-input").value);
    if (
      el("stop-lat-input").value.trim() !== "" &&
      el("stop-lon-input").value.trim() !== "" &&
      Number.isFinite(lat) &&
      Number.isFinite(lon)
    ) {
      previewCoords = { lat, lon };
    } else {
      previewCoords = null;
    }
    renderPreviewMarker();
    if (!leafletMap) renderFallbackSvgMap(JSON.parse(journeyJson).stops);
  };
  el("stop-lat-input").addEventListener("input", syncPreviewFromInputs);
  el("stop-lon-input").addEventListener("input", syncPreviewFromInputs);

  el("journey-title").addEventListener("input", (e) => {
    const j = JSON.parse(journeyJson);
    j.title = e.target.value;
    journeyJson = JSON.stringify(j);
    saveLocal();
  });

  el("traveler-name").addEventListener("input", (e) => {
    const j = JSON.parse(journeyJson);
    j.traveler = e.target.value;
    journeyJson = JSON.stringify(j);
    saveLocal();
  });

  el("stop-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const photoUrl = f.get("photo_url").toString().trim();
    const photoCheck = validateGooglePhotoUrlClient(photoUrl);
    if (!photoCheck.ok) {
      setStatus(photoCheck.error);
      return;
    }

    const latVal = f.get("lat").toString().trim();
    const lonVal = f.get("lon").toString().trim();
    const lat = latVal === "" ? undefined : Number(latVal);
    const lon = lonVal === "" ? undefined : Number(lonVal);

    try {
      journeyJson = add_stop_json(
        journeyJson,
        f.get("name").toString(),
        f.get("kind").toString(),
        f.get("country").toString(),
        f.get("date").toString(),
        f.get("notes").toString(),
        Number.isFinite(lat) ? lat : undefined,
        Number.isFinite(lon) ? lon : undefined,
        f.get("travel_mode").toString(),
        photoCheck.value
      );
    } catch (err) {
      setStatus(String(err));
      return;
    }

    const updated = JSON.parse(journeyJson);
    const newest = updated.stops[updated.stops.length - 1];
    selectedStopId = newest ? newest.id : null;
    previewCoords = null;
    setPickingMode(false, null);
    saveLocal();
    e.target.reset();
    switchTab("stops");
    render({ fitToPins: false });
    if (newest && hasCoords(newest)) {
      focusStopOnMap(newest.id);
    }
    setStatus("Stop pinned to OpenStreetMap.");
  });

  el("stops-list").addEventListener("change", (e) => {
    const select = e.target.closest("[data-travel]");
    if (!select) return;
    const stopId = Number(select.dataset.travel);
    journeyJson = update_stop_travel_json(journeyJson, BigInt(stopId), select.value);
    saveLocal();
    render({ fitToPins: false });
    setStatus(`Updated travel link to ${getTravelStyle(select.value).label}.`);
  });

  el("stops-list").addEventListener("click", (e) => {
    const thumb = e.target.closest("[data-stop-thumb]");
    if (thumb) {
      e.stopPropagation();
      const [stopIdStr, idxStr] = thumb.dataset.stopThumb.split(":");
      openLightboxForStopPhoto(Number(stopIdStr), Number(idxStr));
      return;
    }

    if (e.target.closest("[data-travel]")) return;

    const removeBtn = e.target.closest("[data-remove]");
    if (removeBtn) {
      const id = Number(removeBtn.dataset.remove);
      journeyJson = remove_stop_json(journeyJson, BigInt(id));
      if (selectedStopId === id) selectedStopId = null;
      saveLocal();
      render({ fitToPins: false });
      setStatus("Stop removed.");
      return;
    }

    const pinBtn = e.target.closest("[data-pin]");
    if (pinBtn) {
      const id = Number(pinBtn.dataset.pin);
      const journey = JSON.parse(journeyJson);
      const stop = journey.stops.find((s) => s.id === id);
      setPickingMode(true, id);
      setStatus(`Click on OpenStreetMap to pin ${stop ? stop.name : "stop"}.`);
      return;
    }

    const item = e.target.closest(".stop-item");
    if (item) {
      selectedStopId = Number(item.dataset.id);
      highlightSelectedStopInList();
      focusStopOnMap(selectedStopId);
      if (!leafletMap) {
        renderFallbackSvgMap(JSON.parse(journeyJson).stops);
      }
    }
  });

  el("photo-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const stopId = Number(el("photo-stop-select").value);
    if (!stopId) {
      setStatus("Add a stop first before linking Google Photos.");
      return;
    }
    const rawUrl = el("photo-url-input").value.trim();
    const check = validateGooglePhotoUrlClient(rawUrl);
    if (!check.ok) {
      setStatus(check.error);
      return;
    }

    try {
      journeyJson = add_stop_photo_json(journeyJson, BigInt(stopId), check.value);
      saveLocal();
      el("photo-url-input").value = "";
      render({ fitToPins: false });
      setStatus("Linked photo from Google Photos.");
    } catch (err) {
      setStatus(String(err));
    }
  });

  el("photos-grid").addEventListener("click", (e) => {
    const removeBtn = e.target.closest("[data-remove-photo]");
    if (removeBtn) {
      const [stopIdStr, idxStr] = removeBtn.dataset.removePhoto.split(":");
      journeyJson = remove_stop_photo_json(journeyJson, BigInt(stopIdStr), Number(idxStr));
      saveLocal();
      render({ fitToPins: false });
      setStatus("Unlinked Google Photo.");
      return;
    }

    const media = e.target.closest("[data-open-photo]");
    if (media) {
      const [stopIdStr, idxStr] = media.dataset.openPhoto.split(":");
      openLightboxForStopPhoto(Number(stopIdStr), Number(idxStr));
    }
  });

  el("showcase-strip").addEventListener("click", (e) => {
    const card = e.target.closest("[data-showcase-photo]");
    if (!card) return;
    const [stopIdStr, idxStr] = card.dataset.showcasePhoto.split(":");
    const stopId = Number(stopIdStr);
    selectedStopId = stopId;
    highlightSelectedStopInList();
    focusStopOnMap(stopId);
    openLightboxForStopPhoto(stopId, Number(idxStr));
  });

  el("lightbox-close").addEventListener("click", () => {
    el("photo-lightbox").classList.add("hidden");
  });

  el("photo-lightbox").addEventListener("click", (e) => {
    if (e.target === el("photo-lightbox")) {
      el("photo-lightbox").classList.add("hidden");
    }
  });

  el("lightbox-fly").addEventListener("click", () => {
    if (!lightboxContext) return;
    selectedStopId = lightboxContext.stopId;
    highlightSelectedStopInList();
    focusStopOnMap(lightboxContext.stopId);
    el("photo-lightbox").classList.add("hidden");
  });

  el("share-btn").addEventListener("click", async () => {
    const token = encode_share_token(journeyJson);
    const url = `${location.origin}${location.pathname}#j=${token}`;
    history.replaceState(null, "", `#j=${token}`);
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Share link copied to clipboard.");
    } catch {
      setStatus("Share link updated in address bar.");
    }
  });

  el("export-btn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(JSON.parse(journeyJson), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "journey.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  el("import-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    compute_stats_json(text);
    journeyJson = text;
    selectedStopId = null;
    previewCoords = null;
    saveLocal();
    render({ fitToPins: true });
    setStatus("Imported journey JSON.");
  });

  el("reset-btn").addEventListener("click", () => {
    journeyJson = default_journey_json();
    history.replaceState(null, "", location.pathname);
    selectedStopId = null;
    previewCoords = null;
    setPickingMode(false, null);
    saveLocal();
    render({ fitToPins: true });
    setStatus("Reset to sample world trail.");
  });
}

main();
