#!/bin/bash
# macOS only. Keeps the paper and page previews in the printed temporary directory.
set -euo pipefail
if [[ ${1:-} != --setup && ${1:-} != --render ]]; then
  source_dir=${1:-"$(dirname "$0")/../vendor/darwin-arm64"}
  root=$(mktemp -d /private/tmp/scrip.XXXXXX)
  bundle="$root/Scriptorium Bundle Test"
  home="$root/home"
  support="$home/Library/Application Support/Scriptorium"
  mkdir -p "$home" "$root/tmp" "$bundle"
  if [[ ${SMOKE_INSTALLED:-0} == 1 ]]; then
    bundle=$(cd "$source_dir" && pwd -P)
    test -s "$bundle/manifest.json"
    test -s "$bundle/THIRD-PARTY-NOTICES"
  else
    for tool in git python quarto uv; do /bin/cp -Rp "$source_dir/$tool" "$bundle/"; done
  fi
  # Expand the same bytes shipped inside Resources into a new writable location.
  mkdir -p "$support"
  /usr/bin/tar xf "$source_dir/TinyTeX.tar.gz" -C "$support"
  tex="$support/TinyTeX/bin/universal-darwin"
  # texdiff.tex_env prepends absolute host paths. Hide them even from subprocesses.
  profile='(version 1)(allow default)
    (deny file-read* (with errno ENOENT) (subpath "/opt/homebrew") (subpath "/usr/local")
      (subpath "/Library/Developer/CommandLineTools") (subpath "/Library/TeX") (subpath (param "HOSTHOME")))
    (deny file-write* (subpath (param "BUNDLE")))
    (deny process-exec (subpath "/usr/bin")
      (subpath "/System/Library/CoreServices/Install Command Line Developer Tools.app"))'
  # Only ordinary OS utilities can execute from /usr/bin. Check their inodes
  # outside the sandbox because Apple distributes many CLT launchers as hard links.
  for command in arch awk basename bzip2 cmp cut diff dirname du env file find fmt fold \
    getconf grep gzip head id mktemp paste perl perl5.* plutil printf readlink realpath \
    rsync security sed shasum sort stat sw_vers tail tar tee touch tr uname uniq wc which whoami xargs; do
    for path in /usr/bin/$command; do
      [[ -x $path ]] || continue
      if [[ $path -ef /usr/bin/install_name_tool || $path -ef /usr/bin/xcodebuild || $path -ef /usr/bin/xcrun ]]; then
        echo "Developer tool cannot be allowed in smoke: $path" >&2
        exit 1
      fi
      # Seatbelt matches the resolved executable (tar is a symlink to bsdtar).
      path=$( "$bundle/python/bin/python3" -IB -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$path")
      profile+=" (allow process-exec (literal \"$path\"))"
    done
  done
  echo "Smoke evidence in $root"
  if [[ -n ${GITHUB_ENV:-} ]]; then echo "SMOKE_PAGES=$root/pdfs" >> "$GITHUB_ENV"; fi
  cp "$0" "$root/smoke.sh"
  cd "$root"
  # Each phase gets the same clean environment. Only New Paper needs a download.
  isolated() {
    /usr/bin/env -i HOME="$home" TMPDIR="$root/tmp" LANG=en_US.UTF-8 \
    PATH="$bundle/quarto/bin:$bundle/python/bin:$bundle/uv:$bundle/git/bin:$bundle/git/libexec/git-core:$tex:/usr/bin:/bin" \
    SCRIPTORIUM_NO_SYSTEM_TOOLS=1 SCRIPTORIUM_TOOLCHAIN="$bundle" SCRIPTORIUM_TEX_BIN="$tex" SCRIPTORIUM_TEX_OWNED=1 \
    SCRIPTORIUM_BUNDLED_PYTHON="$bundle/python/bin/python3" UV_PYTHON="$bundle/python/bin/python3" UV_PYTHON_DOWNLOADS=never UV_NO_MANAGED_PYTHON=1 UV_NO_BUILD=1 \
    GIT_EXEC_PATH="$bundle/git/libexec/git-core" \
    /usr/bin/sandbox-exec -D "HOSTHOME=$HOME" -D "BUNDLE=$bundle" -p "$profile" \
      /bin/bash "$root/smoke.sh" "$1" "$bundle" "$tex"
  }
  isolated --setup
  profile+=' (deny network-outbound (remote ip "*:*")) (allow network-outbound (remote ip "localhost:*"))'
  isolated --render
  exit 0
fi
bundle=$2
tex=$3
check_tools() {
  local name path
  for name in quarto python3 uv git git-lfs lualatex latexdiff perl; do
    path=$(command -v "$name") || { echo "Missing $name" >&2; return 1; }
    echo "$name -> $path"
    case "$path" in "$bundle"/*|"$tex"/*) ;; /usr/bin/perl) [[ $name = perl ]] || return 1 ;; *) return 1 ;; esac
  done
}
finish() { local status=$?; check_tools || exit 1; exit "$status"; }
trap finish EXIT
check_tools
sc() { "$bundle/python/bin/python3" -I -B -m scriptorium "$@"; }
python3 - "$tex" <<'PY'
import sys
from pathlib import Path
from scriptorium import texdiff
for tool in ('lualatex', 'latexdiff', 'kpsewhich', 'bibtex', 'pdflatex'):
    path = texdiff.which(tool, texdiff.tex_env())
    assert path and Path(path).parent == Path(sys.argv[1]), (tool, path)
PY
db="${tex%/bin/*}/tlpkg/texlive.tlpdb"
if [[ $1 = --setup ]]; then
  cp "$db" "$HOME/tex-packages.before"
  sc doctor --system
  git config --global user.name 'Bundle Tester'
  git config --global user.email 'bundle@example.invalid'
  for tool in deno pandoc typst dart-sass/sass esbuild; do
    "$bundle/quarto/bin/tools/aarch64/$tool" --version
  done
  quarto --version
  python3 --version
  uv --version
  git --version
  git lfs version
  python3 -I -B -c 'import google_auth_oauthlib.flow; from googleapiclient.discovery_cache import get_static_doc; assert get_static_doc("drive", "v3")'
  sc new paper --defaults
  cd paper
  git rev-parse --verify HEAD
  git config --local --get filter.lfs.process
  test -s uv.lock
  .venv/bin/python -IB -c 'import matplotlib, pandas, ipykernel, os, sys; from pathlib import Path; assert Path(sys.base_prefix).resolve() == Path(os.environ["SCRIPTORIUM_TOOLCHAIN"], "python").resolve()'
  test ! -d "$HOME/.local/share/uv/python"
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"ping"}' | sc serve --paper "$PWD" > "$HOME/rpc.jsonl"
  python3 -c 'import json,sys,os; assert any(m.get("result",{}).get("cwd")==os.getcwd() for m in map(json.loads,open(sys.argv[1])))' "$HOME/rpc.jsonl"
  exit 0
fi
cd paper
export QUARTO_PYTHON="$PWD/.venv/bin/python"
sc fig run sections/_results.qmd fig-example
test -s .scriptorium/preview/fig-example.png
quarto render manuscript.qmd --to html
test -s _output/manuscript.html
for file in sn-jnl.cls sn-basic.bst; do
  case "$(kpsewhich "$file")" in "${tex%/bin/*}"/texmf-local/*) ;; *) exit 1 ;; esac
done
sc formats --json > "$HOME/formats.json"
python3 -c 'import json,sys; print(*(x["id"] for x in json.load(open(sys.argv[1]))),sep="\n")' "$HOME/formats.json" > "$HOME/format-ids"
test -s "$HOME/format-ids"
while IFS= read -r key; do
  sc render --format "$key" --out "../pdfs/$key"
  test -s "../pdfs/$key/manuscript.pdf"
done < "$HOME/format-ids"
echo 'The relocated toolchain rendered this sentence.' >> sections/_introduction.qmd
git add sections/_introduction.qmd figures/fig-example.pdf
git show :figures/fig-example.pdf | grep -Fx 'version https://git-lfs.github.com/spec/v1'
git commit -qm 'Revise introduction'
sc diff --since HEAD~1 -o ../pdfs/diff.pdf
cmp "$db" "$HOME/tex-packages.before" # Catch Quarto silently installing missing packages.
python3 - <<'PY'
from pathlib import Path
import pypdfium2 as pdfium
root = Path('../pdfs')
assert (root / 'diff.pdf').stat().st_size
for pdf in sorted(root.rglob('*.pdf')):
    with pdfium.PdfDocument(pdf) as doc:
        assert len(doc) and doc[0].get_textpage().get_text_bounded().strip(), pdf
        doc[0].render(scale=0.8, draw_annots=True).to_pil().save(pdf.with_suffix('.png'))
PY
