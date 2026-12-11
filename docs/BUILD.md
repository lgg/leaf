# Build & development

[← Back to Leaf](../README.md) · [User guide](USER_GUIDE.md)

## Build with already-provisioned Windows tools

Desktop CI runs on GitHub-hosted Windows 2022, Ubuntu 24.04 and macOS 15. The native toolchains and platform dependencies are prepared on disposable hosted machines. GitHub Pages deployment is handled by GitHub.

For manual builds, with Node.js, Rust/Cargo 1.100.1, Microsoft C++ build tools and Windows WebView2 prerequisites already present:

```powershell
node --test tests/leaf.test.cjs tests/desktop.test.cjs tests/distribution.test.cjs
node desktop/stage.cjs
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo build --release --manifest-path src-tauri/Cargo.toml --features custom-protocol --locked
```

The Windows executable is produced under the Rust target output (not committed). CI remaps local Rust/Cargo source directories and rejects generated executables that still expose user or runner paths (including UTF-16). The independent strict binary privacy scan must pass on the unmodified compiler output. If a path leaks, repair the build configuration instead of editing the executable. Treat test artifacts as unaccepted previews until the manual Windows GUI checklist is complete. CI uses built-in Windows PowerShell to produce a portable ZIP and a separate unsigned graphical installer compiled with the already-present .NET Framework C# compiler. The installer verifies an embedded SHA-256 fingerprint before copying the app into the user's local application data, adding a Start menu shortcut and registering user-scoped uninstall. Neither new system tools nor an administrative installation are required. NSIS/MSI packaging is intentionally out of scope. The desktop staging directory and generated Windows icon are ignored by Git.

The unified workflow tests and packages all three platforms, validates exact-build artifacts, and publishes one stable release marked latest after all jobs succeed. See the [release matrix](RELEASE_MATRIX.md) for details.

## Verification and release policy

Run `node --test tests/leaf.test.cjs tests/desktop.test.cjs tests/distribution.test.cjs` to exercise dependency-free web, desktop and distribution checks. All three desktop CI jobs also run locked native Rust tests and produce release packages. The Ubuntu web job runs the shared web regression suite once; Linux retains the desktop and distribution checks, while Windows and macOS retain their platform-specific regression runs. Cargo.lock and native tool versions are pinned. A successful build does **not** replace manual checks of OS dialogs, disk conflicts, recovery, split views, typography and installer behavior. Stable GitHub publication requires verified artifacts; real-device checks remain tracked in [manual acceptance #11](https://github.com/lgg/leaf/issues/11).
