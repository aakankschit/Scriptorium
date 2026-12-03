# Developing Scriptorium

```bash
uv sync
uv run pytest -m "not e2e"                                     # seconds: no Quarto, LaTeX or network
SCRIPTORIUM_TEST_PYTHON=/path/to/kernel/python uv run pytest   # plus a review round, the figure tools and a fresh scaffold, end to end
```

The end-to-end tests skip themselves when Quarto, LaTeX, latexdiff, uv or a kernel Python with matplotlib, pandas and jupyter-cache is missing. The scaffold test builds a paper environment with `uv sync`, so it needs uv's cache or a network.

The paper template is `src/scriptorium/data/template/` (Copier, with `[[ ]]` and `[% %]` as its Jinja delimiters so Quarto's `{{< >}}` shortcodes pass through). Its questions are in `src/scriptorium/data/questions.yml`.

The app has its own build steps and tests ([app/README.md](../app/README.md), under *Build and run* and *Tests*), and so does the plugin ([plugin/README.md](../plugin/README.md), under *Develop*).

## Cutting a release

1. Bump `version` in `app/package.json` and `app/package-lock.json` (for example `npm --prefix app version <x.y.z> --no-git-tag-version`), then commit the change.
2. Push a matching `v*` tag:

   ```bash
   git tag v<x.y.z>
   git push origin v<x.y.z>
   ```

3. Wait for the **Release** workflow (`.github/workflows/release.yml`) to finish. It builds both the macOS `.dmg` and the Windows NSIS installer, verifies the Windows installer on `windows-latest`, and creates a draft GitHub release containing both installers and `SHA256SUMS.txt`.
4. Review the draft release on GitHub and publish it. The draft is not visible at `/releases/latest` until it is published.

To build and verify both installers without creating a release, run the **Release** workflow manually from the Actions tab or with:

```bash
gh workflow run release.yml --ref <branch>
```

Download the resulting artifacts from the run (for example `gh run download <run-id> -n windows-installer` or `-n macos-dmg`); each build job also writes its installer filename and SHA-256 to the workflow run summary.

Every push and pull request CI run (`.github/workflows/ci.yml`) also uploads the Windows installer as the `scriptorium-windows-x64-installer` artifact.
