#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, Ordering}, Mutex},
};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

mod desktop_updater;
mod system_fonts;

#[derive(Default)]
struct DesktopState {
    // Only user-selected or restored Markdown/text files can be saved in place.
    authorized: Mutex<HashMap<String, String>>,
    // Paths are authorized for drag/drop only by a genuine OS webview event.
    dropped: Mutex<HashSet<String>>,
    // Prevent overlapping Save calls from checking the same disk revision.
    write_guard: Mutex<()>,
    // A corrupt existing recovery session must never be replaced by a blank one.
    session_restore_failed: AtomicBool,
    // Held until process exit; another Leaf instance cannot replace our recovery
    // session or race an in-place document overwrite.
    session_lock: Mutex<Option<fs::File>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    path: String,
    name: String,
    content: String,
    revision: String,
    line_ending: String,
}

// A successful Save returns metadata only; the frontend already holds the
// edited body and must not receive another full copy over WebView IPC.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveReceipt {
    path: String,
    name: String,
    revision: String,
    line_ending: String,
}

impl From<Document> for SaveReceipt {
    fn from(doc: Document) -> Self {
        Self {
            path: doc.path,
            name: doc.name,
            revision: doc.revision,
            line_ending: doc.line_ending,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionTab {
    path: Option<String>,
    name: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    browser_title: String,
    #[serde(default)]
    dirty: bool,
    #[serde(default)]
    draft: Option<String>,
    #[serde(default)]
    revision: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    #[serde(default)]
    active_index: usize,
    // Missing tabs is corrupt recovery, not an intentionally empty session.
    tabs: Vec<SessionTab>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoredTab {
    saved: SessionTab,
    disk: Option<Document>,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Restored {
    session_present: bool,
    active_index: usize,
    tabs: Vec<RestoredTab>,
    launch_files: Vec<Document>,
    update_readiness_pending: bool,
}

fn is_text(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|x| x.to_str()).map(|s| s.to_ascii_lowercase()).as_deref(),
        Some("md") | Some("txt")
    )
}

fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn open_regular_file(path: &Path) -> std::io::Result<(fs::File, fs::Metadata)> {
    use std::io::{Error, ErrorKind};
    let invalid = || Error::new(ErrorKind::InvalidData, "Not a stable regular file");
    let before = fs::symlink_metadata(path)?;
    if !before.file_type().is_file() { return Err(invalid()); }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: inspect the final object rather than follow it.
        options.custom_flags(0x0020_0000);
    }
    let file = options.open(path)?;
    let after = file.metadata()?;
    if !after.file_type().is_file() { return Err(invalid()); }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.dev() != after.dev() || before.ino() != after.ino() { return Err(invalid()); }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if after.file_attributes() & 0x400 != 0 { return Err(invalid()); }
        let current=options.open(path)?;
        let current_meta=current.metadata()?;
        if !current_meta.file_type().is_file()||current_meta.file_attributes()&0x400!=0||
           windows_file_identity(&file)?!=windows_file_identity(&current)? { return Err(invalid()); }
    }
    Ok((file, after))
}

#[cfg(windows)]
fn windows_file_identity(file:&fs::File)->std::io::Result<(u32,u64)> {
    use std::os::windows::io::AsRawHandle;
    #[repr(C)]
    struct FileTime { low:u32, high:u32 }
    #[repr(C)]
    struct ByHandleFileInformation {
        attributes:u32, creation:FileTime, access:FileTime, write:FileTime,
        volume:u32, size_high:u32, size_low:u32, links:u32, index_high:u32, index_low:u32,
    }
    #[link(name="Kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(handle:*mut std::ffi::c_void, info:*mut ByHandleFileInformation)->i32;
    }
    let mut info=std::mem::MaybeUninit::<ByHandleFileInformation>::uninit();
    // SAFETY: the live file handle and SDK-layout out buffer remain valid
    // throughout the call. Only a successful API result initializes the data.
    let ok=unsafe{GetFileInformationByHandle(file.as_raw_handle(),info.as_mut_ptr())};
    if ok==0{return Err(std::io::Error::last_os_error());}
    let info=unsafe{info.assume_init()};
    Ok((info.volume,(u64::from(info.index_high)<<32)|u64::from(info.index_low)))
}

// Hash a validated file handle. The replacement path separately preserves
// the displaced bytes if an independent writer changes the file at commit time.
fn read_revision_bounded(path: &Path) -> Result<String, String> {
    let (mut file, metadata) = open_regular_file(path)
        .map_err(|_| "Original file is no longer an accessible regular document. Use Save As.".to_string())?;
    if metadata.len() > MAX_DOCUMENT_BYTES as u64 {
        return Err("File grew beyond 32 MB during saving. Your draft is intact.".into());
    }
    let mut hasher = Sha256::new();
    let mut chunk = [0_u8; 64 * 1024];
    let mut total = 0_usize;
    loop {
        let read = file.read(&mut chunk)
            .map_err(|_| "Could not verify file contents during saving.".to_string())?;
        if read == 0 { break; }
        total += read;
        if total > MAX_DOCUMENT_BYTES {
            return Err("File grew beyond 32 MB during saving. Your draft is intact.".into());
        }
        hasher.update(&chunk[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

// A file can grow after its metadata is checked. Never allocate more than
// the supported document limit even if another process appends indefinitely.
const MAX_DOCUMENT_BYTES: usize = 32 * 1024 * 1024;

fn read_document_bytes_bounded(reader: impl Read) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader.take(MAX_DOCUMENT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "File cannot be read (permission denied or unavailable).".to_string())?;
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err("Document exceeds the 32 MB safety limit.".into());
    }
    Ok(bytes)
}

fn read_document(path: &Path) -> Result<Document, String> {
    if !is_text(path) {
        return Err("Only .md and .txt files are supported.".into());
    }
    let canonical = fs::canonicalize(path).map_err(|_| "File was moved, removed or cannot be accessed.".to_string())?;
    if !is_text(&canonical) { return Err("The resolved file must be Markdown or text.".into()); }
    let canonical_path = canonical.to_str().ok_or("File path cannot be represented safely as Unicode.")?.to_owned();
    let (file, metadata) = open_regular_file(&canonical)
        .map_err(|_| "Only accessible regular Markdown and text files may be opened.".to_string())?;
    if metadata.len() > MAX_DOCUMENT_BYTES as u64 {
        return Err("Document exceeds the 32 MB safety limit.".into());
    }
    let bytes = read_document_bytes_bounded(file)?;
    let revision = digest(&bytes);
    let content = String::from_utf8(bytes).map_err(|_| "File is not UTF-8 text. Export it as UTF-8 before opening.".to_string())?;
    let name = canonical.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_else(|| "untitled.md".into());
    let without_pairs = content.replace("\r\n", "");
    let line_ending = (if content.contains("\r\n")
        && !without_pairs.contains('\n') && !without_pairs.contains('\r') { "crlf" }
        else if content.contains('\r') && !content.contains('\n') { "cr" }
        else { "lf" }).to_string();
    Ok(Document { path: canonical_path, name, content, revision, line_ending })
}

// Session paths were stored as canonical paths when the user opened or saved
// the document. Never grant a recovered draft write access to another file
// merely because a symlink/junction now resolves to it (even identical bytes).
fn read_session_document(saved_path: &str) -> Result<Document, String> {
    let doc = read_document(Path::new(saved_path))?;
    if doc.path != saved_path {
        return Err("The original recovery file path now resolves elsewhere. Recover the draft with Save As.".into());
    }
    Ok(doc)
}

fn remember(state: &DesktopState, doc: &Document) -> Result<(), String> {
    state.authorized.lock().map_err(|_| "File registry unavailable.".to_string())?
        .insert(doc.path.clone(), doc.revision.clone());
    Ok(())
}

fn session_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|_| "Cannot locate app settings directory.".to_string())?;
    fs::create_dir_all(&dir).map_err(|_| "Cannot create app settings directory.".to_string())?;
    Ok(dir.join("session-v1.json"))
}

