# Comment-driven quality audit

Baseline: 0b465ce1532e70ca57b5b986275b5cfef4ad8e84. This is a source review and targeted behavior check, not a claim that every OS-level race or GUI failure is impossible.

| Finding | Remediation / acceptance |
| --- | --- |
| Desktop staging rewrote JS and replaced globals | Explicit native workspace registration, guarded persistence, checked markup slots, unchanged inline script regression. |
| Native commands did blocking I/O | File open/save/restore/session/export and update apply use blocking workers; OS drop callback no longer canonicalizes paths. |
| Stale recovery writes accumulated | Single-flight latest-state writer with slow/error regression. |
| File type and revision checks had a TOCTOU gap | Validate the actual opened handle; use no-follow/nonblocking flags on Unix and reparse-point flag on Windows. Reject detected revision mismatches and no-clobber new files. The second-stage guarded replacement now retains the actually displaced file via OS exchange/backup; an unexpected revision is preserved and reported. This is not a portable compare-and-swap. |
| Regex Markdown substitutions rewrote generated markup | Block and inline tokenization, literal-code and URL regression; still a lightweight Markdown subset, not claimed to be full CommonMark. |
| Browser recovery accumulated copies | Avoid redundant parse/serialization and identical pre-restore snapshots, explicitly delete historical copies on confirmation; never auto-delete unique drafts. Browser recovery now uses an IndexedDB transaction for primary and independent writer journals; legacy sources are retained. Real browser migration/lifecycle acceptance is pending. |
| Post-link EXE metadata patch | Remove sanitizer after verified prior production build reported zero replacements; keep strict independent scan. |
| Updater deleted prior executable on process launch | Confirm new portable process after recovery startup, retain previous EXE until readiness, rollback on early process exit; live timeout preserves old executable rather than killing user edits. Installer retains previous executable and restores it on setup failure. Actual upgrade GUI acceptance remains pending. |
| Status animation timers survived logical cancellation; Just Write polling | Cancel all pending animation callbacks and use expiry timer plus visibility/page resume. |
| Superficial tests and overstrong comments | Add behavioral regressions, repair stale settings and filesystem comments, retain useful safety commentary. Further real-WebView tests and full profiling remain part of manual acceptance. |

Browser writes now use asynchronous IndexedDB transactions; lifecycle flush remains best-effort. Existing-file replacement retains the actual displaced object on detected conflict, but cannot provide universal compare-and-swap against unrelated writers or all filesystem implementations. Unsupported exchange fails closed. Never delete recovery evidence merely to enforce a storage quota.

## Second-pass implementation

- Explicit Save requests are coalesced per document/mode, including a bounded follow-up after an in-flight write.
- Large preview, document/selection statistics and cursor indexing run through latest-request workers with time limits; preview has explicit input/output limits. ZIP export uses a capped worker and raw Tauri IPC. Small-document editing remains synchronous.
- Markdown subset now preserves intraword underscores, titled/balanced links, nested lists, numbering and tables; complete CommonMark conformance is not claimed.
- Browser IndexedDB migration, save, restore, conflict journal and historical deletion are transactional. Mocked transaction tests cover aborts, concurrent windows and idempotence; real browser migration/GUI testing is pending.
- Existing-file replacement keeps the actual displaced file on conflicting revisions or ambiguous platform errors. Windows installer uses a managed-resource rollback stack and an isolated self-test; portable updater verifies rollback hashes and exposes a user-controlled timeout recovery path.
- Failed native close registration disables editing; old independent recovery copies are imported even without a valid primary. macOS invalid-UTF-8 pathname tests accommodate filesystems that refuse creating the path.
- No new CI launched during the staged audit. Native compilation, real-device tests, resource profiling and cross-browser lifecycle checks are required before merge. No claim of universal filesystem atomicity or crash-proof browser shutdown.

Third-pass spot checks combined large-document cursor/word/line analysis into one sparse-checkpoint worker, bounded preview DOM element count, preserved access to independent backups when IndexedDB primary is corrupt, and added Windows handle identity verification. These checks are staged, not a substitute for native CI and GUI acceptance.

Fourth-pass hardening: IndexedDB application exceptions explicitly abort the transaction, malformed primary records cannot be replaced by ordinary saves, new tab admission matches persistence limits, oversized browser files are rejected before reading, native saving keeps the already-authorized canonical destination, and update hashing rejects nonregular file handles. Added deterministic regressions; native CI remains deferred.

Fifth-pass corrections: browser save checks every on-disk read against the 32 MB limit, a failed older recovery transaction does not abandon a newer accepted snapshot, damaged primary storage permits independent journal writes, and stalled database opening releases the UI after a bounded wait. Native legacy deduplication no longer uses delimiter-concatenated content; native drop stops at tab capacity. Native/browser integration remains unverified.

Recovery validation also rejects sparse tab arrays and refuses to replace a primary with damaged revision metadata, even if its document bodies appear valid.

Updater follow-up: reject empty Windows RC suffixes in native version validation and prevent overlapping release checks, downloads and install handoffs in the renderer. The exact-source isolated JavaScript contention regression passed; the new Rust regression and full platform suites have not been run. The release workflow triggers on main pushes and pull requests; no final CI was requested during this pass.

Recovery and updater follow-up: legacy drafts are migrated even when Leaf is started by opening a file, and portable update readiness is confirmed only after the recovery snapshot is persisted. The isolated exact-source JS regression passed for both successful persistence and a simulated disk failure. The Windows helper requests UTF-8 output, rejects overflowing version fields and supplies a bounded cancellation deadline for release response body reads. PowerShell self-test coverage was extended but has not been executed. Native compilation, real browser/GUI testing and the complete release matrix remain outstanding. Per the requested staged audit workflow, this candidate can be integrated without dispatching CI; it is not release-validated.

Web/native parity and update package follow-up: reopening a browser file now refreshes a clean tab when its exact disk bytes change, while preserving dirty and late-input drafts. A source-extracted JS regression passed for clean, dirty, late-input and unchanged-file cases using an ASCII decoder mock; the full JS suite and real browser file-system API remain untested. PowerShell cache validation now verifies actual size and digest through a read-only stream, portable extraction enforces declared and maximum output sizes, and release tag validation agrees with native numeric limits and exact syntax. Rust requires the canonical URL for the actual tag. PowerShell self-tests and Rust test cases were extended but remain unexecuted. The cumulative source review is not platform validation; prioritize final integration testing over indefinitely repeating static passes once substantive findings cease.
