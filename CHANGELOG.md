# Leaf — fork changelog

## v2.0.0 — Stable releases

- Publish complete verified cross-platform packages as stable releases marked latest; retain historical releases unchanged.
- Direct README downloads now use permanent latest asset URLs; align the version badge and offline help with the current release.
- Keep existing integrity checks and track real-device GUI acceptance separately in #11.

## v1.13.9 — 2026-12-11 (Plain version tags)

- Use plain `vMAJOR.MINOR.PATCH` tags for future releases; preserve existing release tags and assets unchanged. The first plain-tag release requires a manual update from legacy Windows installations. New updater builds understand both formats.
- Derive the updater tag from Cargo package metadata and verify the exact delimited tag marker in the published Windows executable.
- [CI #15](https://github.com/lgg/leaf/actions/runs/48890701299) passed all five jobs and published [v1.13.9](https://github.com/lgg/leaf/releases/tag/v1.13.9) with six packages and SHA256SUMS.txt. The real-device transition and subsequent update remain in #11.

## v1.13.8-lgg.1 — 2026-12-11 (Bounded legacy startup migration)

- Limit automatic migration to 60 editable legacy documents while retaining the selected tab, preserving the original backups and making deferred documents accessible through explicit recovery.
- Add boundary regression coverage and synchronize documentation with the verified v1.13.7 prerelease.
- [CI #14](https://github.com/lgg/leaf/actions/runs/48880772963) passed all five jobs and published [v1.13.8-lgg.1](https://github.com/lgg/leaf/releases/tag/v1.13.8-lgg.1) with six packages and SHA256SUMS.txt. Real-device acceptance is tracked separately in #11.

## v1.13.7-lgg.1 — 2026-12-11 (Targeted audit follow-up)

- Make legacy browser-storage drafts recoverable explicitly after initial native migration, without replacing current documents or deleting the originals.
- Retry bounded GitHub release visibility delays while retaining exact-commit and asset-integrity checks.
- Commit Cargo.lock from the tested release, pin native build tools, require locked Cargo resolution, and avoid duplicate Ubuntu web regression runs.
- Refresh documentation and regression coverage. [CI #13](https://github.com/lgg/leaf/actions/runs/48871925143) passed all five jobs and published all six packages plus SHA256SUMS.txt. Manual GUI acceptance remains pending.

## v1.13.6-lgg.1 — 2026-12-11 (Recovery and reliability hardening)

- Harden native and browser recovery, including transactional IndexedDB persistence, independent conflict journals and legacy migration.
- Preserve displaced file revisions, bound document and archive operations, and coalesce obsolete save and background processing requests.
- Improve Markdown preview and document statistics, and refresh clean reopened files without discarding unsaved edits.
- Harden Windows setup and update handoffs, version and package validation, rollback, and durable recovery before exit.
- Extend regression coverage; native and real-device acceptance remain separate from source review.

- Add an opt-in internal EN/RU physical keyboard layout, configurable by recording a shortcut, with a hideable floating language switcher and independent vertical/horizontal placement. Preserve normal system input when disabled and use Leaf's existing document history for remapped text.

## v1.13.5-lgg.1 — 2026-12-11 (Quality and architecture audit)

- Parse Markdown from source tokens rather than rewriting generated HTML; preserve code spans, fenced code and URL destinations.
- Use explicit native workspace registration and checked markup slots; do not rewrite executable web JavaScript during desktop staging.
- Coalesce native recovery snapshots, bound serialized recovery size, move filesystem I/O off the UI thread, and validate opened regular-file handles.
- Cancel superseded status animations and remove periodic Just Write polling. Reduce redundant browser recovery copies and provide explicit historical-backup deletion.
- Verify unchanged Windows compiler output, derive installer version from application configuration, and retain the prior executable until portable update startup is confirmed; keep installed rollback executable.
- Use the GitHub-hosted Intel macOS image to produce both universal CPU slices; retain candidate artifacts for three days.
- Add behavior-focused regressions and repository engineering rules. Manual GUI acceptance and portable compare-and-swap against unrelated writers remain explicit limitations.

## v1.13.4-lgg.1 — 2026-12-11 (Cross-platform CI and packaging)

- Move all CI and packaging to standard GitHub-hosted Windows, Ubuntu and macOS runners.
- Publish one verified multi-platform prerelease with six packages and a combined SHA-256 manifest. Keep the existing per-user installer and opt-in updater.
- Manual GUI acceptance and signing/notarization remain separate from automated packaging.

## v1.13.3-lgg.1 — 2026-12-03 (Document and recovery safety)

- Treat an IME composition as a document-owned undo transaction and ignore stale composing input after switching tabs. Cancel resize operations when pane ownership changes.
- Track the last saved text per document so undo/redo can restore a clean state without erasing recovered unsaved drafts. Wait for in-flight native saves before closing, block new operations during shutdown, and preserve empty dirty recovery drafts.
- Restore mirror scrolling only after pane geometry is applied; track preview scroll per document, including transitions through hidden split views, and invalidate stale resize and context-menu actions. Reject invalid font catalog replies and control characters consistently across native and JavaScript boundaries.

- Isolate bounded undo/redo histories per document, including keyboard shortcuts and platform history events; reset history on explicit disk reload. Prevent stale mirror events from targeting recovered tabs with reused IDs.
- Preserve an explicitly selected system font when switching to the black theme. Remove delayed README cursor restoration that could affect a subsequent document.
- Capture inactive view scroll positions before the layout changes; block startup edits until native session recovery settles, and defer OS drop handling until then. Include programmatic Markdown edits and the CRT Easter egg in document history.

- Prevent recovery from binding a draft to a redirected canonical path, even if the redirected file has the same revision. Freeze editing and drain pending saves before native updater handoff; retain drafts when recovery persistence fails.

## v1.13.2-lgg.1 — 2026-12-03 (View transitions and document safety)

- Cancel stale scroll restoration when tabs or modes change; preserve relative scroll when expanding or collapsing the same document's split layout.
- Protect browser saves from concurrent writes and avoid closing recovered documents with reused tab IDs. Skip smart punctuation during IME input and allow Shift+Tab to leave the editor.
- Apply consistent editor font weight in single and split views; reject malformed native font catalog responses without replacing the available choices.

## v1.13.1-lgg.1 — 2026-12-03 (Split views and native fonts audit)

- Fix desktop staging regression test to distinguish actual native HTML markers from CSS selectors. Preserve independent view scroll/cursor state and normalize pane widths after window resizing.
- Protect read-only help from keyboard formatting, avoid replacing named or whitespace-only native drafts, and guard against stale drag gestures, failed pointer capture and late saves.
- Harden native font name validation and DirectWrite output handling. Retain the selected font through refresh and preserve web/PWA isolation.

## v1.13.0-lgg.1 — 2026-12-03 (Native system fonts)

- Enumerate system font families using DirectWrite on Windows, CoreText on macOS and Fontconfig on Linux, without new Rust dependencies or external commands.
- Extend the independent editor and interface font selectors in installed and portable desktop builds; retain all bundled choices, provide a refresh button, and preserve selected fonts across restarts and temporary enumeration failures.
- Keep web/PWA font choices unchanged. Font names are returned locally through a read-only native command; no font files or paths are sent to the frontend.

## v1.12.1-lgg.1 — 2026-12-03 (Split view audit and save isolation)

- Bind queued native saves to their originating document even when focus moves to another pane; protect empty, dirty, and read-only documents when opening files.
- Keep tab elements stable for double-click labels and keyboard focus; preserve inactive pane selection across layout changes, reset stale layout on recovery, and clear drag state on cancellation or resize.
- Enforce consistent minimum pane widths for pointer and keyboard resizing, use theme typography, preserve dirty indicators, and reject stale Windows release producers.

## v1.12.0-lgg.1 — 2026-12-03 (Document split views)

- Open up to four text documents side by side, resize neighboring views and drag tab/pane titles to add, move or swap documents.
- Right-click a title to open a split, move a document, close a view without closing its tab, or exit split mode. Keyboard-accessible menus and separators are included.
- Preserve the existing active-editor save, recovery and desktop integration paths. Markdown preview and compact/mobile layouts temporarily show a single document.

## v1.11.5-lgg.1 — 2026-11-23 (Packaging integrity and recovery protection)

- Verify Linux/macOS package integrity, offline build prerequisites, and producer SHA-256 manifests before release publication.
- Clear stale multi-platform release staging and validate exact package filenames and checksums.
- Reject symlink swaps and non-regular paths in the final native Save revision check; reject oversized or >60-tab recovery sessions without silently truncating drafts.
- Retain Windows Portable ZIP, per-user Setup, and opt-in SHA-256 verified updater. Linux/macOS release candidates and manual GUI acceptance remain gated by #38/#39/#11.

## v1.11.4-lgg.1 — 2026-11-23 (Cross-platform preparation and native file safety)

- Desktop now identifies Windows, Linux and macOS using the native runtime rather than labelling every edition Windows. The existing Windows-only GitHub Releases updater is hidden and never invoked on other platforms; Windows Portable/Setup update flow remains unchanged.
- The native file loader rejects non-regular `.md`/`.txt` paths before opening (including named pipes/devices) and adds focused Rust/Node regression coverage.
- Improved Linux `.deb`/AppImage and macOS universal `.app`/DMG candidate workflows with per-platform SHA-256 manifests and correct macOS Mach-O `arm64` + `x86_64` validation. These source changes do not imply completed Linux/macOS builds or manual acceptance (#38/#39/#11).
- Made Windows CI assertions tolerant of `CRLF` checkout line endings.


## v1.11.3-lgg.1 — 2026-11-23 (Native storage audit and streamlined distribution)

- Ported selected desktop storage fixes: metadata-only IPC Save response, bounded recovery scheduling during continuous typing, legacy browser persistence suppression, and safe migration of conflict backups as detached drafts.
- Resolved allowlisted bundled documentation links through canonical GitHub pages; expanded Markdown URL/HTML security regression tests without replacing newer native file/session protections.
- Removed unused NSIS bundle path and file-association metadata; Windows continues to ship its proven Portable ZIP and .NET per-user Setup. The current opt-in SHA-256-verified GitHub Releases updater is retained without introducing a signed Tauri updater.
- Corrected the full desktop release workflow to consume the real Windows Setup artifact; consolidated all manual acceptance in #11 and split Linux, macOS and security coding tasks into separate issues.


## v1.11.2-lgg.1 — 2026-11-23 (Welcome restart persistence and About layout)

- Fixed repeated Welcome popup and a Settings dialog appearing behind it on Portable restart. Startup display is now **off by default** across desktop, web and PWA; only a separately persisted explicit opt-in enables it. Legacy auto-enabled preferences from v1.11.1 cannot turn the popup back on.
- The popup's **Don't show this welcome window again** checkbox writes the dedicated preference immediately; Settings → About can always re-enable startup. Manually opening About remains available, and Welcome/Settings are mutually exclusive.
- Moved **Star on GitHub**, **Changelog**, **Windows releases**, and **README** directly below the Repositories heading, above repository credits.
- Placed **buy Dan a coffee** without an icon in the same paragraph as Dan's original repository; keep the support link text on one line.
- Added startup/restart, legacy-preference and real staged-desktop layout regressions. Windows-only release; no macOS runner activity.


## v1.11.1-lgg.1 — 2026-11-23 (Restore actual Windows UI and hide updater console)

- Fixed the Windows release publisher reading stale Portable ZIP and Setup files from a previous self-hosted job. Clean the staging directories before downloading, unpack immutable artifact IDs into the expected root, reject nested/stale files, and refuse to publish binary payloads whose SHA-256 matches any older release.
- The v1.11.0 published release mistakenly contained older v1.10.4 binaries despite source checks and CI passing. v1.11.1 is the replacement build; do not use the v1.11.0 download for testing.
- Suppressed the blue PowerShell console during update checks, download and final handoff by using the Windows CREATE_NO_WINDOW process-creation flag.
- Restored the source-of-truth About settings, complete welcome window, and original-author support link in the actual distributable EXE; added release provenance checks and regression coverage.
- Windows 10/11 only; macOS runner and packaging untouched.


## v1.11.0-lgg.1 — 2026-11-23 (Portable self-update UX test)

- Removed the coffee link from the welcome/About popup, keeping it focused on credits, versions, the repositories, downloads and Star on GitHub.
- Moved the original author’s support link alongside the original repository in Settings → About, with the clean label **buy Dan a coffee** and no icon.
- Bumped the portable/installed Windows build and secure updater tags to 1.11.0 so existing 1.10.5 Portable users can test the update flow using GitHub Releases.
- No changes to macOS runners or packaging.

## v1.10.5-lgg.1 — 2026-11-23 (About tab and welcome dialog fixes)

- Fixed the sixth Settings → About tab: both click and keyboard navigation now derive tabs from the rendered settings menu, preventing skipped new tabs.
- Restored the complete welcome/About window with version, desktop/web edition, author credits, both repository links, changelog, README, Windows downloads, Star on GitHub and coffee link. The About settings tab keeps this information too.
- Added a reversible Settings → About checkbox to show the welcome window at startup. The popup’s “Don’t show again” updates the same persisted preference; the toolbar About button always opens the popup. Windows desktop defaults to showing on launch; browser/PWA defaults to off unless enabled.
- Windows portable/Setup edition labels now update both the settings tab and the welcome window.
- macOS packaging and its runner remain untouched.

## v1.10.4-lgg.1 — 2026-11-23 (About settings and theme-aware links)

- Fixed WebView2 portable/Setup builds displaying the web-only **Install App** action: desktop staging now marks native builds and hides the PWA control, and install-prompt / service-worker handlers reject native environments. Browser/PWA install prompts remain available.

- Added Settings → About with fork/original GitHub links, Star on GitHub, readable theme-aware links, current version and launch edition for web, PWA, standalone HTML, portable Windows and installed Windows.
- The old separate About popup can be skipped permanently, with the preference saved and reversible in Settings → About.
- Moved desktop update checks, verified downloads, and apply controls into Settings → About; clicking an update notification opens that tab.
- Fixed the macOS runner-label assertion that blocked unrelated Windows CI. macOS build remains postponed.

## v1.10.3-lgg.1 — 2026-11-23 (Windows GitHub updates and tabbed settings)

- Five settings tabs replace the scrolling page: Current document, Appearance, Status bar, Editor, Mobile display.
- Focus top-bar auto-hide moves directly under Appearance, with a separate theme/colors group; editor typography moves to Editor. Interface font and pixel size are independently configurable and persist.
- Correct GitHub prerelease discovery, startup notification, release notes, and opt-in verified ZIP/Setup downloads with SHA-256 checking.
- Portable updates replace/restart the EXE after a safe exit; installed updates launch per-user Setup after closing Leaf. No forced downloads or software installs on the self-hosted runner.
- Publisher-signed Tauri updates are deferred and are not claimed for this unsigned preview.

## v1.10.2-lgg.1 — 2026-11-22 (custom desktop window titlebar)

- Replaced the white Windows-native titlebar with a frameless Leaf-themed caption that follows the chosen theme.
- Added drag-to-move, double-click maximize, minimize, maximize/restore, and native-close buttons that honor unsaved-document recovery.
- The custom titlebar hides during focus mode; only the desktop build gains this window UI. Web/PWA remains unchanged except version metadata.
- Added scoped Tauri window-control permissions, desktop staging tests, and updated signed-off Windows-only prerelease packaging safeguards.

## v1.10.1-lgg.1 — 2026-11-21 (Windows 10/11 desktop release refresh)

- Styled file picker replaces the visible default Windows/WebView file control.
- Independent saved focus-mode top-bar auto-hide preference, with hover-to-reveal for toolbar and document tabs.
- Editable positive-integer font size (1px or greater) with a styled Save button; 6–128px slider clamps visually without overwriting larger or smaller text values.
- Regression tests, matching README/About version, Windows setup/portable builds and safer bounded release artifact uploads.

## v1.10.0-lgg.1 — 2026-11-19 (desktop integration branch; not released)

- Added a separate Tauri v2 Windows desktop application with native Markdown/text file open, Save and Save As.
- Added revision-aware saves, atomic temporary writes and explicit conflict protection for externally modified files.
- Prevented obfuscated dangerous link/image URL schemes from being transformed into executable URLs when rendering Markdown.
- Added persisted desktop sessions, real file reopening, missing-file recovery and unsaved draft prompts.
- Added native-launch file handling, Windows file association metadata and GitHub Releases navigation.
- Added desktop-only asset staging and self-hosted Windows build validation; no Rust/Tauri runtime in web/PWA.
- Updated About/download links and documentation; removed the redundant README.txt.
- Bumped fork version and PWA cache generation.

## v1.9.0-lgg.1 — 2026-11-19

- Security maintenance (2026-11-20): escaped Markdown preview attributes and denied unsafe/obfuscated link and image URI schemes without changing the editor's storage model.
- Fixed a browser/PWA tab-close race: editing while asynchronous Save is pending no longer discards the newer unsaved text.

- Added a minimal responsive writing interface for mobile phones and touch tablets.
- Replaced desktop top toolbar/tabs on touch screens with a bottom tap-to-reveal dock (Docs, Preview, Save, More).
- Added touch-friendly document and action sheets with accessible labels and 44px+ controls.
- Added optional top document heading, mobile status bar and persistent bottom toolbar via settings.
- Respected iOS/Android safe areas and visual viewport height while the keyboard is open.
- Enabled per-document Markdown filename editing from settings on mobile.
- Desktop layout and core localStorage/workspace behavior remain unchanged.
- Added mobile interaction and preference regression checks.

## v1.8.0-lgg.1 — 2026-11-19

Based on the original **[uncle-jasper/leaf](https://github.com/uncle-jasper/leaf) v1.7**. Fork updates are independently versioned; the upstream release history remains intact in the upstream repository.

- Fixed missing PWA service-worker registration. Offline startup works after successful installation/cache warm-up.
- Added browser installation prompt handling on platforms supporting `beforeinstallprompt`; documented manual installation on iOS and Android.
- Previous fork improvements: reliable debounced workspace autosave, multi-tab drafts and recovery, independent browser/in-app tab titles, ZIP Markdown export, five hidden status counters, black theme, extra fonts, and responsive settings.
- Fixed mobile and desktop installation guidance and aligned the manifest and the About version with the README.

## Historical upstream releases

The full historical upstream changelog is preserved in [uncle-jasper/leaf](https://github.com/uncle-jasper/leaf), rather than duplicating an obsolete README.txt in this fork.

**Original by Dan:** [uncle-jasper/leaf](https://github.com/uncle-jasper/leaf) · **updated by lgg:** [lgg/leaf](https://github.com/lgg/leaf).