// The user-writable session can be malformed or grow while it is being read.
// Keep restoration bounded to the same limit enforced for session writes.
const MAX_SESSION_BYTES: usize = 64 * 1024 * 1024;

fn read_session_bounded(reader: impl Read) -> Option<Session> {
    let mut bytes = Vec::new();
    reader.take(MAX_SESSION_BYTES as u64 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > MAX_SESSION_BYTES { return None; }
    serde_json::from_slice::<Session>(&bytes).ok()
}

// Never silently discard surplus tabs or invalid oversized drafts and then
// overwrite the original recovery file with a truncated snapshot.
fn validate_session_shape(session: Session) -> Result<Session, String> {
    if session.tabs.len() > 60 {
        return Err("Recovery session contains more than 60 tabs. Original drafts were not changed; use Save As to recover manually.".into());
    }
    // A dirty tab or an unbound document requires a body, including a
    // deliberately empty draft. Treat missing bodies as corrupt recovery
    // rather than silently loading the disk version and discarding evidence.
    if session.tabs.iter().any(|tab| (tab.dirty || tab.path.is_none()) && tab.draft.is_none()) {
        return Err("Recovery session is missing a document body. The original session is preserved.".into());
    }
    if session.tabs.iter().any(|tab|
        tab.draft.as_ref().is_some_and(|draft| draft.len() > MAX_DOCUMENT_BYTES)
    ) {
        return Err("Recovery session contains an oversized draft. Original drafts were not changed; use Save As to recover manually.".into());
    }
    if session.tabs.iter().filter_map(|tab| tab.draft.as_ref()).map(String::len).sum::<usize>() > MAX_SESSION_BYTES {
        return Err("Combined recovery drafts exceed 64 MB. Save or export large documents first.".into());
    }
    Ok(session)
}

fn acquire_session_lock(lock_path: &Path) -> Result<fs::File, String> {
    // Keep the sidecar inode stable. Never remove the lock file: on Unix that
    // would let another process lock a different inode under the same name.
    let lock = fs::OpenOptions::new().read(true).write(true).create(true)
        .open(lock_path).map_err(|_| "Cannot open the recovery session lock.".to_string())?;
    fs2::FileExt::try_lock_exclusive(&lock)
        .map_err(|_| "Another Leaf instance owns recovery storage, or locking is unavailable. Save new drafts to a new file and close the other instance first.".to_string())?;
    Ok(lock)
}

fn hold_session_lock(app: &tauri::AppHandle, state: &DesktopState) -> Result<(), String> {
    let mut slot = state.session_lock.lock().map_err(|_| "Recovery lock is unavailable.".to_string())?;
    if slot.is_none() {
        let path = session_file(app)?.with_file_name("session-v1.lock");
        *slot = Some(acquire_session_lock(&path)?);
    }
    Ok(())
}

fn owns_session_lock(state: &DesktopState) -> Result<bool, String> {
    state.session_lock.lock().map(|slot| slot.is_some())
        .map_err(|_| "Recovery lock is unavailable.".to_string())
}

fn read_session(app: &tauri::AppHandle) -> Result<Option<Session>, String> {
    read_session_path(&session_file(app)?)
}

fn read_session_path(path: &Path) -> Result<Option<Session>, String> {
    match open_regular_file(path) {
        Ok((file, _)) => read_session_bounded(file).ok_or_else(|| {
            "Recovery session is unreadable or exceeds 64 MB. The original file is preserved.".into()
        }).and_then(validate_session_shape).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Recovery session cannot be accessed. The original file is preserved.".into()),
    }
}

fn protect_failed_restore(state: &DesktopState, result: Result<Option<Session>, String>) -> Result<Option<Session>, String> {
    if result.is_err() {
        state.session_restore_failed.store(true, Ordering::SeqCst);
    }
    result
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_with_revision_guard(path, bytes, None)
}

// Check the originally observed disk content again immediately before
// replacing it. This also catches changes made while our temp file was written.
fn atomic_write_with_revision_guard(
    path: &Path, bytes: &[u8], expected_revision: Option<&str>,
) -> Result<(), String> {
    atomic_write_guarded(path, bytes, expected_revision, false)
}

// A newly selected destination must not replace a file created after selection.
fn atomic_write_guarded(
    path: &Path, bytes: &[u8], expected_revision: Option<&str>, create_only: bool,
) -> Result<(), String> {
    if let Some(expected)=expected_revision {
        return replace_preserving_revision(path, bytes, expected, replace_with_backup);
    }
    let parent = path.parent().ok_or("Invalid file location.")?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|_| "Cannot create a temporary file beside the document.".to_string())?;
    if let Ok(metadata) = fs::metadata(path) {
        temp.as_file().set_permissions(metadata.permissions())
            .map_err(|_| "Could not preserve document permissions.".to_string())?;
    }
    temp.write_all(bytes).and_then(|_| temp.flush()).and_then(|_| temp.as_file().sync_all())
        .map_err(|_| "Could not fully write the temporary file.".to_string())?;
    if create_only {
        temp.persist_noclobber(path).map_err(|_| "Destination appeared or cannot be created. Your draft is intact; choose another path.".to_string())?;
    } else {
        temp.persist(path).map_err(|_| "Cannot replace the file. Check permissions, locks and available disk space.".to_string())?;
    }
    Ok(())
}

