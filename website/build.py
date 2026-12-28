"""Render the Quarto site in isolation. The repository Markdown stays authoritative."""

import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from verify import check

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DOCS = ROOT / "docs"
REPO = "https://github.com/aakankschit/Scriptorium"
PAGES = {
    "index": "Documentation",
    "install": "Download and install",
    "app-papers": "Start a paper",
    "desktop": "Desktop shortcuts and tools",
    "app-renders": "Live preview and PDF",
    "app-python": "Python and figures",
    "references": "Zotero and citations",
    "app-reviews": "Coauthor reviews",
    "collaboration": "Working with coauthors on GitHub",
    "collaboration-contract": "Collaboration contract",
    "history": "History and versions",
    "journal-formats": "Journal formats",
    "app-assistant": "Connect an assistant",
    "custom-agents": "Custom agents",
    "command": "Command line",
    "plugin": "Claude Code plugin",
    "development": "Development",
    "toolchain-contract": "Bundled tools",
}
SOURCES = {
    "desktop": ROOT / "app/README.md",
    "plugin": ROOT / "plugin/README.md",
    "index": DOCS / "README.md",
}
VIDEOS = {
    "app-renders": ("editing", "Live preview", "Edit a heading and see the preview refresh", "11"),
    "journal-formats": ("journals", "Journals", "Render one manuscript in three journal formats", "18"),
    "custom-agents": ("agents", "Agents", "Inspect and select a read-only Methods Reviewer", "17"),
}


def guide(name, title, downloads):
    text = SOURCES.get(name, DOCS / (name + ".md")).read_text(encoding="utf8")
    text = text.split("\n", 1)[1].lstrip()
    # Preserve literal shortcode delimiters from the template documentation.
    text = text.replace("`{{< >}}`", "<code>&#123;&#123;&lt; &gt;&#125;&#125;</code>")
    text = text.replace("](../README.md#download-and-install)", "](install.qmd)")
    text = text.replace("](../README.md#one-manuscript-three-journals)", "](../index.qmd#journals)")
    text = text.replace("](../README.md)", "](../index.qmd)")
    text = text.replace("](../plugin/README.md)", "](plugin.qmd)").replace(
        "](../app/README.md)", "](desktop.qmd)"
    )
    text = text.replace("](../docs/", "](").replace("](demo/spectra.zip?raw=1)", "](../media/spectra.zip)")
    text = text.replace(
        "](examples/methods-reviewer.md)", f"]({REPO}/blob/main/docs/examples/methods-reviewer.md)"
    )
    text = text.replace("](plan.md)", f"]({REPO}/blob/main/docs/plan.md)")
    text = re.sub(r"\]\(([a-z-]+)\.md(?=[#)])", r"](\1.qmd", text)
    text = text.replace("](images/", "](../media/").replace('src="images/', 'src="../media/')
    if name == "install":
        # The first paragraph in GitHub points to README download buttons.
        text = downloads + "\n\n" + text.split("\n\n", 1)[1]
    if name == "index":
        text = text.replace("Open the sample paper", "Download the sample paper")
        cards = "".join(
            f'<a href="{slug}.html#video"><img src="../assets/{clip}.webp" alt="">'
            f'<i class="bi bi-play-circle"></i>{label} · {seconds}s</a>'
            for slug, (clip, label, _, seconds) in VIDEOS.items()
        )
        text = text.replace(
            "## Work with an assistant",
            '```{=html}\n<div class="guide-clips">' + cards + "</div>\n```\n\n## Work with an assistant",
        )
    if name in VIDEOS:
        clip, _, caption, seconds = VIDEOS[name]
        path = "../media/journal-layouts" if clip == "journals" else f"../assets/{clip}"
        video = f'''\n\n```{{=html}}
<figure id="video" class="guide-film">
<video controls playsinline preload="none" aria-label="{caption}" poster="../assets/{clip}.webp" src="{path}.mp4"></video>
<figcaption>{caption} · {seconds} seconds · <a href="{path}.mp4" download>Download video</a></figcaption>
</figure>
```\n\n'''
        # Keep the development preview notice above the agent video.
        pos = text.index("## Try the Methods Reviewer") if clip == "agents" else text.index("\n\n")
        text = text[:pos] + video + text[pos:]
    return f"---\ntitle: {json.dumps(title)}\n---\n\n" + text


def build(stage):
    for file in ["_quarto.yml", "site.css", "site.js"]:
        shutil.copy(HERE / file, stage)
    shutil.copytree(HERE / "assets", stage / "assets")
    (stage / ".nojekyll").touch()
    media = stage / "media"
    media.mkdir()
    for path in [
        ROOT / "app/src/renderer/src/assets/icon.png",
        DOCS / "demo/spectra.zip",
        DOCS / "demo/journal-layouts.mp4",
        DOCS / "examples/methods-reviewer.md",
        *sorted((DOCS / "images").glob("*.webp")),
    ]:
        shutil.copy(path, media)
    readme = (ROOT / "README.md").read_text(encoding="utf8")
    urls = dict(re.findall(r"^\[(mac|win|sums)\]: (https://\S+)$", readme, re.M))
    version = urls["mac"].split("/")[-2]
    if any(f"/{version}/" not in urls[k] for k in ("mac", "win", "sums")):
        raise ValueError("The README release links must point to the same version.")
    downloads = readme.split("## Download and install\n", 1)[1].split("\n## ", 1)[0].strip()
    downloads = downloads.replace("docs/install.md#", "#")
    home = (HERE / "index.qmd").read_text(encoding="utf8").replace("@VERSION@", version)
    for key, url in urls.items():
        downloads = downloads.replace(f"][{key}]", f"]({url})")
        home = home.replace(f"@{key.upper()}@", url)
    (stage / "index.qmd").write_text(home, encoding="utf8")
    (stage / "guide").mkdir()
    for name, title in PAGES.items():
        (stage / "guide" / (name + ".qmd")).write_text(guide(name, title, downloads), encoding="utf8")
    subprocess.run(["quarto", "render"], cwd=stage, check=True)
    check((stage / "_site").resolve())
    output = HERE / "_site"
    if output.exists():
        shutil.rmtree(output)
    shutil.copytree(stage / "_site", output)
    (output / ".nojekyll").touch()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="scriptorium-website-") as directory:
        build(Path(directory))
