#!/usr/bin/env python3
"""Zpracuje GPX: klasifikace bodů (lanovka / nahoru / sjezd / rovina),
segmentace a souhrnné statistiky.

Použití:
  - jako modul:  from generate_data import process_gpx ; payload = process_gpx(path_or_bytes)
  - jako CLI:    python3 generate_data.py [GPX_FILE]  -> zapíše data.js (kompat. se starou appkou)
"""
import xml.etree.ElementTree as ET
import math
import json
import os
import sys
from datetime import datetime

GPX_NS = '{http://www.topografix.com/GPX/1/1}'
NS = {'gpx': 'http://www.topografix.com/GPX/1/1',
      'tpx': 'http://www.garmin.com/xmlschemas/TrackPointExtension/v1'}


def haversine(a, b):
    R = 6371000.0
    p1, p2 = math.radians(a['lat']), math.radians(b['lat'])
    dphi = math.radians(b['lat'] - a['lat'])
    dlam = math.radians(b['lon'] - a['lon'])
    h = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlam / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def _root_from(source):
    """source: cesta (str), bytes nebo file-like."""
    if isinstance(source, (bytes, bytearray)):
        return ET.fromstring(source)
    return ET.parse(source).getroot()


def _parse_points(root):
    pts = []
    for tp in root.iter(GPX_NS + 'trkpt'):
        ele = tp.find('gpx:ele', NS)
        t = tp.find('gpx:time', NS)
        hr = tp.find('.//tpx:hr', NS)
        pts.append({
            'lat': float(tp.get('lat')),
            'lon': float(tp.get('lon')),
            'ele': float(ele.text) if ele is not None else 0.0,
            'time': datetime.fromisoformat(t.text.replace('Z', '+00:00')) if t is not None else None,
            'hr': int(hr.text) if hr is not None else None,
        })
    return pts