// Existing user documents are replaced using a platform primitive that retains
// the actual displaced file. This is not a compare-and-swap: a concurrent
// uncooperative writer may still win after replacement. Never discard an
// unexpected displaced object or blindly roll it back over a third writer.
fn replace_preserving_revision(
    path: &Path, bytes: &[u8], expected: &str,
    replace: impl FnOnce(&Path, &Path, &Path) -> std::io::Result<()>,
) -> Result<(), String> {
    let parent=path.parent().ok_or("Invalid file location.")?;
    let dir=tempfile::Builder::new().prefix(".leaf-save-").tempdir_in(parent)
        .map_err(|_| "Cannot create a document recovery directory.".to_string())?;
    let staged=dir.path().join("draft.md");
    let backup=dir.path().join("displaced.md");
    let (_,metadata)=open_regular_file(path)
        .map_err(|_| "Original document is no longer a regular file. Use Save As.".to_string())?;
    let mut output=fs::OpenOptions::new().write(true).create_new(true).open(&staged)
        .map_err(|_| "Cannot create temporary document.".to_string())?;
    output.write_all(bytes).and_then(|_| output.flush()).and_then(|_| output.set_permissions(metadata.permissions())).and_then(|_| output.sync_all())
        .map_err(|_| "Could not write temporary document.".to_string())?;
    drop(output);
    if read_revision_bounded(path)?!=expected {
        return Err("File changed during saving. Your draft is intact; use Save As.".into());
    }
    if replace(path,&staged,&backup).is_err(){
        // ReplaceFileW may report failure after moving the original to backup.
        // On any ambiguous failure retain both available paths for recovery.
        let recovery=dir.keep();
        return Err(format!("Document replacement did not complete. Draft/recovery files were retained in {}. Inspect the destination before retrying.",recovery.display()));
    }
    if read_revision_bounded(&backup).ok().as_deref()!=Some(expected) {
        let recovery=dir.keep();
        return Err(format!("An external change raced this save. The displaced file is preserved in {}. Your draft remains open. Inspect both versions; use Save As.",recovery.display()));
    }
    // A matching displaced revision can be removed; the new target is verified
    // again by the caller before acknowledging success.
    Ok(())
}

#[cfg(unix)]
fn replace_with_backup(path: &Path, staged: &Path, backup: &Path) -> std::io::Result<()> {
    use std::{ffi::CString,os::unix::ffi::OsStrExt};
    // Stage and destination share a filesystem. Rename the private draft to
    // the backup name before exchange; after exchange that name owns old bytes.
    fs::rename(staged,backup)?;
    let target=CString::new(path.as_os_str().as_bytes()).map_err(|_| std::io::ErrorKind::InvalidInput)?;
    let other=CString::new(backup.as_os_str().as_bytes()).map_err(|_| std::io::ErrorKind::InvalidInput)?;
    // SAFETY: both C strings are NUL terminated and alive for the syscall.
    #[cfg(target_os="linux")]
    let status=unsafe{libc::syscall(libc::SYS_renameat2,libc::AT_FDCWD,target.as_ptr(),libc::AT_FDCWD,other.as_ptr(),libc::RENAME_EXCHANGE)};
    #[cfg(target_os="macos")]
    let status=unsafe{libc::renamex_np(target.as_ptr(),other.as_ptr(),libc::RENAME_SWAP)};
    #[cfg(not(any(target_os="linux",target_os="macos")))]
    let status=-1;
    if status==0{Ok(())}else{Err(std::io::Error::last_os_error())}
}

#[cfg(windows)]
fn replace_with_backup(path: &Path, staged: &Path, backup: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name="Kernel32")]
    extern "system" {
        fn ReplaceFileW(replaced:*const u16,replacement:*const u16,backup:*const u16,
            flags:u32,exclude:*mut std::ffi::c_void,reserved:*mut std::ffi::c_void)->i32;
    }
    let wide=|p:&Path|p.as_os_str().encode_wide().chain(std::iter::once(0)).collect::<Vec<_>>();
    let (target,source,displaced)=(wide(path),wide(staged),wide(backup));
    // SAFETY: all buffers are NUL terminated, remain alive, and the optional
    // reserved pointers are null. No merge/ACL errors are ignored.
    let status=unsafe{ReplaceFileW(target.as_ptr(),source.as_ptr(),displaced.as_ptr(),0,std::ptr::null_mut(),std::ptr::null_mut())};
    if status!=0{Ok(())}else{Err(std::io::Error::last_os_error())}
}

// Textarea editing normalizes newlines. Preserve existing Windows CRLF files.
fn normalized_editor_text(source: &str) -> String {
    source.replace("\r\n", "\n").replace('\r', "\n")
}

fn apply_line_ending(source: &str, line_ending: &str) -> Result<String, String> {
    let normalized = normalized_editor_text(source);
    match line_ending {
        "lf" => Ok(normalized),
        "crlf" => Ok(normalized.replace('\n', "\r\n")),
        "cr" => Ok(normalized.replace('\n', "\r")),
        _ => Err("Invalid line-ending format.".into()),
    }
}

// Resolve the same path that will actually be written, without following a
// final symlink or allowing lossy path conversion at the IPC boundary.
fn canonical_save_destination(path: &Path) -> Result<PathBuf, String> {
    if !is_text(path) || path.to_str().is_none() { return Err("Choose a valid Unicode .md or .txt filename.".into()); }
    let resolved = match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_file() => fs::canonicalize(path)
            .map_err(|_| "Cannot resolve the selected document.".to_string())?,
        Ok(_) => return Err("Save destination is not a regular file. Choose another location.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let parent = path.parent().ok_or("Invalid save location.")?;
            let parent = fs::canonicalize(parent).map_err(|_| "Cannot resolve the selected folder.".to_string())?;
            parent.join(path.file_name().ok_or("Invalid filename.")?)
        }
        Err(_) => return Err("Cannot verify the selected destination.".into()),
    };
    if !is_text(&resolved) || resolved.to_str().is_none() {
        return Err("Destination path cannot be represented safely as a Markdown/text file.".into());
    }
    Ok(resolved)
}

fn reject_protected_destination(destination: &Path, protected_paths: &[String]) -> Result<(), String> {
    for protected in protected_paths {
        let path = Path::new(protected);
        if path == destination || fs::canonicalize(path).ok().as_deref() == Some(destination) {
            return Err("This file is open in another Leaf document. Choose a different Save As destination.".into());
        }
    }
    Ok(())
}

// Testable, disk-level write boundary shared by Save and Save As.
// An observed revision mismatch blocks replacement; new destinations use no-clobber.
fn write_checked(
    destination: &Path,
    contents: &str,
    revisions: Option<(&str, &str)>, // expected by tab, most recently authorized
) -> Result<Document, String> {
    let canonical=canonical_save_destination(destination)?;
    write_checked_canonical(&canonical,contents,revisions)
}

