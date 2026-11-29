#!/usr/bin/env python3
"""Build the semantic search index for the GlowSis AI chat.

Reads data/seed-clinics.json and embeds one chunk per COMPARABLE price
row (same comparability rule as isComparablePrice in lib/ai-chat.ts and
BrowseClinics.tsx: no bare per-unit / per-cc / per-shot rates, no
fractional syringes, no memberships, no consults, no member-only rates)
plus one chunk per clinic with no published prices. Chunk text:

    "{treatment} at {clinic}, {city} - {price} {unit}"   (price rows)
    "{clinic}, {city} - offers {services}"               (no-price clinics)

Each chunk is embedded with gemini-embedding-001 at 128 dimensions via
embedContent (one call per chunk; the model has no batch endpoint for
this key), quantized to int8 (per-vector scale = max absolute value),
and stored base64 in data/seed-embeddings.json as UTF-8 text.

Free-tier embedding quota is 100 requests/min, so the script paces all
workers to 80/min with a shared token bucket (plus Retry-After aware
backoff); firing faster collapses throughput to a 429 storm.

    {"dims": 128, "chunks": [{"text", "clinic", "city", "metro",
     "treatment", "price", "unit", "kind", "vec", "scale"}]}

The Gemini key comes from the registered custom.gemini connection via
the authd surrogate exchange; it never appears in this file, in
arguments, or in logs. The file stays UTF-8 text (ASCII JSON) because
the snapshot-push deploy path cannot carry binary files.

Usage:
    python3 scripts/build-embeddings.py [--out data/seed-embeddings.json]
                                         [--workers 8] [--limit N]

Resume: the script loads the output file if it exists and skips chunks
whose text is already embedded, writing progress incrementally (every
25 chunks), so an interrupted run resumes instead of restarting.
Rebuild after the seed data changes: delete data/seed-embeddings.json
first, or the new chunks are appended and stale ones stay.
"""
import argparse
import base64
import json
import math
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEED_PATH = os.path.join(ROOT, "data", "seed-clinics.json")
METROS_PATH = os.path.join(ROOT, "lib", "metros.ts")
EMBED_URL = (
    "https://generativelanguage.googleapis.com/v1beta/models/"
    "gemini-embedding-001:embedContent"
)
DIMS = 128
MAX_ATTEMPTS = 5
RETRYABLE = (429, 500, 502, 503, 504)


def load_metro_map() -> dict:
    """Parse CITY_TO_METRO out of lib/metros.ts (never hardcode it)."""
    text = open(METROS_PATH, encoding="utf-8").read()
    mapping = dict(re.findall(r'"([^"]+)":\s*"([^"]+)"', text))
    return mapping


def is_comparable(price_row: dict) -> bool:
    """Same rule as isComparablePrice in lib/ai-chat.ts."""
    u = price_row["unit"].lower()
    t = price_row["treatment"].lower()
    if "membership" in t or "consultation" in t or "visit fee" in t:
        return False
    if "per month" in u or "per consultation" in u or "per enhancement" in u:
        return False
    if "member" in u and "non-member" not in u:
        return False
    if re.search(r"per 0\.5", u):
        return False
    if re.search(r"\bper unit\b", u) and not re.search(r"\bper \d+ units?\b", u):
        return False
    if re.search(r"\bper cc\b", u) and not re.search(r"\bper \d+cc", u):
        return False
    if re.search(r"\bper shots?\b", u) and not re.search(r"\bper \d+ shots?\b", u):
        return False
    if re.search(r"\bper lines?\b", u) and not re.search(r"\bper \d+ lines?\b", u):
        return False
    return True


def parse_price_num(price) -> float | None:
    m = re.search(r"\d+(\.\d+)?", str(price).replace(",", ""))
    if not m:
        return None
    n = float(m.group(0))
    return n if math.isfinite(n) else None


def build_chunks(metro_map: dict) -> list:
    seed = json.load(open(SEED_PATH, encoding="utf-8"))
    chunks: list = []
    seen: set = set()
    for clinic in seed["clinics"]:
        name = clinic["name"]
        city = clinic["city"]
        metro = metro_map.get(city, city)
        prices = clinic.get("prices") or []
        if not prices:
            services = ", ".join(clinic.get("services") or [])
            text = f"{name}, {city} - offers {services}" if services else f"{name}, {city}"
            if text not in seen:
                seen.add(text)
                chunks.append({
                    "text": text, "clinic": name, "city": city, "metro": metro,
                    "treatment": "", "price": "", "unit": "", "kind": "clinic",
                })
            continue
        for p in prices:
            if not is_comparable(p):
                continue
            if parse_price_num(p["price"]) is None:
                continue
            text = re.sub(
                r"\s+", " ",
                f"{p['treatment']} at {name}, {city} - {p['price']} {p['unit']}",
            ).strip()
            if text in seen:
                continue
            seen.add(text)
            chunks.append({
                "text": text, "clinic": name, "city": city, "metro": metro,
                "treatment": p["treatment"], "price": str(p["price"]),
                "unit": p["unit"], "kind": "price",
            })
    return chunks


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


_thread_local = threading.local()