def process_gpx(source):
    """Vrátí dict {'stats': {...}, 'track': [...]} připravený pro frontend."""
    root = _root_from(source)
    pts = _parse_points(root)
    if len(pts) < 2:
        raise ValueError("GPX neobsahuje dostatek trackpointů.")

    n = len(pts)
    eles = [p['ele'] for p in pts]

    # Vyhlazení výšky (klouzavý průměr) kvůli GPS šumu
    w = 15
    smooth = [sum(eles[max(0, i - w):min(n, i + w + 1)]) /
              (min(n, i + w + 1) - max(0, i - w)) for i in range(n)]

    # Per-point: VAM (m/h), okénkový tep, horizontální rychlost
    WIN = 30
    vam = [0.0] * n
    hrw = [None] * n
    spd = [0.0] * n
    for i in range(n):
        lo = max(0, i - WIN)
        hi = min(n - 1, i + WIN)
        dt = (pts[hi]['time'] - pts[lo]['time']).total_seconds() if pts[hi]['time'] and pts[lo]['time'] else 0
        de = smooth[hi] - smooth[lo]
        vam[i] = (de / dt * 3600) if dt > 0 else 0
        hv = [pts[j]['hr'] for j in range(lo, hi + 1) if pts[j]['hr'] is not None]
        hrw[i] = sum(hv) / len(hv) if hv else None
        dd = sum(haversine(pts[k - 1], pts[k]) for k in range(lo + 1, hi + 1))
        spd[i] = (dd / dt * 3.6) if dt > 0 else 0

    def classify_no_lift(i):
        if vam[i] < -150:
            return 'descent'
        if vam[i] > 100:
            return 'climb'
        return 'flat'

    def classify(i):
        if vam[i] > 1500 and (hrw[i] is None or hrw[i] < 110):
            return 'lift'
        return classify_no_lift(i)

    types = [classify(i) for i in range(n)]

    # Vyčistit: doplnit krátké mezery v lanovce a odstranit krátké bliky
    i = 0
    while i < n:
        if types[i] != 'lift':
            j = i
            while j < n and types[j] != 'lift':
                j += 1
            if i > 0 and j < n and (j - i) < 30:
                for k in range(i, j):
                    types[k] = 'lift'
            i = j
        else:
            i += 1
    i = 0
    while i < n:
        if types[i] == 'lift':
            j = i
            while j < n and types[j] == 'lift':
                j += 1
            if (j - i) < 20:
                for k in range(i, j):
                    types[k] = classify_no_lift(k)
            i = j
        else:
            i += 1

    # Kumulativní vzdálenost
    cum = [0.0] * n
    for i in range(1, n):
        cum[i] = cum[i - 1] + haversine(pts[i - 1], pts[i])

    t0 = pts[0]['time']

    # Downsampling pro browser (~každý 3. bod), hranice typů zachovat
    keep = [False] * n
    keep[0] = keep[n - 1] = True
    for i in range(n):
        if i % 3 == 0:
            keep[i] = True
        if i > 0 and types[i] != types[i - 1]:
            keep[i] = True
            keep[i - 1] = True

    track = []
    for i in range(n):
        if not keep[i]:
            continue
        track.append({
            'lat': round(pts[i]['lat'], 6),
            'lon': round(pts[i]['lon'], 6),
            'ele': round(smooth[i], 1),
            't': round((pts[i]['time'] - t0).total_seconds()) if pts[i]['time'] and t0 else 0,
            'd': round(cum[i] / 1000, 3),
            'hr': pts[i]['hr'],
            'spd': round(spd[i], 1),
            'type': types[i],
        })

    # Souhrnné statistiky
    gain = pedaled = lift_gain = descent_loss = 0.0
    thr = 1.0
    prev = smooth[0]
    lift_time = climb_time = descent_time = 0
    for i in range(1, n):
        dt = (pts[i]['time'] - pts[i - 1]['time']).total_seconds() if pts[i]['time'] and pts[i - 1]['time'] else 0
        if types[i] == 'lift':
            lift_time += dt
        elif types[i] == 'climb':
            climb_time += dt
        elif types[i] == 'descent':
            descent_time += dt
        de = smooth[i] - prev
        if abs(de) >= thr:
            if de > 0:
                gain += de
                if types[i] == 'lift':
                    lift_gain += de
                else:
                    pedaled += de
            else:
                descent_loss += -de
            prev = smooth[i]

    hrs = [p['hr'] for p in pts if p['hr'] is not None]
    total_time = (pts[-1]['time'] - pts[0]['time']).total_seconds() if pts[-1]['time'] and pts[0]['time'] else 0
    stats = {
        'distance_km': round(cum[-1] / 1000, 1),
        'max_ele': round(max(eles)),
        'min_ele': round(min(eles)),
        'total_time': round(total_time),
        'start': pts[0]['time'].isoformat() if pts[0]['time'] else None,
        'avg_hr': round(sum(hrs) / len(hrs)) if hrs else None,
        'max_hr': max(hrs) if hrs else None,
        'max_spd': round(max(spd), 1) if spd else 0,
        'gain_total': round(gain),
        'gain_pedaled': round(pedaled),
        'gain_lift': round(lift_gain),
        'loss': round(descent_loss),
        'lift_time': round(lift_time),
        'climb_time': round(climb_time),
        'descent_time': round(descent_time),
    }

    return {'stats': stats, 'track': track}


def main():
    gpx = sys.argv[1] if len(sys.argv) > 1 else os.environ.get(
        "GPX_FILE",
        "/Users/tom/Downloads/2026-06-21-084417-Outdoor Cycling-MF-Watch.gpx")
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data.js")
    payload = process_gpx(gpx)
    with open(out, 'w', encoding='utf-8') as f:
        f.write("window.RIDE = ")
        json.dump(payload, f, ensure_ascii=False)
        f.write(";\n")
    print(f"Hotovo -> {out}")
    print(f"  bodů v exportu: {len(payload['track'])}")
    print(f"  statistiky: {json.dumps(payload['stats'], ensure_ascii=False, indent=2)}")


if __name__ == "__main__":
    main()
