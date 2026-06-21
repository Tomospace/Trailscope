/* global L, Chart */
(function () {
  "use strict";

  const COLORS = {
    lift: "#e23b3b",
    climb: "#2a8f3c",
    descent: "#2563eb",
    flat: "#9ca3af",
  };
  const LABELS = {
    lift: "Lanovka",
    climb: "Nahoru (vlastní silou)",
    descent: "Sjezd",
    flat: "Rovina",
  };

  /* =============== Utils =============== */
  function haversine(a, b) {
    const R = 6371000;
    const p1 = (a[0] * Math.PI) / 180;
    const p2 = (b[0] * Math.PI) / 180;
    const dphi = ((b[0] - a[0]) * Math.PI) / 180;
    const dlam = ((b[1] - a[1]) * Math.PI) / 180;
    const h =
      Math.sin(dphi / 2) ** 2 +
      Math.cos(p1) * Math.cos(p2) * Math.sin(dlam / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function fmtTime(s) {
    s = Math.round(s);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h} h ${m} min`;
    if (m > 0) return `${m} min ${sec} s`;
    return `${sec} s`;
  }

  function clockAt(startIso, offsetSec) {
    if (!startIso) return "–";
    const d = new Date(new Date(startIso).getTime() + offsetSec * 1000);
    return d.toLocaleTimeString("cs-CZ", { hour: "2-digit", minute: "2-digit" });
  }

  function fmtDate(iso) {
    if (!iso) return "neznámé datum";
    return new Date(iso).toLocaleDateString("cs-CZ", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  }

  /* =============== Map (vytvořeno jednou) =============== */
  const map = L.map("map", { zoomControl: true });
  const topo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxZoom: 17,
    attribution:
      'Mapa: © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA), data © OpenStreetMap',
  });
  const osm = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap",
  });
  topo.addTo(map);
  L.control.layers({ "Turistická (terén)": topo, Klasická: osm }).addTo(map);
  map.setView([47.38, 12.6], 12);

  const rideLayer = L.layerGroup().addTo(map);

  /* =============== State =============== */
  let currentTrack = [];
  let currentStats = null;
  let currentRide = null; // meta z historie
  let selectedLine = null;
  const charts = {};

  /* Porovnání jízd */
  const rideCache = {};
  const compareSet = new Set();
  let cmpCharts = {};
  const CMP_PALETTE = [
    "#38bdf8", "#f59e0b", "#a855f7", "#10b981",
    "#ef4444", "#ec4899", "#84cc16", "#f97316",
  ];

  /* =============== Render jedné jízdy =============== */
  function clearRide() {
    rideLayer.clearLayers();
    selectedLine = null;
    closePanel();
  }

  function segmentStats(seg) {
    let dist = 0;
    let maxSpd = 0;
    let sumSpd = 0;
    const hrs = [];
    for (let k = 0; k < seg.length; k++) {
      if (k > 0) {
        dist += haversine(
          [seg[k - 1].lat, seg[k - 1].lon],
          [seg[k].lat, seg[k].lon]
        );
      }
      if (seg[k].spd > maxSpd) maxSpd = seg[k].spd;
      sumSpd += seg[k].spd;
      if (seg[k].hr != null) hrs.push(seg[k].hr);
    }
    const dEle = seg[seg.length - 1].ele - seg[0].ele;
    const dur = seg[seg.length - 1].t - seg[0].t;
    return {
      dist,
      dur,
      dEle,
      maxSpd,
      avgSpd: dur > 0 ? (dist / dur) * 3.6 : 0,
      grade: dist > 0 ? (dEle / dist) * 100 : 0,
      vam: dur > 0 ? (dEle / dur) * 3600 : 0,
      hrMin: hrs.length ? Math.min(...hrs) : null,
      hrMax: hrs.length ? Math.max(...hrs) : null,
      hrAvg: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null,
      start: seg[0],
      end: seg[seg.length - 1],
      points: seg,
    };
  }

  function renderRide(payload, meta) {
    clearRide();
    currentTrack = payload.track;
    currentStats = payload.stats;
    currentRide = meta || null;
    const track = currentTrack;
    const stats = currentStats;

    document.getElementById("emptyState").hidden = true;
    document.getElementById("map").style.visibility = "visible";

    const title = meta
      ? `${meta.name} · ${fmtDate(stats.start)}`
      : fmtDate(stats.start);
    document.getElementById("rideTitle").textContent = title;

    // --- Barevné segmenty s hover + klikem ---
    let segStart = 0;
    for (let i = 1; i <= track.length; i++) {
      const endOfSeg =
        i === track.length || track[i].type !== track[segStart].type;
      if (endOfSeg) {
        const end = i + 1 > track.length ? track.length : i + 1;
        const seg = track.slice(segStart, end);
        const pts = seg.map((p) => [p.lat, p.lon]);
        const type = track[segStart].type;
        const baseWeight = 5;
        const line = L.polyline(pts, {
          color: COLORS[type],
          weight: baseWeight,
          opacity: 0.9,
        }).addTo(rideLayer);

        const ss = segmentStats(seg);
        ss.type = type;
        const eleLabel =
          ss.dEle >= 0
            ? `Převýšení: +${Math.round(ss.dEle)} m`
            : `Klesání: ${Math.round(ss.dEle)} m`;
        line.bindTooltip(
          `<b>${LABELS[type]}</b><br>` +
            `Délka: ${(ss.dist / 1000).toFixed(2)} km<br>` +
            `${eleLabel}<br>` +
            `Max rychlost: ${ss.maxSpd.toFixed(1)} km/h<br>` +
            `Čas: ${fmtTime(ss.dur)}`,
          { sticky: true, opacity: 0.95 }
        );

        line._baseWeight = baseWeight;
        line.on("mouseover", () => {
          if (line !== selectedLine)
            line.setStyle({ weight: baseWeight + 4, opacity: 1 });
          line.bringToFront();
        });
        line.on("mouseout", () => {
          if (line !== selectedLine)
            line.setStyle({ weight: baseWeight, opacity: 0.9 });
        });
        line.on("click", () => selectSegment(line, ss));

        segStart = i;
      }
    }

    // --- Start / cíl ---
    L.marker([track[0].lat, track[0].lon])
      .addTo(rideLayer)
      .bindPopup("🚦 Start");
    L.marker([track[track.length - 1].lat, track[track.length - 1].lon])
      .addTo(rideLayer)
      .bindPopup("🏁 Cíl");

    // --- Sjezdy (runy) + číslování ---
    const runs = computeRuns(track);
    runs.forEach((r, idx) => {
      const n = idx + 1;
      const icon = L.divIcon({
        className: "run-badge",
        html: String(n),
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });
      L.marker([r.start.lat, r.start.lon], { icon })
        .addTo(rideLayer)
        .bindPopup(
          `<b>Sjezd ${n}</b><br>` +
            `Délka: ${r.dist.toFixed(1)} km<br>` +
            `Klesání: ${Math.round(r.drop)} m<br>` +
            `Max rychlost: ${r.maxSpd.toFixed(1)} km/h<br>` +
            `Čas: ${fmtTime(r.dur)}`
        );
    });

    // --- Fit na trasu (auto mapa) ---
    const bounds = L.latLngBounds(track.map((p) => [p.lat, p.lon]));
    map.fitBounds(bounds, { padding: [30, 30] });
    setTimeout(() => map.invalidateSize(), 50);

    buildStats(stats);
    buildRunsTable(runs);
    buildCharts(track, stats);
  }

  function computeRuns(track) {
    const runs = [];
    let i = 0;
    while (i < track.length) {
      if (track[i].type === "descent") {
        let j = i;
        while (j < track.length && track[j].type === "descent") j++;
        const seg = track.slice(i, j);
        let dist = 0;
        let maxSpd = 0;
        for (let k = 1; k < seg.length; k++) {
          dist += haversine(
            [seg[k - 1].lat, seg[k - 1].lon],
            [seg[k].lat, seg[k].lon]
          );
          if (seg[k].spd > maxSpd) maxSpd = seg[k].spd;
        }
        const drop = seg[0].ele - seg[seg.length - 1].ele;
        const dur = seg[seg.length - 1].t - seg[0].t;
        if (drop > 40 && dist > 200) {
          runs.push({ start: seg[0], dist: dist / 1000, drop, maxSpd, dur });
        }
        i = j;
      } else {
        i++;
      }
    }
    return runs;
  }

  /* =============== Detail panel (segment) =============== */
  const panel = document.getElementById("detailPanel");
  const panelBody = document.getElementById("detailBody");
  document.getElementById("detailClose").addEventListener("click", closePanel);

  function closePanel() {
    panel.hidden = true;
    if (selectedLine) {
      selectedLine.setStyle({ weight: selectedLine._baseWeight, opacity: 0.9 });
      selectedLine = null;
    }
  }

  function selectSegment(line, ss) {
    if (selectedLine && selectedLine !== line) {
      selectedLine.setStyle({
        weight: selectedLine._baseWeight,
        opacity: 0.9,
      });
    }
    selectedLine = line;
    line.setStyle({ weight: line._baseWeight + 5, opacity: 1 });
    line.bringToFront();
    openPanel(ss);
  }

  function sparkline(points) {
    const w = 240;
    const h = 56;
    const eles = points.map((p) => p.ele);
    const min = Math.min(...eles);
    const max = Math.max(...eles);
    const range = max - min || 1;
    const n = points.length;
    const coords = points.map((p, idx) => {
      const x = (idx / (n - 1)) * w;
      const y = h - ((p.ele - min) / range) * (h - 6) - 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const color = COLORS[points[0].type] || COLORS.flat;
    return (
      `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">` +
      `<polyline points="${coords.join(" ")}" fill="none" stroke="${color}" stroke-width="2"/>` +
      `</svg>`
    );
  }

  function openPanel(ss) {
    const mid = ss.points[Math.floor(ss.points.length / 2)];
    const eleLabel =
      ss.dEle >= 0
        ? `+${Math.round(ss.dEle)} m`
        : `${Math.round(ss.dEle)} m`;
    const startClock = clockAt(currentStats.start, ss.start.t);
    const endClock = clockAt(currentStats.start, ss.end.t);
    const gmaps = `https://www.google.com/maps?q=${mid.lat},${mid.lon}`;
    const mapycz = `https://mapy.cz/turisticka?x=${mid.lon}&y=${mid.lat}&z=15&source=coor&id=${mid.lon},${mid.lat}`;

    const rows = [
      ["Délka", `${(ss.dist / 1000).toFixed(2)} km`],
      ["Čas", `${startClock}–${endClock} · ${fmtTime(ss.dur)}`],
      [ss.dEle >= 0 ? "Převýšení" : "Klesání", eleLabel],
      ["Sklon (prům.)", `${ss.grade.toFixed(1)} %`],
      ["Výškový výkon", `${Math.round(ss.vam)} m/h`],
      ["Rychlost", `⌀ ${ss.avgSpd.toFixed(1)} · max ${ss.maxSpd.toFixed(1)} km/h`],
      [
        "Tep",
        ss.hrAvg != null
          ? `⌀ ${ss.hrAvg} · ${ss.hrMin}–${ss.hrMax} bpm`
          : "—",
      ],
      ["Výška", `${Math.round(ss.start.ele)} → ${Math.round(ss.end.ele)} m`],
      ["Souřadnice", `${mid.lat.toFixed(5)}, ${mid.lon.toFixed(5)}`],
    ];

    panelBody.innerHTML =
      `<div class="detail-type" style="background:${COLORS[ss.type]}">${LABELS[ss.type]}</div>` +
      `<div class="detail-loc" id="detailLoc">📍 zjišťuji lokaci…</div>` +
      sparkline(ss.points) +
      `<table class="detail-table">` +
      rows
        .map((r) => `<tr><th>${r[0]}</th><td>${r[1]}</td></tr>`)
        .join("") +
      `</table>` +
      `<div class="detail-links">` +
      `<a href="${mapycz}" target="_blank" rel="noopener">Mapy.cz ↗</a>` +
      `<a href="${gmaps}" target="_blank" rel="noopener">Google Maps ↗</a>` +
      `</div>`;

    panel.hidden = false;
    reverseGeocode(mid.lat, mid.lon);
  }

  /* Reverzní geokódování přes Nominatim (1 req / akce) */
  let geoTimer = null;
  function reverseGeocode(lat, lon) {
    if (geoTimer) clearTimeout(geoTimer);
    geoTimer = setTimeout(() => {
      const url =
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2` +
        `&lat=${lat}&lon=${lon}&zoom=14&accept-language=cs`;
      fetch(url, { headers: { Accept: "application/json" } })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const el = document.getElementById("detailLoc");
          if (!el) return;
          if (j && j.display_name) {
            const a = j.address || {};
            const place =
              a.village || a.town || a.city || a.hamlet || a.suburb || "";
            const region = a.state || a.county || "";
            const country = a.country || "";
            const parts = [place, region, country].filter(Boolean);
            el.textContent = "📍 " + (parts.join(", ") || j.display_name);
          } else {
            el.textContent = "📍 lokaci se nepodařilo zjistit";
          }
        })
        .catch(() => {
          const el = document.getElementById("detailLoc");
          if (el) el.textContent = "📍 lokaci se nepodařilo zjistit";
        });
    }, 350);
  }

  /* =============== Stats karty + tabulka sjezdů =============== */
  function buildStats(stats) {
    const cards = [
      { label: "Vzdálenost", value: stats.distance_km + " km" },
      {
        label: "Převýšení odšlapané",
        value: stats.gain_pedaled + " m",
        sub: "celkem vč. lanovek " + stats.gain_total + " m",
      },
      {
        label: "Lanovkou vyvezeno",
        value: stats.gain_lift + " m",
        sub: fmtTime(stats.lift_time),
      },
      {
        label: "Sjezdy (klesání)",
        value: stats.loss + " m",
        sub: fmtTime(stats.descent_time),
      },
      {
        label: "Nejvyšší bod",
        value: stats.max_ele + " m",
        sub: "nejnižší " + stats.min_ele + " m",
      },
      { label: "Celkový čas", value: fmtTime(stats.total_time) },
      {
        label: "Průměrný tep",
        value: (stats.avg_hr ?? "–") + " bpm",
        sub: "max " + (stats.max_hr ?? "–") + " bpm",
      },
      { label: "Max rychlost", value: stats.max_spd + " km/h" },
    ];
    document.getElementById("statsGrid").innerHTML = cards
      .map(
        (c) =>
          `<div class="stat"><div class="label">${c.label}</div>` +
          `<div class="value">${c.value}</div>` +
          (c.sub ? `<div class="sub">${c.sub}</div>` : "") +
          `</div>`
      )
      .join("");
  }

  function buildRunsTable(runs) {
    document.getElementById("runsTable").innerHTML =
      "<thead><tr><th>#</th><th>Délka</th><th>Klesání</th><th>Max km/h</th><th>Čas</th></tr></thead><tbody>" +
      runs
        .map(
          (r, idx) =>
            `<tr><td><span class="run-num">${idx + 1}</span></td>` +
            `<td>${r.dist.toFixed(1)} km</td>` +
            `<td>${Math.round(r.drop)} m</td>` +
            `<td>${r.maxSpd.toFixed(1)}</td>` +
            `<td>${fmtTime(r.dur)}</td></tr>`
        )
        .join("") +
      `</tbody><tfoot><tr><td><b>Σ</b></td>` +
      `<td><b>${runs.reduce((s, r) => s + r.dist, 0).toFixed(1)} km</b></td>` +
      `<td><b>${Math.round(runs.reduce((s, r) => s + r.drop, 0))} m</b></td>` +
      `<td><b>${Math.max(0, ...runs.map((r) => r.maxSpd)).toFixed(1)}</b></td>` +
      `<td><b>${runs.length} sjezdů</b></td></tr></tfoot>`;
  }

  /* =============== Grafy =============== */
  const gridColor = "rgba(148,163,184,0.15)";
  Chart.defaults.color = "#94a3b8";
  Chart.defaults.font.family =
    'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  function buildCharts(track, stats) {
    Object.values(charts).forEach((c) => c && c.destroy());

    const segColor = (ctx) =>
      COLORS[track[ctx.p0DataIndex] ? track[ctx.p0DataIndex].type : "flat"] ||
      COLORS.flat;

    charts.ele = new Chart(document.getElementById("chartElevation"), {
      type: "line",
      data: {
        labels: track.map((p) => p.d),
        datasets: [
          {
            data: track.map((p) => p.ele),
            borderWidth: 2,
            pointRadius: 0,
            tension: 0,
            segment: { borderColor: segColor },
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (it) => `${it[0].label} km`,
              label: (it) => {
                const p = track[it.dataIndex];
                return `${Math.round(p.ele)} m n.m. · ${LABELS[p.type]}`;
              },
            },
          },
        },
        scales: {
          x: {
            type: "linear",
            title: { display: true, text: "Vzdálenost (km)" },
            grid: { color: gridColor },
            ticks: { maxTicksLimit: 12 },
          },
          y: { title: { display: true, text: "Výška (m)" }, grid: { color: gridColor } },
        },
      },
    });

    charts.hr = new Chart(document.getElementById("chartHr"), {
      type: "line",
      data: {
        labels: track.map((p) => +(p.t / 60).toFixed(1)),
        datasets: [
          {
            data: track.map((p) => p.hr),
            borderColor: "#f43f5e",
            borderWidth: 1.5,
            pointRadius: 0,
            tension: 0.2,
            spanGaps: true,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: {
            type: "linear",
            title: { display: true, text: "Čas (min)" },
            grid: { color: gridColor },
            ticks: { maxTicksLimit: 12 },
          },
          y: { title: { display: true, text: "Tep (bpm)" }, grid: { color: gridColor } },
        },
      },
    });

    charts.spd = new Chart(document.getElementById("chartSpeed"), {
      type: "line",
      data: {
        labels: track.map((p) => p.d),
        datasets: [
          {
            data: track.map((p) => p.spd),
            borderWidth: 1.5,
            pointRadius: 0,
            tension: 0.2,
            segment: { borderColor: segColor },
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: {
            type: "linear",
            title: { display: true, text: "Vzdálenost (km)" },
            grid: { color: gridColor },
            ticks: { maxTicksLimit: 12 },
          },
          y: {
            title: { display: true, text: "Rychlost (km/h)" },
            grid: { color: gridColor },
          },
        },
      },
    });

    charts.time = new Chart(document.getElementById("chartTime"), {
      type: "doughnut",
      data: {
        labels: ["Lanovka", "Nahoru", "Sjezd", "Ostatní/pauzy"],
        datasets: [
          {
            data: [
              stats.lift_time,
              stats.climb_time,
              stats.descent_time,
              Math.max(
                0,
                stats.total_time -
                  stats.lift_time -
                  stats.climb_time -
                  stats.descent_time
              ),
            ],
            backgroundColor: [COLORS.lift, COLORS.climb, COLORS.descent, COLORS.flat],
            borderColor: "#1e293b",
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "bottom" },
          tooltip: { callbacks: { label: (it) => `${it.label}: ${fmtTime(it.raw)}` } },
        },
      },
    });
  }

  /* =============== Porovnání jízd =============== */
  function updateCompareTab() {
    const btn = document.getElementById("tabCompare");
    const n = compareSet.size;
    btn.textContent = n > 0 ? `⚖️ Porovnání (${n})` : "⚖️ Porovnání";
  }

  async function getPayload(id) {
    if (rideCache[id]) return rideCache[id];
    const r = await fetch(`/api/rides/${id}`);
    if (!r.ok) throw new Error("not found");
    const p = await r.json();
    rideCache[id] = p;
    return p;
  }

  function rideName(id) {
    const el = histList.querySelector(`.hist-item[data-id="${id}"] .hist-name`);
    return el ? el.textContent : id;
  }

  const CMP_METRICS = [
    { key: "distance_km", label: "Vzdálenost", unit: " km", better: "high" },
    { key: "gain_pedaled", label: "Převýšení odšlapané", unit: " m", better: "high" },
    { key: "gain_total", label: "Převýšení celkem", unit: " m", better: "high" },
    { key: "gain_lift", label: "Lanovkou vyvezeno", unit: " m", better: "high" },
    { key: "loss", label: "Klesání (sjezdy)", unit: " m", better: "high" },
    { key: "max_ele", label: "Nejvyšší bod", unit: " m", better: "high" },
    { key: "max_spd", label: "Max rychlost", unit: " km/h", better: "high" },
    { key: "avg_hr", label: "Průměrný tep", unit: " bpm", better: null },
    { key: "max_hr", label: "Max tep", unit: " bpm", better: null },
    { key: "total_time", label: "Celkový čas", fmt: fmtTime, better: null },
    { key: "lift_time", label: "Čas na lanovce", fmt: fmtTime, better: null },
    { key: "descent_time", label: "Čas ve sjezdech", fmt: fmtTime, better: "high" },
  ];

  function destroyCmpCharts() {
    Object.values(cmpCharts).forEach((c) => c && c.destroy());
    cmpCharts = {};
  }

  async function buildCompare() {
    const wrap = document.getElementById("compareContent");
    const ids = [...compareSet];
    if (ids.length < 2) {
      destroyCmpCharts();
      wrap.innerHTML =
        `<div class="cmp-hint">⚖️ Zatržněte v historii alespoň <b>dvě jízdy</b> („porovnat“)<br>` +
        `a uvidíte tabulku ukazatelů, překryté výškové profily a graf převýšení.</div>`;
      return;
    }
    wrap.innerHTML = `<div class="cmp-hint">Načítám data…</div>`;
    let payloads;
    try {
      payloads = await Promise.all(ids.map((id) => getPayload(id)));
    } catch (e) {
      wrap.innerHTML = `<div class="cmp-hint">Nepodařilo se načíst data jedné z jízd.</div>`;
      return;
    }
    const rides = ids.map((id, i) => ({
      id,
      name: rideName(id),
      color: CMP_PALETTE[i % CMP_PALETTE.length],
      stats: payloads[i].stats,
      track: payloads[i].track,
      runs: computeRuns(payloads[i].track),
    }));

    wrap.innerHTML =
      `<div class="cmp-legend">` +
      rides
        .map(
          (r) =>
            `<span class="cmp-chip"><i style="background:${r.color}"></i>${r.name}</span>`
        )
        .join("") +
      `</div>` +
      `<div class="chart-card"><h3>Porovnání ukazatelů</h3>` +
      `<div class="cmp-table-wrap"><table class="cmp-table" id="cmpTable"></table></div></div>` +
      `<div class="chart-card"><h3>Výškové profily (podle vzdálenosti)</h3>` +
      `<canvas id="cmpElevation"></canvas></div>` +
      `<div class="chart-card"><h3>Převýšení a klesání (m)</h3>` +
      `<canvas id="cmpBars"></canvas></div>`;

    buildCompareTable(rides);
    buildCompareCharts(rides);
  }

  function buildCompareTable(rides) {
    const head =
      `<thead><tr><th>Ukazatel</th>` +
      rides
        .map((r) => `<th style="color:${r.color}">${r.name}</th>`)
        .join("") +
      `</tr></thead>`;

    const metricRows = CMP_METRICS.map((m) => {
      const vals = rides.map((r) => r.stats[m.key]);
      let bestIdx = -1;
      if (m.better) {
        const valid = vals
          .map((v, i) => ({ v, i }))
          .filter((o) => o.v != null);
        if (valid.length) {
          bestIdx = valid.reduce((a, b) =>
            m.better === "high" ? (b.v > a.v ? b : a) : (b.v < a.v ? b : a)
          ).i;
        }
      }
      const cells = vals
        .map((v, i) => {
          const disp =
            v == null ? "–" : m.fmt ? m.fmt(v) : v + (m.unit || "");
          return `<td class="${i === bestIdx ? "cmp-best" : ""}">${disp}</td>`;
        })
        .join("");
      return `<tr><th>${m.label}</th>${cells}</tr>`;
    });

    const runCounts = rides.map((r) => r.runs.length);
    const maxRun = Math.max(...runCounts);
    const runRow =
      `<tr><th>Počet sjezdů</th>` +
      runCounts
        .map(
          (c) =>
            `<td class="${c === maxRun && maxRun > 0 ? "cmp-best" : ""}">${c}</td>`
        )
        .join("") +
      `</tr>`;

    document.getElementById("cmpTable").innerHTML =
      head + `<tbody>` + metricRows.join("") + runRow + `</tbody>`;
  }

  function buildCompareCharts(rides) {
    destroyCmpCharts();

    cmpCharts.ele = new Chart(document.getElementById("cmpElevation"), {
      type: "line",
      data: {
        datasets: rides.map((r) => ({
          label: r.name,
          data: r.track.map((p) => ({ x: p.d, y: p.ele })),
          borderColor: r.color,
          backgroundColor: r.color,
          borderWidth: 1.6,
          pointRadius: 0,
          tension: 0,
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "nearest", intersect: false },
        plugins: { legend: { position: "bottom" } },
        scales: {
          x: {
            type: "linear",
            title: { display: true, text: "Vzdálenost (km)" },
            grid: { color: gridColor },
            ticks: { maxTicksLimit: 12 },
          },
          y: {
            title: { display: true, text: "Výška (m)" },
            grid: { color: gridColor },
          },
        },
      },
    });

    cmpCharts.bars = new Chart(document.getElementById("cmpBars"), {
      type: "bar",
      data: {
        labels: ["Odšlapané ↑", "Lanovkou ↑", "Sjezdy ↓"],
        datasets: rides.map((r) => ({
          label: r.name,
          data: [r.stats.gain_pedaled, r.stats.gain_lift, r.stats.loss],
          backgroundColor: r.color,
          borderColor: r.color,
          borderWidth: 1,
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "bottom" } },
        scales: {
          x: { grid: { color: gridColor } },
          y: {
            title: { display: true, text: "Metry" },
            grid: { color: gridColor },
          },
        },
      },
    });
  }

  /* =============== Historie + upload =============== */
  const histList = document.getElementById("histList");

  async function loadHistory(selectId) {
    let rides = [];
    try {
      const r = await fetch("/api/rides");
      rides = await r.json();
    } catch (e) {
      rides = [];
    }
    const ids = new Set(rides.map((r) => r.id));
    [...compareSet].forEach((id) => {
      if (!ids.has(id)) {
        compareSet.delete(id);
        delete rideCache[id];
      }
    });
    renderHistory(rides);
    updateCompareTab();
    if (panels.compare.classList.contains("active")) buildCompare();
    if (rides.length === 0) {
      showEmpty();
    } else {
      const target =
        selectId && rides.find((x) => x.id === selectId)
          ? selectId
          : rides[0].id;
      selectRide(target);
    }
  }

  function showEmpty() {
    document.getElementById("emptyState").hidden = false;
    document.getElementById("map").style.visibility = "hidden";
    document.getElementById("rideTitle").textContent = "";
    clearRide();
  }

  function renderHistory(rides) {
    if (!rides.length) {
      histList.innerHTML = '<li class="hist-empty">Žádné jízdy</li>';
      return;
    }
    histList.innerHTML = rides
      .map(
        (r) =>
          `<li class="hist-item${compareSet.has(r.id) ? " cmp-on" : ""}" data-id="${r.id}">` +
          `<div class="hist-name">${r.name}</div>` +
          `<div class="hist-meta">${fmtDate(r.date)} · ${r.distance_km ?? "?"} km · ↑${
            r.gain_pedaled ?? "?"
          } m</div>` +
          `<label class="hist-cmp-label"><input type="checkbox" data-cmp="${r.id}"${
            compareSet.has(r.id) ? " checked" : ""
          } /> porovnat</label>` +
          `<button class="hist-del" data-del="${r.id}" title="Smazat">🗑</button>` +
          `</li>`
      )
      .join("");
  }

  histList.addEventListener("change", (e) => {
    const cb = e.target.closest("[data-cmp]");
    if (!cb) return;
    const id = cb.getAttribute("data-cmp");
    if (cb.checked) compareSet.add(id);
    else compareSet.delete(id);
    const item = histList.querySelector(`.hist-item[data-id="${id}"]`);
    if (item) item.classList.toggle("cmp-on", cb.checked);
    updateCompareTab();
    if (panels.compare.classList.contains("active")) buildCompare();
  });

  histList.addEventListener("click", (e) => {
    if (e.target.closest(".hist-cmp-label")) return;
    const del = e.target.closest("[data-del]");
    if (del) {
      e.stopPropagation();
      deleteRide(del.getAttribute("data-del"));
      return;
    }
    const item = e.target.closest(".hist-item");
    if (item) selectRide(item.getAttribute("data-id"));
  });

  async function selectRide(id) {
    try {
      const r = await fetch(`/api/rides/${id}`);
      if (!r.ok) throw new Error("not found");
      const payload = await r.json();
      rideCache[id] = payload;
      const meta = [...histList.querySelectorAll(".hist-item")]
        .map((el) => ({
          id: el.getAttribute("data-id"),
          name: el.querySelector(".hist-name").textContent,
        }))
        .find((m) => m.id === id);
      renderRide(payload, meta);
      [...histList.querySelectorAll(".hist-item")].forEach((el) =>
        el.classList.toggle("active", el.getAttribute("data-id") === id)
      );
    } catch (e) {
      console.error(e);
    }
  }

  async function deleteRide(id) {
    if (!confirm("Smazat tuto jízdu?")) return;
    try {
      await fetch(`/api/rides/${id}`, { method: "DELETE" });
    } catch (e) {
      /* ignore */
    }
    loadHistory();
  }

  async function uploadFiles(files) {
    const dz = document.getElementById("dropzone");
    dz.classList.add("uploading");
    let lastId = null;
    for (const file of files) {
      if (!/\.gpx$/i.test(file.name)) continue;
      try {
        const buf = await file.arrayBuffer();
        const res = await fetch("/api/upload", {
          method: "POST",
          headers: {
            "Content-Type": "application/gpx+xml",
            "X-Filename": encodeURIComponent(file.name),
          },
          body: buf,
        });
        if (res.ok) {
          const j = await res.json();
          lastId = j.ride && j.ride.id;
        } else {
          const j = await res.json().catch(() => ({}));
          alert("Chyba u " + file.name + ": " + (j.error || res.status));
        }
      } catch (e) {
        alert("Upload selhal: " + file.name);
      }
    }
    dz.classList.remove("uploading");
    loadHistory(lastId);
  }

  const fileInput = document.getElementById("fileInput");
  fileInput.addEventListener("change", () => {
    if (fileInput.files.length) uploadFiles([...fileInput.files]);
    fileInput.value = "";
  });

  const dropzone = document.getElementById("dropzone");
  ["dragenter", "dragover"].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    })
  );
  ["dragleave", "drop"].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
    })
  );
  dropzone.addEventListener("drop", (e) => {
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) uploadFiles(files);
  });

  /* =============== Tabs =============== */
  const tabs = document.querySelectorAll(".tab");
  const panels = {
    map: document.getElementById("tab-map"),
    charts: document.getElementById("tab-charts"),
    compare: document.getElementById("tab-compare"),
  };
  tabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      tabs.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      Object.values(panels).forEach((p) => p.classList.remove("active"));
      const target = btn.dataset.tab;
      panels[target].classList.add("active");
      if (target === "map") setTimeout(() => map.invalidateSize(), 50);
      if (target === "compare") buildCompare();
    });
  });

  /* =============== Init =============== */
  loadHistory();
})();
