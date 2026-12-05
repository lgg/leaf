<div align="center">

<img src="leaf-icon-192.png" width="88" height="88" alt="Leaf icon">

<h1>Leaf</h1>

**Just write.**

A distraction-free Markdown and plain-text editor.<br>
Offline-capable in your browser, on mobile, and on Windows and Linux.

[![Open Leaf in your browser](https://img.shields.io/badge/OPEN%20WEB%20EDITOR-8b6e4e?style=for-the-badge&logo=googlechrome&logoColor=white)](https://lgg.github.io/leaf/editor.html)
[![Windows downloads](https://img.shields.io/badge/WINDOWS-454545?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/lgg/leaf/releases)
[![Linux downloads](https://img.shields.io/badge/LINUX-454545?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/lgg/leaf/releases)

![Fork version v1.13.3-lgg.1](https://img.shields.io/badge/version-v1.13.3--lgg.1-8b6e4e)
![Platform web, PWA, Windows and Linux](https://img.shields.io/badge/platform-web%20%2F%20PWA%20%2F%20Windows%20%2F%20Linux-555)
![Offline capable](https://img.shields.io/badge/offline-yes-3a6640)

[Downloads](#downloads) · [Web & PWA](#web-editor-and-mobile-pwa) · [Settings](#settings-six-tabs-and-separate-typography) · [Desktop](#desktop-edition--tauri-v2) · [Features](#editor-features-shared-across-browser-pwa-and-desktop) · [Changelog](CHANGELOG.md)

</div>

---

Based on [uncle-jasper/leaf](https://github.com/uncle-jasper/leaf) v1.7 · Maintained by [lgg](https://github.com/lgg).

Leaf is a focused, offline-capable Markdown and plain-text editor. It runs as a lightweight, single HTML file in a browser, installs as a PWA on phones, and has an **independent Tauri v2 desktop edition** that can edit real files on disk. No account, sync server, analytics or unnecessary background process.

## Downloads

| Platform | Availability | How to get Leaf |
| --- | --- | --- |
| Web / PWA | Available | [Open the editor](https://lgg.github.io/leaf/editor.html) or install it from your browser |
| Windows 10/11 x64 | Published prerelease | [GitHub Releases](https://github.com/lgg/leaf/releases) — Portable ZIP or per-user Setup EXE |
| Linux x64 | Published prerelease | [GitHub Releases](https://github.com/lgg/leaf/releases) — DEB or AppImage |
| macOS Intel / Apple Silicon | Build pending | Universal APP / DMG workflow prepared; no published macOS package yet |

The Windows and Linux downloads for v1.13.3 are independently built, tested and published on the existing self-hosted Windows runner; Linux is built inside Docker. Each platform release includes a SHA-256 manifest. Desktop downloads are unsigned prereleases; automated tests have passed, but [manual GUI acceptance](https://github.com/lgg/leaf/issues/11) is still open.

- **Windows:** unzip the Portable ZIP and launch `leaf-desktop.exe`, or run the per-user Setup EXE. Microsoft Edge WebView2 Runtime is required.
- **Linux:** install the DEB with `sudo apt install ./Leaf-linux-x64.deb` on a compatible Debian-based distribution, or use `chmod +x Leaf-linux-x64.AppImage` followed by `./Leaf-linux-x64.AppImage`. A compatible WebKitGTK runtime is required; AppImage launch may also require FUSE support.

See [platform requirements and release policy](https://github.com/lgg/leaf/blob/main/docs/RELEASE_MATRIX.md) for details.

## Web editor and mobile PWA

**Optional physical keyboard workaround:** Settings → Editor → Physical keyboard layout enables an internal EN/RU layout (off by default). Ctrl+Space is the default shortcut; click the shortcut to record a key or combination, or reset it. The floating language switcher is clickable, can be placed in any corner, or hidden independently. Preferences persist locally. This works only inside Leaf's editor; it does not change the OS keyboard language. Choose shortcuts delivered to the browser and avoid conflicts with existing editing shortcuts. Standard IME, paste, and system input are unchanged when the feature is disabled.

- **Browser:** open [editor.html](https://lgg.github.io/leaf/editor.html). The standalone `editor.html` can also be downloaded and opened locally without a build step.
- **iPhone/iPad:** Safari → Share → Add to Home Screen; select **Open as Web App** if offered.
- **Android:** Chrome → **Install app** or **Add to Home Screen**.
- **Offline:** load once with internet, let the service worker cache the editor, then reopen without internet. Web fonts may fall back to bundled/system fonts.
- **Data:** browser drafts and preferences live in that browser's own localStorage; they do not synchronize across devices. Export important Markdown files for durable backups.

### Distraction-free mobile layout

On phones and touch tablets, Leaf hides the desktop header, tabs and status bar by default. Tap the lower edge to reveal a four-action dock; it hides automatically after roughly four seconds. **Docs** switches/creates/closes documents, **View** toggles preview, **Save** exports the active document, and **More** offers Open, Export all, Settings, Focus and About. Under **Settings → Editor → Mobile display**, you may show the document heading/status bar or keep the dock visible. Safe-area padding and on-screen keyboard placement are accounted for.

The PWA has source-level automated regression tests. Final physical-device verification of iOS/Android install, offline behavior, rotation and keyboards is still a separate manual acceptance step.

## Settings: six tabs and separate typography

Settings contains **Current document**, **Appearance**, **Status bar**, **Editor**, **Mobile display**, and **About** tabs. The About tab has a saved checkbox to control whether the welcome window appears at startup; automatic welcome is opt-in on all editions. The toolbar About button always remains available. Appearance begins with the independent focus-mode top-bar auto-hide preference, then themes/colors and separate **interface font/size**. The **editor font/size** controls live in Editor. Both have an exact positive-integer pixel input, styled Save button and 6–128px slider; typing a larger value keeps it exactly while the slider clamps visually. Settings survive restarts without mixing editor and UI fonts.

## Desktop edition — Tauri v2

- **Themed frameless titlebar:** desktop-only window frame uses Leaf's selected background/text colors with its app icon and native **minimize**, **maximize/restore**, and **close** controls. Drag the header to move the window, or double-click to toggle maximize. The **Close** button follows the existing unsaved-draft/session-recovery protection. Focus mode hides this caption; Escape restores it. The standalone web editor and PWA retain their original page layout.

Leaf desktop uses the **same editor** with a small, separate Rust/Tauri layer. The web page and PWA **do not load any Tauri scripts, Rust binaries or desktop dependencies**. Desktop builds use the OS WebView (WebView2 on Windows, WebKitGTK on Linux, and WKWebView on the planned macOS edition), not an Electron/Chromium bundle.

- **Open** existing `.md` / `.txt` files through the native OS picker; `Ctrl+O` works too.
- **Save** (`Ctrl+S`) writes **back to the original file** after checking that it has not changed outside Leaf.
- **Save As** (`Ctrl+Shift+S`) chooses a new destination with the native OS dialog.
- Native saves preserve standard Windows CRLF line endings when the original file used CRLF.
- An interrupted or failed save retains the unsaved editor text; a disk-conflict warning never silently overwrites external changes.
- The early-access Windows setup adds a Start menu shortcut and an Apps & features uninstall entry. Default `.md` / `.txt` file associations and Explorer Open with integration are intentionally out of scope; use the native in-app Open dialog or drag and drop.
- Tabs, order, custom labels and per-document titles persist in local app settings. Unlike the web/PWA, desktop file text is not duplicated into browser localStorage; recovery drafts live in the native session (350 ms debounce, with flush scheduling at least every 2 seconds during continuous typing). On restart, Leaf reads real files again from disk. Unsaved drafts can be recovered explicitly; missing files become recovery drafts that must be saved to a new location.
- Drag and drop existing Markdown/text files onto the desktop window; only actual OS-dropped paths are authorized. Export all documents as a native ZIP file.
- **Opt-in Windows updates (portable and installed):** Leaf checks official GitHub Releases, including prereleases, once at startup and on request in Settings → About. New versions show release notes and a download button. Only on separate user approvals does the bundled Windows helper download the official ZIP/Setup, verify SHA-256 and asset size, save recovery drafts, then replace/restart portable Leaf or launch per-user Setup after exiting. No silent downloads or forced installation.
- Web/email links in Markdown previews open in the OS default application; unsafe link schemes are rejected.
- File operations are restricted to text extensions and exposed through explicit native commands. The browser/PWA remains sandboxed.

**Limits:** Windows and Linux x64 are available as unsigned prereleases; macOS is pending its first successful build. The built-in updater is Windows-only and verifies official GitHub HTTPS downloads and SHA-256, not a publisher's digital signature. Linux updates are downloaded manually from GitHub Releases. No forced updates or separate signed Tauri updater are planned.

### Build with already-provisioned Windows tools

Windows and Linux desktop CI use the existing self-hosted Windows runner `leaf-runner-ci`. Windows builds use preinstalled tools; Linux builds use a Linux Docker container with build dependencies isolated inside the image. No tools are installed on the Windows host. The macOS workflow uses a separate self-hosted runner `leaf-runner-macos-ci` and requires all tooling and offline caches to be prepared in advance. GitHub Pages deployment is handled by GitHub.

For manual builds, with Node.js, Rust/Cargo, Microsoft C++ build tools and Windows WebView2 prerequisites already present:

```powershell
node --test tests/leaf.test.cjs tests/desktop.test.cjs tests/distribution.test.cjs
node desktop/stage.cjs
cargo test --manifest-path src-tauri/Cargo.toml
cargo build --release --manifest-path src-tauri/Cargo.toml
```

The Windows executable is produced under the Rust target output (not committed). CI remaps local Rust/Cargo source directories and rejects generated executables that still expose user or runner paths (including UTF-16). A fail-closed, length-preserving sanitizer can redact **one** unambiguous Rust `.rs` source-location string from unsigned PE read-only data; it refuses ambiguous paths, executable code sections and signed files. The independent strict binary privacy scan must still pass after this step. Treat test artifacts as unaccepted previews until the manual Windows GUI checklist is complete. CI uses built-in Windows PowerShell to produce a portable ZIP and a separate unsigned graphical installer compiled with the already-present .NET Framework C# compiler. The installer verifies an embedded SHA-256 fingerprint before copying the app into the user's local application data, adding a Start menu shortcut and registering user-scoped uninstall. Neither new system tools nor an administrative installation are required. NSIS/MSI packaging is intentionally out of scope. The desktop staging directory and generated Windows icon are ignored by Git.

Windows builds may download Cargo dependency crates but never install or upgrade host tools. Linux CI builds both DEB and AppImage, checks package architecture and hashes, and publishes an independent Linux prerelease after successful tests. See [the release matrix](https://github.com/lgg/leaf/blob/main/docs/RELEASE_MATRIX.md) for workflow details.

## Editor features shared across browser, PWA and desktop

- Focused Markdown writing and preview; configurable themes, black mode, fonts and exact positive-integer pixel sizes (from 1px upward), with a separate visually clamped slider from 6–128px.
- **Document undo/redo:** Ctrl+Z (Cmd+Z on macOS), Ctrl+Y or Ctrl/Cmd+Shift+Z use independent, session-only document histories, including split views. Each history retains up to 128 edits and 1 Mi UTF-16 code units of changed text; exceptionally large edits reset that history.
- **Native system fonts:** Desktop builds on Windows and Linux, and the prepared macOS implementation, list the font families available from the operating system in both Appearance → Interface typography and Editor → Editor typography. Use `refresh system fonts` after installing fonts. Browser/PWA retains the built-in choices; system font names stay local, and saved choices survive restarts (with a fallback if a font is removed).
- Styled Choose File button without the native file-picker input showing in the toolbar.
- Independent persistent focus-mode setting for auto-hiding the whole top bar, with top-edge hover reveal.
- Five independently toggleable status counters and optional empty-page hint.
- Multiple document tabs with **independent filename, tab label and window title**.
- **Document split view:** up to four horizontal text views. Right-click a title to open, move or remove views; drag titles between panes, drag dividers to resize (arrow keys also work). Removing a view keeps its tab open. Click a pane to edit its document; Markdown preview remains separate. Compact/mobile layouts temporarily show only the active document.
- Debounced autosave of browser drafts (350 ms / maximum 2 s while typing), local recovery copies and protection against simultaneous browser workspaces.
- Export active Markdown/text documents or a ZIP of all editable tabs.
- Keyboard shortcuts, settings persistence, focus / Just Write modes.

For deeper implementation notes, see [desktop architecture](docs/DESKTOP.md), [settings audit](docs/SETTINGS_AUDIT.md) and [changelog](CHANGELOG.md). Settings → About includes both repositories, a Star on GitHub action, Windows updates and an opt-in startup welcome-window toggle. The welcome window also retains credits, repositories, version and downloads. The window can always be opened manually using ··· About.

## Verification and release policy

Run `node --test tests/leaf.test.cjs tests/desktop.test.cjs tests/distribution.test.cjs` to exercise dependency-free web, desktop and distribution checks. Windows and Linux CI also run native Rust tests and produce release packages. A successful build does **not** replace manual checks of OS dialogs, disk conflicts, recovery, split views, typography and installer behavior. Independent platform prereleases require verified artifacts; a stable multi-platform release remains gated on [manual acceptance #11](https://github.com/lgg/leaf/issues/11).

## Credits

**Original Leaf by Dan** — [uncle-jasper/leaf](https://github.com/uncle-jasper/leaf). **Fork updated by lgg** — [lgg/leaf](https://github.com/lgg/leaf). This is an independent fork, not the original author's deployment.