// The authorized canonical destination must not be resolved to a different
// location after the caller has checked its identity and protected paths.
fn write_checked_canonical(destination:&Path,contents:&str,revisions:Option<(&str,&str)>)->Result<Document,String>{
    if canonical_save_destination(destination)?.as_path()!=destination{
        return Err("The save destination changed during authorization. Choose the destination again.".into());
    }
    if contents.len() > 32 * 1024 * 1024 {
        return Err("Document exceeds the 32 MB safety limit.".into());
    }
    if let Some((expected, authorized)) = revisions {
        if authorized != expected {
            return Err("The active file revision changed. Reopen or use Save As.".into());
        }
        let disk=read_session_document(destination.to_str().ok_or("Invalid save destination.")?)?;
        if disk.revision != expected {
            return Err("The file changed outside Leaf. Your edits are intact. Use Save As.".into());
        }
        // A no-op Save must preserve the exact original bytes, including
        // mixed line endings. Only an actual text edit may re-encode them.
        if normalized_editor_text(&disk.content) == normalized_editor_text(contents) {
            return Ok(disk);
        }
    }
    let selected_revision;
    let (guard, create_only) = match revisions {
        Some((expected, _)) => (Some(expected), false),
        None => match fs::symlink_metadata(destination) {
            Ok(_) => {
                selected_revision = read_revision_bounded(destination)?;
                (Some(selected_revision.as_str()), false)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (None, true),
            Err(_) => return Err("Cannot verify the selected destination.".into()),
        },
    };
    atomic_write_guarded(destination, contents.as_bytes(), guard, create_only)?;
    verify_saved_document(destination, contents)
}

fn verify_saved_document(destination: &Path, contents: &str) -> Result<Document, String> {
    let saved=read_session_document(destination.to_str().ok_or("Invalid save destination.")?)?;
    if saved.revision != digest(contents.as_bytes()) {
        return Err("The file changed again after writing. Your draft remains open; verify the destination.".into());
    }
    Ok(saved)
}


 // Serialize native writes so a second Save cannot pass the revision check
 // while the first Save is still replacing the document.
fn write_serialized(
    state: &DesktopState,
    destination: &Path,
    contents: &str,
    revisions: Option<(&str, &str)>,
) -> Result<Document, String> {
    let _guard = state.write_guard.lock()
        .map_err(|_| "Native save queue unavailable.".to_string())?;
    write_checked_canonical(destination, contents, revisions)
}

#[tauri::command]
async fn desktop_open_dialog(app: tauri::AppHandle, state: State<'_, DesktopState>) -> Result<Option<Document>, String> {
    let handle = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        handle.dialog().file().add_filter("Markdown and text", &["md", "txt"]).blocking_pick_file()
    }).await.map_err(|_| "Open dialog failed.".to_string())?;
    match picked {
        Some(chosen) => {
            let path = chosen.into_path().map_err(|_| "Unsupported file location.".to_string())?;
            let doc = tauri::async_runtime::spawn_blocking(move || read_document(&path)).await
                .map_err(|_| "Document read task interrupted.".to_string())??;
            remember(&state, &doc)?;
            Ok(Some(doc))
        }
        None => Ok(None),
    }
}

#[tauri::command]
async fn desktop_save(
    app: tauri::AppHandle,
    state: State<'_, DesktopState>,
    path: Option<String>,
    expected_revision: Option<String>,
    content: String,
    suggested_name: String,
    save_as: bool,
    line_ending: String,
    protected_paths: Vec<String>,
) -> Result<Option<SaveReceipt>, String> {
    if content.len() > 32 * 1024 * 1024 { return Err("Document exceeds the 32 MB safety limit.".into()); }
    let destination = if save_as || path.is_none() {
        // The OS Save dialog is the only way to authorize a new destination.
        let handle = app.clone();
        let suggested = Path::new(&suggested_name).file_name()
            .map(|x| x.to_string_lossy().to_string()).unwrap_or_else(|| "untitled.md".into());
        let picked = tauri::async_runtime::spawn_blocking(move || {
            handle.dialog().file().add_filter("Markdown and text", &["md", "txt"])
                .set_file_name(if suggested.is_empty() { "untitled.md" } else { &suggested })
                .blocking_save_file()
        }).await.map_err(|_| "Save dialog failed.".to_string())?;
        match picked {
            Some(file) => file.into_path().map_err(|_| "Unsupported save location.".to_string())?,
            None => return Ok(None),
        }
    } else {
        let selected = path.as_ref().ok_or("Missing file path.")?.clone();
        let accepted = state.authorized.lock().map_err(|_| "File registry unavailable.".to_string())?
            .contains_key(&selected);
        if !accepted { return Err("File was not opened or selected through Leaf.".into()); }
        PathBuf::from(selected)
    };

    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        let destination = canonical_save_destination(&destination)?;
        reject_protected_destination(&destination, &protected_paths)?;
        let same_source = path.as_deref().is_some_and(|source| Path::new(source) == destination.as_path());
        if !save_as && path.is_some() && !same_source {
            return Err("The original file path changed. Your draft is intact; use Save As.".into());
        }
        // Selecting the original path through Save As must not bypass the normal
        // external revision guard. A different destination is an explicit choice.
        let revisions = if same_source {
            let expected = expected_revision.ok_or("Document revision is missing. Choose another Save As destination.".to_string())?;
            let approved_revision = state.authorized.lock()
                .map_err(|_| "File registry unavailable.".to_string())?
                .get(path.as_deref().ok_or("Missing file path.")?).cloned()
                .ok_or("File is no longer authorized for saving.")?;
            Some((expected, approved_revision))
        } else {
            None
        };
        let checked = revisions.as_ref().map(|(expected, approved)| (expected.as_str(), approved.as_str()));
        let encoded = apply_line_ending(&content, &line_ending)?;
        let saved = if owns_session_lock(&state)? {
            write_serialized(&state, &destination, &encoded, checked)?
        } else {
            // A second instance may still export its drafts to a NEW document,
            // but must not overwrite an existing file while another instance owns
            // recovery storage. No-clobber handles creation races at commit time.
            if checked.is_some() {
                return Err("Another Leaf instance may be editing this file. Use Save As with a new filename.".into());
            }
            if encoded.len() > MAX_DOCUMENT_BYTES {
                return Err("Document exceeds the 32 MB safety limit.".into());
            }
            let _guard = state.write_guard.lock().map_err(|_| "Native save queue unavailable.".to_string())?;
            atomic_write_guarded(&destination, encoded.as_bytes(), None, true)?;
            verify_saved_document(&destination, &encoded)?
        };
        remember(&state, &saved)?;
        Ok(Some(saved.into()))
    }).await.map_err(|_| "Document save task interrupted.".to_string())?
}

fn permitted_external_url(target: &str) -> bool {
    if target.len() > 2048 || target.chars().any(char::is_control) {
        return false;
    }
    let Ok(parsed) = url::Url::parse(target) else { return false; };
    match parsed.scheme() {
        "http" | "https" => parsed.host_str().is_some()
            && parsed.username().is_empty() && parsed.password().is_none(),
        "mailto" => !parsed.path().is_empty(),
        _ => false,
    }
}

#[tauri::command]
async fn desktop_open_external(url: String) -> Result<(), String> {
    if !permitted_external_url(&url) {
        return Err("Only safe web and mail links may open outside Leaf.".into());
    }
    tauri::async_runtime::spawn_blocking(move || open::that(url).map_err(|_| "Could not open the default application.".to_string())).await
        .map_err(|_| "External application launch interrupted.".to_string())?
}

