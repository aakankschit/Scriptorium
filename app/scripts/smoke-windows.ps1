param([Parameter(Mandatory)][string]$InstallDir)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Join-Path $InstallDir 'resources\toolchain'
$work = Join-Path $env:RUNNER_TEMP 'isolated paper test'
$env:HOME = $env:USERPROFILE = Join-Path $work 'home'
$env:LOCALAPPDATA = Join-Path $env:HOME 'AppData\Local'
$env:APPDATA = Join-Path $env:HOME 'AppData\Roaming'
$env:TEMP = $env:TMP = Join-Path $work 'tmp'
$owned = Join-Path $env:LOCALAPPDATA 'Scriptorium'
New-Item -ItemType Directory $env:TEMP,$owned,$env:APPDATA -Force | Out-Null
$env:SCRIPTORIUM_TOOLCHAIN = $root
$env:SCRIPTORIUM_TEX_BIN = Join-Path $owned 'TinyTeX\bin\windows'
$env:SCRIPTORIUM_TEX_OWNED = '1'
$env:SCRIPTORIUM_NO_SYSTEM_TOOLS = '1'
$env:SCRIPTORIUM_NO_FOCUS = '1'
$env:GIT_EXEC_PATH = Join-Path $root 'git\ucrt64\libexec\git-core'
$env:CLAUDE_CODE_GIT_BASH_PATH = Join-Path $root 'git\bin\bash.exe'
$env:UV_PYTHON = Join-Path $root 'python\python.exe'
$env:SCRIPTORIUM_BUNDLED_PYTHON = $env:UV_PYTHON
$env:UV_PYTHON_DOWNLOADS = 'never'
$env:UV_NO_MANAGED_PYTHON = '1'
$env:UV_NO_BUILD = '1'
$env:GIT_CONFIG_NOSYSTEM = '1'
$env:PATH = @("$root\quarto\bin","$root\python","$root\uv","$root\git\cmd",
    $env:GIT_EXEC_PATH,"$root\git\ucrt64\bin",$env:SCRIPTORIUM_TEX_BIN,
    "$owned\TinyTeX\tlpkg\tlperl\bin","$env:SystemRoot\System32") -join ';'
