#!/usr/bin/env python3
"""Build a compact bundled PATH timetable (public/path-schedule.json).

Fetches PANYNJ's official weekday and weekend schedule AEM page models
(which stay current even when the published PATH GTFS zip lags behind),
parses every timetable table, and emits compact per-corridor trip arrays.

Usage:
  python3 scripts/build_path_schedule.py
  python3 scripts/build_path_schedule.py --weekday /tmp/path_weekday.json --weekend /tmp/path_weekend.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

WEEKDAY_URL = (
    'https://www.panynj.gov/content/path/en/schedules-maps/weekday-schedules.model.json'
)
WEEKEND_URL = (
    'https://www.panynj.gov/content/path/en/schedules-maps/weekend-schedules.model.json'
)
DEFAULT_OUT = Path(__file__).resolve().parent.parent / 'public' / 'path-schedule.json'

# Canonical corridor definitions keyed by exact ordered station-code tuple
CORRIDOR_SPECS = {
    ('NWK', 'HAR', 'JSQ', 'GRV', 'EXP', 'WTC'): (
        'RED_N',
        'PATH_RED',
        'N',
        'World Trade Center',
    ),
    ('WTC', 'EXP', 'GRV', 'JSQ', 'HAR', 'NWK'): (
        'RED_S',
        'PATH_RED',
        'S',
        'Newark',
    ),
    ('HOB', 'NEW', 'EXP', 'WTC'): (
        'GRN_N',
        'PATH_GRN',
        'N',
        'World Trade Center',
    ),
    ('WTC', 'EXP', 'NEW', 'HOB'): (
        'GRN_S',
        'PATH_GRN',
        'S',
        'Hoboken',
    ),
    ('HOB', 'CHR', '09S', '14S', '23S', '33S'): (
        'BLU_N',
        'PATH_BLU',
        'N',
        '33rd Street',
    ),
    ('33S', '23S', '14S', '09S', 'CHR', 'HOB'): (
        'BLU_S',
        'PATH_BLU',
        'S',
        'Hoboken',
    ),
    ('JSQ', 'GRV', 'NEW', 'CHR', '09S', '14S', '23S', '33S'): (
        'YEL_N',
        'PATH_YEL',
        'N',
        '33rd Street',
    ),
    ('33S', '23S', '14S', '09S', 'CHR', 'NEW', 'GRV', 'JSQ'): (
        'YEL_S',
        'PATH_YEL',
        'S',
        'Journal Square',
    ),
    ('JSQ', 'GRV', 'NEW', 'HOB', 'CHR', '09S', '14S', '23S', '33S'): (
        'ATW_N',
        'PATH_BLU_YEL',
        'N',
        '33rd Street via Hoboken',
    ),
    ('33S', '23S', '14S', '09S', 'CHR', 'HOB', 'NEW', 'GRV', 'JSQ'): (
        'ATW_S',
        'PATH_BLU_YEL',
        'S',
        'Journal Square via Hoboken',
    ),
}

HEADER_STATION_MAP = [
    ('newark', 'NWK'),
    ('harrison', 'HAR'),
    ('journal square', 'JSQ'),
    ('jsq', 'JSQ'),
    ('grove', 'GRV'),
    ('exchange', 'EXP'),
    ('world trade', 'WTC'),
    ('wtc', 'WTC'),
    ('newport', 'NEW'),
    ('hoboken', 'HOB'),
    ('christopher', 'CHR'),
    ('chris', 'CHR'),
    ('9 st', '09S'),
    ('9th', '09S'),
    ('14 st', '14S'),
    ('14th', '14S'),
    ('23 st', '23S'),
    ('23rd', '23S'),
    ('33 st', '33S'),
    ('33rd', '33S'),
]

TIME_RE = re.compile(r'^(\d{1,2}):(\d{2})\s*([AP]M)$', re.IGNORECASE)


class TableParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.in_cell = False
        self.rows: list[list[str]] = []
        self._row: list[str] = []
        self._cell: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == 'tr':
            self._row = []
        elif tag in ('td', 'th'):
            self.in_cell = True
            self._cell = []

    def handle_endtag(self, tag: str) -> None:
        if tag in ('td', 'th'):
            self.in_cell = False
            text = re.sub(r'\s+', ' ', ''.join(self._cell)).strip()
            self._row.append(text)
        elif tag == 'tr':
            if any(self._row):
                self.rows.append(self._row)

    def handle_data(self, data: str) -> None:
        if self.in_cell:
            self._cell.append(data)


def header_to_code(cell: str) -> str:
    norm = re.sub(r'\s+', ' ', cell).strip().lower()
    for needle, code in HEADER_STATION_MAP:
        if needle in norm:
            return code
    raise ValueError(f'Unrecognized PATH table column header: {cell!r}')


def parse_time_min(cell: str) -> int | None:
    s = cell.strip()
    if not s or set(s) <= {'-', '—', '–', '.'}:
        return None
    m = TIME_RE.match(s)
    if not m:
        raise ValueError(f'Unexpected timetable cell value: {cell!r}')
    hour = int(m.group(1)) % 12
    minute = int(m.group(2))
    if m.group(3).upper() == 'PM':
        hour += 12
    return hour * 60 + minute


def encode_row(cells: list[str]) -> list[int]:
    """Encode a trip row as [originMin, offset1, offset2, ...], using -1 for skipped stops."""
    raw = [parse_time_min(c) for c in cells]
    # First non-null stop defines the base minute (normally index 0)
    origin_idx = next((i for i, v in enumerate(raw) if v is not None), None)
    if origin_idx is None:
        raise ValueError(f'Empty timetable row: {cells!r}')
    if origin_idx != 0:
        raise ValueError(f'Origin stop missing in row: {cells!r}')

    origin = raw[0]
    assert origin is not None
    encoded = [origin]
    prev = origin
    for v in raw[1:]:
        if v is None:
            encoded.append(-1)
            continue
        adj = v
        while adj < prev:
            adj += 1440
        if adj - prev > 120:
            raise ValueError(f'Suspicious inter-stop jump in row {cells!r}: {prev} -> {adj}')
        encoded.append(adj - origin)
        prev = adj
    return encoded


def extract_accordion_tables(acc_list: dict) -> dict[str, list[list[int]]]:
    """Extract {corridor_id: [[depMin, off1, ...], ...]} from an AEM accordionlist node."""
    result: dict[str, list[list[int]]] = {}
    items = acc_list.get(':items', {})
    order = acc_list.get(':itemsOrder') or list(items.keys())
    for ak in order:
        acc = items.get(ak)
        if not isinstance(acc, dict):
            continue
        for iv in acc.get(':items', {}).values():
            if not (isinstance(iv, dict) and isinstance(iv.get('text'), str) and '<table' in iv['text']):
                continue
            parser = TableParser()
            parser.feed(iv['text'])
            if len(parser.rows) < 2:
                continue
            codes = tuple(header_to_code(c) for c in parser.rows[0])
            spec = CORRIDOR_SPECS.get(codes)
            if not spec:
                raise ValueError(f'Unknown PATH corridor column order: {codes}')
            cid = spec[0]
            trips: list[list[int]] = []
            for row in parser.rows[1:]:
                if len(row) != len(codes):
                    raise ValueError(f'Row length mismatch in {cid}: {row!r}')
                trips.append(encode_row(row))
            # Deduplicate identical trips and sort by origin departure minute
            deduped = sorted({tuple(t) for t in trips})
            result[cid] = [list(t) for t in deduped]
    return result


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode('utf-8'))


def load_or_fetch(path_arg: str | None, url: str) -> dict:
    if path_arg:
        with open(path_arg, 'r', encoding='utf-8') as f:
            return json.load(f)
    return fetch_json(url)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--weekday', help='Path to cached weekday-schedules.model.json')
    ap.add_argument('--weekend', help='Path to cached weekend-schedules.model.json')
    ap.add_argument('--out', default=str(DEFAULT_OUT), help='Output JSON path')
    args = ap.parse_args()

    wd_data = load_or_fetch(args.weekday, WEEKDAY_URL)
    we_data = load_or_fetch(args.weekend, WEEKEND_URL)

    wd_root = wd_data[':items']['root'][':items']
    wd_lists = [v for k, v in wd_root.items() if isinstance(v, dict) and 'accordionlist' in k]
    if len(wd_lists) != 1:
        raise RuntimeError(f'Expected 1 weekday accordionlist, found {len(wd_lists)}')
    weekday_trips = extract_accordion_tables(wd_lists[0])

    we_root = we_data[':items']['root'][':items']
    sat_trips: dict[str, list[list[int]]] | None = None
    sun_trips: dict[str, list[list[int]]] | None = None
    for k, v in we_root.items():
        if not (isinstance(v, dict) and 'accordionlist' in k):
            continue
        title = (v.get('title') or '').lower()
        if 'saturday' in title:
            sat_trips = extract_accordion_tables(v)
        elif 'sunday' in title:
            sun_trips = extract_accordion_tables(v)

    if sat_trips is None or sun_trips is None:
        raise RuntimeError('Could not locate both Saturday and Sunday accordion lists')

    corridors = []
    for codes, (cid, route_id, direction, headsign) in CORRIDOR_SPECS.items():
        wd = weekday_trips.get(cid, [])
        sa = sat_trips.get(cid, [])
        su = sun_trips.get(cid, [])
        if not (wd and sa and su):
            raise RuntimeError(f'Missing trips for {cid}: wd={len(wd)} sa={len(sa)} su={len(su)}')
        corridors.append(
            {
                'id': cid,
                'routeId': route_id,
                'dir': direction,
                'headsign': headsign,
                'stops': [f'PATH_{c}' for c in codes],
                'weekday': wd,
                'saturday': sa,
                'sunday': su,
            }
        )

    payload = {
        'generatedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'source': 'panynj.gov official PATH schedules',
        'corridors': corridors,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, separators=(',', ':'))
    out_path.write_text(raw + '\n', encoding='utf-8')

    total_wd = sum(len(c['weekday']) for c in corridors)
    total_sa = sum(len(c['saturday']) for c in corridors)
    total_su = sum(len(c['sunday']) for c in corridors)
    print(
        f'Wrote {out_path} ({len(raw):,} bytes): '
        f'{len(corridors)} corridors, weekday={total_wd}, saturday={total_sa}, sunday={total_su}'
    )
    return 0


if __name__ == '__main__':
    sys.exit(main())
