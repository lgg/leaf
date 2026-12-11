# Desktop release matrix

| Platform | Packages | Standard GitHub-hosted runner |
| --- | --- | --- |
| Windows 10/11 x64 | Portable ZIP and per-user Setup EXE | windows-2022 |
| Ubuntu/Linux x64 | DEB and AppImage | ubuntu-24.04 |
| macOS Intel + Apple Silicon | Universal DMG and APP tar.gz | macos-15-intel |

`desktop-release.yml` is the single CI entrypoint: pushes to main, pull requests and manual dispatch. The three reusable platform workflows and web regression job test the same source commit. Rust 1.100.1 and Tauri CLI 2.13.0 are pinned, Cargo.lock is committed and locked Cargo resolution is mandatory. The Ubuntu web job owns the shared web regression suite; the Linux job runs desktop/distribution and native tests without repeating it. Windows and macOS retain their independent platform test runs. Windows preserves path remapping, the privacy scan and the existing verified .NET per-user installer. Ubuntu builds natively with WebKitGTK, macOS builds both Rust targets and checks both Mach-O architectures, ad-hoc signing and DMG integrity. Temporary Actions artifacts expire after three days to allow a cancelled platform job to be retried without rebuilding successful packages.

Only main can publish, after every job succeeds. The publisher checks the exact main commit, six package names, native updater version, platform checksums and remote SHA-256 digests. It stages a draft, uploads all six packages plus SHA256SUMS.txt, verifies the complete inventory and only then publishes a stable release and marks it latest. The six stable asset names back the README's permanent latest-download links. Bounded read-only retries allow for delayed GitHub release visibility; incorrect SHA, unexpected assets or mismatched digests still fail immediately. Published versions are immutable; bump the version for another release. A failed packaging job blocks publication rather than publishing an incomplete matrix.

Windows packages are unsigned and require WebView2; macOS is ad-hoc signed, not notarized. Linux is built on Ubuntu 24.04; compatibility with older distributions is not guaranteed. Manual GUI acceptance remains [issue #11](https://github.com/lgg/leaf/issues/11); manual GUI acceptance is tracked separately from stable GitHub publication. Historical prereleases are retained.

Verified full-matrix publication: [v1.13.9](https://github.com/lgg/leaf/releases/tag/v1.13.9), [CI #15](https://github.com/lgg/leaf/actions/runs/48890701299), commit `c3fd8751b8232ad3d0fde49773077814f003440c`. All five jobs passed, with six packages and SHA256SUMS.txt published; the tag points to the exact tested source. Every new version requires independent final CI before publication. See [GitHub Releases](https://github.com/lgg/leaf/releases) for current downloads.

## Version tags

New releases use plain version tags (v1.13.9, v1.13.10, and so on). Existing suffixed releases are retained unchanged. Windows installations of v1.13.8-lgg.1 or older require a one-time manual update from GitHub Releases to v1.13.9 or later, because their built-in updater only recognizes legacy tags. The new updater passed automated version parsing and comparison tests for both formats; actual in-app installation of a subsequent plain-tag release remains part of manual acceptance #11. The release workflow derives the tag from the Tauri version without a suffix; an already published legacy full-release tag blocks a second publication of that numeric version. The native updater derives its current tag from Cargo package metadata, and the publisher verifies its exact delimited marker in the Windows executable. New releases from v2.0.0 onward are stable and marked latest; signing limitations remain unchanged.
