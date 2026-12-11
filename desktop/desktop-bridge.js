/* Leaf desktop only. This file is never loaded by the website or PWA. */
(function () {
  'use strict';
  const tauri = window.__TAURI__;
  if (!tauri || !tauri.core || typeof tauri.core.invoke !== 'function') return;
  const invoke = tauri.core.invoke;
  let restoring = true;
  let startupRestore = null;
  let sessionTimer = null;
  let sessionFirstEditAt = 0;
  let pendingSession = Promise.resolve();
  let saveQueue = Promise.resolve();
  let nativeOpenPending=false;
  let closing = false;
  let sessionRecoveryBlocked = false;

  // Only the staged native frontend invokes the read-only font command.
  // Refreshes are explicit (plus once at startup), deduplicated and never
  // upload the user's list or overwrite a saved font on a transient error.
  function initializeSystemFonts() {
    if (!isNativeFontHost()) return;
    const controls = Array.from(document.querySelectorAll('[data-system-font-controls]'));
    const buttons = controls.map(row => row.querySelector('.system-font-refresh'));
    const statuses = controls.map(row => row.querySelector('.system-font-status'));
    let busy = false;
    const status = text => statuses.forEach(node => { if (node) node.textContent = text; });
    async function refresh() {
      if (busy) return;
      busy = true;
      buttons.forEach(button => { if (button) button.disabled = true; });
      status('Loading system fonts…');
      try {
        const families = await invoke('desktop_system_fonts');
        if (!Array.isArray(families)||families.some(name=>typeof name!=='string')) throw new Error('Invalid font database response');
        const count = updateSystemFontOptions(families);
        status(count ? count + ' system font families available' : 'No system fonts found; presets remain available.');
      } catch (_) {
        status('System font list unavailable; use presets or retry.');
      } finally {
        busy = false;
        buttons.forEach(button => { if (button) button.disabled = false; });
      }
    }
    controls.forEach(row => { row.hidden = false; });
    buttons.forEach(button => { if (button) button.addEventListener('click', refresh); });
    refresh();
  }

  function current() { return getActiveTab(); }
  function safeError(error) {
    return error instanceof Error ? error.message : String(error);
  }
  function sessionSnapshot() {
    saveActiveTabState();
    const live = tabs.filter(tab => !tab.readonly);
    return {
      activeIndex: Math.max(0, live.findIndex(tab => tab.id === activeTabId)),
      tabs: live.map(tab => ({
        path: tab.nativePath || null,
        name: tab.name,
        label: tab.label || '',
        browserTitle: tab.browserTitle || '',
        dirty: Boolean(tab.dirty),
        revision: tab.nativeRev || null,
        // Keep recovery drafts separately. Never treat snapshots as the disk file.
        draft: tab.dirty || !tab.nativePath ? tab.content : null
      }))
    };
  }
  function createLatestSessionWriter(write) {
    let running=null, latest=null;
    return function submit(snapshot) {
      latest=snapshot;
      if(!running){
        running=Promise.resolve().then(async()=>{
          try {
            while(latest!==null){
              const next=latest;latest=null;
              try {await write(next);}
              catch(error){if(latest===null)throw error;}
            }
          } finally {running=null;}
        });
      }
      return running;
    };
  }
  const submitSession=createLatestSessionWriter(snapshot=>invoke('desktop_save_session', {session: snapshot}));
  function storeSession() {
    if (restoring || sessionRecoveryBlocked) return pendingSession;
    const next=submitSession(sessionSnapshot());
    if(next!==pendingSession){
      pendingSession=next;
      pendingSession.catch(err => workspaceNotice('Native session recovery failed: ' + safeError(err)));
    }
    return pendingSession;
  }
  function scheduleSession() {
    if (restoring || sessionRecoveryBlocked) return;
    const now = Date.now();
    if (!sessionFirstEditAt) sessionFirstEditAt = now;
    clearTimeout(sessionTimer);
    const remaining = Math.max(0, 2000 - (now - sessionFirstEditAt));
    sessionTimer = setTimeout(() => {
      sessionFirstEditAt = 0;
      storeSession();
    }, Math.min(350, remaining));
  }
  async function flushSession() {
    clearTimeout(sessionTimer);
    sessionFirstEditAt = 0;
    if (sessionRecoveryBlocked) {
      saveActiveTabState();
      // Without a valid original recovery session, desktop_save_session must
      // never create a replacement. Only permit exit after drafts are saved.
      if (tabs.some(tab => !tab.readonly &&
          (tab.dirty || (!tab.nativePath && tab.content!=='')))) {
        throw new Error('Recovery storage is blocked. Use Save As for every unsaved draft before closing.');
      }
      return;
    }
    await storeSession();
  }

  // Register the native storage adapter before session recovery begins.
  registerNativeWorkspaceScheduler(scheduleSession);
  // Explicit recovery stays available after the one-time startup migration.
  // Never delete or mark a legacy source consumed merely because a tab was opened.
  function legacyDraftChoices(records, documents) {
    const seen=new Map();
    function add(name,content){
      let bodies=seen.get(name);
      if(!bodies){bodies=new Set();seen.set(name,bodies);}
      if(bodies.has(content))return false;
      bodies.add(content);return true;
    }
    for(const tab of documents)if(!tab.readonly)add(tab.name,tab.content);
    const choices=[];
    for(const record of records){
      for(const tab of record.workspace?.tabs||[]){
        if(!tab||tab.readonly||typeof tab.content!=='string')continue;
        const name=typeof tab.name==='string'?tab.name:'recovery.md';
        const content=tab.content.replace(/\r\n?/g,'\n');
        if(add(name,content))choices.push({name,content,label:typeof tab.label==='string'?tab.label:name});
      }
    }
    return choices;
  }
  function recoverLegacyDraft(){
    if(restoring||closing||nativeOpenPending||tabs.some(tab=>tab.nativeSavePending))return false;
    try{
      if(typeof leaveDocumentComposition==='function')leaveDocumentComposition();
      saveActiveTabState();
      if(!canAddDocumentTab())return false;
      const choices=legacyDraftChoices(legacyWorkspaceRecords(),tabs);
      if(!choices.length){workspaceNotice('No additional legacy draft is available.');return false;}
      let page=0;
      const size=20;
      while(true){
        const entries=choices.slice(page*size,(page+1)*size);
        const lines=entries.map((tab,i)=>(i+1)+'. '+tab.name.replace(/[\r\n]/g,' ').slice(0,100)+' ('+tab.content.length+' chars)');
        const pages=Math.ceil(choices.length/size);
        const answer=prompt('Recover a copy of a legacy draft ('+(page+1)+'/'+pages+'). Enter a number, n for next page, p for previous page. Original backups are retained.\n\n'+lines.join('\n'),'1');
        if(answer===null)return false;
        const choice=answer.trim().toLowerCase();
        if(choice==='n'&&page+1<pages){page++;continue;}
        if(choice==='p'&&page>0){page--;continue;}
        const number=Number(choice);
        if(!/^[0-9]+$/.test(choice)||!Number.isInteger(number)||number<1||number>entries.length){workspaceNotice('Choose a listed legacy draft number.');return false;}
        if(!canAddDocumentTab())return false;
        const draft=entries[number-1];
        const tab={id:nextTabId++,name:draft.name,label:draft.label+' · recovery',browserTitle:'',content:draft.content,handle:null,dirty:true,readonly:false,nativePath:null,nativeRev:null,nativeEol:'lf'};
        tabs.push(tab);
        switchTab(tab.id);
        scheduleSession();
        workspaceNotice('Legacy draft recovered as an unsaved copy. Use Save As to choose its location.');
        return true;
      }
    }catch(error){workspaceNotice('Legacy drafts could not be read: '+safeError(error));return false;}
  }
  const browserRecoveryRow=document.getElementById('workspace-recovery-row');
  if(browserRecoveryRow){
    const row=document.createElement('div');
    row.className='settings-recovery';
    const caption=document.createElement('span');
    caption.textContent='Recover an older browser-storage draft as a separate document.';
    const button=document.createElement('button');
    button.type='button';button.id='btn-native-legacy-recovery';button.textContent='recover legacy draft';
    button.addEventListener('click',recoverLegacyDraft);
    row.append(caption,button);
    browserRecoveryRow.after(row);
  }

  // A second OS Open must refresh a clean tab after an external disk edit.
  // Dirty documents always win: never clobber the user's unsaved changes.
  function refreshCleanTabFromDisk(tab, doc) {
    if (tab.dirty || tab.nativeSavePending || tab.nativeRev === doc.revision) return false;
    tab.content = doc.content.replace(/\r\n?/g,'\n');
    tab.name = doc.name;
    tab.nativeRev = doc.revision;
    tab.nativeEol = doc.lineEnding || 'lf';
    return true;
  }

  function showDocument(doc) {
    if (!doc || !doc.path) return;
    if(tabs.some(tab=>tab.nativeWriteInProgress)){
      workspaceNotice('A file is being saved. Reopen this file after saving finishes.');
      return;
    }
    if(typeof leaveDocumentComposition==='function')leaveDocumentComposition();
    saveActiveTabState();
    const existing = tabs.find(tab => tab.nativePath === doc.path);
    if (existing) {
      // Switch FIRST: switchTab snapshots the previously active editor.
      // Refreshing before switching would overwrite the freshly read content.
      switchTab(existing.id);
      rememberDocumentSplitPosition();
      const position=documentSplitPositions.get(existing.id);
      if (refreshCleanTabFromDisk(existing, doc)) {
        documentScrollRevision++;
        editor.value = existing.content;
        resetDocumentEditHistory(existing);
        rememberSavedDocumentText(existing,editor.value);
        document.getElementById('filename-input').value = existing.name;
        isDirty = false;
        lastSavedContent = existing.content;
        updateStats();
        if (currentMode !== 'write') renderPreview();
        renderTabs();
        restoreActiveDocumentPosition(position);
        updateCursor();updateSelection();
        scheduleSession();
        workspaceNotice('Updated this clean tab from the current file on disk.');
      } else if(existing.nativeSavePending && existing.nativeRev!==doc.revision){
        workspaceNotice('A save is in progress. Reopen this file after saving finishes to refresh from disk.');
      } else if (existing.dirty && existing.nativeRev !== doc.revision) {
        workspaceNotice('File changed outside Leaf. Unsaved edits remain intact; use Save As to preserve them.');
      }
      return;
    }
    let tab = current();
    if (!tab || tab.readonly || tab.nativeSavePending || tab.nativePath || tab.dirty || tab.content !== '' || tab.name !== 'untitled.txt') {
      if(newTab()===false)return false;
      tab = current();
    }
    tab.name = doc.name;
    tab.content = doc.content.replace(/\r\n?/g,'\n');
    tab.nativePath = doc.path;
    tab.nativeRev = doc.revision;
    tab.nativeEol = doc.lineEnding || 'lf';
    tab.dirty = false;
    tab.handle = null;
    if(typeof documentScrollRevision!=='undefined')documentScrollRevision++;
    editor.value = tab.content;
    if(typeof resetDocumentEditHistory==='function')resetDocumentEditHistory(tab);
    if(typeof rememberSavedDocumentText==='function')rememberSavedDocumentText(tab,editor.value);
    documentSplitPositions.delete(tab.id);
    document.getElementById('filename-input').value = doc.name;
    fileHandle = null;
    isDirty = false;
    lastSavedContent = tab.content;
    editor.readOnly = false;
    seedMilestones(tab.content.trim() ? tab.content.trim().split(/\s+/).length : 0);
    updateStats();
    if (currentMode !== 'write') renderPreview();
    renderTabs();
    scheduleWorkspaceSave();
    if(currentMode!=='preview')editor.focus();
    restoreActiveDocumentPosition(null);
    updateCursor();updateSelection();
    return true;
  }

  async function open() {
    if(closing||restoring)return false;
    if(nativeOpenPending||tabs.some(tab=>tab.nativeSavePending||tab.nativeWriteInProgress)){
      workspaceNotice('A file operation is in progress. Retry opening after it finishes.');
      return false;
    }
    nativeOpenPending=true;
    try {
      const doc = await invoke('desktop_open_dialog');
      if(!doc||closing)return false;
      return showDocument(doc)!==false;
    } catch (error) {
      alert('Could not open file: ' + safeError(error));
      return false;
    }finally{nativeOpenPending=false;}
  }

  async function exportZip() {
    saveActiveTabState();
    const files = getMarkdownExportEntries(tabs);
    if (!files.length) return false;
    try {
      const bytes=await createMarkdownZipWorker(files);
      return !!(await invoke('desktop_export_zip',bytes));
    } catch (error) {
      alert('Could not export Markdown ZIP: ' + safeError(error));
      return false;
    }
  }

  // Save As can select a path already represented by another split pane.
  // Keep that pane's exact text, but detach its obsolete disk authorization.
  function detachNativePathConflicts(owner,documents){
    if(!owner.nativePath)return [];
    const detached=[];
    for(const tab of documents){
      if(tab===owner||tab.nativePath!==owner.nativePath)continue;
      tab.nativePath=null;tab.nativeRev=null;tab.dirty=true;
      delete tab.savedText;
      detached.push(tab);
    }
    return detached;
  }
  function deduplicateNativePaths(documents,preferred){
    const ordered=preferred?[preferred,...documents.filter(tab=>tab!==preferred)]:documents;
    let count=0;
    for(const tab of ordered)if(tab.nativePath)count+=detachNativePathConflicts(tab,documents).length;
    return count;
  }

  async function save(saveAs, tab) {
    if (!tab || tab.readonly || !tabs.includes(tab)) return false;
    if (tab === current()) {
      if(typeof leaveDocumentComposition==='function')leaveDocumentComposition();
      saveActiveTabState();
    }
    const tabId = tab.id;
    const contents = tab.content;
    const suggestedName = tab.name || 'untitled.md';
    tab.nativeWriteInProgress=true;
    try {
      const doc = await invoke('desktop_save', {
        path: tab.nativePath || null,
        expectedRevision: tab.nativeRev || null,
        content: contents,
        suggestedName: suggestedName,
        saveAs: !!saveAs,
        lineEnding: tab.nativeEol || 'lf',
        protectedPaths: tabs.filter(other=>other!==tab&&other.nativePath).map(other=>other.nativePath)
      });
      if (!doc) return false; // cancelled OS dialog
      const updatedTab = tabs.find(item => item.id === tabId);
      if (updatedTab !== tab) return false;
      // The active pane may be another document edited while the picker was open.
      // Capture it before detaching its old path and marking it unsaved.
      if(tabs.some(other=>other!==updatedTab&&other.nativePath===doc.path))saveActiveTabState();
      updatedTab.nativePath = doc.path;
      const detached=detachNativePathConflicts(updatedTab,tabs);
      if(detached.includes(current())){isDirty=true;lastSavedContent='';}
      if(detached.length)workspaceNotice('Another open document used this file path. Its text was retained as an unsaved draft; use Save As.');
      updatedTab.nativeRev = doc.revision;
      updatedTab.nativeEol = doc.lineEnding || 'lf';
      finishDocumentSave(tabId, contents, null, doc.name, tab);
      // If the user kept typing during a save, mark the newer text dirty.
      if (tabId === activeTabId && editor.value !== contents) {
        updatedTab.dirty = true;
        markDirty();
        renderTabs();
      }
      scheduleSession();
      return true;
    } catch (error) {
      alert('File was not saved: ' + safeError(error) +
        '\n\nYour draft is retained in Leaf. You can also use Save As.');
      return false;
    }finally{
      tab.nativeWriteInProgress=false;
    }
  }

  // Native Save and Save As may wait for OS dialogs or filesystem writes.
  // Serialize requests to avoid two overlapping saves with the same revision.
  // Bind each queued operation to the originating document; use its latest revision
  // when the write starts, never the document that happens to be focused then.
  function queuedSave(saveAs) {
    if(closing||restoring)return Promise.resolve(false);
    if(nativeOpenPending){
      workspaceNotice('A file is being opened. Retry saving after it finishes.');
      return Promise.resolve(false);
    }
    const tab = current();
    if(!tab||tab.readonly)return Promise.resolve(false);
    const key=saveAs?'nativeSaveAsRequest':'nativeSaveRequest';
    if(tab[key])return tab[key];
    // One queued request per document and mode; the running write may have
    // captured older text, so one subsequent request is allowed.
    if(saveAs&&tab.nativeSaveAsActive)return tab.nativeSaveAsActive;
    tab.nativeSavePending=(tab.nativeSavePending||0)+1;
    const operation=saveQueue.catch(()=>{}).then(async()=>{
      tab[key]=null;
      if(saveAs)tab.nativeSaveAsActive=operation;
      try{return await save(saveAs,tab);}
      finally{if(saveAs)tab.nativeSaveAsActive=null;}
    }).finally(()=>{tab.nativeSavePending--;});
    tab[key]=operation;
    saveQueue=operation.catch(()=>{});
    return operation;
  }

  function restoredTab(item, id, recoveryCopies) {
    const saved = item.saved;
    const disk = item.disk;
    // Textarea values always use LF. Compare and restore normalized text,
    // keeping the exact on-disk revision and nativeEol separately for saves.
    const diskText=disk?disk.content.replace(/\r\n?/g,'\n'):null;
    const draftText=typeof saved.draft==='string'?saved.draft.replace(/\r\n?/g,'\n'):null;
    let content = disk ? diskText : (draftText || '');
    let dirty = !disk && (Boolean(saved.dirty)||!!content);
    let nativePath = disk ? disk.path : null;
    let nativeRev = disk ? disk.revision : null;
    // Some historical sessions may have inconsistent dirty flags. A
    // distinct persisted draft is evidence of user text regardless of flag.
    if (disk && draftText!==null && draftText!==diskText) {
      // A missing saved revision is also unsafe: never silently bind such
      // a draft to the latest disk contents as though the user approved them.
      const externalChanged = !saved.revision || saved.revision !== disk.revision;
      const answer = confirm(
        '"' + disk.name + '" has an unsaved recovery draft.' +
        (externalChanged ? '\nThe disk version has changed or cannot be verified.' : '') +
        '\n\nOK: recover the draft as unsaved edits.' +
        (externalChanged ? ' You must use Save As; the disk version will not be overwritten.' : '') +
        '\nCancel: load the current file from disk (draft retained separately).'
      );
      if (answer) {
        content = draftText;
        dirty = true;
        if (externalChanged) {
          // Recovery drafts must NOT gain authorization for an externally
          // modified document just because we reopened the disk version.
          nativePath = null;
          nativeRev = null;
          workspaceNotice('Externally changed file: recovered draft is detached. Use Save As.');
        }
      } else {
        // Choosing the current disk version must NEVER destroy an unsaved draft.
        // Keep it as a separate unbound document that can be saved with Save As.
        recoveryCopies.push({
          id: 0,
          name: disk.name.replace(/\.(md|txt)$/i, '') + ' (recovery).md',
          label: (saved.label || disk.name) + ' · recovery',
          browserTitle: '',
          content: draftText,
          handle: null,
          dirty: true,
          readonly: false,
          nativePath: null,
          nativeRev: null,
          nativeEol: disk.lineEnding || 'lf'
        });
      }
    }
    if (!disk && saved.path) {
      // Missing path: retain the recovery draft but NEVER bind it to a missing file.
      nativePath = null;
      nativeRev = null;
      dirty = true;
    }
    return {
      id,
      name: disk ? disk.name : (saved.name || 'untitled.md'),
      label: saved.label || '',
      browserTitle: saved.browserTitle || '',
      content,
      handle: null,
      dirty,
      readonly: false,
      nativePath,
      nativeRev,
      nativeEol: disk ? (disk.lineEnding || 'lf') : 'lf',
      ...(disk&&nativePath?{savedText:diskText}:{})
    };
  }

  async function restore() {
    const body=document.body;
    body.inert=true;
    body.setAttribute('aria-busy','true');
    let readyPending=false;
    try {
      const data = await invoke('desktop_restore');
      if (data.sessionPresent === false) {
        const deferredPrimary=[];
        const primaryRestored=typeof restoreWorkspace==='function'&&restoreWorkspace(null, workspace=>{
          const editable=workspace.tabs.filter(tab=>!tab.readonly);
          const selected=new Set(editable.slice(0,60).map(tab=>tab.id));
          const active=editable.find(tab=>tab.id===workspace.activeTabId);
          // Keep the selected document even if it was beyond the startup limit.
          if(active&&!selected.has(active.id)){
            selected.delete(editable[59].id);
            selected.add(active.id);
          }
          const chosen=workspace.tabs.filter(tab=>{
            if(tab.readonly||selected.has(tab.id))return true;
            deferredPrimary.push(tab);
            return false;
          });
          return {...workspace,tabs:chosen};
        });
        // One-time migration from older desktop previews that used browser storage.
        // These copies are UNBOUND drafts; never assume a path from the browser.
        // Include separate conflict backups without deleting original browser data.
        const backupCopies = typeof availableWorkspaceRecoveries === 'function'
          ? availableWorkspaceRecoveries() : [];
        let deferredDrafts=primaryRestored?deferredPrimary.length:0;
        for (const tab of primaryRestored?tabs:[]) {
          tab.nativePath = null;
          tab.nativeRev = null;
          tab.nativeEol = 'lf';
          if (!tab.readonly) tab.dirty = true;
        }
        const signatures=new Map();
        const rememberSignature=(name,content)=>{
          let bodies=signatures.get(name);
          if(!bodies){bodies=new Set();signatures.set(name,bodies);}
          if(bodies.has(content))return false;
          bodies.add(content);return true;
        };
        for(const tab of tabs)rememberSignature(tab.name,tab.content);
        for(const tab of deferredPrimary)rememberSignature(tab.name,tab.content.replace(/\r\n?/g,'\n'));
        let importedBackups = 0;
        for (const backup of backupCopies) {
          try {
            const payload = JSON.parse(backup.raw);
            for (const oldTab of payload.tabs || []) {
              if (!oldTab || oldTab.readonly || typeof oldTab.content !== 'string') continue;
              const name = typeof oldTab.name === 'string' ? oldTab.name : 'recovery.md';
              const content=oldTab.content.replace(/\r\n?/g,'\n');
              if(!rememberSignature(name,content))continue;
              if(tabs.filter(tab=>!tab.readonly).length>=60||tabs.length>=1000){deferredDrafts++;continue;}
              tabs.push({
                id: nextTabId++, name, label: (oldTab.label || name) + ' · recovery',
                browserTitle: '', content, handle: null, dirty: true,
                readonly: false, nativePath: null, nativeRev: null, nativeEol: 'lf'
              });
              importedBackups++;
            }
          } catch (_) {
            // Malformed legacy backups remain untouched for later recovery.
          }
        }
        if(primaryRestored||importedBackups){
          isDirty = !!current()?.dirty;
          renderTabs();
          workspaceNotice('Older desktop drafts were recovered from browser storage' +
            (importedBackups ? ' (plus ' + importedBackups + ' separate backup tabs)' : '') +
            '. Use Save As to choose their file locations.'+
            (deferredDrafts?' '+deferredDrafts+' additional legacy drafts remain in browser storage. Save and close a document, then use Settings → Current document → recover legacy draft.':''));
        }else if(deferredDrafts){
          workspaceNotice('Additional legacy drafts remain in browser storage. Free a tab and use Settings → Current document → recover legacy draft.');
        }
      }
      if (data.tabs && data.tabs.length) {
        const recoveryCopies = [];
        const restored = data.tabs.map((item, index) => restoredTab(item, index + 1, recoveryCopies));
        const missing = data.tabs.filter(item => item.error);
        for (const copy of recoveryCopies) {
          copy.id = restored.length + 1;
          restored.push(copy);
        }
        resetDocumentSplitWorkspace();
        tabs = restored;
        const selected = Number.isSafeInteger(data.activeIndex)?Math.max(0,Math.min(data.activeIndex,data.tabs.length-1)):0;
        const duplicates=deduplicateNativePaths(restored,restored[selected]);
        activeTabId = restored[selected].id;
        nextTabId = restored.length + 1;
        const tab = current();
        editor.value = tab.content;
        editor.readOnly = false;
        document.getElementById('filename-input').value = tab.name;
        fileHandle = null;
        isDirty = tab.dirty;
        lastSavedContent = tab.dirty ? '' : tab.content;
        seedMilestones(tab.content.trim() ? tab.content.trim().split(/\s+/).length : 0);
        updateStats();
        if (currentMode !== 'write') renderPreview();
        renderTabs();
        restoreActiveDocumentPosition(null);
        updateCursor();updateSelection();
        const notices = [];
        if (missing.length) notices.push(missing.length +
          ' previously open file(s) are unavailable. Recovery drafts remain available.');
        if (recoveryCopies.length) notices.push(recoveryCopies.length +
          ' unsaved draft(s) were preserved as separate recovery tabs.');
        if(restored.length>60)notices.push('Recovery expanded beyond the 60-document persistence limit. Save and close documents until 60 remain before exiting. The original session remains intact until then.');
        if(duplicates)notices.push(duplicates+' duplicate file binding(s) were detached without discarding text.');
        if (notices.length) workspaceNotice(notices.join(' ') + ' Use Save As to choose new paths.');
      }
      for (const doc of data.launchFiles || []) showDocument(doc);
      readyPending=data.updateReadinessPending===true;
    } catch (error) {
      sessionRecoveryBlocked = true;
      workspaceNotice('Native recovery cannot be read. The original recovery file has not been overwritten. Save As any new drafts before closing. ' + safeError(error));
    } finally {
      restoring = false;
      body.inert=false;body.removeAttribute('aria-busy');
      if (!sessionRecoveryBlocked) scheduleSession();
    }
    if(readyPending&&!sessionRecoveryBlocked){
      try{
        // A restored workspace is not ready until its recovery snapshot is durable.
        await flushSession();
        await invoke('desktop_confirm_update_ready');
      }catch(_){workspaceNotice('Update startup could not be confirmed. The previous executable is retained for recovery.');}
    }
  }

  window.leafDesktop = {open, exportZip, save: () => queuedSave(false), saveAs: () => queuedSave(true)};

  const saveAsButton = document.getElementById('btn-desktop-save-as');
  if (saveAsButton) saveAsButton.addEventListener('click', () => queuedSave(true));

  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'o' || (key === 's' && event.shiftKey)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if(restoring)return;
      if (key === 'o') open();
      else queuedSave(true);
    }
  }, true);

  // The native backend reports the actual OS. Never label a Linux/macOS app
  // as Windows or launch Windows-only update helpers on another platform.
  const desktopPlatform = invoke('desktop_platform').catch(() => 'unsupported');
  const setDesktopEdition = edition => {
    for (const id of ['about-install-type','about-dialog-install-type']) {
      const type = document.getElementById(id);
      if (type) type.textContent = edition;
    }
  };
  desktopPlatform.then(platform => {
    if (platform === 'macos') return setDesktopEdition('Desktop · macOS (universal)');
    if (platform === 'linux') return setDesktopEdition('Desktop · Linux');
    if (platform !== 'windows') return setDesktopEdition('Desktop · Unsupported platform');
    // Only Windows distinguishes the existing per-user Setup and Portable ZIP.
    return invoke('desktop_installation_mode')
      .then(mode => setDesktopEdition(mode === 'installed'
        ? 'Standalone desktop · Windows (Setup)' : 'Portable desktop · Windows (ZIP)'))
      .catch(() => setDesktopEdition('Desktop · Windows'));
  });

  const releaseButton = document.getElementById('btn-desktop-releases');
  if (releaseButton) releaseButton.addEventListener('click', async event => {
    event.preventDefault();
    if (confirm('Open GitHub Releases to review desktop downloads and release notes?')) {
      try { await invoke('desktop_show_releases'); }
      catch (error) { alert('Could not open releases: ' + safeError(error)); }
    }
  });

  // Never navigate the privileged editor WebView to untrusted Markdown links.
  // Open only safe HTTP(S) and mail links in the OS default application.
  document.addEventListener('click', event => {
    const link = event.target && event.target.closest && event.target.closest('a[href]');
    if (!link || link.id === 'btn-desktop-releases') return;
    const target = link.getAttribute('href') || '';
    if (target.startsWith('#')) return; // In-app About / help controls.
    event.preventDefault();
    event.stopImmediatePropagation();
    // The embedded README contains relative links. Permit only named,
    // reviewed repository docs and map them to canonical GitHub URLs.
    const knownDocs = new Set(['CHANGELOG.md', 'docs/DESKTOP.md', 'docs/SETTINGS_AUDIT.md']);
    const safeTarget = knownDocs.has(target)
      ? 'https://github.com/lgg/leaf/blob/main/' + target : target;
    if (!/^(https?:\/\/|mailto:)/i.test(safeTarget)) {
      workspaceNotice('Only web, email and bundled documentation links can be opened.');
      return;
    }
    invoke('desktop_open_external', {url:safeTarget}).catch(error => {
      workspaceNotice('Could not open external link: ' + safeError(error));
    });
  }, true);

  // Native update broker: GitHub prereleases are discovered via trusted Windows
  // helper, asset content verified against GitHub SHA-256 before any handoff.
  // Never auto-download or auto-install, even if the check finds an update.
  const checkButton = document.getElementById('btn-desktop-check-updates');
  const updateStatus = document.getElementById('desktop-update-status');
  const updatePanel = document.getElementById('desktop-update-panel');
  const updateNotes = document.getElementById('desktop-update-notes');
  const downloadButton = document.getElementById('btn-desktop-update-download');
  const installButton = document.getElementById('btn-desktop-update-install');
  const updateNotice = document.getElementById('desktop-update-notice');
  const updateNoticeText = document.getElementById('desktop-update-notice-text');
  let availableUpdate = null;
  let downloadedUpdate = null;
  let checking = false;
  let downloading = false;
  function hideUpdateNotice() {
    if (updateNotice) updateNotice.hidden = true;
  }
  const dismissUpdate = document.getElementById('desktop-update-dismiss');
  if (dismissUpdate) dismissUpdate.addEventListener('click', hideUpdateNotice);
  const openUpdate = document.getElementById('desktop-update-open');
  if (openUpdate) openUpdate.addEventListener('click', () => {
    if (typeof openAboutSettings === 'function') openAboutSettings();
    hideUpdateNotice();
  });
  async function checkUpdates(manual = false) {
    if (checking || downloading || closing) return;
    checking = true;
    if (checkButton) checkButton.disabled = true;
    if (manual && updateStatus) updateStatus.textContent = 'Checking GitHub Releases, including prereleases…';
    try {
      const info = await invoke('desktop_check_update');
      availableUpdate = info || null;
      downloadedUpdate = null;
      if (updatePanel) updatePanel.hidden = !info;
      if (installButton) installButton.hidden = true;
      if (downloadButton) { downloadButton.hidden = false; downloadButton.disabled = false; }
      if (!info) {
        hideUpdateNotice();
        if (updateStatus && manual) updateStatus.textContent = 'Leaf is up to date.';
        return;
      }
      if (!/^v[0-9]+[.][0-9]+[.][0-9]+-lgg[.][0-9]+(?:-windows-rc[.][0-9]+)?$/.test(info.tag)) {
        throw new Error('Invalid release version.');
      }
      if (updateNotes) updateNotes.textContent =
        'New version: ' + info.tag + '\n' +
        'Package: ' + (info.mode === 'portable' ? 'Portable ZIP' : 'Windows Setup') +
        ' · ' + Math.round(info.bytes / 1024 / 1024 * 10) / 10 + ' MB\n\n' +
        (info.notes || 'Release notes are available on GitHub.');
      if (updateStatus) updateStatus.textContent = 'Update available: ' + info.tag;
      if (updateNoticeText) updateNoticeText.textContent = 'Leaf ' + info.tag + ' is available';
      if (updateNotice) updateNotice.hidden = false;
    } catch (_) {
      if (manual && updateStatus) updateStatus.textContent =
        'Update check unavailable. Check your connection or use GitHub Releases.';
    } finally {
      checking = false;
      if (checkButton) checkButton.disabled = false;
    }
  }
  if (checkButton) checkButton.addEventListener('click', () => {
    desktopPlatform.then(platform => {
      if (platform === 'windows') return checkUpdates(true);
    });
  });
  if (downloadButton) downloadButton.addEventListener('click', async () => {
    if (!availableUpdate || downloadedUpdate || checking || downloading || closing) return;
    const requestedTag = availableUpdate.tag;
    if (!confirm('Download verified Leaf ' + availableUpdate.tag +
          ' from the official GitHub Release? No installation will start yet.')) return;
    downloading = true;
    downloadButton.disabled = true;
    if (checkButton) checkButton.disabled = true;
    if (updateStatus) updateStatus.textContent = 'Downloading and verifying GitHub SHA-256…';
    try {
      const info = await invoke('desktop_download_update', {tag: requestedTag});
      if (!info || info.tag !== requestedTag) throw new Error('Version changed during download.');
      downloadedUpdate = info;
      downloadButton.hidden = true;
      if (installButton) {
        installButton.textContent = info.mode === 'portable' ? 'apply portable update' : 'run setup update';
        installButton.hidden = false;
      }
      if (updateStatus) updateStatus.textContent = 'Verified download ready. Install only when you confirm.';
    } catch (_) {
      if (updateStatus) updateStatus.textContent =
        'Download or integrity check failed. Files remain unchanged; retry.';
    } finally {
      downloading = false;
      downloadButton.disabled = false;
      if (checkButton) checkButton.disabled = false;
    }
  });
  if (installButton) installButton.addEventListener('click', async () => {
    if (!downloadedUpdate || checking || downloading || closing || restoring || nativeOpenPending) return;
    const mode = downloadedUpdate.mode;
    if (!confirm((mode === 'portable'
        ? 'Close Leaf, replace the portable EXE with the verified update and restart it?'
        : 'Close Leaf and launch the verified Setup installer for this user?') +
        '\n\nUnsaved drafts will be saved to recovery storage.')) return;
    installButton.disabled = true;
    const body=document.body;
    // Freeze edits and block new saves/opens before the updater takes a
    // recovery snapshot. Drain already accepted saves before handoff.
    closing=true;
    body.inert=true;
    try {
      await saveQueue;
      if(typeof leaveDocumentComposition==='function')leaveDocumentComposition();
      saveActiveTabState();
      // Protect all documents before launching a helper that must wait for exit.
      await flushSession();
      if (updateStatus) updateStatus.textContent = 'Closing Leaf safely to apply the update…';
      // Successful native handoff exits the process; keep the editor frozen.
      await invoke('desktop_apply_update', {tag: downloadedUpdate.tag});
    } catch (_) {
      closing=false;
      body.inert=false;
      if (updateStatus) updateStatus.textContent =
        'Update could not start safely. Your documents are intact; verify the download again before retrying.';
      downloadedUpdate=null;
      installButton.hidden=true;
      if(downloadButton){downloadButton.hidden=false;downloadButton.disabled=false;}
      installButton.disabled = false;
    }
  });
  // One lightweight check after restoration, no silent downloads or repeated
  // polling. A manual Check updates button remains available in Settings → About.
  desktopPlatform.then(async platform => {
    if(startupRestore)await startupRestore;
    if (platform === 'windows'&&!restoring&&!closing) {
      setTimeout(() => { checkUpdates(false).catch(()=>workspaceNotice('Update check could not complete.')); }, 2000);
    }
  });

  async function registerCloseProtection(){
    if(!tauri.window||!tauri.window.getCurrentWindow)throw new Error('Native close API unavailable');
    const win=tauri.window.getCurrentWindow();
    return win.onCloseRequested(async event => {
      // Always stop the OS default close, even if another close request arrives
      // while the recovery session is still being written.
      event.preventDefault();
      if (closing) return;
      closing = true;
      const body=document.body;
      try {
        // Finish startup and already accepted disk saves before taking the
        // final recovery snapshot. No new saves/opens may enter while closing.
        if(restoring&&startupRestore)await startupRestore;
        body.inert=true;
        await saveQueue;
        if(typeof leaveDocumentComposition==='function')leaveDocumentComposition();
        saveActiveTabState();
        if (tabs.some(tab => tab.dirty) &&
            !confirm('Unsaved edits exist. Leaf will keep recovery drafts. Exit without saving them to disk?')) {
          closing=false;body.inert=false;return;
        }
        await flushSession();
        await win.destroy();
      } catch (error) {
        closing = false;body.inert=false;
        alert('Cannot save the recovery session. Leaf remains open: ' + safeError(error));
      }
    });
  }

  // OS-native drop event: unlike browser File API, this retains the real file path.
  if (tauri.webview && tauri.webview.getCurrentWebview) {
    tauri.webview.getCurrentWebview().onDragDropEvent(async event => {
      if (event.payload.type !== 'drop') return;
      if(startupRestore)await startupRestore;
      if(closing)return;
      if(nativeOpenPending||tabs.some(tab=>tab.nativeSavePending||tab.nativeWriteInProgress)){
        workspaceNotice('A file operation is in progress. Drop the files again after it finishes.');
        return;
      }
      nativeOpenPending=true;
      try{
        for (const path of event.payload.paths || []) {
          if(closing)break;
          if (!/\.(md|txt)$/i.test(path)) continue;
          try {
            const doc = await invoke('desktop_open_path', {path});
            if(!closing&&showDocument(doc)===false)break;
          } catch (error) {
            alert('Could not open dropped file: ' + safeError(error));
          }
        }
      }finally{nativeOpenPending=false;}
    }).catch(()=>workspaceNotice('Native drag and drop is unavailable. Use Open instead.'));
  }

  initializeSystemFonts();
  document.body.inert=true;
  startupRestore=registerCloseProtection().then(()=>restore()).catch(error=>{
    restoring=true;
    document.body.inert=true;
    editor.readOnly=true;
    const message='Leaf could not initialize safe window closing. Editing is disabled. Restart the application. '+safeError(error);
    workspaceNotice(message);
    alert(message);
  });
})();