// Compile-time source of truth; the same HTML bridge runs on every OS.
#[tauri::command]
fn desktop_platform() -> &'static str {
    if cfg!(target_os = "windows") { "windows" }
    else if cfg!(target_os = "macos") { "macos" }
    else if cfg!(target_os = "linux") { "linux" }
    else { "unsupported" }
}

// Read only names from the installed-font database. Running on the blocking
// pool prevents a font-cache refresh from freezing the writing surface.
#[tauri::command]
async fn desktop_system_fonts() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(system_fonts::list).await
        .map_err(|_| "System font enumeration could not complete.".to_string())?
}

#[tauri::command]
async fn desktop_show_releases() -> Result<(), String> {
    // A fixed and reviewed URL. No frontend-provided shell commands or URLs.
    desktop_open_external("https://github.com/lgg/leaf/releases".into()).await
}

fn consume_os_drop(state: &DesktopState, path: &Path) -> Result<bool, String> {
    let key = path.to_str().ok_or("Dropped file path is not valid Unicode.")?.to_owned();
    let mut registry = state.dropped.lock().map_err(|_| "File drop registry unavailable.".to_string())?;
    Ok(registry.remove(&key))
}

#[tauri::command]
async fn desktop_open_path(app: tauri::AppHandle, path: String) -> Result<Document, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        if !consume_os_drop(&state, Path::new(&path))? {
            return Err("Only files actually dropped onto the Leaf window can be opened here.".into());
        }
        let doc = read_document(Path::new(&path))?;
        remember(&state, &doc)?;
        Ok(doc)
    }).await.map_err(|_| "Dropped file read interrupted.".to_string())?
}

#[tauri::command]
async fn desktop_export_zip(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<bool, String> {
    let tauri::ipc::InvokeBody::Raw(body)=request.body() else { return Err("ZIP export requires a binary payload.".into()); };
    if body.len() > 32 * 1024 * 1024 { return Err("ZIP export exceeds 32 MB.".into()); }
    let bytes=body.clone();
    let handle = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        handle.dialog().file().add_filter("ZIP archive", &["zip"])
            .set_file_name("leaf-markdown-files.zip").blocking_save_file()
    }).await.map_err(|_| "ZIP export dialog failed.".to_string())?;
    match picked {
        Some(selected) => {
            let path = selected.into_path().map_err(|_| "Unsupported export location.".to_string())?;
            if path.extension().and_then(|s| s.to_str()).map(|s| s.to_ascii_lowercase()).as_deref() != Some("zip") {
                return Err("Choose a .zip filename.".into());
            }
            tauri::async_runtime::spawn_blocking(move || {
                let (revision,create_only)=match fs::symlink_metadata(&path){
                    Ok(_)=>(Some(read_revision_bounded(&path)?),false),
                    Err(error) if error.kind()==std::io::ErrorKind::NotFound=>(None,true),
                    Err(_)=>return Err("Cannot inspect the ZIP destination.".into()),
                };
                atomic_write_guarded(&path,&bytes,revision.as_deref(),create_only)
            }).await.map_err(|_| "ZIP export interrupted.".to_string())??;
            Ok(true)
        }
        None => Ok(false),
    }
}

#[tauri::command]
async fn desktop_restore(app: tauri::AppHandle) -> Result<Restored, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        let result = restore_session(&app, &state);
        if result.is_err() { state.session_restore_failed.store(true, Ordering::SeqCst); }
        result
    }).await.map_err(|_| "Recovery task interrupted.".to_string())?
}

fn restore_session(app: &tauri::AppHandle, state: &DesktopState) -> Result<Restored, String> {
    let saved_session = protect_failed_restore(state, hold_session_lock(app, state).and_then(|_| read_session(app)))?;
    let session_present = saved_session.is_some();
    let session = saved_session.unwrap_or_default();
    let mut restored_bytes = session.tabs.iter().filter_map(|tab| tab.draft.as_ref()).map(String::len).sum::<usize>();
    let mut tabs = Vec::new();
    // The complete session was validated before returning; never truncate it.
    for saved in session.tabs.into_iter() {
        if let Some(ref path) = saved.path {
            match read_session_document(path) {
                Ok(doc) => {
                    restored_bytes = restored_bytes.saturating_add(doc.content.len());
                    if restored_bytes > MAX_SESSION_BYTES { return Err("Recovery documents exceed 64 MB combined. Original session preserved; reopen files manually.".into()); }
                    remember(state, &doc)?;
                    tabs.push(RestoredTab { saved, disk: Some(doc), error: None });
                }
                Err(err) => tabs.push(RestoredTab { saved, disk: None, error: Some(err) }),
            }
        } else {
            tabs.push(RestoredTab { saved, disk: None, error: None });
        }
    }
    let mut launch_files = Vec::new();
    for arg in std::env::args_os().skip(1).take(10) {
        let path = PathBuf::from(arg);
        if !is_text(&path) { continue; }
        if let Ok(doc) = read_document(&path) {
            restored_bytes = restored_bytes.saturating_add(doc.content.len());
            if restored_bytes > MAX_SESSION_BYTES { return Err("Recovery and launch documents exceed 64 MB combined. Original session preserved; reopen files manually.".into()); }
            remember(state, &doc)?;
            launch_files.push(doc);
        }
    }
    Ok(Restored { session_present, active_index: session.active_index, tabs, launch_files, update_readiness_pending: desktop_updater::update_readiness_pending() })
}

#[tauri::command]
async fn desktop_save_session(app: tauri::AppHandle, session: Session) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state=app.state::<DesktopState>();
        if state.session_restore_failed.load(Ordering::SeqCst) || !owns_session_lock(&state)? {
            return Err("Original recovery session must be preserved. Save drafts with Save As; repair the session separately.".into());
        }
        let session = validate_session_shape(session)?;
        {
            let allowed = state.authorized.lock().map_err(|_| "File registry unavailable.".to_string())?;
            for tab in &session.tabs {
                if let Some(path) = &tab.path {
                    if !allowed.contains_key(path) { return Err("Cannot persist an unauthorized file location.".into()); }
                }
             }
        }
        let path = session_file(&app)?;
        let mut bytes = LimitedSessionBytes(Vec::new());
        serde_json::to_writer(&mut bytes, &session).map_err(|_| "Recovery session could not be serialized within 64 MB. Save or export large documents first.".to_string())?;
        atomic_write(&path, &bytes.0)
    }).await.map_err(|_| "Recovery write task interrupted.".to_string())?
}

struct LimitedSessionBytes(Vec<u8>);
impl Write for LimitedSessionBytes {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if data.len() > MAX_SESSION_BYTES.saturating_sub(self.0.len()) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "Recovery limit exceeded"));
        }
        self.0.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

