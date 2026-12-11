# Leaf desktop implementation and release gates

**Fork version:** v1.13.7-lgg.1. All three native platforms use standard GitHub-hosted build runners. See [release matrix](RELEASE_MATRIX.md) for publication and manual acceptance policy.

## Isolation and persistence

Native document text and crash-recovery drafts are persisted through a local Rust session, with a 350 ms debounce and a maximum 2-second scheduling delay while typing continuously. The native writer keeps at most one active write and one latest pending snapshot; completion depends on storage. Drafts are not duplicated in the WebView localStorage. The native shell suppresses the shared editor's browser persistence and imports separate legacy conflict backups as unbound drafts (Save As required). Native session restoration bounds reads to the same 64 MiB limit enforced for writes, even if a session file grows while being opened or never reaches EOF. If an existing recovery file is corrupt or unreadable, Leaf leaves it untouched and explicitly blocks native session replacement for this app session; users must Save As any new unsaved drafts before closing, and resolve the original recovery file separately. A missing session file still starts a normal empty session. Desktop window-close requests are intercepted before awaiting session persistence: repeated closes cannot dismiss the WebView while a recovery save is pending, and a failed save leaves the window open so it can be retried. Older preview drafts are imported automatically as unbound documents if no native session exists. Additional drafts (including a legacy autosave or deferred backups after the 60-document limit) remain accessible via Settings → Current document → recover legacy draft. This explicit action lists distinct valid drafts not currently open, imports one unsaved copy, and never deletes the original storage or replaces the active workspace. Save As is required; close a document first if the tab limit is reached. The production website and offline PWA use the original standalone editor HTML, and never load desktop-bridge.js, Rust, Tauri or a desktop bundle. The dependency-free desktop staging script fills explicit native markup slots and appends a desktop-only bridge without rewriting the inline editor JavaScript. The browser and native storage adapters are selected explicitly. A generated Windows icon and the staged frontend are ignored by Git.

Desktop files can also be dropped from the OS. ZIP export uses a capped background worker, raw binary IPC and a native destination picker. The desktop WebView intercepts external Markdown hyperlinks and opens only validated HTTP(S)/mailto targets through the OS, preventing accidental navigation away from the privileged editor. The Tauri backend permits drag/drop paths only after a genuine OS webview drop event, with a one-shot authorization registry. A frontend script cannot request an arbitrary absolute file path through the drag/drop command. The About panel can check the latest published GitHub release on demand (without downloading anything). The Tauri backend uses native OS dialogs for opening .md/.txt and saving to a user-chosen location. A successful Save returns only path/name/revision/line-ending metadata, rather than echoing the full document over IPC. A SHA-256 content revision is checked before saving a previously opened file, rejecting detected external changes. A native write mutex serializes overlapping Save commands, so two simultaneous requests cannot both overwrite the same original revision. A second revision check runs after the temporary file is flushed and immediately before replacement to catch external edits made during the save operation. Existing-file writes now exchange or replace with a backup of the displaced file, then verify its revision. If it differs, the displaced file is retained in a local recovery directory and the user is notified. No portable compare-and-swap against non-cooperating writers is claimed. Writes use a temporary file in the destination directory. OS errors leave the draft intact. Rust commands store session tab order, paths, titles and recovery drafts in the application's own per-user config. Original CRLF line endings are preserved when a file is saved from the text editor. On restart, the on-disk version is read again, and differing unsaved drafts are offered for recovery. Missing files are shown as recoverable unbound drafts, not silently recreated. If a dirty draft's previous disk revision cannot be verified or the file changed externally, recovery detaches the draft from its old path and requires Save As; merely recovering the draft never authorizes overwriting the newer disk version.

No literal paths to the user's PC are stored in this repository. A previous unsigned CI preview executable contained embedded compiler paths; Windows release builds use Cargo encoded Rust path-remapping flags and a mandatory ASCII/UTF-16 path scan before any artifact upload. The scanner checks the original compiler output; any leak blocks the build and must be fixed in the toolchain configuration. This check is not a substitute for running the app and testing file I/O. An unsafe binary fails CI and is not uploaded. The unified GitHub Actions workflow runs on main pushes and pull requests using disposable GitHub-hosted machines. Only main may publish releases. The historical unsafe preview artifacts were deleted; their one-time cleanup job and its privileged `actions: write` permission have been removed. Logs avoid printing Cargo output that could contain absolute local paths.

## Release acceptance

Automated checks (all must be green for the exact source commit before any preview binary is approved):
- JavaScript regression suite and isolated desktop build staging
- Native Rust unit tests for safe file types, content revision, atomic writes and JSON sessions
- Windows release-mode build on the standard windows-2022 runner
- Strict independent whole-binary privacy verification of unmodified compiler output before artifact upload
- Portable Windows ZIP using built-in PowerShell, with no installer packages downloaded
- Informational detection of Tauri CLI and NSIS availability; NSIS packaging remains disabled until all tools are verified

Real-device acceptance to complete before a public desktop release (use synthetic Markdown files only, never private documents; old unsafe Windows CI artifacts were removed):
- [ ] Download EXE/portable ZIP only from a **fully green privacy-scanned** run on the same tested commit, then launch the standalone EXE on Windows 10/11
- [ ] Open via picker and drag-drop, edit and save a real .md/.txt file in its original folder
- [ ] Export all open Markdown documents as a ZIP through the native Save dialog
- [ ] Save As creates a new file and does not alter the old one
- [ ] Cancellation / permissions / read-only errors leave unsaved changes intact
- [ ] External edits are detected and protected from silent overwrite
- [ ] Tab order, custom titles, recovery drafts and missing files survive relaunch
- [ ] When an installer has been explicitly approved and produced, verify OS file association opens the passed document; portable EXE/ZIP can be accepted separately
- [ ] Native close confirmation and recovery behave correctly
- [ ] Web and installed PWA work offline with no desktop payload
- [ ] Installer artifact verified on a clean Windows PC

Additional infrastructure before claiming signed in-app updates or macOS support:
- [ ] Secure Tauri updater signing keys and Windows code signing (never commit private secrets)
- [ ] Explicit safe update consent UI and signed feed
- [ ] macOS build runner and Apple Developer signing / notarization
- [ ] Confirm existing Tauri CLI + NSIS bundler toolchain and explicitly approve packaging. CI currently does not invoke NSIS to avoid automatic tool downloads

Settings → About contains release downloads and manual update controls. Windows update discovery runs once at startup and may notify the user, but downloads and application are explicitly opt-in. ZIP / Setup packages require GitHub SHA-256 verification; a publisher-signed unattended updater is not implemented. Native installation type is shown as portable ZIP or standalone installed Setup.
