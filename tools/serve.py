"""Serve the Mouse Reach in 3D viewer and one data folder on this machine, then open it in the browser.

    python tools/serve.py                              # the example data: http://127.0.0.1:8765/
    python tools/serve.py --data /path/to/data_folder  # your own data (docs/DATA_FORMAT.md)
    python tools/serve.py --port 8800 --trial demo-t002 --no-browser

The viewer is served at / and the data folder at /data/, the address the viewer reads by default. Python 3.7+ only, no
packages. It listens on 127.0.0.1 only (this machine); on a remote machine, forward the port (VS Code does it in its
Ports tab). Browsers refuse to load the viewer's files when index.html is opened straight from disk, hence this server.

The same file is the serve.py of a zip made by tools/package.py: there the viewer files sit next to it and the data in
data/, and it finds both by itself.
"""

import argparse
import posixpath
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

HERE = Path(__file__).resolve().parent
# repository layout (tools/serve.py, viewer/, example_data/) or zip layout (serve.py, index.html, data/)
IN_REPO = (HERE.parent / "viewer" / "index.html").exists()
VIEWER = HERE.parent / "viewer" if IN_REPO else HERE
DEFAULT_DATA = HERE.parent / "example_data" if IN_REPO else HERE / "data"


class Handler(SimpleHTTPRequestHandler):
    # explicit types: some systems map .js to text/plain, which browsers refuse for modules
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".json": "application/json",
                      ".bin": "application/octet-stream", ".css": "text/css", ".html": "text/html"}

    def __init__(self, *args, viewer, data, **kwargs):
        self.viewer, self.data = viewer, data
        super().__init__(*args, directory=str(viewer), **kwargs)

    def translate_path(self, path):
        """/data/... -> the data folder, everything else -> the viewer folder; nothing outside the two."""
        path = posixpath.normpath(unquote(urlsplit(path).path))
        base, rel = (self.data, path[len("/data/"):]) if path.startswith("/data/") else (self.viewer, path.lstrip("/"))
        target = (base / rel).resolve()
        if base.resolve() not in (target, *target.parents):
            return str(self.viewer / "__forbidden__")
        return str(target)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if len(args) < 2 or str(args[1]) not in ("200", "304"):
            super().log_message(fmt, *args)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=DEFAULT_DATA, help=f"data folder (default: {DEFAULT_DATA.name})")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--trial", default="", help="trial key to open first, e.g. demo-t002")
    ap.add_argument("--no-browser", action="store_true", help="do not open a browser")
    a = ap.parse_args()
    data = a.data.resolve()
    if not (data / "index.json").exists():
        raise SystemExit(f"{data}/index.json not found: --data must be a data folder (docs/DATA_FORMAT.md)")
    server = ThreadingHTTPServer(("127.0.0.1", a.port), partial(Handler, viewer=VIEWER, data=data))
    url = f"http://127.0.0.1:{a.port}/" + (f"#{a.trial}" if a.trial else "")
    print(f"Mouse reach viewer: {url}   (data: {data}; Ctrl-C to stop)", flush=True)
    if not a.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
