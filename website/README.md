# Scriptorium website

The [project site](https://aakankschit.github.io/Scriptorium/) is a Quarto website hosted on GitHub Pages. It includes the landing page, a searchable guide library, short silent video tutorials and four PDF examples.

## Preview a change

Use Python 3.10 or newer and Quarto 1.9.37, the version pinned in the website workflow. Run these commands at the repository root.

```sh
python3 website/build.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory website/_site
```

Open [the local site](http://127.0.0.1:8000/). Run the build again after editing. The script prepares the guides in a temporary directory, renders them without executing code in the documents and checks local links, anchors and videos before replacing the local preview. The output stays out of Git.

## Where to edit

- Write guides in `docs/`. The desktop and plugin guides come from their respective READMEs. To add a guide, add its filename and short title to `PAGES` in `build.py` and add its page to the sidebar in `_quarto.yml`.
- Update the release links and install instructions in the repository README. The site uses its `[mac]`, `[win]` and `[sums]` references. Check availability notes on the homepage and in the guides when releasing a feature.
- Edit `index.qmd` for the homepage, `site.css` for both color schemes and `site.js` for the demonstrations and galleries.
- The journal film and sample paper come from `docs/demo/`. The other films use a development build and the same sample paper. To update a film, check the poster, duration, download and matching guide under `VIDEOS` in `build.py`.
- `assets/papers/` contains PDFs rendered from the sample with `scriptorium render --format` using the filename stem as the format ID. The WebP images show page one of each PDF.
- DM Sans, Newsreader and Caveat are served locally. Their license files are in `assets/fonts/`.

## Publishing

The Website workflow checks pull requests. Updates to site inputs on `main` publish the verified output to GitHub Pages. A manual run on `main` can republish the site. Keep the Pages source set to **GitHub Actions**.
