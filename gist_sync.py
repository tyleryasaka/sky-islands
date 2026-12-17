"""Tiny GitHub Gist client used to share worlds between friends.

Each player owns one secret gist containing their world as JSON. You write to
your own gist and only ever read your friend's, so you can't overwrite each
other. Uses only the standard library (no extra packages to install).
"""

import json
import ssl
import urllib.error
import urllib.request

API = "https://api.github.com"
FILENAME = "sky_islands_world.json"
DESCRIPTION = "Sky Islands world (Anki add-on)"
TIMEOUT = 12


class SyncError(Exception):
    pass


def _ssl_context():
    # Anki's bundled Python may not see the macOS keychain, so prefer certifi.
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


def _request(method, url, token=None, body=None, timeout=TIMEOUT):
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "sky-islands-anki-addon",
    }
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        if e.code == 401:
            raise SyncError("GitHub rejected the token. Check it in Settings.")
        if e.code == 403:
            raise SyncError("GitHub refused the request. The token may be missing the gist permission, or you've hit a rate limit.")
        if e.code == 404:
            raise SyncError("No world found for that code. Check the code in Settings.")
        raise SyncError("GitHub returned error %d." % e.code)
    except urllib.error.URLError as e:
        raise SyncError("Couldn't reach GitHub (%s). Check your connection." % getattr(e, "reason", e))
    except (TimeoutError, OSError) as e:
        raise SyncError("Couldn't reach GitHub (%s)." % e)
    except ValueError:
        raise SyncError("GitHub sent back something unreadable.")


def push_world(token, gist_id, snapshot, timeout=TIMEOUT):
    """Create or update your gist. Returns the gist id."""
    if not token:
        raise SyncError("Add a GitHub token in Settings to share your world.")
    files = {FILENAME: {"content": json.dumps(snapshot, indent=1)}}
    if gist_id:
        try:
            _request("PATCH", "%s/gists/%s" % (API, gist_id), token, {"files": files}, timeout)
            return gist_id
        except SyncError as e:
            if "No world found" not in str(e):
                raise
            # The gist was deleted; fall through and make a fresh one.
    result = _request("POST", API + "/gists", token,
                      {"description": DESCRIPTION, "public": False, "files": files}, timeout)
    new_id = result.get("id")
    if not new_id:
        raise SyncError("GitHub didn't return a world code.")
    return new_id


def fetch_world(gist_id, token=None, timeout=TIMEOUT):
    """Read a friend's world. Secret gists are readable by anyone with the code."""
    gist_id = (gist_id or "").strip()
    if not gist_id:
        raise SyncError("Add your friend's world code in Settings.")
    gist = _request("GET", "%s/gists/%s" % (API, gist_id), token, None, timeout)
    entry = (gist.get("files") or {}).get(FILENAME)
    if not entry:
        raise SyncError("That code points to a gist, but not a Sky Islands world.")
    content = entry.get("content")
    if entry.get("truncated") or content is None:
        raw_url = entry.get("raw_url")
        if not raw_url:
            raise SyncError("Couldn't download your friend's world.")
        req = urllib.request.Request(raw_url, headers={"User-Agent": "sky-islands-anki-addon"})
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as resp:
            content = resp.read().decode("utf-8")
    try:
        data = json.loads(content)
    except ValueError:
        raise SyncError("Your friend's world file is damaged.")
    if not isinstance(data, dict) or not str(data.get("format", "")).startswith("sky-islands/"):
        raise SyncError("That code points to a gist, but not a Sky Islands world.")
    return data
