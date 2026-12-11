"""Publish only the complete, verified packages from this successful CI run."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import zipfile

repo = os.environ["GITHUB_REPOSITORY"]
sha = os.environ["GITHUB_SHA"]
tag = os.environ["TAG"]

def gh(*args):
    return subprocess.check_output(["gh", *args], text=True).strip()

def api(path):
    return json.loads(gh("api", path))

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def inventory(folder, names):
    root = Path("release-input") / folder
    assert {x.name for x in root.iterdir()} == set(names), f"Unexpected {folder} inventory"
    assert all((root / n).is_file() and (root / n).stat().st_size > 1024 for n in names if not n.startswith("SHA256SUMS"))
    return root

portable = inventory("portable", ["leaf-desktop-portable.zip"]) / "leaf-desktop-portable.zip"
setup = inventory("setup", ["Leaf-windows-x64-setup.exe"]) / "Leaf-windows-x64-setup.exe"
with zipfile.ZipFile(portable) as z:
    assert z.namelist() == ["leaf-desktop.exe"], "Unexpected portable ZIP entries"
    info = z.getinfo("leaf-desktop.exe")
    assert 1024 < info.file_size < 104857600
    payload = z.read(info)
    assert tag.encode() in payload, "Native updater tag does not match release"

linux_names = ["Leaf-linux-x64.deb", "Leaf-linux-x64.AppImage"]
mac_names = ["Leaf-macos-universal-app.tar.gz", "Leaf-macos-universal.dmg"]
out = Path("release-assets")
out.mkdir()
shutil.copyfile(portable, out / "Leaf-Windows-10-11-x64-Portable.zip")
shutil.copyfile(setup, out / "Leaf-Windows-10-11-x64-Setup.exe")
for folder, names in [("linux", linux_names), ("macos", mac_names)]:
    manifest = f"SHA256SUMS.{folder}.txt"
    root = inventory(folder, names + [manifest])
    expected = {line.split(maxsplit=1)[1].lstrip("*"): line.split(maxsplit=1)[0] for line in (root / manifest).read_text().splitlines()}
    assert set(expected) == set(names)
    for name in names:
        assert digest(root / name) == expected[name], "Producer SHA-256 mismatch; release blocked"
        shutil.copyfile(root / name, out / name)

packages = sorted(out.iterdir())
assert len(packages) == 6
(out / "SHA256SUMS.txt").write_text("".join(f"{digest(p)}  {p.name}\\n" for p in packages).replace("\\n", "\n"))
files = sorted(out.iterdir())
expected = {p.name: ("sha256:" + digest(p), p.stat().st_size) for p in files}

def current_main():
    assert api(f"repos/{repo}/branches/main")["commit"]["sha"] == sha, "Main advanced; release blocked"

def releases():
    return json.loads(gh("api", "--paginate", "--slurp", f"repos/{repo}/releases?per_page=100"))

def find_release():
    found = [r for page in releases() for r in page if r["tag_name"] == tag]
    assert len(found) <= 1
    return found[0] if found else None

current_main()
for page in releases():
    for old in page:
        if old["tag_name"] == tag or old["draft"]:
            continue
        for asset in old["assets"]:
            if asset["name"] in expected and asset["name"].endswith((".zip", ".exe")):
                assert asset.get("digest") != expected[asset["name"]][0], "Windows payload matches older release"

release = find_release()
if release is None:
    gh("release", "create", tag, "--target", sha, "--title", f"Leaf {tag}",
       "--draft", "--prerelease", "--notes",
       f"Cross-platform preview built and tested on standard GitHub-hosted runners from {sha}. Windows 10/11 x64 portable and per-user Setup; Ubuntu/Linux x64 DEB and AppImage; universal macOS Intel/Apple Silicon DMG and APP archive. SHA-256 checksums included. Windows unsigned; macOS ad-hoc signed, not notarized. Manual GUI acceptance remains pending (#11).")
    release = find_release()
assert release and release["draft"] and release["target_commitish"] == sha, "Existing release is not an exact-SHA draft"
assert release["prerelease"]
def verify(asset):
    assert asset["name"] in expected and asset["state"] == "uploaded"
    assert (asset.get("digest"), asset["size"]) == expected[asset["name"]], "Remote asset digest or size mismatch"

for asset in release["assets"]:
    verify(asset)
existing = {a["name"] for a in release["assets"]}
for p in files:
    if p.name not in existing:
        gh("release", "upload", tag, str(p))
release = find_release()
assert release and release["draft"]
assert len(release["assets"]) == len(expected)
assert {a["name"] for a in release["assets"]} == set(expected)
for asset in release["assets"]:
    verify(asset)
current_main()
gh("release", "edit", tag, "--draft=false", "--prerelease")
published = find_release()
assert published and not published["draft"] and published["prerelease"]
ref = api(f"repos/{repo}/git/ref/tags/{tag}")["object"]
if ref["type"] == "tag":
    ref = api(f"repos/{repo}/git/tags/{ref['sha']}")["object"]
assert ref["type"] == "commit" and ref["sha"] == sha
print(f"Published all verified assets: https://github.com/{repo}/releases/tag/{tag}")
