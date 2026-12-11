# Leaf engineering rules

These rules apply to human and automated contributors throughout the repository.

## Implementation and review

- Finish the root-cause implementation before CI. Do not trigger repeated CI for small intermediate commits. Use local/isolated behavioral checks when available; run the complete platform matrix once on the final source commit. Re-run only failed or cancelled jobs on the same commit, retaining successful artifacts.
- A comment must explain a non-obvious invariant, platform contract, safety precondition, or a genuine trade-off. Never use a comment to imply a guarantee that is not implemented. Review comments against the surrounding behavior, especially words such as always, never, safe, atomic, nonblocking and verified.
- Prefer clear names and explicit interfaces to global function replacement, string-rewriting executable code, post-link binary patches or duplicated fallback paths. A temporary workaround needs a documented reason, bounded scope, tests, and an explicit removal condition; do not conceal it behind explanatory prose.
- Keep shared editor behavior portable and offline. Desktop staging may fill explicit markup slots, not rewrite JavaScript. Native operations must use explicitly registered adapters.
- Protect drafts and on-disk files. Reject unsupported file types and detected conflicting revisions, validate actual file handles, bound reads and writes, and never silently delete unique recovery data. Describe limitations of OS primitives; do not claim portable compare-and-swap against uncooperative external writers.
- No blocking filesystem, process, network or font enumeration on the UI thread. Use a blocking worker or asynchronous API, bounded concurrency and cancellation where practical. Coalesce obsolete background snapshots; avoid unnecessary polling, duplicate serialization and unbounded queues. A timer must have a clear lifetime and cancellation behavior.
- Do not silently swallow errors that affect data, security or user actions. Surface actionable, non-sensitive failures; preserve recoverable state. Expected cleanup failures may be handled locally.
- Production binaries must be built with the production configuration and verified as emitted. A privacy or integrity failure must block publication, not be patched away. Never bypass checks to release.
- When a change crosses a security, recovery, update or platform boundary, test actual behavior under failure and concurrency. String-presence assertions are only supplementary wiring checks. Add a regression that fails before fixing a confirmed bug and passes afterward.
- Validate the exact written source, not only the edit expression. Use literal replacement callbacks when replacement text contains dollar signs; parse every modified scripting language before expensive compilation. A new source commit supersedes an obsolete in-flight CI run.
- Review affected comments and docs after changing behavior. Do not invent test results, runtime validation, or completion; explicitly report unverified platforms and residual limitations.

## Release definition of done

All automated regression tests and platform-native tests pass for one exact commit; each release artifact is built on a standard GitHub-hosted runner and verified before publication. Publish only the full matrix with SHA-256 checksums. Publish verified full-matrix releases as stable GitHub releases and mark them latest. Signing limitations and pending real-device GUI acceptance must be disclosed; do not claim GUI acceptance without evidence. See [release matrix](docs/RELEASE_MATRIX.md) and [audit ledger](docs/QUALITY_AUDIT.md).

## Staged audit discipline

When several audit passes are planned, keep all changes on one audit branch. Do not open a PR or push main until the accumulated code work is complete and the user approves the final CI pass. Run available isolated regressions against the actual candidate, and record which runtime or OS checks have not been executed. A code patch or a mock transaction is not equivalent to a native compilation, GUI run, or browser-engine migration test. Review newly introduced failure paths and resource limits as rigorously as older code.

## Version naming

Use plain `vMAJOR.MINOR.PATCH` for new release tags and visible version labels. Keep the Cargo and Tauri numeric versions aligned. Never append fork or platform suffixes to new releases; do not rename, move or recreate old published tags. Legacy tag parsing remains read-only compatibility for update discovery. Existing Windows binaries with the legacy-only updater require a one-time manual update to the first plain-tag release.
