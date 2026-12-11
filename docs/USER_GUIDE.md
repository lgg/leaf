# Leaf user guide

[← Back to Leaf](../README.md) · [Build & development](BUILD.md)

## Installation

| Platform | Availability | How to get Leaf |
| --- | --- | --- |
| Web / PWA | Available | [Open the editor](https://lgg.github.io/leaf/editor.html) or install it from your browser |
| Windows 10/11 x64 | Published prerelease | [GitHub Releases](https://github.com/lgg/leaf/releases) — Portable ZIP or per-user Setup EXE |
| Linux x64 | Published prerelease | [GitHub Releases](https://github.com/lgg/leaf/releases) — DEB or AppImage |
| macOS Intel / Apple Silicon | Published prerelease | [GitHub Releases](https://github.com/lgg/leaf/releases) — universal DMG or APP archive |

Full-matrix publication was verified with [v1.13.9](https://github.com/lgg/leaf/releases/tag/v1.13.9) ([CI #15](https://github.com/lgg/leaf/actions/runs/48890701299)). See [GitHub Releases](https://github.com/lgg/leaf/releases) for the current downloadable version; the source version shown above may be newer. The unified pipeline builds Windows, Linux and universal macOS on standard GitHub-hosted runners. All six packages must pass automated checks before an unsigned prerelease is published with SHA-256 checksums. [Manual GUI acceptance](https://github.com/lgg/leaf/issues/11) remains separate.

New releases use plain version tags (v1.13.9, v1.13.10, and so on). Existing suffixed releases are retained unchanged. Windows installations of v1.13.8-lgg.1 or older require a one-time manual update from GitHub Releases to v1.13.9 or later, because their built-in updater only recognizes legacy tags. The new updater passed automated version parsing and comparison tests for both formats; actual in-app installation of a subsequent plain-tag release remains part of manual acceptance #11.

- **Windows:** unzip the Portable ZIP and launch `leaf-desktop.exe`, or run the per-user Setup EXE. Microsoft Edge WebView2 Runtime is required.
- **Linux:** install the DEB with `sudo apt install ./Leaf-linux-x64.deb` on a compatible Debian-based distribution, or use `chmod +x Leaf-linux-x64.AppImage` followed by `./Leaf-linux-x64.AppImage`. A compatible WebKitGTK runtime is required; AppImage launch may also require FUSE support.

See [platform requirements and release policy](https://github.com/lgg/leaf/blob/main/docs/RELEASE_MATRIX.md) for details.

## Web editor and mobile PWA

**Optional physical keyboard workaround:** Settings → Editor → Physical keyboard layout enables an internal EN/RU layout (off by default). Ctrl+Space is the default shortcut; click the shortcut to record a key or combination, or reset it. The floating language switcher is clickable, can be placed in any corner, or hidden independently. Preferences persist locally. This works only inside Leaf's editor; it does not change the OS keyboard language. Choose shortcuts delivered to the browser and avoid conflicts with existing editing shortcuts. Standard IME, paste, and system input are unchanged when the feature is disabled.

- **Browser:** open [editor.html](https://lgg.github.io/leaf/editor.html). The standalone `editor.html` can also be downloaded and opened locally without a build step.
- **iPhone/iPad:** Safari → Share → Add to Home Screen; select **Open as Web App** if offered.
- **Android:** Chrome → **Install app** or **Add to Home Screen**.
- **Offline:** load once with internet, let the service worker cache the editor, then reopen without internet. Web fonts may fall back to bundled/system fonts.
- **Data:** browser drafts live in that browser's transactional IndexedDB recovery database; preferences remain in localStorage. Legacy draft records are migrated without deleting their original copies. Data does not synchronize across devices. Export important Markdown files for durable backups.

### Distraction-free mobile layout

On phones and touch tablets, Leaf hides the desktop header, tabs and status bar by default. Tap the lower edge to reveal a four-action dock; it hides automatically after roughly four seconds. **Docs** switches/creates/closes documents, **View** toggles preview, **Save** exports the active document, and **More** offers Open, Export all, Settings, Focus and About. Under **Settings → Editor → Mobile display**, you may show the document heading/status bar or keep the dock visible. Safe-area padding and on-screen keyboard placement are accounted for.

The PWA has source-level automated regression tests. Final physical-device verification of iOS/Android install, offline behavior, rotation and keyboards is still a separate manual acceptance step.

## Settings: six tabs and separate typography

Settings contains **Current document**, **Appearance**, **Status bar**, **Editor**, **Mobile display**, and **About** tabs. The About tab has a saved checkbox to control whether the welcome window appears at startup; automatic welcome is opt-in on all editions. The toolbar About button always remains available. Appearance begins with the independent focus-mode top-bar auto-hide preference, then themes/colors and separate **interface font/size**. The **editor font/size** controls live in Editor. Both have an exact positive-integer pixel input, styled Save button and 6–128px slider; typing a larger value keeps it exactly while the slider clamps visually. Settings survive restarts without mixing editor and UI fonts.

## Desktop edition — Tauri v2

- **Themed frameless titlebar:** desktop-only window frame uses Leaf's selected background/text colors with its app icon and native **minimize**, **maximize/restore**, and **close** controls. Drag the header to move the window, or double-click to toggle maximize. The **Close** button follows the existing unsaved-draft/session-recovery protection. Focus mode hides this caption; Escape restores it. The standalone web editor and PWA retain their original page layout.

Leaf desktop uses the **same editor** with a small, separate Rust/Tauri layer. The web page and PWA **do not load any Tauri scripts, Rust binaries or desktop dependencies**. Desktop builds use the OS WebView (WebView2 on Windows, WebKitGTK on Linux, and WKWebView on macOS), not an Electron/Chromium bundle.

- **Open** existing `.md` / `.txt` files through the native OS picker; `Ctrl+O` works too.
- **Save** (`Ctrl+S`) writes **back to the original file** after checking that it has not changed outside Leaf.
- **Save As** (`Ctrl+Shift+S`) chooses a new destination with the native OS dialog.
- Native saves preserve standard Windows CRLF line endings when the original file used CRLF.
- An interrupted or failed save retains the unsaved editor text; a disk-conflict warning never silently overwrites external changes.
- The early-access Windows setup adds a Start menu shortcut and an Apps & features uninstall entry. Default `.md` / `.txt` file associations and Explorer Open with integration are intentionally out of scope; use the native in-app Open dialog or drag and drop.
- Tabs, order, custom labels and per-document titles persist in local app settings. Unlike the web/PWA, desktop file text is not duplicated into browser localStorage; recovery drafts live in the native session (350 ms debounce, with flush scheduling at least every 2 seconds during continuous typing). On restart, Leaf reads real files again from disk. Unsaved drafts can be recovered explicitly; missing files become recovery drafts that must be saved to a new location. Automatic legacy migration opens at most 60 editable documents, preserving the selected document; overflow remains in the original storage. For older browser-storage drafts, free a document tab if needed, then choose **Settings → Current document → recover legacy draft**. Recovery creates a separate unsaved copy and retains the original backups.
- Drag and drop existing Markdown/text files onto the desktop window; only actual OS-dropped paths are authorized. Export all documents as a native ZIP file.
- **Opt-in Windows updates (portable and installed):** Leaf checks official GitHub Releases, including prereleases, once at startup and on request in Settings → About. New versions show release notes and a download button. Only on separate user approvals does the bundled Windows helper download the official ZIP/Setup, verify SHA-256 and asset size, save recovery drafts, then replace/restart portable Leaf or launch per-user Setup after exiting. No silent downloads or forced installation.
- Web/email links in Markdown previews open in the OS default application; unsafe link schemes are rejected.
- File operations are restricted to text extensions and exposed through explicit native commands. The browser/PWA remains sandboxed.

**Limits:** Desktop releases are previews; macOS is ad-hoc signed, not notarized. The built-in updater is Windows-only and verifies official GitHub HTTPS downloads and SHA-256, not a publisher's digital signature. Linux updates are downloaded manually from GitHub Releases. No forced updates or separate signed Tauri updater are planned.

## Editor features shared across browser, PWA and desktop

- Focused Markdown writing and preview; configurable themes, black mode, fonts and exact positive-integer pixel sizes (from 1px upward), with a separate visually clamped slider from 6–128px.
- **Document undo/redo:** Ctrl+Z (Cmd+Z on macOS), Ctrl+Y or Ctrl/Cmd+Shift+Z use independent, session-only document histories, including split views. Each history retains up to 128 edits and 1 Mi UTF-16 code units of changed text; exceptionally large edits reset that history.
- **Native system fonts:** Desktop builds on Windows and Linux, and macOS, list the font families available from the operating system in both Appearance → Interface typography and Editor → Editor typography. Use `refresh system fonts` after installing fonts. Browser/PWA retains the built-in choices; system font names stay local, and saved choices survive restarts (with a fallback if a font is removed).
- Styled Choose File button without the native file-picker input showing in the toolbar.
- Independent persistent focus-mode setting for auto-hiding the whole top bar, with top-edge hover reveal.
- Five independently toggleable status counters and optional empty-page hint.
- Multiple document tabs with **independent filename, tab label and window title**.
- **Document split view:** up to four horizontal text views. Right-click a title to open, move or remove views; drag titles between panes, drag dividers to resize (arrow keys also work). Removing a view keeps its tab open. Click a pane to edit its document; Markdown preview remains separate. Compact/mobile layouts temporarily show only the active document.
- Debounced asynchronous autosave of browser drafts (350 ms / maximum 2 s scheduling delay while typing), transactional recovery copies and protection against simultaneous browser workspaces. Page-close flushing is best-effort.
- Export active Markdown/text documents or a ZIP of all editable tabs (up to 32 MB per archive, generated in a background worker).
- Keyboard shortcuts, settings persistence, focus / Just Write modes.

For deeper implementation notes, see [desktop architecture](DESKTOP.md), [settings audit](SETTINGS_AUDIT.md) and [changelog](../CHANGELOG.md). Settings → About includes both repositories, a Star on GitHub action, Windows updates and an opt-in startup welcome-window toggle. The welcome window also retains credits, repositories, version and downloads. The window can always be opened manually using ··· About.
