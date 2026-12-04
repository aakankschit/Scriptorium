"""`scriptorium serve` with a stand-in for Google, for the desktop app's tests:

    python tests/serve_fake_google.py serve --paper FOLDER

It is the real server. Only Google is replaced (see fakegoogle.py), and the
browser a sign-in opens, which here answers at once as a person who agreed.
The folder named by SCRIPTORIUM_FAKE_GOOGLE holds what a test reads and writes:

    state.json     what "Google" holds: each file with its text, and who it is shared with
    control.json   {"fail": "expired" | "offline"} breaks every call until the file changes;
                   {"trash": [ids]} puts those files in the bin, as the person might in Drive;
                   {"comments": {id: [comments]}} puts comments in a Doc, as a reader of it might;
                   {"signed_in": false}, read once at the start: nobody is signed in yet
    config/        the sign-in, as ~/.config/scriptorium would hold it
"""

from __future__ import annotations

import json
import os
import sys
import threading
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import requests  # noqa: E402

from fakegoogle import FakeGoogle, credentials  # noqa: E402
from scriptorium import gdocs, server  # noqa: E402


class Browser:
    """What a browser does once the person has signed in: Google sends it back to the waiting server."""

    def __init__(self, google: FakeGoogle):
        self.google = google

    def open(self, url, new=0, autoraise=True):
        q = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).items()}
        self.google.challenge = q["code_challenge"]
        target = q["redirect_uri"].rstrip("/") + "/?" + urllib.parse.urlencode({"code": "the-code", "state": q["state"]})
        threading.Thread(target=lambda: urllib.request.urlopen(target, timeout=10).read(), daemon=True).start()
        return True


def main() -> int:
    home = Path(os.environ["SCRIPTORIUM_FAKE_GOOGLE"])
    home.mkdir(parents=True, exist_ok=True)
    os.environ["SCRIPTORIUM_CONFIG_DIR"] = str(home / "config")
    control = home / "control.json"
    google = FakeGoogle(state_file=home / "state.json", control_file=control)
    gdocs.transport = lambda: google
    requests.adapters.HTTPAdapter.send = google.send
    webbrowser.get = lambda using=None: Browser(google)

    start = json.loads(control.read_text()) if control.exists() else {}
    client = {"client_id": "cid", "client_secret": "secret", "auth_uri": gdocs.AUTH_URI, "token_uri": gdocs.TOKEN_URI}
    for name in start.get("returned_docs", []):
        doc = google.new(gdocs.GDOC, {"name": name})
        doc["docx"] = (home / (name + ".docx")).read_bytes()
    if start.get("signed_in") is False:
        gdocs.save_store(client)
    else:
        google.token = "at-1"
        gdocs.save_store({**client, "credentials": credentials(), "account": "lead@example.org"})

    argv = sys.argv[1:]
    return server.main(argv[1:] if argv[:1] == ["serve"] else argv, "scriptorium serve")


if __name__ == "__main__":
    raise SystemExit(main())