function scBackend { & "$root\python\python.exe" -I -B -m scriptorium @args }
function requireFile([string]$name) {
    if (!(Test-Path -LiteralPath $name -PathType Leaf) -or (Get-Item -LiteralPath $name).Length -eq 0) {
        throw "Missing or empty file $name"
    }
}
$hidden = @{}
try {
    # Hosted CI VM only. Restore all directories before artifact actions run.
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:SMOKE_RUNNER_ENVIRONMENT -ne 'github-hosted') {
        throw 'Use a disposable GitHub-hosted Windows runner'
    }
    foreach ($dir in @("$env:ProgramFiles\Git",'C:\Strawberry','C:\Perl64','C:\msys64',$env:RUNNER_TOOL_CACHE) +
        @(Get-ChildItem C:\ -Directory -Filter 'Python*' | Select-Object -ExpandProperty FullName)) {
        if ($dir -and (Test-Path $dir)) {
            $moved = "$dir.scriptorium-hidden"
            Move-Item -LiteralPath $dir -Destination $moved
            $hidden[$dir] = $moved
        }
    }
    Set-Location $work
    requireFile "$root\THIRD-PARTY-NOTICES"
    & "$root\python\python.exe" -I -B "$PSScriptRoot\check-installed.py" $root "$PSScriptRoot\..\toolchain.json"
    tar.exe xf "$root\TinyTeX.tar.gz" -C $owned
    foreach ($tool in 'quarto.exe','python.exe','uv.exe','git.exe','git-lfs.exe','lualatex.exe','latexdiff.exe','kpsewhich.exe','perl.exe') {
        $exe = (Get-Command $tool -CommandType Application | Select-Object -First 1).Source
        Write-Host "$tool -> $exe"
        if (!$exe.StartsWith("$root\",'OrdinalIgnoreCase') -and !$exe.StartsWith("$owned\TinyTeX\",'OrdinalIgnoreCase')) {
            throw "External tool $exe"
        }
        if ($tool -eq 'git-lfs.exe' -and $exe -ne "$root\git\ucrt64\bin\git-lfs.exe") { throw "Wrong LFS $exe" }
        if ($tool -eq 'perl.exe' -and $exe -ne "$owned\TinyTeX\tlpkg\tlperl\bin\perl.exe") { throw "Wrong Perl $exe" }
    }
    & "$root\python\python.exe" -I -B -c @'
from pathlib import Path
import os
from scriptorium import texdiff
for name in ("lualatex", "latexdiff", "bibtex", "kpsewhich"):
    path = texdiff.which(name, texdiff.tex_env())
    print(name, "backend ->", path)
    assert path and Path(path).resolve().parent == Path(os.environ["SCRIPTORIUM_TEX_BIN"]).resolve()
'@
    if ((kpsewhich -var-value=TEXLIVE_WINDOWS_TRY_EXTERNAL_PERL).Trim() -ne '0') {
        throw 'TeX can select an external Perl'
    }
    requireFile $env:CLAUDE_CODE_GIT_BASH_PATH
    if ((& $env:CLAUDE_CODE_GIT_BASH_PATH -c 'echo ok') -ne 'ok') { throw 'PortableGit Bash failed' }
    git lfs version
    git config --global user.name 'Bundle Tester'
    git config --global user.email 'bundle@example.invalid'
    scBackend doctor --system
    scBackend new paper --defaults
    Set-Location paper
    requireFile uv.lock
    git rev-parse --verify HEAD
    $env:QUARTO_PYTHON = (Resolve-Path '.venv\Scripts\python.exe').Path
    & $env:QUARTO_PYTHON -IB -c 'import os, sys; from pathlib import Path; assert Path(sys.base_prefix).resolve() == Path(os.environ["SCRIPTORIUM_TOOLCHAIN"], "python").resolve()'
    $ping = '{"jsonrpc":"2.0","id":1,"method":"ping"}' | & "$root\python\python.exe" -I -B -m scriptorium serve --paper "$PWD"
    $reply = @($ping | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.id -eq 1 })
    if ($reply.Count -ne 1 -or $reply[0].result.cwd -ne "$PWD") { throw "Bad ping: $ping" }
    scBackend fig run sections/_results.qmd fig-example
    requireFile '.scriptorium\preview\fig-example.png'
    quarto render manuscript.qmd --to html
    requireFile '_output\manuscript.html'
    $db = "$owned\TinyTeX\tlpkg\texlive.tlpdb"
    $before = (Get-FileHash $db).Hash
    $formats = scBackend formats --json | ConvertFrom-Json
    if (!$formats.Count) { throw 'Empty journal format list' }
    foreach ($format in $formats) {
        $out = "..\pdfs\$($format.id)"
        scBackend render --format $format.id --out $out
        requireFile "$out\manuscript.pdf"
        requireFile "$out\SI.pdf"
    }
    Add-Content sections/_introduction.qmd 'The installed toolchain rendered this revision.'
    git add sections/_introduction.qmd
    git commit -qm 'Revise introduction'
    scBackend diff --since HEAD~1 -o ../pdfs/diff.pdf
    requireFile '../pdfs/diff.pdf'
    if ((Get-FileHash $db).Hash -ne $before) { throw 'Render altered installed TeX packages' }
    & "$root\python\python.exe" -I -B -c @'
import pathlib
import pypdfium2 as pdfium
for path in pathlib.Path('../pdfs').rglob('*.pdf'):
    with pdfium.PdfDocument(path) as doc:
        assert doc[0].get_textpage().get_text_bounded().strip(), path
        doc[0].render(scale=0.8, draw_annots=True).to_pil().save(path.with_suffix('.png'))
'@
    "SMOKE_PAGES=$work\pdfs" >> $env:GITHUB_ENV
} finally {
    foreach ($dir in $hidden.Keys) { Move-Item -LiteralPath $hidden[$dir] -Destination $dir }
}