fn main() {
    tauri::Builder::default()
        .on_webview_event(|webview, event| {
            if webview.label() != "main" { return; }
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let state = webview.state::<DesktopState>();
                let mut allowed = match state.dropped.lock() {
                    Ok(guard) => guard,
                    Err(_) => return,
                };
                allowed.clear();
                for path in paths {
                    if !is_text(path) { continue; }
                    if let Some(raw) = path.to_str() { allowed.insert(raw.to_owned()); }
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .manage(DesktopState::default())
        .manage(desktop_updater::UpdaterState::default())
        .invoke_handler(tauri::generate_handler![
            desktop_open_dialog, desktop_open_path, desktop_export_zip, desktop_open_external, desktop_platform, desktop_show_releases, desktop_system_fonts, desktop_save, desktop_restore, desktop_save_session,
            desktop_updater::desktop_installation_mode, desktop_updater::desktop_check_update, desktop_updater::desktop_download_update, desktop_updater::desktop_apply_update, desktop_updater::desktop_confirm_update_ready
        ])
        .run(tauri::generate_context!())
        .expect("Leaf desktop could not start");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn platform_identity_is_known_and_matches_the_compilation_target() {
        assert!(["windows", "macos", "linux"].contains(&desktop_platform()));
        #[cfg(target_os = "windows")]
        assert_eq!(desktop_platform(), "windows");
        #[cfg(target_os = "macos")]
        assert_eq!(desktop_platform(), "macos");
        #[cfg(target_os = "linux")]
        assert_eq!(desktop_platform(), "linux");
    }

    #[test]
    fn non_regular_markdown_paths_are_rejected_before_opening() {
        let dir = tempfile::tempdir().unwrap();
        let directory_named_document = dir.path().join("not-a-file.md");
        fs::create_dir(&directory_named_document).unwrap();
        assert!(read_document(&directory_named_document).is_err());
    }

    #[test]
    fn save_receipt_contains_metadata_but_not_original_document_text() {
        let doc = Document {
            path: "synthetic.md".into(),
            name: "synthetic.md".into(),
            content: "PRIVATE BODY SHOULD NOT BE RETURNED".into(),
            revision: "sha256".into(),
            line_ending: "crlf".into(),
        };
        let receipt = serde_json::to_value(SaveReceipt::from(doc)).unwrap();
        assert_eq!(receipt["name"], "synthetic.md");
        assert_eq!(receipt["lineEnding"], "crlf");
        assert_eq!(receipt["revision"], "sha256");
        assert!(receipt.get("content").is_none());
    }

    #[test]
    fn source_line_endings_are_preserved_through_normalized_textarea_edits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("windows.md");
        fs::write(&path, b"first\r\nsecond\r\n").unwrap();
        let opened = read_document(&path).unwrap();
        assert_eq!(opened.line_ending, "crlf");
        let encoded = apply_line_ending("first\nchanged\n", &opened.line_ending).unwrap();
        assert_eq!(encoded, "first\r\nchanged\r\n");
        let saved = write_checked(&path, &encoded, Some((&opened.revision, &opened.revision))).unwrap();
        assert_eq!(saved.line_ending, "crlf");
        assert_eq!(fs::read(&path).unwrap().as_slice(), b"first\r\nchanged\r\n");
        assert!(apply_line_ending("text", "invalid").is_err());
    }

    #[test]
    fn external_links_reject_local_files_custom_protocols_and_phishing_userinfo() {
        assert!(permitted_external_url("https://example.com/a"));
        assert!(permitted_external_url("http://example.com"));
        assert!(permitted_external_url("mailto:editor@example.com"));
        for disallowed in [
            "file:///C:/secrets.txt", "javascript:alert(1)", "cmd://powershell",
            "https://attacker@example.com/", "https://", "https://example.com\nunsafe"
        ] {
            assert!(!permitted_external_url(disallowed), "disallowed: {disallowed}");
        }
    }

    #[test]
    fn only_markdown_and_plaintext_files_are_allowed() {
        assert!(is_text(Path::new("note.MD")));
        assert!(is_text(Path::new("note.txt")));
        assert!(!is_text(Path::new("note.html")));
        assert!(!is_text(Path::new("note.md.exe")));
    }
    #[test]
    fn an_externally_growing_file_reader_is_bounded_even_if_it_never_ends() {
        // std::io::repeat never reaches EOF. The read MUST terminate by the
        // size limit rather than exhausting memory or waiting indefinitely.
        let error = read_document_bytes_bounded(std::io::repeat(b'x'))
            .err().expect("unbounded reader must be rejected");
        assert_eq!(error, "Document exceeds the 32 MB safety limit.");
        let small = read_document_bytes_bounded(std::io::Cursor::new(b"ok".to_vec())).unwrap();
        assert_eq!(small.as_slice(), b"ok");
    }

    #[test]
    fn large_file_is_rejected_before_reading_it_into_memory() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("oversize.md");
        let file = fs::File::create(&path).unwrap();
        file.set_len(32 * 1024 * 1024 + 1).unwrap();
        drop(file);
        let error = read_document(&path).err().expect("oversized file must be rejected");
        assert_eq!(error, "Document exceeds the 32 MB safety limit.");
    }
    #[test]
    fn digest_changes_when_content_changes() {
        assert_ne!(digest(b"draft"), digest(b"edited"));
    }
    #[test]
    fn failed_session_restore_prevents_overwriting_the_unreadable_original() {
        let state = DesktopState::default();
        assert!(!state.session_restore_failed.load(Ordering::SeqCst));
        let failed = protect_failed_restore(&state, Err("corrupt session".into()));
        assert!(failed.is_err());
        assert!(state.session_restore_failed.load(Ordering::SeqCst));
    }

    #[test]
    fn session_restoration_is_bounded_even_for_a_never_ending_reader() {
        // A file may grow after metadata is inspected; even a reader that
        // never reaches EOF must stop after MAX_SESSION_BYTES + 1.
        assert!(read_session_bounded(std::io::repeat(b' ')).is_none());
    }

    #[test]
    fn session_restoration_accepts_valid_json_and_preserves_invalid_files_for_manual_recovery() {
        let source = Session { active_index: 0, tabs: vec![SessionTab {
            path: None, name: "recovery.md".into(), label: "Recovery".into(),
            browser_title: "Recovered draft".into(), dirty: true,
            draft: Some("safe text".into()), revision: None,
        }] };
        let bytes = serde_json::to_vec(&source).unwrap();
        let saved = read_session_bounded(std::io::Cursor::new(bytes)).unwrap();
        assert_eq!(saved.tabs.len(), 1);
        assert_eq!(saved.tabs[0].draft.as_deref(), Some("safe text"));
        assert_eq!(saved.tabs[0].browser_title, "Recovered draft");
        assert!(read_session_bounded(std::io::Cursor::new(b"{invalid".as_slice())).is_none());
        assert!(read_session_bounded(br#"{"activeIndex":0,"drafts":[{"body":"preserve me"}]}"#.as_slice()).is_none());
        assert!(read_session_bounded(br#"{"tabs":[]}"#.as_slice()).is_some());
    }

    #[test]
    fn absent_session_is_distinct_from_intentionally_empty_session() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("session.json");
        assert!(read_session_path(&path).unwrap().is_none());
        fs::write(&path, br#"{"tabs":[]}"#).unwrap();
        let session = read_session_path(&path).unwrap().unwrap();
        assert!(session.tabs.is_empty());
        fs::write(&path, b"invalid").unwrap();
        assert!(read_session_path(&path).is_err());
    }

    #[test]
    fn sessions_round_trip_without_losing_metadata() {
        let source = Session { active_index: 0, tabs: vec![SessionTab {
            path: None, name: "draft.md".into(), label: "Draft".into(),
            browser_title: "My title".into(), dirty: true,
            draft: Some("hello".into()), revision: None,
        }] };
        let decoded: Session = serde_json::from_slice(&serde_json::to_vec(&source).unwrap()).unwrap();
        assert_eq!(decoded.tabs[0].label, "Draft");
        assert_eq!(decoded.tabs[0].draft.as_deref(), Some("hello"));
    }
    #[test]
    fn os_dropped_file_access_is_one_shot() {
        let state = DesktopState::default();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, b"allowed").unwrap();
        assert!(!consume_os_drop(&state, &path).unwrap());
        state.dropped.lock().unwrap().insert(path.to_str().unwrap().to_owned());
        assert!(consume_os_drop(&state, &path).unwrap());
        assert!(!consume_os_drop(&state, &path).unwrap());
    }
    #[test]
    fn arbitrary_file_extensions_cannot_be_opened_even_if_dropped() {
        assert!(!is_text(Path::new("secrets.key")));
        assert!(!is_text(Path::new("script.md.exe")));
    }
    #[test]
    fn save_existing_document_preserves_file_identity_and_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        fs::write(&path, b"first").unwrap();
        let original = read_document(&path).unwrap();
        let saved = write_checked(&path, "second", Some((&original.revision, &original.revision))).unwrap();
        assert_eq!(saved.path, original.path);
        assert_eq!(saved.content, "second");
        assert_ne!(saved.revision, original.revision);
    }

    #[test]
    fn concurrent_external_changes_are_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        fs::write(&path, b"first").unwrap();
        let original = read_document(&path).unwrap();
        fs::write(&path, b"external").unwrap();
        let result = write_checked(&path, "my edit", Some((&original.revision, &original.revision)));
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
    }

    #[test]
    fn stale_tab_revision_is_rejected_even_if_disk_matches_current_tab() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.txt");
        fs::write(&path, b"unchanged").unwrap();
        let revision = read_document(&path).unwrap().revision;
        let result = write_checked(&path, "my edit", Some((&revision, "outdated-tab")));
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "unchanged");
    }

    #[test]
    fn overlapping_native_saves_cannot_both_overwrite_same_revision() {
        use std::sync::{Arc, Barrier};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("parallel.md");
        fs::write(&path, b"original").unwrap();
        let expected = read_document(&path).unwrap().revision;
        let state = Arc::new(DesktopState::default());
        let barrier = Arc::new(Barrier::new(3));
        let mut handles = Vec::new();
        for new_text in ["first edit", "second edit"] {
            let path = path.clone();
            let state = Arc::clone(&state);
            let expected = expected.clone();
            let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                write_serialized(&state, &canonical_save_destination(&path).unwrap(), new_text,
                    Some((&expected, &expected)))
            }));
        }
        barrier.wait();
        let outcomes: Vec<_> = handles.into_iter().map(|job| job.join().unwrap()).collect();
        assert_eq!(outcomes.iter().filter(|outcome| outcome.is_ok()).count(), 1);
        let disk = fs::read_to_string(&path).unwrap();
        assert!(disk == "first edit" || disk == "second edit");
    }

    #[test]
    fn deleted_file_is_not_silently_recreated_on_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        fs::write(&path, b"first").unwrap();
        let revision = read_document(&path).unwrap().revision;
        fs::remove_file(&path).unwrap();
        assert!(write_checked(&path, "new", Some((&revision, &revision))).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn recovery_rejects_missing_bodies_but_accepts_deliberately_empty_drafts() {
        let create = |path: Option<String>, dirty, draft: Option<String>| Session {
            active_index: 0,
            tabs: vec![SessionTab {
                path, name: "draft.md".into(), label: String::new(),
                browser_title: String::new(), dirty, draft, revision: None,
            }],
        };
        assert!(validate_session_shape(create(Some("disk.md".into()), true, None)).is_err());
        assert!(validate_session_shape(create(None, false, None)).is_err());
        assert!(validate_session_shape(create(None, true, Some(String::new()))).is_ok());
        assert!(validate_session_shape(create(Some("disk.md".into()), false, None)).is_ok());
    }

    #[test]
    fn recovery_rejects_surplus_tabs_instead_of_dropping_unsaved_drafts() {
        let tabs = (0..61).map(|i| SessionTab {
            path: None, name: format!("draft-{i}.md"), label: String::new(),
            browser_title: String::new(), dirty: true, draft: Some(format!("body-{i}")),
            revision: None,
        }).collect();
        let session = Session { active_index: 60, tabs };
        let encoded = serde_json::to_vec(&session).unwrap();
        assert!(read_session_bounded(encoded.as_slice()).is_some());
        assert!(validate_session_shape(session).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn opened_handle_rejects_fifo_and_final_symlink() {
        use std::os::unix::ffi::OsStrExt;
        let dir = tempfile::tempdir().unwrap();
        let fifo = dir.path().join("pipe.md");
        let raw = std::ffi::CString::new(fifo.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(raw.as_ptr(), 0o600) }, 0);
        assert!(open_regular_file(&fifo).is_err());
        let target = dir.path().join("real.md");
        fs::write(&target, b"real").unwrap();
        let link = dir.path().join("link.md");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(open_regular_file(&link).is_err());
        assert_eq!(read_document(&link).unwrap().content, "real");
    }

    #[test]
    fn final_revision_guard_rejects_non_regular_files_before_opening() {
        let directory = tempfile::tempdir().unwrap();
        let masquerading_folder = directory.path().join("not-a-document.md");
        fs::create_dir(&masquerading_folder).unwrap();
        assert!(read_revision_bounded(&masquerading_folder).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn final_revision_guard_rejects_swapped_symlinks() {
        let directory = tempfile::tempdir().unwrap();
        let document = directory.path().join("draft.md");
        let destination = directory.path().join("external.md");
        fs::write(&destination, b"existing content").unwrap();
        std::os::unix::fs::symlink(&destination, &document).unwrap();
        assert!(read_revision_bounded(&document).is_err());
        assert_eq!(fs::read(&destination).unwrap(), b"existing content");
    }

    #[test]
    fn final_revision_check_reads_only_bounded_chunks_from_grown_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("grown.md");
        fs::write(&path, b"original").unwrap();
        let original = read_document(&path).unwrap().revision;
        let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.set_len(32 * 1024 * 1024 + 1).unwrap();
        drop(file);
        assert!(atomic_write_with_revision_guard(&path, b"my draft", Some(&original)).is_err());
        assert_eq!(fs::metadata(&path).unwrap().len(), 32 * 1024 * 1024 + 1);
    }

    #[test]
    fn final_revision_check_blocks_changes_during_temp_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("guarded.md");
        fs::write(&path, b"original").unwrap();
        let original = read_document(&path).unwrap().revision;
        fs::write(&path, b"external replacement").unwrap();
        let result = atomic_write_with_revision_guard(&path, b"unsafe overwrite", Some(&original));
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "external replacement");
        // Failure leaves no temporary overwrite and preserves the newer file.
        assert_eq!(read_document(&path).unwrap().content, "external replacement");
    }

    #[test]
    fn displacement_preserves_a_racing_external_revision() {
        let dir=tempfile::tempdir().unwrap();
        let path=dir.path().join("race.md");
        fs::write(&path,b"original").unwrap();
        let expected=read_revision_bounded(&path).unwrap();
        let result=replace_preserving_revision(&path,b"my draft",&expected,|target,staged,backup|{
            fs::write(target,b"racing external edit")?;
            replace_with_backup(target,staged,backup)
        });
        assert!(result.is_err());
        let retained=fs::read_dir(dir.path()).unwrap().filter_map(Result::ok)
            .find(|entry|entry.file_name().to_string_lossy().starts_with(".leaf-save-")).unwrap();
        assert_eq!(fs::read(retained.path().join("displaced.md")).unwrap(),b"racing external edit");
        assert_eq!(fs::read(&path).unwrap(),b"my draft");
    }

    #[test]
    fn ambiguous_replacement_failure_retains_the_original_and_staged_bytes() {
        let dir=tempfile::tempdir().unwrap();
        let path=dir.path().join("race.md");
        fs::write(&path,b"original").unwrap();
        let expected=read_revision_bounded(&path).unwrap();
        let result=replace_preserving_revision(&path,b"my draft",&expected,|target,_staged,backup|{
            fs::rename(target,backup)?;
            Err(std::io::Error::new(std::io::ErrorKind::Other,"synthetic partial failure"))
        });
        assert!(result.is_err());
        let retained=fs::read_dir(dir.path()).unwrap().filter_map(Result::ok)
            .find(|entry|entry.file_name().to_string_lossy().starts_with(".leaf-save-")).unwrap();
        assert_eq!(fs::read(retained.path().join("displaced.md")).unwrap(),b"original");
        assert_eq!(fs::read(retained.path().join("draft.md")).unwrap(),b"my draft");
    }

    #[test]
    fn save_as_does_not_modify_original_file() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original.md");
        let destination = dir.path().join("copy.md");
        fs::write(&original, b"original").unwrap();
        write_checked(&destination, "new copy", None).unwrap();
        assert_eq!(fs::read_to_string(&original).unwrap(), "original");
        assert_eq!(fs::read_to_string(&destination).unwrap(), "new copy");
    }

    #[test]
    fn save_as_rejects_other_open_paths_and_aliases_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        let other = dir.path().join("other.md");
        fs::write(&other, b"other document").unwrap();
        let canonical = canonical_save_destination(&other).unwrap();
        let protected = vec![canonical.to_str().unwrap().to_owned()];
        let alias = dir.path().join(".").join("other.md");
        assert!(reject_protected_destination(&canonical_save_destination(&alias).unwrap(), &protected).is_err());
        let copy = canonical_save_destination(&dir.path().join("copy.md")).unwrap();
        assert!(reject_protected_destination(&copy, &protected).is_ok());
        assert_eq!(fs::read(&other).unwrap(), b"other document");
    }

    #[test]
    fn new_save_destination_never_clobbers_a_concurrently_created_file() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("new.md");
        fs::write(&target, b"external writer").unwrap();
        assert!(atomic_write_guarded(&target, b"my draft", None, true).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"external writer");
    }

    #[cfg(unix)]
    #[test]
    fn save_destination_rejects_final_symlink_and_non_unicode_paths() {
        use std::{ffi::OsString, os::unix::{ffi::OsStringExt, fs::symlink}};
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        fs::write(&target, b"original").unwrap();
        let link = dir.path().join("alias.md");
        symlink(&target, &link).unwrap();
        assert!(canonical_save_destination(&link).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"original");
        let invalid = dir.path().join(OsString::from_vec(b"invalid-\xff.md".to_vec()));
        // APFS rejects invalid UTF-8 filenames at creation; other Unix
        // filesystems may allow them. Both must reject the path in Leaf.
        if fs::write(&invalid, b"original").is_ok() {
            assert!(read_document(&invalid).is_err());
        }
        assert!(canonical_save_destination(&invalid).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn recovery_does_not_authorize_a_redirected_path_even_with_identical_bytes() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original.md");
        let other = dir.path().join("other.md");
        fs::write(&original, b"identical baseline").unwrap();
        fs::write(&other, b"identical baseline").unwrap();
        let saved = read_document(&original).unwrap();
        assert!(read_session_document(&saved.path).is_ok());
        fs::remove_file(&original).unwrap();
        symlink(&other, &original).unwrap();
        assert_eq!(read_document(&original).unwrap().revision, saved.revision);
        assert!(read_session_document(&saved.path).is_err());
        assert_eq!(fs::read(&other).unwrap(), b"identical baseline");
    }

    #[test]
    fn recovery_lock_is_exclusive_and_released_when_owner_drops() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("session-v1.lock");
        let first = acquire_session_lock(&lock_path).unwrap();
        assert!(acquire_session_lock(&lock_path).is_err());
        drop(first);
        let second = acquire_session_lock(&lock_path).unwrap();
        assert!(lock_path.is_file());
        drop(second);
    }

    #[test]
    fn no_op_save_preserves_original_mixed_line_endings_and_revision() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mixed.md");
        let bytes = b"one\r\ntwo\nthree\rfour";
        fs::write(&path, bytes).unwrap();
        let opened = read_document(&path).unwrap();
        let saved = write_checked(&path, "one\ntwo\nthree\nfour", Some((&opened.revision, &opened.revision))).unwrap();
        assert_eq!(saved.revision, opened.revision);
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }

    #[test]
    fn legacy_cr_line_endings_are_preserved_when_editing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("legacy.txt");
        fs::write(&path, b"one\rtwo\r").unwrap();
        let opened = read_document(&path).unwrap();
        assert_eq!(opened.line_ending, "cr");
        let encoded = apply_line_ending("one\nchanged\n", &opened.line_ending).unwrap();
        write_checked(&path, &encoded, Some((&opened.revision, &opened.revision))).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"one\rchanged\r");
    }

    #[test]
    fn native_save_rejects_non_text_targets() {
        let dir = tempfile::tempdir().unwrap();
        let forbidden = dir.path().join("installer.exe");
        assert!(write_checked(&forbidden, "danger", None).is_err());
        assert!(!forbidden.exists());
    }

    #[test]
    fn atomic_write_replaces_document() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        atomic_write(&path, b"first").unwrap();
        assert_eq!(read_document(&path).unwrap().content, "first");
        atomic_write(&path, b"second").unwrap();
        assert_eq!(read_document(&path).unwrap().content, "second");
    }
}
