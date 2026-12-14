#!/usr/bin/env python3
"""Aesthetik mint canary (pens :25270).

Asserts end-to-end mint health: POST /mint -> slug, GET /p/<slug> 200,
GET /export/<slug>.html Content-Type text/html AND contains '<html' in
its first bytes. Anti-burst: max 3 attempts, 10s exponential backoff,
30s total deadline (connection-level failures only; HTTP errors are loud
FAIL immediately). Prints one complete JSON receipt; exit 0=PASS, 1=FAIL.
Env overrides: AESTHETIK_MINT_URL (default http://127.0.0.1:25270),
AESTHETIK_CANARY_ATTEMPTS, AESTHETIK_CANARY_BACKOFF_S, AESTHETIK_CANARY_DEADLINE_S.
"""
import json, os, sys, time, urllib.error, urllib.request

BASE = os.environ.get("AESTHETIK_MINT_URL", "http://127.0.0.1:25270").rstrip("/")
ATTEMPTS = int(os.environ.get("AESTHETIK_CANARY_ATTEMPTS", "3"))
BACKOFF = float(os.environ.get("AESTHETIK_CANARY_BACKOFF_S", "10"))
DEADLINE = float(os.environ.get("AESTHETIK_CANARY_DEADLINE_S", "30"))
SLUG = "canary-" + time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())


def http(method, path, body=None, timeout=25):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"} if body is not None else {}
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.headers.get_content_type(), r.read()


def attempt():
    payload = {"source": json.dumps({"canary": True, "slug": SLUG}),
               "format": "json", "preset": "dune-visual",
               "title": "mint canary " + SLUG, "slug": SLUG}
    status, _, body = http("POST", "/mint", payload)
    mint = json.loads(body.decode("utf-8", "replace"))
    if status != 200 or not mint.get("ok") or not mint.get("slug"):
        raise RuntimeError(f"mint FAIL status={status} body={body.decode('utf-8','replace')}")
    slug = mint["slug"]
    pstatus, pctype, pbody = http("GET", f"/p/{slug}")
    if pstatus != 200:
        raise RuntimeError(f"page FAIL status={pstatus} slug={slug}")
    estatus, ectype, ebody = http("GET", f"/export/{slug}.html")
    head = ebody[:4096].lower()
    if estatus != 200 or ectype != "text/html" or b"<html" not in head:
        raise RuntimeError(f"export FAIL status={estatus} ctype={ectype} bytes={len(ebody)} has_html_tag={b'<html' in head} slug={slug}")
    return {"slug": slug, "mint_status": status, "page_status": pstatus,
            "page_content_type": pctype, "export_status": estatus,
            "export_content_type": ectype, "export_bytes": len(ebody),
            "export_has_html_tag": True, "mint": mint}


def main():
    t0 = time.time()
    receipt = {"check": "aesthetik_mint", "base": BASE, "slug_hint": SLUG,
               "attempts": [], "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t0))}
    last_err = None
    for i in range(1, ATTEMPTS + 1):
        try:
            result = attempt()
            receipt["attempts"].append({"n": i, "ok": True})
            receipt.update({"verdict": "PASS", "result": result,
                            "elapsed_s": round(time.time() - t0, 2)})
            print(json.dumps(receipt, indent=2))
            return 0
        except urllib.error.URLError as e:  # connection refused etc: anti-burst retry
            last_err = f"{type(e).__name__}: {e}"
            receipt["attempts"].append({"n": i, "ok": False, "error": last_err})
            wait = BACKOFF * (2 ** (i - 1))
            if i < ATTEMPTS and (time.time() - t0) + wait < DEADLINE:
                time.sleep(wait)
            else:
                break
        except Exception as e:
            last_err = f"{type(e).__name__}: {e}"
            receipt["attempts"].append({"n": i, "ok": False, "error": last_err})
            break
    receipt.update({"verdict": "FAIL", "error": last_err,
                    "elapsed_s": round(time.time() - t0, 2)})
    print(json.dumps(receipt, indent=2))
    return 1


if __name__ == "__main__":
    sys.exit(main())