# Free-tier embedding quota is 100 requests/min
# (generativelanguage.googleapis.com/embed_content_free_tier_requests).
# Fire faster than that and every call 429s and backs off, collapsing
# throughput. A shared token bucket paces all workers to 80/min.
_RATE_LOCK = threading.Lock()
_RATE_CALLS: list = []  # timestamps (monotonic) of recent calls
_RATE_LIMIT = 80
_RATE_WINDOW = 60.0


def wait_for_rate_slot() -> None:
    while True:
        with _RATE_LOCK:
            now = time.monotonic()
            while _RATE_CALLS and _RATE_CALLS[0] <= now - _RATE_WINDOW:
                _RATE_CALLS.pop(0)
            if len(_RATE_CALLS) < _RATE_LIMIT:
                _RATE_CALLS.append(now)
                return
            sleep_for = _RATE_CALLS[0] + _RATE_WINDOW - now
        time.sleep(max(0.05, sleep_for))


def get_surrogate_request(text: str) -> urllib.request.Request:
    """Build an embedContent request with a per-thread surrogate.

    The surrogate is fetched once per thread and reused; a 401 refetches
    it. The key itself never appears here.
    """
    body = json.dumps({
        "model": "models/gemini-embedding-001",
        "content": {"parts": [{"text": text}]},
        "outputDimensionality": DIMS,
    }).encode("utf-8")
    request = urllib.request.Request(
        EMBED_URL, data=body,
        headers={"Content-Type": "application/json"}, method="POST",
    )
    add_surrogate_to_request(
        request, "custom.gemini",
        allowed_hosts=["generativelanguage.googleapis.com"],
    )
    return request


def embed_text(text: str) -> list:
    """Embed one chunk, retrying 429/5xx with exponential backoff."""
    delay = 1.0
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            wait_for_rate_slot()
            request = get_surrogate_request(text)
            with urllib.request.build_opener(NoRedirect()).open(request, timeout=30) as response:
                data = read_json_response(response)
            values = data["embedding"]["values"]
            if len(values) != DIMS:
                raise RuntimeError(f"expected {DIMS} dims, got {len(values)}")
            return values
        except urllib.error.HTTPError as e:
            if e.code in RETRYABLE and attempt < MAX_ATTEMPTS:
                # Honor Retry-After when Google sends one.
                retry_after = e.headers.get("Retry-After") if e.headers else None
                try:
                    delay = max(delay, float(retry_after)) if retry_after else delay
                except ValueError:
                    pass
                time.sleep(delay)
                delay *= 2
                continue
            raise RuntimeError(f"embedContent HTTP {e.code} for {text[:60]!r}") from e
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < MAX_ATTEMPTS:
                time.sleep(delay)
                delay *= 2
                continue
            raise RuntimeError(f"embedContent failed for {text[:60]!r}: {e}") from e
    raise RuntimeError("unreachable")


def quantize(values: list) -> tuple[str, float]:
    """Per-vector int8 quantization; returns (base64 bytes, scale)."""
    scale = max(abs(v) for v in values)
    if scale == 0:
        scale = 1.0
    q = bytes(max(-127, min(127, round(v / scale * 127))) & 0xFF for v in values)
    return base64.b64encode(q).decode("ascii"), scale


def write_index(path: str, chunks: list) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"dims": DIMS, "chunks": chunks}, f, ensure_ascii=True)
    os.replace(tmp, path)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", default=os.path.join(ROOT, "data", "seed-embeddings.json"))
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit", type=int, default=0, help="embed at most N chunks (for testing)")
    args = ap.parse_args()

    metro_map = load_metro_map()
    all_chunks = build_chunks(metro_map)
    if args.limit:
        all_chunks = all_chunks[: args.limit]
    print(f"{len(all_chunks)} chunks to embed ({args.workers} workers)")

    done: dict = {}
    if os.path.exists(args.out):
        existing = json.load(open(args.out, encoding="utf-8"))
        for c in existing.get("chunks", []):
            if c.get("vec"):
                done[c["text"]] = c
        print(f"resuming: {len(done)} already embedded")
    todo = [c for c in all_chunks if c["text"] not in done]
    print(f"{len(todo)} remaining")

    lock = threading.Lock()
    completed = [0]
    failed: list = []

    def work(chunk: dict) -> None:
        try:
            values = embed_text(chunk["text"])
            vec, scale = quantize(values)
            record = dict(chunk, vec=vec, scale=scale)
            with lock:
                done[chunk["text"]] = record
                completed[0] += 1
                n = completed[0]
                if n % 25 == 0 or n == len(todo):
                    write_index(args.out, [done[c["text"]] for c in all_chunks if c["text"] in done])
                if n % 100 == 0:
                    print(f"  {n}/{len(todo)} embedded")
        except Exception as e:  # noqa: BLE001 - collect and report at the end
            with lock:
                failed.append((chunk["text"], str(e)))

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(work, c) for c in todo]
        for fut in as_completed(futures):
            fut.result()

    write_index(args.out, [done[c["text"]] for c in all_chunks if c["text"] in done])
    size = os.path.getsize(args.out)
    print(f"wrote {args.out}: {len(done)}/{len(all_chunks)} chunks, {size/1024:.0f} KB")
    if failed:
        print(f"FAILED: {len(failed)} chunks")
        for text, err in failed[:10]:
            print(f"  {text[:70]!r}: {err}")
        return 1
    if len(done) != len(all_chunks):
        print(f"WARNING: {len(all_chunks) - len(done)} chunks missing")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
