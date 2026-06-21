# 🚵 Trailscope

Lightweight web app for analyzing cycling / MTB GPX rides — with automatic
**chairlift detection**, descent segmentation, an interactive map and charts.
Built for bike-park style rides (e.g. Saalbach / Leogang) where you mix pedaling,
climbs, descents and lift rides.

No external Python dependencies — standard library only.

## Features

- **Multi-GPX history** — upload several rides, switch between them in the sidebar.
- **Drag & drop upload** — files are processed server-side and stored on disk.
- **Automatic segmentation** — every point is classified as `lift`, `climb`,
  `descent` or `flat` using vertical speed (VAM) and heart rate.
- **Color-coded route map** (Leaflet + OpenTopoMap) with numbered descents.
- **Segment detail panel** — click a segment for distance, time, gradient, VAM,
  speed, HR, elevation, coordinates and a reverse-geocoded location (Nominatim).
- **Charts tab** — elevation, heart rate, speed and time (Chart.js).

## Run

```bash
./run.sh
```

Then open http://localhost:8765/ and drop a `.gpx` file into the sidebar.

Optional custom port:

```bash
./run.sh 9000
```

## Project structure

| File | Purpose |
| --- | --- |
| `server.py` | Local HTTP server: upload + rides API + static files |
| `generate_data.py` | GPX parsing, classification and lift detection |
| `app.js` | Frontend (map, history, detail panel, charts) |
| `index.html` / `style.css` | UI |
| `rides/` | Stored rides (git-ignored) |

## How classification works

Elevation is smoothed with a 15-point moving average. VAM (vertical ascent rate,
m/h) and heart rate are computed over a ±30 s window:

- **lift** — VAM > 1500 m/h **and** HR < 110 bpm
- **descent** — VAM < -150 m/h
- **climb** — VAM > 100 m/h
- **flat** — everything else

Lift segments are cleaned up (small gaps filled, very short runs removed) to avoid
flickering between types.
