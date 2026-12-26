"""Validate the static build without a browser or network access."""

from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit


class Page(HTMLParser):
    def __init__(self, file):
        super().__init__()
        self.targets = set()
        self.links = set()
        self.videos = set()
        self.feed(file.read_text(encoding="utf8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        data = dict(attrs)
        if data.get("id"):
            self.targets.add(data["id"])
        if tag == "video" and data.get("src"):
            self.videos.add(data["src"])
        for attr in ("src", "href", "poster"):
            if data.get(attr):
                self.links.add(data[attr])


def check(root):
    pages = {p: Page(p) for p in root.rglob("*.html")}
    errors = []
    for file, page in pages.items():
        for link in page.links:
            url = urlsplit(link)
            if url.scheme or url.netloc:
                continue
            path = (file.parent / unquote(url.path)).resolve() if url.path else file
            if path.is_dir():
                path /= "index.html"
            if not path.is_relative_to(root) or not path.is_file():
                errors.append(f"{file.name} has a missing target {link}")
            elif url.fragment and path in pages and unquote(url.fragment) not in pages[path].targets:
                errors.append(f"{file.name} has a missing section {link}")
    for file in ("index.html", "search.json", "guide/index.html", "media/spectra.zip"):
        if not (root / file).is_file():
            errors.append(f"Missing {file}")
    if len({src for page in pages.values() for src in page.videos}) < 3:
        errors.append("Expected three distinct guide videos")
    if errors:
        raise SystemExit("\n".join(sorted(errors)))
    print(f"Verified local links, anchors and media on {len(pages)} pages.")


if __name__ == "__main__":
    check(Path(__file__).resolve().parent / "_site")
