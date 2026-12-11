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
