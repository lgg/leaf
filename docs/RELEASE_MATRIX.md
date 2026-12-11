# Desktop release matrix

| Platform | Packages | Standard GitHub-hosted runner |
| --- | --- | --- |
| Windows 10/11 x64 | Portable ZIP and per-user Setup EXE | windows-2022 |
| Ubuntu/Linux x64 | DEB and AppImage | ubuntu-24.04 |
| macOS Intel + Apple Silicon | Universal DMG and APP tar.gz | macos-15-intel |

`desktop-release.yml` is the single CI entrypoint: pushes to main, pull requests and manual dispatch. The three reusable platform workflows and web regression job test the same source commit. Windows preserves path remapping, the privacy scan and the existing verified .NET per-user installer. Ubuntu builds natively with WebKitGTK, macOS builds both Rust targets and checks both Mach-O architectures, ad-hoc signing and DMG integrity. Temporary Actions artifacts expire after three days to allow a cancelled platform job to be retried without rebuilding successful packages.

Only main can publish, after every job succeeds. The publisher checks the exact main commit, six package names, native updater version, platform checksums and remote SHA-256 digests. It stages a draft, uploads all six packages plus SHA256SUMS.txt, verifies the complete inventory and only then publishes a prerelease. Published versions are immutable; bump the version for another release. A failed packaging job blocks publication rather than publishing an incomplete matrix.

Windows packages are unsigned and require WebView2; macOS is ad-hoc signed, not notarized. Linux is built on Ubuntu 24.04; compatibility with older distributions is not guaranteed. Manual GUI acceptance remains [issue #11](https://github.com/lgg/leaf/issues/11); do not promote a prerelease to stable before acceptance. Older independent platform prereleases are retained.
