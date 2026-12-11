"""Build the complete release inventory, verify it, and publish the exact commit."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
import zipfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True).strip()


def api(path):
    return json.loads(gh("api", path))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inventory(input_root, folder, names):
    root = input_root / folder
    require(root.is_dir(), f"Missing {folder} inventory")
    require({x.name for x in root.iterdir()} == set(names), f"Unexpected {folder} inventory")
    for name in names:
        path = root / name
        require(path.is_file() and not path.is_symlink(), f"Invalid artifact: {name}")
        if not name.startswith("SHA256SUMS"):
            require(path.stat().st_size > 1024, f"Artifact too small: {name}")
    return root


def prepare_assets(input_root, out, tag):
    portable = inventory(input_root, "portable", ["leaf-desktop-portable.zip"]) / "leaf-desktop-portable.zip"
    setup = inventory(input_root, "setup", ["Leaf-windows-x64-setup.exe"]) / "Leaf-windows-x64-setup.exe"
    with zipfile.ZipFile(portable) as archive:
        require(archive.namelist() == ["leaf-desktop.exe"], "Unexpected portable ZIP entries")
        info = archive.getinfo("leaf-desktop.exe")
        require(1024 < info.file_size < 104857600, "Invalid native executable size")
        require(("LEAF_UPDATE_TAG=" + tag + ";").encode() in archive.read(info),
                "Native updater tag does not match release")
    linux_names = ["Leaf-linux-x64.deb", "Leaf-linux-x64.AppImage"]
    mac_names = ["Leaf-macos-universal-app.tar.gz", "Leaf-macos-universal.dmg"]
    out.mkdir()
    shutil.copyfile(portable, out / "Leaf-Windows-10-11-x64-Portable.zip")
    shutil.copyfile(setup, out / "Leaf-Windows-10-11-x64-Setup.exe")
    for folder, names in [("linux", linux_names), ("macos", mac_names)]:
        manifest = f"SHA256SUMS.{folder}.txt"
        root = inventory(input_root, folder, names + [manifest])
        expected = {}
        for line in (root / manifest).read_text().splitlines():
            checksum, name = line.split(maxsplit=1)
            name = name.lstrip("*")
            require(name not in expected, "Duplicate producer checksum entry")
            expected[name] = checksum
        require(set(expected) == set(names), "Producer checksum inventory mismatch")
        for name in names:
            require(digest(root / name) == expected[name], "Producer SHA-256 mismatch; release blocked")
            shutil.copyfile(root / name, out / name)
    packages = sorted(out.iterdir())
    require(len(packages) == 6, "Incomplete release matrix")
    (out / "SHA256SUMS.txt").write_text("".join(f"{digest(p)}  {p.name}\n" for p in packages))
    files = sorted(out.iterdir())
    return files, {p.name: ("sha256:" + digest(p), p.stat().st_size) for p in files}


def verify_asset(asset, expected):
    require(asset["name"] in expected and asset["state"] == "uploaded", "Unexpected or incomplete remote asset")
    require((asset.get("digest"), asset["size"]) == expected[asset["name"]], "Remote asset digest or size mismatch")


def resolve_tag_object(repo, ref, get=api):
    for _ in range(8):
        if ref["type"] == "commit":
            return ref["sha"]
        require(ref["type"] == "tag", "Tag does not resolve to a commit")
        ref = get(f"repos/{repo}/git/tags/{ref['sha']}")["object"]
    raise ValueError("Too many annotated tag indirections")


def ensure_exact_tag(repo, tag, sha, get=api, command=gh):
    # Matching refs returns a successful empty list when the exact tag is absent.
    target = f"refs/tags/{tag}"
    matches = [r for r in get(f"repos/{repo}/git/matching-refs/tags/{tag}") if r["ref"] == target]
    require(len(matches) <= 1, "Ambiguous release tag")
    if not matches:
        ref = json.loads(command("api", "--method", "POST", f"repos/{repo}/git/refs",
                                 "-f", f"ref={target}", "-f", f"sha={sha}"))
    else:
        ref = matches[0]
    require(ref["ref"] == target and resolve_tag_object(repo, ref["object"], get) == sha,
            "Release tag is not pinned to the tested commit")


def wait_for_release(find, *, ready, sleep=time.sleep, attempts=6):
    """Retry only an absent/not-yet-visible expected release, never integrity errors."""
    for attempt in range(attempts):
        release = find()
        if release is not None and ready(release):
            return release
        if attempt + 1 < attempts:
            sleep(min(2 ** attempt, 8))
    return None


def require_exact_draft(release, sha):
    require(release["draft"] and release["target_commitish"] == sha and not release["prerelease"],
            "Existing release is not an exact-SHA stable draft")
    return True


def publish_stable(tag, command=gh):
    command("release", "edit", tag, "--draft=false", "--prerelease=false", "--latest")


def require_stable_publication(item, sha):
    require(not item["prerelease"] and item["target_commitish"] == sha,
            "Published release metadata mismatch")
    return not item["draft"]


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    sha = os.environ["GITHUB_SHA"]
    tag = os.environ["TAG"]
    files, expected = prepare_assets(Path("release-input"), Path("release-assets"), tag)

    def current_main():
        require(api(f"repos/{repo}/branches/main")["commit"]["sha"] == sha, "Main advanced; release blocked")

    def releases():
        return json.loads(gh("api", "--paginate", "--slurp", f"repos/{repo}/releases?per_page=100"))

    def find_release():
        found = [r for page in releases() for r in page if r["tag_name"] == tag]
        require(len(found) <= 1, "Ambiguous release")
        return found[0] if found else None

    current_main()
    for page in releases():
        for old in page:
            if old["tag_name"] == tag or old["draft"]:
                continue
            for asset in old["assets"]:
                if asset["name"] in expected and asset["name"].endswith((".zip", ".exe")):
                    require(asset.get("digest") != expected[asset["name"]][0], "Windows payload matches older release")

    release = find_release()
    if release is None:
        gh("release", "create", tag, "--target", sha, "--title", f"Leaf {tag}",
           "--draft", "--prerelease=false", "--notes",
           f"Cross-platform release built and tested on standard GitHub-hosted runners from {sha}. Windows 10/11 x64 portable and per-user Setup; Ubuntu/Linux x64 DEB and AppImage; universal macOS Intel/Apple Silicon DMG and APP archive. SHA-256 checksums included. Windows unsigned; macOS ad-hoc signed, not notarized. Manual GUI acceptance remains pending (#11).")
        release = wait_for_release(find_release, ready=lambda item: require_exact_draft(item, sha))
    require(release is not None, "Created release draft is not yet visible")
    require_exact_draft(release, sha)
    for asset in release["assets"]:
        verify_asset(asset, expected)
    existing = {a["name"] for a in release["assets"]}
    for path in files:
        if path.name not in existing:
            gh("release", "upload", tag, str(path))
    def uploaded_inventory(item):
        require_exact_draft(item, sha)
        for asset in item["assets"]:
            verify_asset(asset, expected)
        names = [a["name"] for a in item["assets"]]
        require(len(names) == len(set(names)), "Duplicate remote asset")
        return set(names) == set(expected)

    release = wait_for_release(find_release, ready=uploaded_inventory)
    require(release is not None, "Remote inventory is incomplete")
    current_main()
    ensure_exact_tag(repo, tag, sha)
    current_main()
    publish_stable(tag)
    published = wait_for_release(find_release, ready=lambda item: require_stable_publication(item, sha))
    require(published is not None, "Release was not published")
    ref = api(f"repos/{repo}/git/ref/tags/{tag}")["object"]
    require(resolve_tag_object(repo, ref) == sha, "Published release tag mismatch")
    print(f"Published all verified assets: https://github.com/{repo}/releases/tag/{tag}")


if __name__ == "__main__":
    main()
