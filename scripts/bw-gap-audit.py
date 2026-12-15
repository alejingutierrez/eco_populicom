#!/usr/bin/env python3
"""
DAT-07 · Cruce mención por mención entre Brandwatch y ECO.

Baja de Brandwatch las menciones de UNA búsqueda y UN tipo de página en una
ventana de días (hora de Puerto Rico), las busca en ECO por `bw_resource_id`
y dice cuáles faltan y cuánto tardó Brandwatch en añadirlas.

Costo: una petición a Brandwatch por cada 5,000 menciones (casi siempre una).
Antes de correr, mira la línea `CUOTA-USADA max=N techo=24` del log de
`eco-ingestion`: si N + tus peticiones se acerca a 24, espera 10 minutos.

Uso (desde el monorepo, con las credenciales de AWS cargadas):

    set -a && source .env && set +a
    export BW_TOKEN=$(aws secretsmanager get-secret-value \
        --secret-id eco/brandwatch-token --query SecretString --output text)
    python3 scripts/bw-gap-audit.py gobernadora 2003987440 youtube \
        2026-11-10 2026-12-09 --cache /tmp/dat07

`--cache DIR` guarda la descarga y la reutiliza: repetir el análisis no gasta
cuota. El método completo está en docs/tecnica/dat-07-comparacion-brandwatch.md.
"""
import argparse
import collections
import json
import os
import statistics
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta
from urllib.parse import urlencode
from urllib.request import Request, urlopen

PAGE_SIZE = 5000
LOOKBACK_HOURS = 8  # INCREMENTAL_LOOKBACK_MS de infra/lambda/ingestion/index.ts


def eco_query(sql):
    with tempfile.NamedTemporaryFile(suffix=".json") as out:
        subprocess.run(
            ["aws", "lambda", "invoke", "--function-name", "eco-migration",
             "--payload", json.dumps({"action": "custom-query", "query": sql}),
             "--cli-binary-format", "raw-in-base64-out", out.name],
            capture_output=True, check=True)
        return json.loads(json.load(open(out.name))["body"])["rows"]


def window_utc(first_day, last_day):
    """Días naturales de Puerto Rico (UTC−4, sin horario de verano)."""
    start = datetime.strptime(first_day, "%Y-%m-%d") + timedelta(hours=4)
    end = datetime.strptime(last_day, "%Y-%m-%d") + timedelta(days=1, hours=4)
    return start.strftime("%Y-%m-%dT%H:%M:%S"), end.strftime("%Y-%m-%dT%H:%M:%S")


def bw_mentions(project_id, query_id, page_type, start, end, cache):
    path = cache and os.path.join(cache, f"{query_id}_{page_type}_{start[:10]}_{end[:10]}.json")
    if path and os.path.exists(path):
        return json.load(open(path)), 0
    token = os.environ["BW_TOKEN"]
    results, page, requests = [], 0, 0
    while True:
        params = urlencode({
            "queryId": query_id, "startDate": start, "endDate": end,
            "pageType": page_type, "pageSize": PAGE_SIZE, "page": page,
            "orderBy": "date", "orderDirection": "asc"})
        req = Request(
            f"https://api.brandwatch.com/projects/{project_id}/data/mentions?{params}",
            headers={"Authorization": f"Bearer {token}"})
        # Sin reintentos a propósito: un 429 también gasta cuota. Si falla, espera.
        data = json.loads(urlopen(req, timeout=120).read())
        requests += 1
        results += data.get("results", [])
        if len(results) >= data.get("resultsTotal", 0) or not data.get("results"):
            break
        page += 1
    if path:
        os.makedirs(cache, exist_ok=True)
        json.dump(results, open(path, "w"))
    return results, requests


def hours_late(mention):
    fmt = "%Y-%m-%dT%H:%M:%S"
    return (datetime.strptime(mention["added"][:19], fmt)
            - datetime.strptime(mention["date"][:19], fmt)).total_seconds() / 3600


def describe(label, group):
    delays = sorted(hours_late(m) for m in group if m.get("added") and m.get("date"))
    if not delays:
        return
    print(f"  {label}: {len(delays)} · Brandwatch las añadió entre {delays[0]:.0f} h y "
          f"{delays[-1]:.0f} h después de publicadas (mediana {statistics.median(delays):.0f} h) · "
          f"{sum(d > LOOKBACK_HOURS for d in delays)} con más de {LOOKBACK_HOURS} h")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("agency_slug")
    ap.add_argument("query_id")
    ap.add_argument("page_type", help="pageType de Brandwatch: news, youtube, instagram_public…")
    ap.add_argument("first_day", help="AAAA-MM-DD, primer día (Puerto Rico)")
    ap.add_argument("last_day", help="AAAA-MM-DD, último día incluido")
    ap.add_argument("--cache")
    a = ap.parse_args()
    if not a.agency_slug.replace("-", "").isalnum() or not a.query_id.isdigit():
        sys.exit("agency_slug o query_id inválidos")

    agency = eco_query(
        f"SELECT brandwatch_project_id p FROM agencies WHERE slug = '{a.agency_slug}'")
    if not agency:
        sys.exit(f"No existe la agencia {a.agency_slug}")
    start, end = window_utc(a.first_day, a.last_day)
    bw, requests = bw_mentions(agency[0]["p"], a.query_id, a.page_type, start, end, a.cache)

    ids = [m["resourceId"] for m in bw]
    eco = []
    for i in range(0, len(ids), 400):
        chunk = "','".join(x for x in ids[i:i + 400] if x.isalnum())
        eco += eco_query(
            "SELECT m.bw_resource_id r, a.slug s, m.page_type p FROM mentions m "
            f"JOIN agencies a ON a.id = m.agency_id WHERE m.bw_resource_id IN ('{chunk}')")
    mine = {r["r"]: r for r in eco if r["s"] == a.agency_slug}
    present = [m for m in bw if m["resourceId"] in mine]
    missing = [m for m in bw if m["resourceId"] not in mine]

    pct = 100 * len(present) / len(bw) if bw else 100
    print(f"{a.agency_slug} · búsqueda {a.query_id} · {a.page_type} · {a.first_day} a {a.last_day}")
    print(f"  Brandwatch {len(bw)} · en ECO {len(present)} · faltan {len(missing)} · "
          f"coincidencia {pct:.1f} % · peticiones a Brandwatch: {requests}")
    saved_as = collections.Counter(mine[m["resourceId"]]["p"] for m in present)
    print(f"  ECO las guarda como: {dict(saved_as)}")
    describe("Las que están", present)
    describe("Las que faltan", missing)
    if missing:
        print(f"  Faltantes por tipo: {dict(collections.Counter(m.get('pubType') for m in missing))}")
        print(f"  Faltantes por dominio: {collections.Counter(m.get('domain') for m in missing).most_common(6)}")
        for m in missing[:5]:
            print(f"    {m['date'][:16]} (añadida {m.get('added', '')[:16]}) {m.get('url', '')[:90]}")


if __name__ == "__main__":
    main()
