// Run: node --test tests/leaf.test.cjs
// Zero dependency regression tests for the single-file editor.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'editor.html'), 'utf8').replace(/\r\n/g, '\n');
const from = html.indexOf('<script>') + 8;
const js = html.slice(from, html.indexOf('</script>', from));

function between(start, end) {
  const a = js.indexOf(start);
  assert.ok(a >= 0, 'Missing marker: ' + start);
  const b = js.indexOf(end, a + start.length);
  assert.ok(b > a, 'Missing end marker: ' + end);
  return js.slice(a, b);
}

test('editor compiles; black colors, font presets and credits are present', () => {
  assert.doesNotThrow(() => new Function(js));
  assert.match(html, /body\[data-theme="black"\]\s*\{\s*--bg:#000000/);
  assert.ok(html.includes('caret-color: rgb(200, 200, 200)'));
  for (const font of ['Roboto Mono', 'Open Sans', 'Times New Roman', 'Arial']) {
    assert.ok(html.includes('>' + font + '</option>'), font);
  }
  assert.ok(html.includes('https://github.com/uncle-jasper/leaf'));
  assert.ok(html.includes('https://github.com/lgg/leaf'));
  assert.ok(html.includes('updated by'));
});

test('statusbar collapses only when all five counters are hidden', () => {
  const source = between('function applyStatusBarVisibility() {', "\n\n['chk-show-words'");
  const ids = ['chk-show-words','chk-show-chars','chk-show-lines','chk-show-readtime','chk-show-cursor'];
  const nodes = Object.fromEntries(ids.map(id => [id, {checked:false}]));
  for (const id of ['word-count','char-count','line-count','cursor-pos'])
    nodes[id] = {style:{display:''}};
  let hidden = false;
  nodes.statusbar = {classList:{toggle(name, value){if(name==='statusbar-empty')hidden=value}}};
  const apply = new Function('document','updateStats',source+';return applyStatusBarVisibility;')(
    {getElementById:id => nodes[id]}, () => {}
  );
  apply();
  assert.equal(hidden, true);
  assert.equal(nodes['word-count'].style.display, 'none');
  nodes['chk-show-words'].checked = true;
  apply();
  assert.equal(hidden, false);
  nodes['chk-show-words'].checked = false;
  nodes['chk-show-readtime'].checked = true;
  apply();
  assert.equal(hidden, false);
});

test('empty-page placeholder can be hidden or restored', () => {
  const source = between('function applyPlaceholderVisibility() {',
    "\ndocument.getElementById('chk-show-placeholder').addEventListener");
  const editor = {placeholder:'old'};
  const checkbox = {checked:false};
  const apply = new Function('editor','document',source+';return applyPlaceholderVisibility;')(
    editor,{getElementById:()=>checkbox}
  );
  apply();
  assert.equal(editor.placeholder, '');
  checkbox.checked = true;
  apply();
  assert.match(editor.placeholder, /Start writing/);
});

test('ZIP export keeps Unicode text and avoids duplicate Markdown filenames', async () => {
  const source = between('function getMarkdownExportEntries(', 'async function exportAllMarkdown()');
  const funcs = new Function('TextEncoder','Blob',source + ';return {getMarkdownExportEntries,makeMarkdownZip,zipCrc32};')(TextEncoder,Blob);
  assert.equal(funcs.zipCrc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const files = funcs.getMarkdownExportEntries([
    {name:'idea.txt', content:'Привет, мир'},
    {name:'idea.md', content:'other'},
    {name:'draft', content:'# test'},
    {name:'README.txt', content:'internal doc', readonly:true}
  ]);
  assert.equal(files.length, 3);
  assert.equal(files[0].name, 'idea.md');
  assert.equal(files[1].name, 'idea (2).md');
  assert.equal(files[2].name, 'draft.md');
  const blob = funcs.makeMarkdownZip(files);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const decoder = new TextDecoder();
  let offset = 0;
  for (const file of files) {
    assert.equal(view.getUint32(offset,true), 0x04034b50);
    const len = view.getUint16(offset+26,true);
    const size = view.getUint32(offset+18,true);
    const encoded = bytes.slice(offset+30, offset+30+len);
    assert.equal(decoder.decode(encoded), file.name);
    assert.equal(decoder.decode(bytes.slice(offset+30+len,offset+30+len+size)),file.content);
    offset += 30+len+size;
  }
  assert.equal(view.getUint32(bytes.length-22,true), 0x06054b50);
  assert.equal(view.getUint16(bytes.length-22+10,true),files.length);
});

function workspaceStoreForTest(){
  const source=between('function createWorkspaceStore(db)', 'function openBrowserWorkspaceDatabase()');
  const validate=between('function validRecoveryRevision(value)', '// Read legacy localStorage');
  const create=new Function(source+validate+';return createWorkspaceStore;')();
  const data=new Map();
  let queue=Promise.resolve(),failNext=false,failPutKey=null;
  const db={
    transaction(){
      const tx={};
      const jobs=[];
      let abort=false;
      tx.abort=()=>{abort=true;};
      tx.objectStore=()=>({
        get(key){const req={};jobs.push(()=>{req.result=structuredClone(shadow.get(key));req.onsuccess?.();});return req;},
        put(value){if(value.key===failPutKey){failPutKey=null;throw Error('synthetic request creation failure');}jobs.push(()=>shadow.set(value.key,structuredClone(value)));},
        delete(key){jobs.push(()=>shadow.delete(key));},
        index(){return {openKeyCursor(){
          const req={};let entries=null,pos=0;
          const advance=()=>{if(!entries)entries=[...shadow.values()].filter(x=>x.savedAt).sort((a,b)=>b.savedAt.localeCompare(a.savedAt));const item=entries[pos++];req.result=item?{key:item.savedAt,primaryKey:item.key,continue(){jobs.push(advance);}}:null;req.onsuccess?.();};
          jobs.push(advance);return req;
        }};}
      });
      let shadow;
      queue=queue.then(()=>{
        shadow=new Map([...data].map(([key,value])=>[key,structuredClone(value)]));
        try{
          while(jobs.length&&!abort)jobs.shift()();
          if(failNext){failNext=false;abort=true;}
          if(abort){tx.onabort?.();return;}
          data.clear();for(const [key,value] of shadow)data.set(key,value);
          tx.oncomplete?.();
        }catch(error){tx.error=error;tx.onabort?.();}
      });
      return tx;
    }
  };
  return {store:create(db),data,fail:()=>{failNext=true;},failPut:key=>{failPutKey=key;}};
}
const recoveryDraft=text=>({version:2,activeTabId:1,tabs:[{id:1,name:'note.md',content:text,dirty:true}]});
test('transactional workspace isolates simultaneous writers and rejects aborted writes',async()=>{
  const {store,data,fail}=workspaceStoreForTest();
  const a=await store.save(null,'writer:a',recoveryDraft('A'),'a1','2026-12-11T00:00:00Z');
  assert.equal(a.conflict,false);
  const [next,other]=await Promise.all([
    store.save('a1','writer:a',recoveryDraft('A2'),'a2','2026-12-11T00:01:00Z'),
    store.save('a1','writer:b',recoveryDraft('B'),'b1','2026-12-11T00:02:00Z')
  ]);
  assert.equal(next.conflict,false);assert.equal(other.conflict,true);
  assert.equal(data.get('primary').workspace.tabs[0].content,'A2');
  assert.equal(data.get('writer:b').workspace.tabs[0].content,'B');
  fail();
  await assert.rejects(store.save('a2','writer:a',recoveryDraft('lost'),'a3','2026-12-11T00:03:00Z'),/aborted/);
  assert.equal(data.get('primary').workspace.tabs[0].content,'A2');
});
test('legacy migration is atomic and idempotent and preserves separate evidence',async()=>{
  const {store,data,fail}=workspaceStoreForTest();
  const records=[{key:'primary',workspace:recoveryDraft('legacy'),revision:'old',savedAt:'2026-12-11T00:00:00Z'},{key:'evidence:bad',raw:'invalid JSON'}];
  fail();await assert.rejects(store.migrate(records),/aborted/);assert.equal(data.size,0);
  assert.equal(await store.migrate(records),true);
  assert.equal(await store.migrate([{...records[0],workspace:recoveryDraft('wrong')}]),false);
  assert.equal(data.get('primary').workspace.tabs[0].content,'legacy');
  assert.equal(data.get('evidence:bad').raw,'invalid JSON');
});

test('restoring workspace keeps independent labels, filenames and active tab', () => {
  const source = between('function restoreWorkspace(', 'function availableWorkspaceRecoveries()');
  const saved = JSON.stringify({activeTabId:42,version:2,tabs:[
    {id:8,name:'one.md',content:'A\r\nB\rC',label:'Work',browserTitle:'First',dirty:false},
    {id:42,name:'two.md',content:'B',label:'Private',browserTitle:'Browser B',dirty:true}
  ]});
  const store = {getItem:()=>saved};
  const filename = {value:''};
  const context =
    "let tabs=[],activeTabId=1,nextTabId=2,fileHandle=null,isDirty=false,lastSavedContent='';" +
    "let workspaceLastRaw=null,workspaceLastPayload=null,workspaceConflictMode=false,workspaceLastConflictPayload=null;" +
    "const WORKSPACE_KEY='leaf-workspace-v1',localStorage=deps.store;" +
    "const editor={value:'',readOnly:false},document={getElementById:()=>deps.filename};" +
    "const currentMode='write';" +
    "function getActiveTab(){return tabs.find(t=>t.id===activeTabId)}" +
    "function workspaceSnapshot(){return {activeTabId,tabs}}" +
    "function seedMilestones(){} function updateStats(){} function renderTabs(){}" +
    "function renderPreview(){} function syncDocumentTitles(){}";
  const recovered = new Function('deps',context+source+
    ';const ok=restoreWorkspace();return {ok,tabs,activeTabId,nextTabId,editor,fileHandle};')(
    {store,filename}
  );
  assert.equal(recovered.ok,true);
  assert.equal(recovered.tabs.length,2);
  assert.equal(recovered.tabs[0].content,'A\nB\nC');
  assert.equal(recovered.activeTabId,42);
  assert.equal(recovered.nextTabId,43);
  assert.equal(recovered.tabs[1].label,'Private');
  assert.equal(recovered.tabs[1].browserTitle,'Browser B');
  assert.equal(recovered.editor.value,'B');
  assert.equal(recovered.fileHandle,null);
});

test('actual localStorage settings round-trip restores font, theme and hidden UI options', () => {
  const source = between('const ABOUT_STARTUP_KEY =', "\n['theme-select'].forEach");
  const data = {};
  const storage = {
    getItem:key => data[key] || null,
    setItem:(key,value) => {data[key]=value}
  };
  const ids = [
    'theme-select','settings-font-select','settings-font-size-input','settings-font-size-slider','chk-focus-header-autohide',
    'settings-ui-font-select','settings-ui-font-size-input','settings-ui-font-size-slider',
    'chk-welcome','color-bg','color-text','color-accent',
    'hex-bg','hex-text','hex-accent',
    'chk-show-words','chk-show-placeholder','chk-show-chars',
    'chk-show-lines','chk-show-readtime','chk-show-cursor',
    'btn-pin-tabs','btn-autohide','chk-crt','custom-colors','chk-smart-punct',
    'chk-mobile-heading','chk-mobile-status','chk-mobile-autohide',
    'chk-about-show-startup','chk-about-dont-show'
  ];
  const nodes = Object.fromEntries(ids.map(id => [id, {
    value:'', checked:true, style:{}, classList:{
      add(){},remove(){},toggle(){}
    }
  }]));
  const vars = {};
  const root = {dataset:{}, style:{setProperty:(key,value)=>{vars[key]=value}}};
  const body = {dataset:{},classList:{contains:()=>false,remove(){}}};
  nodes['settings-ui-font-select'].options=[{value:"'JetBrains Mono', monospace"},{value:'Arial, Helvetica, sans-serif'}];
  nodes['settings-font-select'].options=[{value:"'Open Sans', Arial, sans-serif"},{value:'Arial, Helvetica, sans-serif'}];
  const document = {getElementById:id=>nodes[id],documentElement:root,body};
  const init = "const SETTINGS_KEY='leaf-editor-settings',localStorage=deps.storage,document=deps.document;" +
    "let autohideEnabled=false,tabBarPinned=false,scrollSynced=true,smartPunctEnabled=false;" +
    "let appliedFontSize=22,focusHeaderAutohideEnabled=true,appliedUiFontSize=17;" +
    "function applyFontSize(v){const n=Number(v);appliedFontSize=n;document.getElementById('settings-font-size-input').value=String(n);document.getElementById('settings-font-size-slider').value=String(Math.max(6,Math.min(128,n)));document.documentElement.style.setProperty('--font-size',n+'px');return true;}" +
    "function applyUiFontSize(v){const n=Number(v);appliedUiFontSize=n;document.getElementById('settings-ui-font-size-input').value=String(n);document.getElementById('settings-ui-font-size-slider').value=String(Math.max(6,Math.min(128,n)));document.documentElement.style.setProperty('--ui-font-size',n+'px');return true;}" +
    "function applyFocusHeaderAutohide(){focusHeaderAutohideEnabled=document.getElementById('chk-focus-header-autohide').checked;}" +
    "function workspaceNotice(){} function applyCustomColors(){}" +
    "function updatePinIcon(){} function updateSyncIcon(){}" +
    "function applyStatusBarVisibility(){} function syncThemeUI(){} function applyMobilePreferences(){}";
  const settings = new Function('deps',init+source+';return {saveSettings,loadSettings,persistAboutStartupPreference,readAboutStartupPreference};')({storage,document});
  nodes['theme-select'].value='black';
  nodes['settings-font-select'].value="'Open Sans', Arial, sans-serif";
  nodes['settings-font-size-input'].value='22';
  nodes['settings-ui-font-select'].value='Arial, Helvetica, sans-serif';
  nodes['settings-ui-font-size-input'].value='17';
  nodes['settings-font-size-slider'].value='22';
  nodes['chk-focus-header-autohide'].checked=true;
  nodes['chk-show-words'].checked=false;
  nodes['chk-show-placeholder'].checked=false;
  nodes['chk-show-chars'].checked=false;
  nodes['chk-show-lines'].checked=false;
  nodes['chk-show-readtime'].checked=false;
  nodes['chk-show-cursor'].checked=false;
  nodes['chk-mobile-heading'].checked=true;
  nodes['chk-mobile-status'].checked=true;
  nodes['chk-mobile-autohide'].checked=false;
  nodes['chk-about-show-startup'].checked=true;
  settings.persistAboutStartupPreference(true);
  settings.saveSettings();
  assert.ok(data['leaf-editor-settings']);
  nodes['theme-select'].value='paper';
  nodes['settings-font-select'].value='Arial, Helvetica, sans-serif';
  nodes['settings-font-size-input'].value='14';
  nodes['settings-ui-font-select'].value="'JetBrains Mono', monospace";
  nodes['settings-ui-font-size-input'].value='10';
  nodes['settings-font-size-slider'].value='14';
  nodes['chk-focus-header-autohide'].checked=false;
  for (const id of ['chk-show-words','chk-show-placeholder','chk-show-chars',
    'chk-show-lines','chk-show-readtime','chk-show-cursor']) nodes[id].checked=true;
  nodes['chk-mobile-heading'].checked=false;
  nodes['chk-mobile-status'].checked=false;
  nodes['chk-mobile-autohide'].checked=true;
  nodes['chk-about-show-startup'].checked=false;
  nodes['chk-about-dont-show'].checked=true;
  settings.loadSettings();
  assert.equal(nodes['theme-select'].value,'black');
  assert.equal(body.dataset.theme,'black');
  assert.equal(nodes['settings-font-select'].value,"'Open Sans', Arial, sans-serif");
  assert.equal(vars['--editor-font'],"'Open Sans', Arial, sans-serif");
  assert.equal(nodes['settings-font-size-input'].value,'22');
  assert.equal(nodes['settings-ui-font-select'].value,'Arial, Helvetica, sans-serif');
  assert.equal(nodes['settings-ui-font-size-input'].value,'17');
  assert.equal(vars['--ui-font-size'],'17px');
  assert.equal(nodes['settings-font-size-slider'].value,'22');
  assert.equal(nodes['chk-focus-header-autohide'].checked,true);
  assert.equal(vars['--font-size'],'22px');
  assert.equal(nodes['chk-show-words'].checked,false);
  assert.equal(nodes['chk-show-placeholder'].checked,false);
  assert.equal(nodes['chk-show-cursor'].checked,false);
  assert.equal(nodes['chk-mobile-heading'].checked,true);
  assert.equal(nodes['chk-mobile-status'].checked,true);
  assert.equal(nodes['chk-mobile-autohide'].checked,false);
  assert.equal(nodes['chk-about-show-startup'].checked,true);
  assert.equal(nodes['chk-about-dont-show'].checked,false);
  // A previous desktop build could store showAboutOnStartup:true by default.
  // Without a v1.11.2-specific explicit opt-in, never show it again.
  const migrated=JSON.parse(data['leaf-editor-settings']);
  migrated.showAboutOnStartup=true;
  migrated.skipAboutDialog=false;
  delete data['leaf-about-startup-explicit-v1'];
  data['leaf-editor-settings']=JSON.stringify(migrated);
  for(const desktop of ['', 'true']) {
    body.dataset.leafDesktop=desktop;
    settings.loadSettings();
    assert.equal(nodes['chk-about-show-startup'].checked,false);
    assert.equal(nodes['chk-about-dont-show'].checked,true);
  }
  migrated.skipAboutDialog=true;
  data['leaf-editor-settings']=JSON.stringify(migrated);
  settings.loadSettings();
  assert.equal(nodes['chk-about-show-startup'].checked,false);
  // The default is quiet even when no settings exist on either platform.
  delete data['leaf-editor-settings'];
  settings.loadSettings();
  assert.equal(nodes['chk-about-show-startup'].checked,false);
  assert.equal(nodes['chk-about-dont-show'].checked,true);
  // An intentional opt-in is retained, unlike the old implicit defaults.
  settings.persistAboutStartupPreference(true);
  settings.loadSettings();
  assert.equal(settings.readAboutStartupPreference(),true);
  assert.equal(nodes['chk-about-show-startup'].checked,true);
  settings.persistAboutStartupPreference(false);
  settings.loadSettings();
  assert.equal(nodes['chk-about-show-startup'].checked,false);
  assert.equal(nodes['chk-about-dont-show'].checked,true);
});

test('every settings tab, including About, responds to clicks and keyboard navigation', () => {
  const source=between('// ── Settings internal tabs and interface typography ─────',
    'let appliedUiFontSize = 12;');
  const names=['document','appearance','status','editor','mobile','about'];
  const controls={};
  const nodes={};
  for(const name of names) {
    const listeners={};
    const node={
      dataset:{settingsTab:name}, listeners, tabIndex:-1, attributes:{}, focused:false,
      classList:{toggle(cls,on){if(cls==='active')node.active=on}},
      setAttribute(k,v){node.attributes[k]=v},
      addEventListener(k,cb){listeners[k]=cb},
      focus(){node.focused=true}
    };
    controls[name]=node;
    nodes['settings-tab-'+name]=node;
    nodes['settings-panel-'+name]={hidden:true,scrollTop:44};
  }
  const document={
    querySelectorAll:selector => {
      assert.ok(selector==='#settings-tabs [data-settings-tab]' || selector==='[data-settings-tab]');
      return names.map(n=>controls[n]);
    },
    getElementById:id=>nodes[id]
  };
  const actions=new Function('document',source+';return {selectSettingsTab,SETTINGS_TAB_NAMES};')(document);
  assert.deepEqual(actions.SETTINGS_TAB_NAMES,names);
  controls.about.listeners.click();
  assert.equal(nodes['settings-panel-about'].hidden,false);
  assert.equal(controls.about.attributes['aria-selected'],'true');
  assert.equal(controls.mobile.active,false);
  assert.equal(nodes['settings-panel-mobile'].hidden,true);
  assert.equal(nodes['settings-panel-about'].scrollTop,0);
  let prevented=false;
  controls.about.listeners.keydown({key:'ArrowRight',preventDefault(){prevented=true}});
  assert.equal(prevented,true);
  assert.equal(nodes['settings-panel-document'].hidden,false);
  assert.equal(controls.document.focused,true);
  controls.document.listeners.keydown({key:'ArrowLeft',preventDefault(){}});
  assert.equal(nodes['settings-panel-about'].hidden,false);
  controls.mobile.listeners.keydown({key:'End',preventDefault(){}});
  assert.equal(nodes['settings-panel-about'].hidden,false);
  controls.about.listeners.keydown({key:'Home',preventDefault(){}});
  assert.equal(nodes['settings-panel-document'].hidden,false);
});

test('welcome startup preference and manual About action are independent', () => {
  const source=between('function showAboutDialog() {',
    "document.getElementById('chk-welcome').addEventListener");
  const nodes={};
  const create=id=>nodes[id]||(nodes[id]={
    checked:false,style:{display:'none'},textContent:'',listeners:{},
    addEventListener(type,handler){this.listeners[type]=handler}
  });
  const hooks={},selected=[],saves={count:0},reads={count:0},preferences={enabled:false};
  const document={body:{dataset:{leafDesktop:'true'}},getElementById:create,querySelectorAll:()=>[]};
  const window={__TAURI__:{},addEventListener:(type,handler)=>{hooks[type]=handler}};
  const env=
    "const document=deps.document,window=deps.window,location={protocol:'file:'};" +
    "const justWriteActive=false;" +
    "function updateAboutLinkColor(){}" +
    "function selectSettingsTab(name){deps.selected.push(name)}" +
    "function saveSettings(){deps.saves.count++}" +
    "function readAboutStartupPreference(){return deps.preferences.enabled}" +
    "function persistAboutStartupPreference(v){deps.preferences.enabled=v}" +
    "function openReadmeTab(){deps.reads.count++}";
  new Function('deps',env+source+
    ';return {showAboutDialog,openAboutSettings,setAboutStartupEnabled,refreshAboutEdition};')(
      {document,window,selected,saves,reads,preferences});
  assert.equal(typeof hooks.load,'function');
  create('chk-about-show-startup').checked=true; // stale 1.11.1 UI setting
  hooks.load();
  assert.equal(create('about-overlay').style.display,'none');
  create('chk-about-show-startup').listeners.change({target:{checked:true}});
  assert.equal(preferences.enabled,true);
  hooks.load();
  assert.equal(create('about-overlay').style.display,'flex');
  assert.equal(create('settings-overlay').style.display,'none');
  create('chk-about-dont-show').listeners.change({target:{checked:true}});
  assert.equal(create('chk-about-show-startup').checked,false);
  assert.equal(preferences.enabled,false);
  assert.equal(saves.count,2);
  create('about-overlay').style.display='none';
  create('settings-overlay').style.display='none';
  hooks.load(); // close and reopen app
  assert.equal(create('about-overlay').style.display,'none');
  assert.equal(create('settings-overlay').style.display,'none');
  // Toolbar About must always be accessible and never stack over Settings.
  create('settings-overlay').style.display='flex';
  create('btn-about').listeners.click();
  assert.equal(create('about-overlay').style.display,'flex');
  assert.equal(create('settings-overlay').style.display,'none');
  assert.equal(create('chk-about-dont-show').checked,true);
  create('btn-about-settings').listeners.click();
  assert.equal(selected.at(-1),'about');
  assert.equal(create('settings-overlay').style.display,'flex');
  assert.equal(create('about-overlay').style.display,'none');
  create('chk-about-show-startup').listeners.change({target:{checked:true}});
  assert.equal(preferences.enabled,true);
  assert.equal(create('chk-about-dont-show').checked,false);
  assert.equal(saves.count,3);
  assert.equal(create('about-install-type').textContent,'Desktop · Windows (detecting…)');
  assert.equal(create('about-dialog-install-type').textContent,'Desktop · Windows (detecting…)');
});


test('settings order, responsive layout and unobtrusive backup control', () => {
  const modal = html.split('<!-- Settings Modal -->')[1].split('<!-- About Modal -->')[0];
  const sections = [...modal.matchAll(/<h3>([^<]+)<\/h3>/g)].map(item => item[1]);
  assert.equal(sections.join(','), 'Current document,Appearance,Status bar,Editor,Leaf');
  const tabs=[...modal.matchAll(/data-settings-tab="([^"]+)"/g)].map(match=>match[1]);
  assert.deepEqual(tabs,['document','appearance','status','editor','mobile','about']);
  for (const id of tabs) assert.ok(modal.includes('id="settings-panel-'+id+'"'));
  assert.ok(modal.includes('id="workspace-recovery-row" class="settings-recovery" hidden'));
  assert.ok(modal.includes('aria-label="Restore latest recovery copy"'));
  assert.ok(!modal.includes('title="Restore a separately saved workspace'));
  assert.ok(html.includes('max-height: calc(100dvh - 24px)'));
  assert.ok(html.includes('overflow-y: auto'));
  assert.ok(html.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'));
  assert.ok(html.includes('#settings-modal .settings-recovery[hidden] { display: none; }'));
  assert.ok(html.includes('overflow-wrap: anywhere'));
});

test('transactional recovery lists independent backups, preserves both prior states, and rejects stale deletion',async()=>{
  const {store,data,fail}=workspaceStoreForTest();
  await store.save(null,'writer:a',recoveryDraft('primary'),'a','2026-12-11T00:00:00Z');
  await store.save(null,'writer:b',recoveryDraft('backup'),'b','2026-12-11T00:01:00Z');
  assert.deepEqual((await store.list()).map(row=>row.key),['writer:b']);
  const chosen=await store.get('writer:b');
  fail();
  await assert.rejects(store.restore(chosen,recoveryDraft('local'),'r','2026-12-11T00:02:00Z'),/aborted/);
  assert.equal(data.get('primary').workspace.tabs[0].content,'primary');
  await store.restore(chosen,recoveryDraft('local'),'r','2026-12-11T00:02:00Z');
  assert.equal(data.get('primary').workspace.tabs[0].content,'backup');
  assert.equal(data.get('history:r:primary').workspace.tabs[0].content,'primary');
  assert.equal(data.get('history:r:live').workspace.tabs[0].content,'local');
  assert.equal(await store.removeHistory({...data.get('history:r:live'),revision:'stale'}),false);
  assert.equal(await store.removeHistory(chosen),false);
  assert.equal(await store.removeHistory(await store.get('history:r:live')),true);
  assert.ok(data.has('writer:b'));
});

test('all persisted settings keys are included in a saved preferences record', () => {
  const source=between('function saveSettings() {','function loadSettings() {');
  const data={};
  const nodes=new Proxy({}, {get:(obj,key) => obj[key] || (obj[key]={value:'22',checked:false})});
  nodes['theme-select']={value:'black'};
  nodes['settings-font-select']={value:'Arial, Helvetica, sans-serif'};
  nodes['settings-font-size-input']={value:'22'};
  nodes['settings-ui-font-select']={value:"'JetBrains Mono', monospace"};
  nodes['settings-ui-font-size-input']={value:'17'};
  nodes['chk-focus-header-autohide']={checked:true};
  nodes['color-bg']={value:'#010203'};
  nodes['color-text']={value:'#aabbcc'};
  nodes['color-accent']={value:'#334455'};
  nodes['chk-show-words']={checked:false};
  nodes['chk-show-placeholder']={checked:false};
  nodes['chk-welcome']={checked:false};
  nodes['chk-crt']={checked:true};
  const document={
    getElementById:id=>nodes[id],
    body:{classList:{contains:()=>true}}
  };
  const storage={setItem:(key,value)=>{data[key]=value}};
  const prefix=
    "const SETTINGS_KEY='leaf-editor-settings',localStorage=deps.storage,document=deps.document;" +
    "let autohideEnabled=true,tabBarPinned=true,scrollSynced=false,smartPunctEnabled=true;" +
    "let appliedFontSize=22,focusHeaderAutohideEnabled=true,appliedUiFontSize=17;" +
    "function workspaceNotice(){}";
  new Function('deps',prefix+source+';saveSettings();')({storage,document});
  const saved=JSON.parse(data['leaf-editor-settings']);
  const required=[
    'theme','font','fontSize','uiFont','uiFontSize','autohide','focusHeaderAutohide','tabPinned','showWelcome','crtEnabled',
    'scrollSynced','customBg','customText','customAccent','smartPunct',
    'showWords','showPlaceholder','showChars','showLines','showReadtime','showCursor',
    'mobileHeading','mobileStatus','mobileAutohide','showAboutOnStartup'
  ];
  assert.equal(required.every(key => Object.prototype.hasOwnProperty.call(saved,key)),true);
  assert.equal(saved.theme,'black');
  assert.equal(saved.font,'Arial, Helvetica, sans-serif');
  assert.equal(saved.fontSize,'22');
  assert.equal(saved.uiFont,"'JetBrains Mono', monospace");
  assert.equal(saved.uiFontSize,'17');
  assert.equal(saved.focusHeaderAutohide,true);
  assert.equal(saved.customBg,'#010203');
  assert.equal(saved.autohide,true);
  assert.equal(saved.tabPinned,true);
  assert.equal(saved.scrollSynced,false);
  assert.equal(saved.smartPunct,true);
  assert.equal(saved.showWords,false);
  assert.equal(saved.showPlaceholder,false);
});

test('valid custom HEX input saves the choice; invalid input does not', () => {
  const source=between('// Sync color picker → hex input','// ── Font / Size');
  const nodes={};
  const fired={};
  for(const kind of ['bg','text','accent']) {
    for(const type of ['color-','hex-']) {
      const id=type+kind;
      nodes[id]={value:'#123456',addEventListener(event,cb){fired[id+':'+event]=cb}};
    }
  }
  let saves=0,applied=0;
  new Function('deps',
    "const document={getElementById:id=>deps.nodes[id]};" +
    "function saveSettings(){deps.saves.count++}" +
    "function applyCustomColors(){deps.applied.count++}" +
    source
  )({nodes,saves:{count:0},applied:{count:0}});
  // The registered listener must be present for each of the three colors.
  for(const kind of ['bg','text','accent'])
    assert.equal(typeof fired['hex-'+kind+':input'],'function');
  const saveCounter={count:0};
  const applyCounter={count:0};
  const registered={};
  for(const kind of ['bg','text','accent'])for(const type of ['color-','hex-']){
    const id=type+kind;
    nodes[id].addEventListener=(event,cb)=>{registered[id+':'+event]=cb};
  }
  new Function('deps',
    "const document={getElementById:id=>deps.nodes[id]};" +
    "function saveSettings(){deps.saved.count++}" +
    "function applyCustomColors(){deps.updated.count++}" +
    source
  )({nodes,saved:saveCounter,updated:applyCounter});
  nodes['hex-bg'].value='#aabbcc';
  registered['hex-bg:input']();
  assert.equal(nodes['color-bg'].value,'#aabbcc');
  assert.equal(saveCounter.count,1);
  assert.equal(applyCounter.count,1);
  nodes['hex-bg'].value='not-a-color';
  registered['hex-bg:input']();
  assert.equal(saveCounter.count,1);
  registered['hex-bg:blur']();
  assert.equal(nodes['hex-bg'].value,'#aabbcc');
});

test('GitHub Pages service worker prefers fresh HTML and keeps an offline fallback', () => {
  const sw=fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8');
  assert.ok(sw.includes("const CACHE = 'leaf-lgg-v32'"));
  assert.ok(sw.includes("request.mode === 'navigate'"));
  assert.ok(sw.includes("fetch(request).then(response"));
  assert.ok(sw.includes("caches.match('./editor.html')"));
});

test('fork version matches README, changelog and visible About version', () => {
  const version=JSON.parse(fs.readFileSync(path.join(__dirname,'..','src-tauri','tauri.conf.json'),'utf8')).version;
  const readme=fs.readFileSync(path.join(__dirname,'..','README.md'),'utf8').replace(/\r\n/g, '\n');
  const changelog=fs.readFileSync(path.join(__dirname,'..','CHANGELOG.md'),'utf8');
  assert.ok(html.includes('id="about-current-version">v'+version+'</strong>'));
  assert.ok(html.includes('id="about-star-github"'));
  assert.ok(html.includes('id="about-install-type"'));
  assert.ok(readme.includes('v'+version));
  assert.ok(changelog.includes('v'+version));
  assert.ok(changelog.includes('uncle-jasper/leaf'));
  const marker='const README_CONTENT = '+String.fromCharCode(96);
  const at=html.indexOf(marker)+marker.length;
  const end=html.indexOf(String.fromCharCode(96)+';\n\n// ── Just Write mode',at);
  const embeddedReadme=html.slice(at,end).replace(/\\`/g, '`').replace(/\\\$\{/g, '${');
  // The offline guide shares the public product sections, but uses absolute
  // documentation links so they work in standalone HTML and native builds.
  const sharedStart='## A little more room to think';
  const sharedEnd='\n\nMaintained by ';
  const normalize = value => value.replace(/https:\/\/github\.com\/lgg\/leaf\/blob\/main\//g, '');
  assert.ok(at >= marker.length && end > at);
  assert.ok(embeddedReadme.includes(sharedStart) && readme.includes(sharedStart));
  assert.equal(normalize(embeddedReadme.slice(embeddedReadme.indexOf(sharedStart), embeddedReadme.indexOf(sharedEnd))), readme.slice(readme.indexOf(sharedStart),readme.lastIndexOf('\n---\n')).trimEnd());
  assert.ok(embeddedReadme.includes('v'+version));
  assert.ok(readme.includes('alt="v'+version+'"'));
  assert.ok(html.includes('id="about-dialog-version">v'+version+'</p>'));
  const badge=fs.readFileSync(path.join(__dirname,'..','docs/assets/readme/version.svg'),'utf8');
  assert.ok(badge.includes('>v'+version+'</text>'));
  assert.ok(!embeddedReadme.includes('img.shields.io'), 'Offline help must not reference remote badges');
});

test('mobile markup is minimal, touch accessible and CSS overrides desktop', () => {
  const mobileHtml=html.slice(html.indexOf('<div id="mobile-dock"'),
    html.indexOf('<div id="workspace-warning"'));
  assert.ok(mobileHtml.includes('id="mobile-dock-trigger"'));
  assert.ok(mobileHtml.includes('aria-label="Show editing controls"'));
  for(const id of ['mobile-action-documents','mobile-action-view','mobile-action-save',
    'mobile-action-more','mobile-sheet-overlay','mobile-sheet-close']) {
    assert.ok(mobileHtml.includes('id="'+id+'"'),id);
  }
  for(const id of ['chk-mobile-heading','chk-mobile-status','chk-mobile-autohide','settings-filename'])
    assert.ok(html.includes('id="'+id+'"'),id);
  const css=html.slice(html.indexOf('<style>'),html.indexOf('</style>'));
  const mobileAt=css.indexOf('/* Mobile: the writing surface is the interface.');
  const desktopSettingsAt=css.indexOf('#settings-modal {');
  assert.ok(mobileAt > desktopSettingsAt, 'mobile CSS must override desktop settings');
  assert.ok(css.includes('#header { display: none !important; }'));
  assert.ok(css.includes('#mobile-dock.mobile-visible #mobile-controls'));
  assert.ok(css.includes('body.mobile-show-heading #mobile-document-heading { display: block; }'));
  assert.ok(css.includes('body.mobile-show-status #statusbar:not(.statusbar-empty)'));
  assert.ok(css.includes('env(safe-area-inset-bottom'));
  assert.ok(css.includes('max-width: 1366px'));
  assert.ok(css.includes('min-height: 48px'));
});

test('mobile dock reveals by bottom tap, auto-hides and pauses in a sheet', () => {
  const code=between('// ── Mobile writing mode: no permanent chrome',
    '// ── Progressive Web App installation and offline cache');
  const timers=new Map(), nodes={}, onWindow={}, onDoc={}, onVisual={};
  const makeNode=(id='') => {
    const classes=new Set(), listeners={};
    const node={
      id, style:{setProperty(k,v){this[k]=v}},hidden:false,value:'',textContent:'',checked:false,children:[],
      classList:{
        add:k=>classes.add(k),remove:k=>classes.delete(k),contains:k=>classes.has(k),
        toggle:(k,on)=>{if(on===undefined ? !classes.has(k) : on) classes.add(k);else classes.delete(k)}
      },
      setAttribute(k,v){this[k]=v},
      addEventListener(k,fn){listeners[k]=fn},
      dispatch(k,event={}){return listeners[k]?.(event)},
      appendChild(child){this.children.push(child);return child},
      append(...children){this.children.push(...children)},
      replaceChildren(...children){this.children=children},
      querySelector(sel){return makeNode(sel)},
      focus(){},
      blur(){if(id==='editor') doc.activeElement=null;},
    };
    return node;
  };
  const getNode=id => nodes[id]||(nodes[id]=makeNode(id));
  const body=makeNode('body');
  const editor=makeNode('editor');
  const doc={
    body,activeElement:null,
    getElementById:getNode,
    createElement:tag=>makeNode(tag),
    addEventListener:(name,fn)=>{onDoc[name]=fn},
  };
  const win={
    innerHeight:750,
    matchMedia:()=>({matches:true}),
    visualViewport:{height:750,addEventListener:(name,fn)=>{onVisual[name]=fn}},
    addEventListener:(name,fn)=>{onWindow[name]=fn}
  };
  getNode('chk-mobile-autohide').checked=true;
  getNode('mobile-sheet-overlay').hidden=true;
  getNode('mobile-action-view').querySelector=()=>getNode('mobile-view-label');
  getNode('mobile-dock').classList.remove('mobile-visible');
  let pendingId=0;
  const setTimer=(fn,ms)=>{const id=++pendingId;timers.set(id,{fn,ms});return id};
  const clearTimer=id=>timers.delete(id);
  const setup=
    "const window=deps.win,document=deps.doc,editor=deps.editor;" +
    "let mobileSheetState=null,mobileDockTimer=null,mobileFullViewportHeight=0,mobileKeyboardVisible=false;" +
    "let currentMode='write',activeTabId=1,focusActive=false,justWriteActive=false;" +
    "let tabs=[{id:1,name:'first.md',content:'Hello',dirty:false},{id:2,name:'second.md',content:'Second',dirty:false}];" +
    "const setTimeout=deps.setTimer,clearTimeout=deps.clearTimer;" +
    "function saveSettings(){} function closeTab(){} function saveFile(){}" +
    "function getActiveTab(){return tabs.find(t=>t.id===activeTabId)}" +
    "function switchTab(id){activeTabId=id;} function newTab(){}" +
    "function setMode(mode){currentMode=mode;updateMobileModeButton()}" +
    "function exportAllMarkdown(){} function enterFocus(){} function exitFocus(){}";
  const api=new Function('deps',setup+code+
    ';return {setMobileDockVisible,showMobileSheet,closeMobileSheet,applyMobilePreferences,updateMobileKeyboardVisibility};')({
      win,doc,editor,setTimer,clearTimer
    });
  assert.equal(getNode('mobile-dock').classList.contains('mobile-visible'),false);
  getNode('mobile-dock-trigger').dispatch('click');
  assert.equal(getNode('mobile-dock').classList.contains('mobile-visible'),true);
  assert.equal(getNode('mobile-dock-trigger')['aria-expanded'],'true');
  const job=[...timers.values()].find(x=>x.ms===4200);
  assert.ok(job,'dock should close after idle delay');
  job.fn();
  assert.equal(getNode('mobile-dock').classList.contains('mobile-visible'),false);

  getNode('mobile-dock-trigger').dispatch('click');
  getNode('mobile-action-documents').dispatch('click');
  assert.equal(getNode('mobile-sheet-overlay').hidden,false);
  assert.equal(getNode('mobile-sheet-title').textContent,'Documents');
  assert.equal(getNode('mobile-dock').classList.contains('mobile-visible'),false);
  assert.ok(getNode('mobile-sheet-content').children.length>=3);
  getNode('mobile-sheet-close').dispatch('click');
  assert.equal(getNode('mobile-sheet-overlay').hidden,true);
  getNode('mobile-action-more').dispatch('click');
  assert.equal(getNode('mobile-sheet-title').textContent,'Actions');
  assert.equal(getNode('mobile-sheet-content').children.length,5);
  getNode('mobile-sheet-close').dispatch('click');
  getNode('chk-mobile-autohide').checked=false;
  api.applyMobilePreferences();
  assert.equal(getNode('mobile-dock').classList.contains('mobile-visible'),true);
  assert.equal([...timers.values()].some(x=>x.ms===4200),false);
  doc.activeElement=editor;
  win.visualViewport.height=400;
  onVisual.resize();
  assert.equal(body.classList.contains('mobile-keyboard-open'),true);
  assert.equal(getNode('mobile-dock').classList.contains('mobile-visible'),false);
  assert.equal(getNode('mobile-dock').style['--leaf-keyboard-bottom'],'350px');
  getNode('mobile-dock-trigger').dispatch('click');
  assert.equal(body.classList.contains('mobile-keyboard-open'),false);
  const reveal=[...timers.values()].find(x=>x.ms===180);
  assert.ok(reveal,'tap-to-dismiss should reveal the dock');
  reveal.fn();
  assert.equal(getNode('mobile-dock').classList.contains('mobile-visible'),true);
  win.visualViewport.height=750;
  onVisual.resize();
  assert.equal(body.classList.contains('mobile-keyboard-open'),false);
  assert.equal(getNode('mobile-dock').classList.contains('mobile-visible'),true);
});

test('mobile filename can be edited without desktop filename field visible', () => {
  const listenerMarker="document.getElementById('settings-filename').addEventListener('input', event => {";
  const source=between(listenerMarker,
    "for (const [id, property] of [['settings-tab-label','label']");
  const input={value:'',listener:null,addEventListener(event,fn){this.listener=fn}};
  const desktop={value:'untitled.txt'};
  const tab={id:1,name:'untitled.txt'};
  const elements={'settings-filename':input,'filename-input':desktop};
  let renders=0, saves=0;
  const prefix=
    "const document={getElementById:id=>deps.elements[id]};" +
    "function getActiveTab(){return deps.tab}" +
    "function renderTabs(){deps.renders.count++;deps.elements['settings-filename'].value=deps.tab.name}" +
    "function scheduleWorkspaceSave(){deps.saves.count++}";
  const renderCount={count:0}, saveCount={count:0};
  new Function('deps',prefix+source)(
    {elements,tab,renders:renderCount,saves:saveCount});
  input.value='my-notes.md';
  input.listener({target:input});
  assert.equal(tab.name,'my-notes.md');
  assert.equal(desktop.value,'my-notes.md');
  assert.equal(saveCount.count,1);
  input.value='';
  input.listener({target:input});
  assert.equal(tab.name,'untitled.md');
  assert.equal(input.value,''); // Do not trap users by replacing the field while typing.
  input.value='work.md';
  input.listener({target:input});
  assert.equal(tab.name,'work.md');
  assert.equal(desktop.value,'work.md');
  assert.equal(renderCount.count,3);
});

test('PWA manifest exposes stable app identity, standalone scope and valid icons', () => {
  const m=JSON.parse(fs.readFileSync(path.join(__dirname,'..','leaf.webmanifest'),'utf8'));
  assert.equal(m.id,'./editor.html');
  assert.equal(m.start_url,'./editor.html');
  assert.equal(m.scope,'./');
  assert.equal(m.display,'standalone');
  assert.ok(m.icons.some(icon => icon.sizes==='192x192'));
  assert.ok(m.icons.some(icon => icon.sizes==='512x512'));
});

test('PWA registration and browser install prompt are functional on HTTPS', async () => {
  const marker='// ── Progressive Web App installation and offline cache';
  const pos=js.indexOf(marker);
  assert.ok(pos>0);
  const installSource=js.slice(pos);
  const group={style:{display:'none'}};
  const button={style:{display:'none'}};
  const events={};
  const calls=[];
  const ctx={
    group,button,events,calls,
    navigator:{
      onLine:true,
      serviceWorker:{register:(file,opts)=>{
        calls.push({file,opts});
        return Promise.resolve({update:()=>Promise.resolve()});
      }}
    }
  };
  const globals=
    "const navigator=deps.navigator,location={protocol:'https:',hostname:'lgg.github.io'};" +
    "const document={body:{dataset:deps.bodyDataset||{}},getElementById:id=>id==='btn-install'?deps.button:deps.group};" +
    "const window={__TAURI__:deps.tauri,leafDesktop:deps.leafDesktop,addEventListener:(event,fn)=>{deps.events[event]=fn}};" +
    "const console={warn:()=>{}};";
  const app=new Function('deps',globals+installSource+';return {installPWA};')(ctx);
  assert.equal(typeof events.load,'function');
  events.load();
  await Promise.resolve();await Promise.resolve();
  assert.equal(calls.length,1);
  assert.equal(calls[0].file,'./sw.js');
  assert.equal(calls[0].opts.scope,'./');
  let prevented=false, prompted=false;
  events.beforeinstallprompt({
    preventDefault(){prevented=true},
    async prompt(){prompted=true},
    userChoice:Promise.resolve({outcome:'accepted'})
  });
  assert.equal(prevented,true);
  assert.equal(button.style.display,'');
  await app.installPWA();
  assert.equal(prompted,true);
  assert.equal(button.style.display,'none');
  events.appinstalled();
  assert.equal(group.style.display,'none');
});

test('portable and installed native desktop suppress browser PWA install events', async () => {
  const marker='// ── Progressive Web App installation and offline cache';
  const source=js.slice(js.indexOf(marker));
  for(const desktop of [
    {bodyDataset:{leafDesktop:'true'}}, // stable staging marker, even before Tauri JS appears
    {tauri:{core:{}}},                   // fallback detection for native runtime
    {leafDesktop:{}}                     // fallback after desktop bridge initialization
  ]) {
    const events={},group={style:{display:'none'}},button={style:{display:'none'}};
    let registered=0, prompted=0, prevented=0;
    const deps={...desktop,events,group,button,navigator:{
      onLine:true,
      serviceWorker:{register:()=>{registered++;return Promise.resolve({update:()=>Promise.resolve()})}}
    }};
    const env=
      "const navigator=deps.navigator,location={protocol:'https:',hostname:'example.test'};" +
      "const document={body:{dataset:deps.bodyDataset||{}},getElementById:id=>id==='btn-install'?deps.button:deps.group};" +
      "const window={__TAURI__:deps.tauri,leafDesktop:deps.leafDesktop,addEventListener:(event,fn)=>{deps.events[event]=fn}};" +
      "const console={warn:()=>{}};";
    const api=new Function('deps',env+source+';return {installPWA,setLeafInstallVisible};')(deps);
    // WebView2 might send an install event even when the executable is portable.
    events.beforeinstallprompt({
      preventDefault(){prevented++},
      prompt(){prompted++;return Promise.resolve()},
      userChoice:Promise.resolve({outcome:'accepted'})
    });
    assert.equal(prevented,1);
    assert.equal(button.style.display,'none');
    assert.equal(group.style.display,'none');
    api.setLeafInstallVisible(true); // even other callers cannot reveal it
    assert.equal(button.style.display,'none');
    assert.equal(group.style.display,'none');
    await api.installPWA();
    assert.equal(prompted,0);
    // Native marker and Tauri runtime block service-worker registration;
    // an already-loaded native bridge also remains a display-only blocker.
    if (desktop.tauri) assert.equal(typeof events.load,'undefined');
    if (desktop.bodyDataset) assert.equal(registered,0);
  }
});

test('preferences, independent tab names, input edits and recovery are wired', () => {
  assert.ok(html.includes('id="settings-tab-label"'));
  assert.ok(html.includes('id="settings-browser-title"'));
  assert.ok(html.includes('id="btn-recover-workspace"'));
  assert.ok(html.includes('id="btn-export-all"'));
  assert.ok(js.includes("showWords:    document.getElementById('chk-show-words').checked"));
  assert.ok(js.includes("showPlaceholder: document.getElementById('chk-show-placeholder').checked"));
  assert.ok(js.includes('if (s.showWords === false)'));
  assert.ok(js.includes('if (s.showPlaceholder === false)'));
  assert.ok(js.includes("if (s.font) {"));
  assert.ok(js.includes("editor.addEventListener('input', noteEditorEdit)"));
  assert.ok(js.includes("window.addEventListener('pagehide', persistWorkspace)"));
  assert.ok(js.includes("initializeBrowserWorkspace();"));
});


test('About action links precede repository credits, with Dan coffee inline', () => {
  const section=html.split('id="settings-panel-about"')[1].split('<!-- About Modal -->')[0];
  const heading=section.indexOf('>Repositories</h4>');
  const actions=section.indexOf('class="settings-about-actions"');
  const fork=section.indexOf('Fork maintained by');
  const original=section.indexOf('Original Leaf by Dan');
  const coffee=section.indexOf('>buy Dan a coffee</a>');
  assert.ok(heading>=0 && heading<actions && actions<fork && fork<original && original<coffee);
  assert.match(section, /<p class="settings-about-repo">Original Leaf by Dan · [^\n]*buy Dan a coffee<\/a><\/p>/);
  assert.ok(section.includes('class="settings-about-coffee"'));
  assert.ok(html.includes('.settings-about-coffee { white-space:nowrap; }'));
  assert.equal((section.match(/buy Dan a coffee/g)||[]).length,1);
});

test('Settings About has accessible credits, edition, Star link and dismissible popup', () => {
  const settings=html.split('id="settings-panel-about"')[1].split('<!-- About Modal -->')[0];
  const popup=html.split('<!-- About Modal -->')[1].split('<script>')[0];
  assert.ok(settings.includes('href="https://github.com/lgg/leaf"'));
  assert.ok(settings.includes('href="https://github.com/uncle-jasper/leaf"'));
  assert.ok(settings.includes('id="about-star-github"'));
  assert.ok(settings.includes('id="about-install-type"'));
  assert.ok(settings.includes('id="chk-about-show-startup"'));
  const originalRepo=settings.indexOf('Original Leaf by Dan');
  const coffee=settings.indexOf('>buy Dan a coffee</a>');
  assert.ok(originalRepo>=0 && coffee>originalRepo, 'support link belongs beside original repository');
  assert.ok(coffee-originalRepo<500, 'support link is at repository level');
  assert.ok(settings.includes('href="https://buymeacoffee.com/dandanmian"'));
  assert.ok(!settings.includes('☕'), 'support link has no icon');
  assert.ok(!popup.includes('buy Dan a coffee') && !popup.includes('buy me a coffee'));
  assert.ok(settings.includes('Show welcome window when Leaf starts'));
  assert.ok(settings.includes('The welcome window can always be opened manually'));
  for (const token of ['id="about-dialog-version"','id="about-dialog-install-type"',
      'original repository','fork repository','Windows downloads &amp; release notes',
      '☆ Star on GitHub']) {
    assert.ok(popup.includes(token), token);
  }
  assert.ok(popup.includes('id="chk-about-dont-show"'));
  assert.ok(js.includes("document.getElementById('btn-about').addEventListener('click',showAboutDialog)"));
  assert.ok(js.includes("window.addEventListener('load', () => {"));
  assert.ok(js.includes("setAboutStartupEnabled(!event.target.checked)"));
  assert.ok(js.includes("selectSettingsTab('about')"));
  assert.ok(js.includes("location.protocol==='file:'"));
  assert.ok(js.includes("display-mode: standalone"));
  assert.ok(!html.includes('style="font-size:11px; color:var(--accent); opacity:0.7;'));
});

test('About link color preserves theme and meets 4.5:1 contrast for every preset or custom palette', () => {
  const fn=between('function aboutRgb(hex) {','function refreshAboutEdition() {');
  const values={};
  let theme={surface:'#141414',accent:'#444444',text:'#d8d8d8'};
  const root={style:{setProperty:(key,value)=>{values[key]=value;}}};
  const document={documentElement:root,getElementById:()=>({})};
  const methods=new Function('getComputedStyle','document',fn+
    ';return {updateAboutLinkColor,aboutRgb,aboutContrast};')(
      ()=>({getPropertyValue:key=>theme[key.slice(2)]}),document);
  const palettes=[
    ['#141414','#444444','#d8d8d8'],
    ['#000000','#606060','#c8c8c8'],
    ['#0f0f0f','#0a5c0a','#22cc22'],
    ['#ede8de','#8b6e4e','#2c2416'],
    ['#f5f7fa','#4a6080','#1a1d23'],
    ['#000000','#0000ff','#c0c0c0'],
    ['#eeeeee','#eeeeee','#222222'],
    ['#030303','#030303','#080808']
  ];
  for(const [surface,accent,text] of palettes) {
    theme={surface,accent,text};
    methods.updateAboutLinkColor();
    const ratio=methods.aboutContrast(methods.aboutRgb(values['--about-link']),methods.aboutRgb(surface));
    assert.ok(ratio>=4.49, 'unreadable link on '+surface+': '+ratio);
    assert.ok(values['--about-star-text']==='#ffffff'||values['--about-star-text']==='#000000');
  }
});

test('About offers desktop releases without adding a native runtime to web', () => {
  assert.ok(html.includes('href="https://github.com/lgg/leaf/releases"'));
  assert.ok(html.includes('Windows releases'));
  assert.ok(html.includes('if (window.leafDesktop) return window.leafDesktop.save()'));
  assert.ok(html.includes('if (window.leafDesktop) return window.leafDesktop.open()'));
  assert.ok(html.includes("if (!answer && !confirm('Discard unsaved changes in"));
  assert.ok(html.includes("!confirm('Discard unsaved changes in"));
});

function markdownSafetyMethods() {
  const source = html; // Shared top-level editor source; no undefined test root.
  const start = source.indexOf('function markdownAttr(');
  const end = source.indexOf('function renderPreview()', start);
  assert.ok(start >= 0 && end > start, 'Markdown parser source section must exist');
  return new Function(source.slice(start, end) +
    '; return {markdownTarget, parseMarkdown};')();
}

const blockedPreviewUrls = [
  ['embedded-newline', 'java' + String.fromCharCode(10) + 'script:1'],
  ['embedded-tab', 'java' + String.fromCharCode(9) + 'script:1'],
  ['embedded-NUL', 'ja' + String.fromCharCode(0) + 'vascript:1'],
  ['embedded-CR', 'javascript' + String.fromCharCode(13) + ':1'],
  ['javascript', 'javascript:1'],
  ['data', 'data:text/html,1'],
  ['vbscript', 'vbscript:1']
];
for (const [caseName, url] of blockedPreviewUrls) {
  test('Markdown preview blocks unsafe URL: ' + caseName, () => {
    const methods = markdownSafetyMethods();
    assert.equal(methods.markdownTarget(url, false), '#');
    assert.equal(methods.markdownTarget(url, true), '#');
    assert.match(methods.parseMarkdown('[click](' + url + ')'), /href="#"/);
  });
}
test('Markdown preview preserves safe absolute and relative URLs', () => {
  const methods = markdownSafetyMethods();
  for (const url of ['https://example.org', 'mailto:editor@example.org', 'relative/note.md', '#section']) {
    assert.equal(methods.markdownTarget(url, false), url);
  }
  assert.equal(methods.markdownTarget('mailto:editor@example.org', true), '#');
});

test('Markdown link and image URL schemes cannot be made executable in preview', () => {
  const start = js.indexOf('function markdownAttr(');
  const end = js.indexOf('function renderPreview()', start);
  assert.ok(start >= 0 && end > start);
  const {markdownTarget, parseMarkdown} = new Function(js.slice(start,end) +
    ';return {markdownTarget,parseMarkdown};')();
  const forbidden = [
    'javascript:alert(1)', 'data:text/html,hello', 'vbscript:1',
    'java' + String.fromCharCode(10) + 'script:alert(1)',
    'ja' + String.fromCharCode(0) + 'vascript:alert(1)',
    'java' + String.fromCharCode(9) + 'script:alert(1)'
  ];
  for (const url of forbidden) {
    assert.equal(markdownTarget(url, false), '#');
    assert.equal(markdownTarget(url, true), '#');
    assert.match(parseMarkdown('[test](' + url + ')'), /href="#"/);
  }
  assert.equal(markdownTarget('https://example.org', false), 'https://example.org');
  assert.equal(markdownTarget('mailto:writer@example.org', false), 'mailto:writer@example.org');
  assert.equal(markdownTarget('mailto:writer@example.org', true), '#');
  assert.equal(markdownTarget('./notes.md', false), './notes.md');
  assert.match(parseMarkdown('[safe](https://example.org)'), /rel="noopener noreferrer"/);
  assert.match(parseMarkdown('![alt" onerror="alert(1)](https://example.org/x.png)'), /alt="alt&quot; onerror=&quot;alert\(1\)"/);
});

test('closing a web tab cannot lose edits made while its Save dialog was pending', async () => {
  const start = js.indexOf('async function closeTab(');
  const end = js.indexOf("\ndocument.getElementById('btn-new-tab')", start);
  assert.ok(start >= 0 && end > start);
  const method = js.slice(start, end);
  const tabs = [{id:1,name:'draft.md',content:'new unsaved edit',dirty:true}];
  const harness = new Function('tabs','confirm','switchTab','saveFile','workspaceNotice',
    'let activeTabId=1; let isDirty=true; ' + method +
    '; return {closeTab, getTabs:()=>tabs};')(
      tabs, () => true, () => {}, async () => true, () => {}
    );
  await harness.closeTab(1);
  assert.equal(harness.getTabs().length, 1);
  assert.equal(harness.getTabs()[0].content, 'new unsaved edit');
});

test('Cancel on the discard prompt retains a dirty browser document', async () => {
  const start = js.indexOf('async function closeTab(');
  const end = js.indexOf("\ndocument.getElementById('btn-new-tab')", start);
  const method = js.slice(start, end);
  const openTabs = [{id:1,name:'important.md',content:'valuable draft',dirty:true}];
  let prompts = 0;
  const harness = new Function('tabs','confirm','switchTab','saveFile','workspaceNotice',
    'let activeTabId=1; let isDirty=true; ' + method +
    '; return {closeTab,getTabs:()=>tabs};')(
      openTabs, () => { prompts++; return false; }, () => {}, async () => true, () => {}
    );
  await harness.closeTab(1);
  assert.equal(prompts, 2);
  assert.equal(harness.getTabs().length, 1);
  assert.equal(harness.getTabs()[0].content, 'valuable draft');
});


test('file chooser uses the themed button and native WebView picker is hidden', () => {
  assert.match(html, /id="btn-open"[^>]*>⬆ choose file<\/button>/);
  assert.match(html, /id="file-open"[^>]*hidden[^>]*aria-hidden="true"/);
  assert.match(html, /#file-open\[hidden\] \{ display: none !important; \}/);
  assert.ok(js.includes("document.getElementById('file-open').click()"));
  assert.ok(js.includes("if (window.leafDesktop) return window.leafDesktop.open()"));
});

test('font sizes use positive integers with no 128px input cap', () => {
  const start = js.indexOf('function parseFontSize(');
  const end = js.indexOf('function applyFontSize(', start);
  assert.ok(start > 0 && end > start);
  const parse = new Function(js.slice(start,end) + 'return parseFontSize;')();
  for (const value of ['1','6','18','128','129','1000','65536']) assert.equal(parse(value),Number(value));
  for (const value of ['', '0','-1','abc','12.5','1e3','Infinity','9007199254740992']) assert.equal(parse(value),null);
  assert.ok(html.includes('id="settings-font-size-slider" type="range" min="6" max="128"'));
  assert.ok(html.includes('id="settings-font-size-save"'));
  assert.ok(html.includes('id="settings-font-size-input" type="text"'));
  assert.ok(js.includes('String(Math.max(6, Math.min(128, size)))'));
  assert.ok(js.includes('fontSize:     String(appliedFontSize)'));
  assert.ok(js.includes('if (s.fontSize !== undefined) applyFontSize(s.fontSize, false)'));
  assert.ok(!html.includes('settings-font-size-select'));
});

test('focus-mode top bar auto-hide is saved independently and reveals document tabs', () => {
  assert.ok(html.includes('id="chk-focus-header-autohide"'));
  assert.ok(html.includes('body.focus-mode.focus-header-autohide #header'));
  assert.ok(html.includes('body.focus-mode.focus-header-autohide.toolbar-peek #header'));
  assert.ok(html.includes('body.focus-mode #tab-bar, body.focus-mode.tabbar-faded #tab-bar { display: flex;'));
  assert.ok(!html.includes('body.focus-mode #tab-bar { display: none; }'));
  assert.ok(js.includes('focusHeaderAutohide: focusHeaderAutohideEnabled'));
  assert.ok(js.includes('if (s.focusHeaderAutohide === true)'));
  assert.ok(js.includes('if (inFocus && focusHeaderAutohideEnabled)'));
  assert.ok(js.includes("document.getElementById('header').addEventListener('mouseleave'"));
});


test('six tabbed settings pages separate editor and interface typography', () => {
  const modal = html.split('<!-- Settings Modal -->')[1].split('<!-- About Modal -->')[0];
  const appearance = modal.split('id="settings-panel-appearance"')[1].split('id="settings-panel-status"')[0];
  const editor = modal.split('id="settings-panel-editor"')[1].split('id="settings-panel-mobile"')[0];
  for(const tab of ['document','appearance','status','editor','mobile','about']) {
    assert.ok(modal.includes('id="settings-tab-'+tab+'"'));
    assert.ok(modal.includes('role="tabpanel" aria-labelledby="settings-tab-'+tab+'"'));
  }
  assert.ok(modal.includes('role="tablist"'));
  assert.ok(appearance.indexOf('id="chk-focus-header-autohide"') < appearance.indexOf('theme &amp; colors'));
  assert.ok(appearance.includes('settings-ui-font-select'));
  assert.ok(appearance.includes('settings-ui-font-size-input'));
  assert.ok(appearance.includes('settings-ui-font-size-save'));
  assert.ok(appearance.includes('settings-ui-font-size-slider" type="range" min="6" max="128"'));
  assert.ok(!appearance.includes('id="settings-font-select"'));
  assert.ok(editor.includes('id="settings-font-select"'));
  assert.ok(editor.includes('id="settings-font-size-input"'));
  assert.ok(editor.includes('id="settings-font-size-save"'));
  assert.ok(!editor.includes('settings-ui-font-select'));
  const uiController = html.slice(html.indexOf('function applyUiFontSize('), html.indexOf('function commitUiFontSize('));
  assert.ok(uiController.includes("'--ui-font-size'"));
  assert.ok(uiController.includes('Math.max(6, Math.min(128, size))'));
  assert.ok(html.includes('uiFontSize:   String(appliedUiFontSize)'));
  assert.ok(html.includes('if (s.uiFontSize !== undefined) applyUiFontSize(s.uiFontSize, false)'));
});


test('Markdown preview escapes raw HTML and blocks unsafe target schemes', () => {
  const source = between('function markdownAttr(value) {', 'function renderPreview');
  const {parseMarkdown, markdownTarget} = new Function(source +
    ';return {parseMarkdown,markdownTarget};')();
  assert.equal(markdownTarget('javascript:alert(1)',false), '#');
  assert.equal(markdownTarget('file:///C:/example.md',false), '#');
  assert.equal(markdownTarget('data:text/html,evil',true), '#');
  assert.equal(markdownTarget('mailto:team@example.com',true), '#');
  assert.equal(markdownTarget('mailto:team@example.com',false),'mailto:team@example.com');
  assert.equal(markdownTarget('https://example.com/a',false),'https://example.com/a');
  const raw = parseMarkdown('<img src=x onerror=alert(1)>');
  assert.ok(raw.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!raw.includes('<img src=x'));
  const unsafe = parseMarkdown('[click](javascript:alert(1))');
  assert.ok(unsafe.includes('href="#"'));
  assert.ok(!unsafe.includes('href="javascript:'));
  const image = parseMarkdown('![pic](file:///C:/private-file.md)');
  assert.ok(image.includes('src="#"'));
  assert.ok(!image.includes('src="file:'));
  const quoted = parseMarkdown('[click](https://example.com/" onclick="bad)');
  assert.ok(quoted.includes('&quot;'));
  assert.ok(!quoted.includes('" onclick="'));
});

test('document split layout is bounded, unique, and preserves tabs when moving or resizing', () => {
  const source=between('const MAX_DOCUMENT_SPLITS = 4;', '// ── Document split controller');
  const {reconcileDocumentSplits,placeDocumentSplit,resizeDocumentSplitWeights}=
    new Function(source+';return {reconcileDocumentSplits,placeDocumentSplit,resizeDocumentSplitWeights};')();
  assert.deepEqual(reconcileDocumentSplits([], [1,2], 1, null),[1]);
  assert.deepEqual(reconcileDocumentSplits([1,1,2,3,4,5], [1,2,3,4,5], 4, 1),[1,2,3,4]);
  assert.deepEqual(reconcileDocumentSplits([1,2,3], [1,3,4], 4, 3),[1,4]);
  assert.deepEqual(reconcileDocumentSplits([1,2,3], [1,2,3,4], 4, 2),[1,4,3]);
  assert.deepEqual(placeDocumentSplit([1],2,1,null),[1,2]);
  assert.deepEqual(placeDocumentSplit([1,2],3,1,'left'),[3,1,2]);
  assert.deepEqual(placeDocumentSplit([1,2,3],4,2,'right'),[1,2,4,3]);
  assert.deepEqual(placeDocumentSplit([1,2,3,4],5,2,'right'),[1,5,3,4]);
  assert.deepEqual(placeDocumentSplit([1,2,3],3,1,null),[3,2,1]);
  assert.deepEqual(placeDocumentSplit([1,2,3],4,2,null),[1,4,3]);
  assert.deepEqual(placeDocumentSplit([1,2],1,1,null),[1,2]);
  assert.deepEqual(resizeDocumentSplitWeights([1,1,1],0,.5,.2),[1.5,.5,1]);
  assert.deepEqual(resizeDocumentSplitWeights([1,1,1],1,-5,.25),[1,.25,1.75]);
  assert.deepEqual(resizeDocumentSplitWeights([1,1],0,5,.25),[1.75,.25]);
});
test('document splits retain canonical editor and expose resize and tab actions', () => {
  assert.match(js,/function renderDocumentSplits\(\)/);
  assert.match(js,/node\.readOnly=true/);
  assert.match(js,/activateDocumentSplitMirror/);
  assert.match(js,/Remove from split view/);
  assert.match(js,/Exit split view/);
  assert.match(js,/setPointerCapture\(id\)/);
  assert.match(js,/function saveActiveTabState\(\)[\s\S]*?rememberDocumentSplitPosition\(\);[\s\S]*?tab\.content = editor\.value/);
  assert.match(html,/\.document-split-divider/);
});

test('split controller activates the real editor, preserves drafts and cursor, and never closes a tab when removing a view', () => {
  const controller=between('const MAX_DOCUMENT_SPLITS = 4;', 'function renderTabs() {');
  const scrollHelpers=between('function scrollExtent(', 'function makeDocumentScrollGuard(');
  const saveAndSwitch=between('function saveActiveTabState() {','function newTab() {');
  class Node {
    constructor(){
      this.children=[]; this.dataset={}; this.style={}; this.events={}; this.classes=new Set();
      this.classList={toggle:(name,on)=>on?this.classes.add(name):this.classes.delete(name),
        add:name=>this.classes.add(name),remove:name=>this.classes.delete(name)};
      this.value='';this.selectionStart=0;this.selectionEnd=0;this.selectionDirection='none';
      this.scrollTop=0;this.scrollLeft=0;this.isConnected=true;
    }
    get firstElementChild(){return this.children[0];}
    appendChild(n){this.children.push(n);n.parentElement=this;return n;}
    append(...nodes){nodes.forEach(n=>this.appendChild(n));}
    insertBefore(n,before){this.children.splice(this.children.indexOf(before),0,n);n.parentElement=this;}
    remove(){this.isConnected=false;if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(n=>n!==this);}
    setAttribute(){}
    addEventListener(type,cb){(this.events[type]??=[]).push(cb);}
    removeEventListener(type,cb){this.events[type]=(this.events[type]||[]).filter(fn=>fn!==cb);}
    setPointerCapture(id){this.capture=id;}
    hasPointerCapture(id){return this.capture===id;}
    releasePointerCapture(id){if(this.capture===id)this.capture=null;}
    emit(type,event={}){for(const cb of [...(this.events[type]||[])])cb({type,...event});}
    setSelectionRange(start,end,direction){this.selectionStart=start;this.selectionEnd=end;this.selectionDirection=direction;}
    focus(){}
  }
  const main=new Node(),scroll=new Node(),editor=new Node(),filename=new Node();
  main.clientWidth=1000;main.appendChild(scroll);scroll.appendChild(editor);
  const document={getElementById:id=>({main,'editor-scroll':scroll,'filename-input':filename}[id]),
    createElement:()=>new Node(),querySelectorAll:()=>[],addEventListener(){}};
  const window={addEventListener(){}};
  const documents=Array.from({length:5},(_,i)=>({id:i+1,name:'file'+(i+1)+'.md',content:'content '+(i+1),dirty:false,handle:null}));
  editor.value=documents[0].content;filename.value=documents[0].name;
  const harness=new Function('document','window','editor','tabs',
    "let activeTabId=1,nextTabId=6,currentMode='write',justWriteActive=false,isDirty=false,fileHandle=null,lastSavedContent='',lastScrolledPane='editor';"+
    "function getActiveTab(){return tabs.find(t=>t.id===activeTabId)} function isLeafMobile(){return false}function recordDocumentEdit(){}function documentTextIsDirty(){return true}"+
    "function seedMilestones(){} function updateStats(){} function renderPreview(){} function scheduleWorkspaceSave(){}"+
    "function updateCursor(){} function updateSelection(){} function renderTabs(){renderDocumentSplits()}"+
    "function setMode(mode){currentMode=mode;renderDocumentSplits()}"+
    scrollHelpers+controller+saveAndSwitch+
    ";return {openDocumentSplit,removeDocumentSplit,exitDocumentSplits,moveDocumentSplit,switchTab,setMode,renderDocumentSplits,"+
    "state:()=>({ids:documentSplitIds.slice(),active:activeTabId,mirrors:documentSplitMirrors,weights:documentSplitWeights.slice(),dividers:documentSplitDividers.slice(),resizing:!!documentSplitResize}),"+
    "dirty:()=>{isDirty=true}};")(document,window,editor,documents);
  harness.renderDocumentSplits();
  for(const id of [2,3,4,5])harness.openDocumentSplit(id);
  assert.deepEqual(harness.state().ids,[1,2,3,4]);
  assert.equal(harness.state().active,4);
  assert.equal(harness.state().mirrors.size,3);
  editor.value='unsaved fourth';harness.dirty();editor.setSelectionRange(3,5,'forward');editor.scrollTop=23;
  const first=harness.state().mirrors.get(1).node;
  first.setSelectionRange(1,3,'forward');first.scrollTop=17;first.emit('pointerdown');first.emit('click');
  assert.equal(harness.state().active,1);
  assert.equal(editor.value,'content 1');
  assert.equal(editor.selectionStart,1);
  assert.equal(editor.scrollTop,17);
  assert.equal(documents[3].content,'unsaved fourth');
  assert.equal(documents[3].dirty,true);
  const fourth=harness.state().mirrors.get(4).node;
  fourth.setSelectionRange(2,6,'backward');fourth.scrollTop=31;
  harness.switchTab(4);
  assert.equal(editor.value,'unsaved fourth');
  assert.equal(editor.selectionStart,2);
  assert.equal(editor.selectionEnd,6);
  assert.equal(editor.selectionDirection,'backward');
  assert.equal(editor.scrollTop,31);
  const divider=harness.state().dividers[0];
  divider.emit('pointerdown',{button:0,isPrimary:true,pointerId:8,clientX:240,preventDefault(){}});
  assert.equal(harness.state().resizing,true);
  divider.emit('pointermove',{pointerId:8,clientX:280});
  const resized=harness.state().weights;
  assert.ok(resized[0]>resized[1]);
  harness.moveDocumentSplit(4,1,null);
  assert.equal(harness.state().resizing,false);
  assert.equal(divider.capture,null);
  divider.emit('pointermove',{pointerId:8,clientX:800});
  assert.deepEqual(harness.state().weights,resized);
  assert.deepEqual(harness.state().ids,[4,2,3,1]);
  harness.removeDocumentSplit(4);
  assert.equal(documents.length,5);
  assert.deepEqual(harness.state().ids,[2,3,1]);
  harness.setMode('preview');
  assert.equal(harness.state().mirrors.size,0);
  harness.setMode('write');
  assert.equal(harness.state().mirrors.size,2);
  harness.exitDocumentSplits();
  assert.equal(harness.state().mirrors.size,0);
  assert.equal(documents[3].content,'unsaved fourth');
  assert.equal(documents.length,5);
});

test('split position resets when a document has no saved cursor and hidden views preserve selection', () => {
  const source=between('function captureDocumentSplitPosition(', 'function rememberDocumentSplitPosition(');
  const scroll=between('function scrollExtent(', 'function makeDocumentScrollGuard(');
  const {restoreDocumentSplitPosition}=new Function(scroll+source+';return {restoreDocumentSplitPosition};')();
  const node={scrollTop:99,scrollLeft:10,setSelectionRange(a,b,d){this.selection=[a,b,d]}};
  restoreDocumentSplitPosition(node,null);
  assert.deepEqual(node.selection,[0,0,'none']);
  assert.equal(node.scrollTop,0);
  assert.equal(node.scrollLeft,0);
});
test('web open never reuses a dirty blank, a real file or readonly help', () => {
  const code=between('function showWebDocument(', 'async function openFileWithHandle(');
  for(const props of [{dirty:true},{handle:{}},{readonly:true},{content:'   '},{webOpened:true},{webSavePending:true},{name:'named-empty.md'},{}]){
    const first={id:1,name:props.name||'untitled.txt',content:props.content||'',dirty:!!props.dirty,handle:props.handle||null,readonly:!!props.readonly,webOpened:!!props.webOpened,webSavePending:!!props.webSavePending};
    const docs=[first],editor={value:first.content},filename={value:first.name};
    const fn=new Function('tabs','editor','filename',
      "let active=tabs[0],isDirty=active.dirty,fileHandle=active.handle,currentMode='write';"+
      "const documentSplitPositions=new Map();const document={getElementById:()=>filename};"+
      "function getActiveTab(){return active}function newTab(){active={id:2};tabs.push(active)}"+
      "function restoreActiveDocumentPosition(){}function seedMilestones(){}function markClean(){isDirty=false}"+
      "function updateStats(){}function updateCursor(){}function updateSelection(){}function renderTabs(){}"+
      code+";return showWebDocument;")(docs,editor,filename);
    fn('opened.md','new\r\ntext\rline',null);
    const protectedDoc=!!(props.dirty||props.handle||props.readonly||props.content||props.webOpened||props.webSavePending||props.name);
    assert.equal(docs.length,protectedDoc?2:1);
    if(protectedDoc)assert.equal(first.name,props.name||'untitled.txt');
    assert.equal(docs[docs.length-1].content,'new\ntext\nline');
    assert.equal(editor.readOnly,false);
  }
});

test('late save completion cannot mark a recovered tab with a reused ID as saved', () => {
  const code=between('function finishDocumentSave(', 'async function saveFile()');
  const original={id:1,name:'original.md',content:'original',dirty:true};
  const recovered={id:1,name:'recovered.md',content:'recovered',dirty:true};
  const finish=new Function('tabs',
    "let activeTabId=1;"+code+";return finishDocumentSave;")([recovered]);
  finish(1,'original',null,'original.md',original);
  assert.equal(recovered.name,'recovered.md');
  assert.equal(recovered.dirty,true);
  assert.equal(recovered.content,'recovered');
});

test('native system font values quote special characters and reject CSS/control injection', () => {
  const source=between('function isNativeFontHost()', 'function systemFontGroup(');
  const api=new Function(source+';return {nativeFontValue,nativeFontFamily,editorFontWeight};')();
  for(const name of ['Cascadia Code','日本語','A, B','Quote " Font',"O'Font",'Back\\Slash','iAWriter test']){
    const value=api.nativeFontValue(name);
    assert.equal(api.nativeFontFamily(value),name);
    assert.equal(api.editorFontWeight(value),'400');
  }
  assert.equal(api.editorFontWeight("'iAWriterMonoS', monospace"),'700');
  for(const name of ['', '   ', null, 'a\nb','x'.repeat(513)])assert.equal(api.nativeFontValue(name),null);
  for(const value of ['Arial, Helvetica, sans-serif','"A", serif','"A"; color: red, sans-serif','"A\\u000a", sans-serif'])
    assert.equal(api.nativeFontFamily(value),null);
});
test('native font selectors preserve saved choices across startup, refresh and missing fonts; web stays fixed', () => {
  const source=between('function isNativeFontHost()', 'function loadSettings()');
  function node(tag){
    return {tag,dataset:{},children:[],value:'',label:'',textContent:'',hidden:false,
      appendChild(child){this.children.push(child);return child;},
      replaceChildren(fragment){this.children=fragment.children.slice();},
      querySelector(){return this.children.find(x=>x.tag==='optgroup')||null;},
      get options(){return this.children.flatMap(x=>x.tag==='optgroup'?x.children:[x]);}};
  }
  const selects={};
  for(const id of ['settings-font-select','settings-ui-font-select']){
    const select=node('select'),preset=node('option');
    preset.value="'JetBrains Mono', monospace";preset.textContent='JetBrains Mono';
    select.appendChild(preset);select.value=preset.value;selects[id]=select;
  }
  const values={};
  const document={body:{dataset:{}},documentElement:{style:{setProperty:(key,value)=>{values[key]=value;}}},
    createElement:node,createDocumentFragment:()=>node('fragment'),getElementById:id=>selects[id]};
  const window={__TAURI__:{core:{invoke(){}}}};
  const api=new Function('document','window',source+';return {nativeFontValue,applySavedFontChoice,updateSystemFontOptions};')(document,window);
  const editor=selects['settings-font-select'],ui=selects['settings-ui-font-select'];
  const saved=api.nativeFontValue('Fira Code');
  assert.equal(api.applySavedFontChoice(editor,saved,'--editor-font'),false);
  assert.equal(api.updateSystemFontOptions(['Fira Code']),0);
  assert.equal(editor.options.length,1);
  document.body.dataset.leafDesktop='true';
  assert.equal(api.applySavedFontChoice(editor,saved,'--editor-font'),true);
  assert.equal(editor.value,saved);
  assert.equal(values['--editor-font'],saved);
  assert.equal(api.updateSystemFontOptions(['Arial','Fira Code','fira code','Noto Sans 日本語','']),3);
  assert.equal(editor.options.length,4);
  assert.equal(ui.options.length,4);
  assert.equal(editor.value,saved);
  assert.equal(ui.value,"'JetBrains Mono', monospace");
  const second=api.nativeFontValue('Arial');
  assert.equal(api.applySavedFontChoice(ui,second,'--ui-font'),true);
  assert.equal(api.updateSystemFontOptions(['Noto Sans 日本語','fira CODE']),2);
  assert.equal(editor.value,saved);
  assert.equal(ui.value,second);
  assert.ok(ui.options.some(option=>option.value===second&&option.textContent.includes('not installed')));
  assert.equal(values['--ui-font'],second);
  assert.equal(api.updateSystemFontOptions(['Arial','Fira Code']),2);
  assert.ok(ui.options.some(option=>option.value===second&&option.textContent==='Arial'));
  assert.equal(ui.options.filter(option=>option.value===second).length,1);
  api.applySavedFontChoice(ui,"'JetBrains Mono', monospace",'--ui-font');
  api.applySavedFontChoice(editor,"'JetBrains Mono', monospace",'--editor-font');
  api.updateSystemFontOptions([]);
  assert.equal(ui.querySelector().hidden,true);
  api.applySavedFontChoice(ui,second,'--ui-font');
  assert.equal(ui.querySelector().hidden,false);
  assert.equal(ui.value,second);
});

test('split resizing preserves total weights and feasible pixel minimum after window shrink', () => {
  const code=between('function normalizeDocumentSplitWeights(', 'function updateDocumentSplitWidths(');
  const normalize=new Function(code+';return normalizeDocumentSplitWeights;')();
  for(const width of [2000,801,500,300]){
    const input=[0.1,0.2,0.3,3.4],output=normalize(input,width);
    const total=output.reduce((a,b)=>a+b,0);
    assert.ok(Math.abs(total-4)<1e-8);
    assert.ok(output.every(w=>w*width/total>=Math.min(100,width/4)-1e-8));
    assert.deepEqual(input,[0.1,0.2,0.3,3.4]);
  }
});
test('readonly Markdown help and IME composition are protected from formatting shortcuts', () => {
  assert.ok(js.includes("function wrapSelection(before, after) {\n  if(editor.readOnly)return;"));
  assert.ok(js.includes("if(e.isComposing||e.keyCode===229||editor.readOnly)return;"));
});
test('native font picker rejects unpaired UTF-16 surrogates', () => {
  const code=between('function nativeFontValue(', 'function nativeFontFamily(');
  const value=new Function(code+';return nativeFontValue;')();
  assert.equal(value('\ud800'),null);
  assert.equal(value('Font \udfff'),null);
  assert.ok(value('Font 😀'));
});

test('deferred scroll restoration is bound to the exact tab, mode and generation', () => {
  const code=between('function scrollExtent(', 'function setMode(');
  const api=new Function(code+";let documentScrollRevision=1,currentMode='split',tab={id:1};function getActiveTab(){return tab}"+
    ";return {applyScrollPct,makeDocumentScrollGuard,getTab:()=>tab,change:()=>{documentScrollRevision++},replace:()=>{tab={id:1}}};")();
  const el={scrollHeight:1000,clientHeight:100,scrollTop:0};
  const guard=api.makeDocumentScrollGuard(1,api.getTab(),'split');
  api.applyScrollPct(el,.5,guard);assert.equal(el.scrollTop,450);
  api.change();api.applyScrollPct(el,.9,guard);assert.equal(el.scrollTop,450);
  const next=api.makeDocumentScrollGuard(2,api.getTab(),'split');
  api.replace();api.applyScrollPct(el,0,next);assert.equal(el.scrollTop,450);
  api.applyScrollPct(el,3);assert.equal(el.scrollTop,900);
});
test('web saves reject overlapping operations on the same tab and release the guard after cancellation', async () => {
  const code=between('async function saveFile()', '// When opening a file');
  const tab={id:1,readonly:false},tabs=[tab];
  let complete;
  const picker=()=>new Promise(resolve=>{complete=resolve;});
  let calls=0;
  const save=new Function('tabs','tab','picker','Blob',
    "const window={showSaveFilePicker:()=>picker(),navigator:{locks:{request:async(name,options,fn)=>fn({})}}},document={getElementById:()=>({value:'note.md'})};"+
    "let activeTabId=1,fileHandle=null,webSaveInProgress=false,webOpenInProgress=false;const editor={value:'draft'};function getActiveTab(){return tab}function webSaveTargetAvailable(){return true}"+
    "function workspaceNotice(){} function finishDocumentSave(){}"+
    code+";return saveFile;")(tabs,tab,()=>{calls++;return picker()},Blob);
  const first=save();
  assert.equal(await save(),false);assert.equal(calls,1);
  complete({name:'note.md',getFile:async()=>({arrayBuffer:async()=>new Blob(['draft']).arrayBuffer()}),createWritable:async()=>({write:async()=>{},close:async()=>{}})});
  assert.equal(await first,true);assert.equal(tab.webSavePending,false);
  const second=save();complete({name:'note.md',getFile:async()=>({arrayBuffer:async()=>new Blob(['draft']).arrayBuffer()}),createWritable:async()=>({write:async()=>{},close:async()=>{}})});
  assert.equal(await second,true);assert.equal(calls,2);
});
test('editor and split mirrors use the same configured font weight', () => {
  assert.match(html,/#editor\s*\{[^}]*font-weight:\s*var\(--editor-weight,400\)/);
  assert.match(html,/#main\.document-splits #editor,#main\.document-splits \.document-split-text\s*\{[^}]*font-weight:var\(--editor-weight,400\)/);
});

test('inactive document scroll transfers between single and split layouts by proportion', () => {
  const code=between('function captureDocumentSplitMirrorPosition(', 'function activateDocumentSplitMirror(');
  const helpers=between('function captureDocumentSplitPosition(', 'function restoreActiveDocumentPosition(');
  const scroll=between('function scrollExtent(', 'function makeDocumentScrollGuard(');
  const api=new Function(helpers+scroll+code+';return {captureDocumentSplitMirrorPosition,restoreDocumentSplitMirrorPosition};')();
  const node={scrollHeight:1000,clientHeight:100,scrollTop:0,scrollLeft:0,selectionStart:2,selectionEnd:3,selectionDirection:'forward',setSelectionRange(a,b,d){this.selectionStart=a;this.selectionEnd=b;this.selectionDirection=d}};
  api.restoreDocumentSplitMirrorPosition(node,{start:4,end:7,scroll:0,left:0,split:false,pct:.75});
  assert.equal(node.scrollTop,675);
  const position=api.captureDocumentSplitMirrorPosition(node);
  assert.equal(position.pct,.75);
  assert.equal(position.split,true);
  assert.equal(position.start,4);
  assert.equal(position.end,7);
});

test('document undo patches round-trip replacements, deletions and Unicode with bounded history', () => {
  const source=between('const DOCUMENT_HISTORY_LIMIT=', 'function resetDocumentEditHistory(');
  const api=new Function(source+';return {makeDocumentEditHistory,pushDocumentEdit,stepDocumentEdit};')();
  const pos=(start,end=start)=>({start,end,direction:'none',scroll:0,left:0});
  for(const a of ['','hello','aaaa','a😀b','αβγ','one\ntwo'])
    for(const b of ['','hello!','aa','x😀','日本語','one\nthree'])
      for(const hint of [0,1,a.length]){
        const history=api.makeDocumentEditHistory(a,pos(hint));
        const changed=api.pushDocumentEdit(history,b,pos(b.length));
        assert.equal(changed,a!==b);
        assert.equal(history.text,b);
        if(changed){
          assert.equal(api.stepDocumentEdit(history,false),true);assert.equal(history.text,a);
          assert.equal(api.stepDocumentEdit(history,true),true);assert.equal(history.text,b);
        }
      }
  const h=api.makeDocumentEditHistory('',pos(0));
  for(let i=0;i<200;i++)api.pushDocumentEdit(h,'x'.repeat(i+1),pos(i+1));
  assert.equal(h.undo.length,128);
  assert.equal(api.stepDocumentEdit(h,false),true);
  api.pushDocumentEdit(h,h.text+'new',pos(0));
  assert.equal(h.redo.length,0);
  api.pushDocumentEdit(h,'z'.repeat(1024*1024+1),pos(0));
  assert.equal(h.undo.length,0);assert.equal(h.cost,0);
});
test('undo and redo belong to document objects even when IDs or text are identical', () => {
  const source=between('const DOCUMENT_HISTORY_LIMIT=', '// ── Formatting helpers');
  const first={id:1,content:'same'},second={id:2,content:'same'},replacement={id:1,content:'recovered'};
  const editor={value:'same',readOnly:false,selectionStart:4,selectionEnd:4,selectionDirection:'none',scrollTop:0,scrollLeft:0,
    setSelectionRange(start,end,direction){this.selectionStart=start;this.selectionEnd=end;this.selectionDirection=direction;}};
  const api=new Function('editor','first',
    "let active=first,currentMode='write';function getActiveTab(){return active}"+
    "function noteEditorEdit(){recordDocumentEdit()}function updateStats(){}function updateCursor(){}function updateSelection(){}function renderPreview(){}"+
    source+";return {prepareDocumentEdit,recordDocumentEdit,runDocumentHistory,resetDocumentEditHistory,"+
    "switchTo:tab=>{active.content=editor.value;active=tab;editor.value=tab.content;},documentHistoryShortcut};")(editor,first);
  api.prepareDocumentEdit();editor.value='first edit';api.recordDocumentEdit();
  api.switchTo(second);api.prepareDocumentEdit();editor.value='second edit';api.recordDocumentEdit();
  api.switchTo(first);assert.equal(api.runDocumentHistory(false),true);assert.equal(editor.value,'same');
  api.switchTo(second);assert.equal(api.runDocumentHistory(false),true);assert.equal(editor.value,'same');
  assert.equal(api.runDocumentHistory(true),true);assert.equal(editor.value,'second edit');
  api.switchTo(first);assert.equal(api.runDocumentHistory(true),true);assert.equal(editor.value,'first edit');
  api.switchTo(replacement);editor.value='foreign native undo';
  assert.equal(api.runDocumentHistory(false),false);assert.equal(editor.value,'recovered');
  api.resetDocumentEditHistory(replacement);
  api.prepareDocumentEdit();editor.value='fresh';api.recordDocumentEdit();
  editor.readOnly=true;assert.equal(api.runDocumentHistory(false),false);assert.equal(editor.value,'recovered');
  assert.equal(api.documentHistoryShortcut({key:'Z',metaKey:true,shiftKey:true}),'redo');
  assert.equal(api.documentHistoryShortcut({key:'z',ctrlKey:true,isComposing:true}),null);
});

test('history keyboard and native beforeinput events use the active document only', () => {
  const handlers=between("editor.addEventListener('beforeinput',event=>{", "let justPasted = false;");
  const callbacks={};const actions=[];
  const editor={addEventListener:(type,fn)=>{callbacks[type]=fn}};
  new Function('editor','documentHistoryInput','runDocumentHistory','prepareDocumentEdit','staleCompositionInput',handlers)(
    editor,e=>e.inputType==='historyUndo'?'undo':e.inputType==='historyRedo'?'redo':null,
    redo=>actions.push(redo?'redo':'undo'),()=>actions.push('prepare'),()=>false);
  let prevented=0,stopped=0;
  callbacks.beforeinput({inputType:'historyUndo',cancelable:true,preventDefault(){prevented++}});
  callbacks.beforeinput({inputType:'historyRedo',cancelable:false});
  callbacks.input({inputType:'historyRedo',stopImmediatePropagation(){stopped++}});
  callbacks.beforeinput({inputType:'insertText'});
  assert.deepEqual(actions,['undo','redo','prepare']);
  assert.equal(prevented,1);assert.equal(stopped,1);
});

test('saved baseline is independent per document and unknown recovered drafts remain dirty', () => {
  const source=between('const documentEditHistories=', 'function historySelection(');
  const api=new Function(source+';return {rememberSavedDocumentText,documentTextIsDirty};')();
  const a={},b={},recovered={dirty:true};
  api.rememberSavedDocumentText(a,'alpha');api.rememberSavedDocumentText(b,'beta');
  assert.equal(api.documentTextIsDirty(a,'alpha'),false);
  assert.equal(api.documentTextIsDirty(a,'beta'),true);
  assert.equal(api.documentTextIsDirty(b,'beta'),false);
  assert.equal(api.documentTextIsDirty(recovered,''),true);
  api.rememberSavedDocumentText(a,'new');assert.equal(api.documentTextIsDirty(a,'alpha'),true);
});
test('native font catalog rejects control characters before trimming', () => {
  const source=between('function nativeFontValue(', 'function nativeFontFamily(');
  const value=new Function(source+';return nativeFontValue;')();
  assert.equal(value('\nArial'),null);assert.equal(value('Arial\t'),null);
  assert.equal(value('  Arial  '),'"Arial", sans-serif');
});
test('history shortcuts work in non-Latin layouts and do not intercept AltGraph', () => {
  const source=between('function documentHistoryShortcut(', 'function documentHistoryInput(');
  const shortcut=new Function(source+';return documentHistoryShortcut;')();
  assert.equal(shortcut({key:'я',code:'KeyZ',ctrlKey:true}),'undo');
  assert.equal(shortcut({key:'н',code:'KeyY',ctrlKey:true}),'redo');
  assert.equal(shortcut({key:'z',code:'KeyZ',ctrlKey:true,getModifierState:()=>true}),null);
});

test('IME composition is one undo transaction and cannot modify another document', () => {
  const source=between('const DOCUMENT_HISTORY_LIMIT=', '// ── Formatting helpers');
  const first={id:1,content:'a',dirty:false},second={id:2,content:'second',dirty:false};
  const editor={value:'a',readOnly:false,selectionStart:1,selectionEnd:1,selectionDirection:'none',scrollTop:0,scrollLeft:0,
    setSelectionRange(start,end,direction){this.selectionStart=start;this.selectionEnd=end;this.selectionDirection=direction;}};
  const api=new Function('editor','first',
    "let active=first,currentMode='write';function getActiveTab(){return active}"+
    "function noteEditorEdit(){recordDocumentEdit();active.content=editor.value;active.dirty=documentTextIsDirty(active,editor.value)}"+
    "function updateStats(){}function updateCursor(){}function updateSelection(){}function renderPreview(){}"+
    source+";return {startDocumentComposition,endDocumentComposition,leaveDocumentComposition,staleCompositionInput,prepareDocumentEdit,runDocumentHistory,resetDocumentEditHistory,"+
    "input:text=>{prepareDocumentEdit();editor.value=text;noteEditorEdit()},switchTo:tab=>{leaveDocumentComposition();active=tab;editor.value=tab.content;}};")(editor,first);
  api.startDocumentComposition();
  api.input('an');api.input('ani');api.input('a日');
  api.endDocumentComposition();
  assert.equal(api.staleCompositionInput({inputType:'insertFromComposition'}),false);
  api.switchTo(second);
  assert.equal(api.staleCompositionInput({inputType:'insertFromComposition'}),true);
  api.switchTo(first);
  assert.equal(api.staleCompositionInput({inputType:'insertFromComposition'}),true);
  assert.equal(first.content,'a日');
  assert.equal(api.runDocumentHistory(false),true);assert.equal(editor.value,'a');assert.equal(first.dirty,false);
  assert.equal(api.runDocumentHistory(true),true);assert.equal(editor.value,'a日');
  api.startDocumentComposition();api.input('a日本');
  editor.value='foreign native history';
  assert.equal(api.runDocumentHistory(false),false);
  assert.equal(editor.value,'a日本');
  api.switchTo(second);
  assert.equal(api.staleCompositionInput({isComposing:true}),true);
  assert.equal(api.staleCompositionInput({inputType:'insertText'}),false);
  api.endDocumentComposition();
  assert.equal(api.staleCompositionInput({inputType:'insertFromComposition'}),true);
  assert.equal(api.staleCompositionInput({inputType:'insertText'}),false);
  assert.equal(editor.value,'second');
  api.startDocumentComposition();
  assert.equal(api.staleCompositionInput({isComposing:true}),false);
  api.endDocumentComposition();
  api.switchTo(first);
  assert.equal(editor.value,'a日本');
  assert.equal(api.runDocumentHistory(false),true);assert.equal(editor.value,'a日');
  api.startDocumentComposition();api.leaveDocumentComposition();api.resetDocumentEditHistory(first);
  assert.equal(api.staleCompositionInput({inputType:'insertFromComposition'}),true);
  api.startDocumentComposition();assert.equal(api.staleCompositionInput({isComposing:true}),false);
  api.endDocumentComposition();
});

test('preview scroll is isolated per document and survives editor mirror snapshots', () => {
  const pos=between('function captureDocumentSplitPosition(', 'function resetDocumentSplitWorkspace(');
  const scroll=between('function scrollExtent(', 'function makeDocumentScrollGuard(');
  const mirror=between('function captureDocumentSplitMirrorPosition(', 'function activateDocumentSplitMirror(');
  const editor={scrollHeight:1000,clientHeight:100,scrollTop:90,scrollLeft:0,selectionStart:2,selectionEnd:3,selectionDirection:'forward',setSelectionRange(a,b,d){this.selectionStart=a;this.selectionEnd=b;this.selectionDirection=d}};
  const outer={scrollHeight:100,clientHeight:100,scrollTop:0};
  const preview={scrollHeight:1000,clientHeight:100,scrollTop:450};
  const api=new Function('editor','documentSplitScroll','preview',
    "let currentMode='preview',activeTabId=1,scrollSynced=false,documentSplitRenderedVisible=false,lastScrolledPane='editor';"+
    "const documentSplitPositions=new Map();function getActiveTab(){return {id:activeTabId}}function documentSplitsVisible(){return false}"+
    scroll+pos+mirror+";return {rememberDocumentSplitPosition,restoreActiveDocumentPosition,storeDocumentSplitMirrorPosition,positions:documentSplitPositions,switchTo:id=>{activeTabId=id}};")(editor,outer,preview);
  api.rememberDocumentSplitPosition();assert.equal(api.positions.get(1).previewPct,.5);
  api.switchTo(2);api.restoreActiveDocumentPosition(api.positions.get(2));assert.equal(preview.scrollTop,0);
  preview.scrollTop=180;api.rememberDocumentSplitPosition();assert.equal(api.positions.get(2).previewPct,.2);
  api.storeDocumentSplitMirrorPosition(1,editor);assert.equal(api.positions.get(1).previewPct,.5);
  api.switchTo(1);api.restoreActiveDocumentPosition(api.positions.get(1));assert.equal(preview.scrollTop,450);
});
test('real edit notifications keep the current tab content and dirty flag synchronized through undo', () => {
  const history=between('const DOCUMENT_HISTORY_LIMIT=', '// ── Formatting helpers');
  const dirty=between('function noteEditorEdit()', 'function markClean()');
  const tab={content:'original',dirty:false};
  const editor={value:'original',readOnly:false,selectionStart:8,selectionEnd:8,selectionDirection:'none',scrollTop:0,scrollLeft:0,
    setSelectionRange(start,end,direction){this.selectionStart=start;this.selectionEnd=end;this.selectionDirection=direction;}};
  const api=new Function('editor','tab',
    "let isDirty=false,currentMode='write',renderCount=0;function getActiveTab(){return tab}function scheduleWorkspaceSave(){}"+
    "function renderTabs(){renderCount++}function updateStats(){}function updateCursor(){}function updateSelection(){}function renderPreview(){}"+
    history+dirty+";return {prepareDocumentEdit,noteEditorEdit,runDocumentHistory,isDirty:()=>isDirty,renderCount:()=>renderCount};")(editor,tab);
  api.prepareDocumentEdit();editor.value='edited';api.noteEditorEdit();
  assert.equal(tab.content,'edited');assert.equal(api.isDirty(),true);assert.equal(tab.dirty,true);
  api.runDocumentHistory(false);assert.equal(tab.content,'original');assert.equal(api.isDirty(),false);assert.equal(tab.dirty,false);
  api.runDocumentHistory(true);assert.equal(tab.content,'edited');assert.equal(api.isDirty(),true);
  assert.equal(api.renderCount(),3);
});

test('mode changes preserve independent editor and preview positions when sync is disabled', () => {
  const source=between('function modeScrollPositions(', 'function makeDocumentScrollGuard(');
  const fn=new Function(source+';return modeScrollPositions;')();
  const position={pct:.2,previewPct:.8};
  assert.deepEqual(fn(position,'split',false,'preview'),{editorPct:.2,previewPct:.8});
  assert.deepEqual(fn(position,'split',true,'editor'),{editorPct:.2,previewPct:.2});
  assert.deepEqual(fn(position,'split',true,'preview'),{editorPct:.8,previewPct:.8});
  assert.deepEqual(fn({pct:.3},'write',false,'editor'),{editorPct:.3,previewPct:.3});
});
test('programmatic scroll events do not steal ownership or block an immediate reverse gesture', () => {
  const source=between('function scrollExtent(', 'function makeDocumentScrollGuard(');
  const handlers=between('// Ignore only the scroll events caused by our own writes.', 'function updateSyncIcon()');
  const makeNode=()=>({scrollTop:0,scrollHeight:1000,clientHeight:100,events:{},addEventListener(type,fn){this.events[type]=fn}});
  const editor=makeNode(),preview=makeNode(),outer=makeNode(),button=makeNode();
  outer.scrollHeight=outer.clientHeight;
  const document={getElementById:id=>({editor,preview,'editor-scroll':outer,'btn-sync-scroll':button}[id])};
  const state=new Function('document',"let currentMode='split',scrollSynced=true,lastScrolledPane='editor',documentScrollRevision=0;function updateSyncIcon(){}function saveSettings(){}"+source+handlers+";return {last:()=>lastScrolledPane,write:writeDocumentScroll};")(document);
  editor.scrollTop=180;editor.events.scroll();assert.equal(preview.scrollTop,180);assert.equal(state.last(),'editor');
  preview.events.scroll();assert.equal(state.last(),'editor');
  preview.scrollTop=540;preview.events.scroll();assert.equal(editor.scrollTop,540);assert.equal(state.last(),'preview');
  editor.events.scroll();assert.equal(state.last(),'preview');
  state.write(preview,360);preview.scrollTop=720;preview.events.scroll();assert.equal(editor.scrollTop,720);
  button.events.click();editor.scrollTop=90;editor.events.scroll();assert.equal(preview.scrollTop,720);
  button.events.click();assert.equal(preview.scrollTop,90);
});
test('split mirrors share selection and CRT typography with the canonical editor', () => {
  assert.match(html,/#editor::selection, \.document-split-text::selection/);
  for(const theme of ['body[data-theme="terminal"]','body[data-theme="terminal"].crt-on','body[data-theme="terminal"].amber-crt']){
    assert.ok(html.includes(theme+' .document-split-text,'));
  }
});

test('synchronized preview restores the real last scroll source even with a short editor', () => {
  const source=between('function scrollExtent(', 'function makeDocumentScrollGuard(')+between('function captureDocumentSplitPosition(', 'function resetDocumentSplitWorkspace(');
  const editor={scrollHeight:100,clientHeight:100,scrollTop:0,scrollLeft:0,setSelectionRange(){}};
  const outer={scrollHeight:100,clientHeight:100,scrollTop:0};
  const preview={scrollHeight:1000,clientHeight:100,scrollTop:0};
  const restore=new Function('editor','documentSplitScroll','preview',"let currentMode='split',scrollSynced=true,lastScrolledPane='editor';function documentSplitsVisible(){return false}"+source+";return restoreActiveDocumentPosition;")(editor,outer,preview);
  restore({pct:0,previewPct:.7,lastScrolledPane:'preview',split:false,editorMode:'split'});
  assert.equal(preview.scrollTop,630);
  editor.scrollHeight=1000;
  restore({pct:.3,previewPct:.7,lastScrolledPane:'preview',split:false,editorMode:'split'});
  assert.equal(editor.scrollTop,630);assert.equal(preview.scrollTop,630);
});

test('web open finalizes IME before reusing a tab and resets all view positions after rendering', () => {
  const code=between('function showWebDocument(', 'async function openFileWithHandle(');
  const first={id:1,name:'untitled.txt',content:'',dirty:false},tabs=[first],editor={value:''},filename={},order=[];
  const open=new Function('tabs','editor','filename','order',
    "let active=tabs[0],isDirty=false,fileHandle=null,currentMode='preview';const documentSplitPositions=new Map();const document={getElementById:()=>filename};"+
    "function getActiveTab(){return active}function leaveDocumentComposition(){editor.value='日';active.content='日';active.dirty=true;isDirty=true}"+
    "function newTab(){active={id:2};tabs.push(active);editor.value='';isDirty=false}"+
    "function seedMilestones(){}function markClean(){isDirty=false}function updateStats(){}function updateCursor(){}function updateSelection(){}"+
    "function renderPreview(){order.push('preview')}function renderTabs(){order.push('tabs')}function restoreActiveDocumentPosition(pos){order.push(pos)}"+
    code+";return showWebDocument;")(tabs,editor,filename,order);
  open('new.md','new text',null);
  assert.equal(first.content,'日');assert.equal(first.dirty,true);assert.equal(tabs.length,2);
  assert.deepEqual(order,['preview','tabs',null]);
});

test('close refuses to discard a document while its save is pending', async () => {
  const code=between('async function closeTab(', "document.getElementById('btn-new-tab')");
  for(const flag of ['webSavePending','nativeSavePending']){
    const tab={id:1,name:'draft.md',dirty:false,[flag]:1},notices=[];
    const close=new Function('tabs','workspaceNotice',"let activeTabId=1;"+code+";return closeTab;")([tab],s=>notices.push(s));
    await close(1);assert.equal(notices.length,1);assert.match(notices[0],/being saved/);
  }
});

test('split headers expand for large interface fonts without clipping the title', () => {
  assert.match(html,/\.document-split-header\s*\{[^}]*flex:0 0 auto; min-height:32px/);
});
test('editor formatting respects active composition, AltGraph and selected ranges', () => {
  const handlers=between("editor.addEventListener('keydown', e => {", "// ── Autohide toolbar");
  const editor={value:'- selected',selectionStart:2,selectionEnd:10,readOnly:false,events:{},addEventListener(type,fn){this.events[type]=fn},
    setRangeText(value,start,end){this.value=this.value.slice(0,start)+value+this.value.slice(end);this.selectionStart=this.selectionEnd=start+value.length}};
  const tab={};let edits=0,previews=0,prevented=0;
  const api=new Function('editor','tab','noteEditorEdit','renderPreview',
    "let currentMode='split',documentComposition=null,smartPunctEnabled=true;function getActiveTab(){return tab}function documentHistoryShortcut(){return null}function prepareDocumentEdit(){}function updateStats(){}function updateCursor(){}function updateSelection(){}"+
    handlers+";return {compose:()=>documentComposition={owner:tab,committed:false},finish:()=>documentComposition=null};")(editor,tab,()=>edits++,()=>previews++);
  const fire=(key,extra={})=>editor.events.keydown({key,preventDefault(){prevented++},...extra});
  fire('Enter');assert.equal(prevented,0);assert.equal(editor.value,'- selected');
  fire('-');assert.equal(prevented,0);
  api.compose();fire('Tab');assert.equal(prevented,0);api.finish();
  fire('b',{ctrlKey:true,getModifierState:()=>true});assert.equal(prevented,0);
  fire('Tab');assert.equal(editor.value,'-   ');assert.equal(edits,1);assert.equal(previews,1);
});
test('resize into a compact viewport exits Markdown side-by-side mode', () => {
  const controller=between("window.addEventListener('resize',()=>{\n  cancelDocumentSplitResize()", 'function renderTabs() {');
  let resize,calls=[];
  const window={addEventListener(type,fn){resize=fn}};
  const api=new Function('window','calls',"let currentMode='split',mobile=true,documentSplitDrag=null;function cancelDocumentSplitResize(){}function closeDocumentSplitMenu(){}function isLeafMobile(){return mobile}function setMode(mode){calls.push(mode);currentMode=mode}function renderDocumentSplits(){calls.push('render')}"+controller+";return {wide:()=>mobile=false};")(window,calls);
  resize();assert.deepEqual(calls,['preview']);
  api.wide();resize();assert.deepEqual(calls,['preview','render']);
});

test('changing typography preserves each visible pane scroll independently without moving the caret', () => {
  const helper=between('function applyDocumentTypography(', 'function splitLayoutAvailable(');
  const scroll=between('function scrollExtent(', 'function makeDocumentScrollGuard(');
  const makeNode=(top,height=1000)=>({scrollTop:top,scrollHeight:height,clientHeight:100,selectionStart:2,selectionEnd:5,isConnected:true});
  const editor=makeNode(180),outer=makeNode(0,100),preview=makeNode(450),mirror=makeNode(720);
  const values={};
  const document={documentElement:{style:{getPropertyValue:k=>values[k]||'',setProperty(k,v){values[k]=v;editor.scrollHeight=1900;preview.scrollHeight=1900;mirror.scrollHeight=1900;}}}};
  const api=new Function('document','editor','documentSplitScroll','preview','mirror',
    "let currentMode='split',documentScrollRevision=0;const documentSplitMirrors=new Map([[2,{node:mirror}]]);"+
    scroll+helper+";return {applyDocumentTypography,consumeDocumentScrollWrite,revision:()=>documentScrollRevision};")(document,editor,outer,preview,mirror);
  api.applyDocumentTypography({'--editor-font':'Arial','--editor-weight':'400'});
  assert.equal(editor.scrollTop,360);assert.equal(preview.scrollTop,900);assert.equal(mirror.scrollTop,1440);
  assert.equal(editor.selectionStart,2);assert.equal(editor.selectionEnd,5);
  assert.equal(api.revision(),1);assert.equal(api.consumeDocumentScrollWrite(editor),true);
  assert.equal(api.consumeDocumentScrollWrite(preview),true);assert.equal(api.consumeDocumentScrollWrite(mirror),true);
  api.applyDocumentTypography({'--editor-font':'Arial','--editor-weight':'400'});assert.equal(api.revision(),1);
});

test('hidden document positions adapt to font reflow and preserve preview ownership', () => {
  const pos=between('function captureDocumentSplitPosition(', 'function resetDocumentSplitWorkspace(');
  const scroll=between('function scrollExtent(', 'function makeDocumentScrollGuard(');
  const mirror=between('function captureDocumentSplitMirrorPosition(', 'function activateDocumentSplitMirror(');
  const node=(height,top=0)=>({scrollHeight:height,clientHeight:100,scrollTop:top,scrollLeft:0,selectionStart:2,selectionEnd:5,setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b}});
  const editor=node(1000,225),outer=node(100),preview=node(1000,720),inactive=node(1900);
  const api=new Function('editor','documentSplitScroll','preview',"let currentMode='write',activeTabId=1,scrollSynced=true,documentSplitRenderedVisible=false,lastScrolledPane='editor';const documentSplitPositions=new Map();function getActiveTab(){return {id:activeTabId}}function documentSplitsVisible(){return false}"+scroll+pos+mirror+";return {rememberDocumentSplitPosition,restoreActiveDocumentPosition,restoreDocumentSplitMirrorPosition,positions:documentSplitPositions,mode:m=>currentMode=m};")(editor,outer,preview);
  api.rememberDocumentSplitPosition();const saved=api.positions.get(1);
  editor.scrollHeight=1900;api.restoreActiveDocumentPosition(saved);assert.equal(editor.scrollTop,450);
  assert.equal(editor.selectionStart,2);assert.equal(editor.selectionEnd,5);
  api.restoreDocumentSplitMirrorPosition(inactive,{split:true,extent:900,scroll:225,pct:.25,start:2,end:5});
  assert.equal(inactive.scrollTop,450);
  api.mode('preview');api.rememberDocumentSplitPosition();
  const fromPreview=api.positions.get(1);assert.equal(fromPreview.lastViewMode,'preview');
  assert.equal(fromPreview.lastScrolledPane,'preview');
  api.mode('split');api.restoreActiveDocumentPosition(fromPreview);
  assert.equal(preview.scrollTop,720);assert.equal(editor.scrollTop,1440);
});
test('scroll percentages clamp rubber-band overscroll and invalid extents', () => {
  const fn=new Function(between('function scrollExtent(', 'const documentScrollWrites=')+';return getScrollPct;')();
  const node={scrollHeight:1000,clientHeight:100,scrollTop:-100},outer={scrollHeight:100,clientHeight:100,scrollTop:0};
  assert.equal(fn(node,outer),0);node.scrollTop=1000;assert.equal(fn(node,outer),1);
  node.scrollHeight=NaN;assert.equal(fn(node,outer),0);
});

test('Just Write expires without typing and restores split eligibility even when storage is unavailable', () => {
  const source=between('const JUST_WRITE_KEY', 'function checkJustWriteRelease(');
  const elements=new Map();const get=id=>{if(!elements.has(id))elements.set(id,{checked:false,disabled:false});return elements.get(id)};
  const classes=new Set(),document={body:{classList:{add:k=>classes.add(k),remove:k=>classes.delete(k)}},getElementById:get};
  const data={},localStorage={getItem:k=>data[k]||null,setItem:(k,v)=>data[k]=v,removeItem:k=>delete data[k]};
  let now=1000,next=0,renders=0;const jobs=new Map(),timer={setTimeout(fn,ms){const id=++next;jobs.set(id,{fn,ms});return id},clearTimeout:id=>jobs.delete(id)};
  const api=new Function('document','localStorage','timer','clock','renderTabs',
    "const Date={now:clock},editor={value:'draft'},activeTabId=9,setTimeout=timer.setTimeout,clearTimeout=timer.clearTimeout;"+
    source+";return {activateJustWrite,checkJustWrite,deactivateJustWrite,active:()=>justWriteActive,owner:()=>justWriteTabId};")(document,localStorage,timer,()=>now,()=>renders++);
  api.checkJustWrite();assert.equal(jobs.size,0);
  api.activateJustWrite();assert.equal(api.active(),true);assert.equal(jobs.size,1);assert.equal(classes.has('just-write'),true);
  now+=30*60*1000;const job=[...jobs.values()][0];jobs.clear();job.fn();
  assert.equal(api.active(),false);assert.equal(classes.has('just-write'),false);assert.equal(renders,2);
  data['leaf-just-write-state']=JSON.stringify({until:now+1000,wordStart:0});
  api.checkJustWrite();assert.equal(api.owner(),9);assert.equal(jobs.size,1);api.deactivateJustWrite(null,false);
  localStorage.setItem=()=>{throw Error('blocked')};localStorage.removeItem=()=>{throw Error('blocked')};
  api.activateJustWrite();assert.equal(api.active(),true);now+=30*60*1000;
  const last=[...jobs.values()][0];jobs.clear();last.fn();assert.equal(api.active(),false);
});

test('workspace snapshots reconcile unreported editor changes before replacing the saved baseline', () => {
  const snapshot=between('function saveActiveTabState() {','function switchTab(');
  const history=between('const DOCUMENT_HISTORY_LIMIT=', '// ── Formatting helpers');
  const dirty=between('function noteEditorEdit()', 'function markClean()');
  const tab={id:1,content:'original',dirty:false};
  const editor={value:'original',readOnly:false,selectionStart:8,selectionEnd:8,selectionDirection:'none',scrollTop:0,scrollLeft:0,setSelectionRange(){}};
  const api=new Function('editor','tab',"let isDirty=false,currentMode='write',fileHandle=null;const document={getElementById:()=>({value:'note.md'})};function getActiveTab(){return tab}function rememberDocumentSplitPosition(){}function scheduleWorkspaceSave(){}function renderTabs(){}function updateStats(){}function updateCursor(){}function updateSelection(){}function renderPreview(){}"+history+dirty+snapshot+";return {saveActiveTabState,runDocumentHistory,isDirty:()=>isDirty};")(editor,tab);
  editor.value='new draft';api.saveActiveTabState();
  assert.equal(tab.content,'new draft');assert.equal(tab.savedText,'original');assert.equal(tab.dirty,true);assert.equal(api.isDirty(),true);
  assert.equal(api.runDocumentHistory(false),true);assert.equal(editor.value,'original');assert.equal(tab.dirty,false);
});
test('web Save As refuses another tab file identity and serializes writes across documents', async () => {
  const identity=between('async function findWebHandleOwner(', '// File writes');
  const save=between('async function saveFile()', '// When opening a file');
  const first={id:1,content:'draft',dirty:true},second={id:2,content:'other',dirty:false,handle:{key:'same'}};
  const notices=[];let writes=0,resolvePicker;
  const handle={key:'same',name:'other.md',async isSameEntry(other){return other.key===this.key},async createWritable(){writes++;return {write:async()=>{},close:async()=>{}}}};
  const picker=()=>new Promise(resolve=>{resolvePicker=resolve});
  const api=new Function('tabs','picker','notices','Blob',"let activeTabId=1,webSaveInProgress=false,webOpenInProgress=false,fileHandle=null;const window={showSaveFilePicker:picker,navigator:{locks:{request:async(name,options,fn)=>fn({})}}},editor={value:'draft'},document={getElementById:()=>({value:'draft.md'})};function getActiveTab(){return tabs.find(t=>t.id===activeTabId)}function workspaceNotice(s){notices.push(s)}function finishDocumentSave(){throw Error('must not save')}"+identity+save+";return {saveFile,active:id=>activeTabId=id};")([first,second],picker,notices,Blob);
  const pending=api.saveFile();api.active(2);assert.equal(await api.saveFile(),false);
  resolvePicker(handle);assert.equal(await pending,false);assert.equal(writes,0);assert.equal(first.dirty,true);assert.equal(second.content,'other');
  assert.match(notices[1],/already open/);
});
test('entering Markdown split from write or preview sets the actual scroll owner and retires IME before hiding', () => {
  const src=between('function setMode(mode)', "document.getElementById('mode-select').addEventListener");
  const mode=between('function modeScrollPositions(', 'function makeDocumentScrollGuard(');
  const calls=[],node={style:{},classList:{add(){},remove(){}},scrollHeight:1000,clientHeight:100,scrollTop:0};
  const document={body:{classList:node.classList},getElementById:()=>node};
  const api=new Function('document','preview','calls',"let currentMode='write',lastScrolledPane='preview',scrollSynced=true,activeTabId=1,documentScrollRevision=0;const documentSplitPositions=new Map([[1,{pct:.2,previewPct:.8}]]);function isLeafMobile(){return false}function rememberDocumentSplitPosition(){}function leaveDocumentComposition(){calls.push('ime')}function makeDocumentScrollGuard(){return ()=>true}function getActiveTab(){return {id:1}}function updateMobileModeButton(){}function renderDocumentSplits(){}function renderPreview(){}function applyScrollPct(){}function requestAnimationFrame(){}"+mode+src+";return {setMode,last:()=>lastScrolledPane};")(document,node,calls);
  api.setMode('split');assert.equal(api.last(),'editor');api.setMode('preview');assert.deepEqual(calls,['ime']);api.setMode('split');assert.equal(api.last(),'preview');
});

test('late save completion records unreported changes without replacing prior undo history', () => {
  const history=between('const DOCUMENT_HISTORY_LIMIT=', '// ── Formatting helpers');
  const save=between('function finishDocumentSave(', 'async function saveFile()');
  const dirty=between('function noteEditorEdit()', 'function markClean()');
  const tab={id:1,content:'original',dirty:false};
  const editor={value:'original',readOnly:false,selectionStart:8,selectionEnd:8,selectionDirection:'none',scrollTop:0,scrollLeft:0,setSelectionRange(){}};
  const api=new Function('editor','tab',"const tabs=[tab],document={getElementById:()=>({value:''})};let activeTabId=1,currentMode='write',isDirty=false,fileHandle=null;function getActiveTab(){return tab}function scheduleWorkspaceSave(){}function renderTabs(){}function updateStats(){}function updateCursor(){}function updateSelection(){}function renderPreview(){}function flashSaved(){}function markDirty(){isDirty=true}function markClean(){isDirty=false}"+history+dirty+save+";return {prepareDocumentEdit,noteEditorEdit,finishDocumentSave,runDocumentHistory};")(editor,tab);
  api.prepareDocumentEdit();editor.value='first edit';api.noteEditorEdit();
  editor.value='unreported second edit';api.finishDocumentSave(1,'first edit',null,'note.md',tab);
  assert.equal(tab.dirty,true);assert.equal(tab.savedText,'first edit');
  assert.equal(api.runDocumentHistory(false),true);assert.equal(editor.value,'first edit');assert.equal(tab.dirty,false);
  assert.equal(api.runDocumentHistory(false),true);assert.equal(editor.value,'original');assert.equal(tab.dirty,true);
});
test('beforeinput after an unreported mutation preserves earlier undo entries', () => {
  const source=between('const DOCUMENT_HISTORY_LIMIT=', '// ── Formatting helpers');
  const tab={content:'a',dirty:false};
  const editor={value:'a',readOnly:false,selectionStart:1,selectionEnd:1,selectionDirection:'none',scrollTop:0,scrollLeft:0,setSelectionRange(){}};
  const api=new Function('editor','tab',"let currentMode='write';function getActiveTab(){return tab}function noteEditorEdit(){recordDocumentEdit();tab.content=editor.value;tab.dirty=documentTextIsDirty(tab,editor.value)}function updateStats(){}function updateCursor(){}function updateSelection(){}function renderPreview(){}"+source+";return {prepareDocumentEdit,noteEditorEdit,runDocumentHistory};")(editor,tab);
  api.prepareDocumentEdit();editor.value='ab';api.noteEditorEdit();
  editor.value='abc';api.prepareDocumentEdit();editor.value='abcd';api.noteEditorEdit();
  for(const expected of ['abc','ab','a']){assert.equal(api.runDocumentHistory(false),true);assert.equal(editor.value,expected)}
  assert.equal(tab.dirty,false);
});
test('native file identity comparison ignores a handle replaced during asynchronous verification', async () => {
  const source=between('async function findWebHandleOwner(', 'async function webSaveTargetAvailable(');
  const old={},tab={handle:old},tabs=[tab];let complete;
  const handle={isSameEntry:()=>new Promise(resolve=>complete=resolve)};
  const find=new Function('tabs',source+';return findWebHandleOwner;')(tabs);
  const pending=find(handle,null);tab.handle={};complete(true);assert.equal(await pending,null);
});
test('black theme font preset uses the same scroll-preserving typography path', () => {
  const source=between("document.getElementById('theme-select').addEventListener('change', function()", '// CRT toggle in settings');
  let change;const calls=[];const select={value:"'Open Sans', Arial, sans-serif"};
  const document={body:{dataset:{},classList:{remove(){}}},documentElement:{dataset:{}},getElementById:id=>id==='settings-font-select'?select:{addEventListener(type,fn){change=fn}}};
  new Function('document','calls',"function nativeFontFamily(){return null}function applyDocumentTypography(styles){calls.push(styles)}function applyCustomColors(){}function clearCustomColors(){}function syncThemeUI(){}function updateAboutLinkColor(){}function saveSettings(){}"+source)(document,calls);
  change.call({value:'black'});assert.equal(select.value,"'iAWriterMonoS', monospace");assert.deepEqual(calls,[{'--editor-font':select.value,'--editor-weight':'700'}]);
});

test('close snapshots late input both before prompt and after a save resolves', async () => {
  const code=between('async function closeTab(', "document.getElementById('btn-new-tab')");
  const tab={id:1,name:'note.md',content:'old',dirty:false};
  const notices=[];let prompts=0,phase=0;
  const run=new Function('tabs','confirm','workspaceNotice',"let activeTabId=1,isDirty=false,phase=0;function switchTab(){}function saveActiveTabState(){tabs[0].content='late edit '+(++phase);tabs[0].dirty=true;isDirty=true}async function saveFile(){tabs[0].dirty=false;isDirty=false;return true}"+code+";return closeTab;")([tab],()=>{prompts++;return true},s=>notices.push(s));
  await run(1);assert.equal(prompts,1);assert.equal(tab.content,'late edit 2');assert.equal(tab.dirty,true);assert.match(notices[0],/changed during saving/);
});
test('web save refuses stale disk bytes and unconfirmed browser downloads', async () => {
  const code=between('async function saveFile()', '// When opening a file');
  const bytes=new Uint8Array([65]),tab={id:1,content:'draft',dirty:true,webDiskBytes:bytes};
  let writes=0,downloads=0,completed=0;const notices=[];
  const handle={getFile:async()=>({arrayBuffer:async()=>new Uint8Array([66]).buffer}),createWritable:async()=>{writes++;throw Error('must not write')}};
  const api=new Function('tab','handle','notices','Blob','download','complete',"const tabs=[tab],window={navigator:{locks:{request:async(name,options,fn)=>fn({})}}},document={getElementById:()=>({value:'note.md'}),createElement:()=>({click:download})},URL={createObjectURL:()=>'',revokeObjectURL(){}},setTimeout=()=>{};let activeTabId=1,fileHandle=handle,webSaveInProgress=false,webOpenInProgress=false;const editor={value:'draft'};function getActiveTab(){return tab}function workspaceNotice(s){notices.push(s)}function webSaveTargetAvailable(){return true}function finishDocumentSave(){complete()}"+code+";return {saveFile,detach:()=>fileHandle=null};")(tab,handle,notices,Blob,()=>downloads++,()=>completed++);
  assert.equal(await api.saveFile(),false);assert.equal(writes,0);assert.match(notices[0],/changed/);
  api.detach();assert.equal(await api.saveFile(),false);assert.equal(downloads,1);assert.equal(completed,0);assert.equal(tab.dirty,true);
});

test('web open and save are mutually exclusive and repeat opening preserves existing document identity', async () => {
  const identity=between('async function findWebHandleOwner(', '// File writes');
  const open=between('async function openFileWithHandle(', 'function syncTabName()');
  const original={id:1,handle:{key:'same'},content:'draft',dirty:true};
  const tabs=[original],notices=[];let picked,switched=0,opened=0;
  const handle={key:'same',isSameEntry:async other=>other.key==='same',getFile:async()=>({name:'note.md',arrayBuffer:async()=>new Uint8Array([65]).buffer})};
  const api=new Function('tabs','picker','notices','switcher','show','TextDecoder',"const window={showOpenFilePicker:picker};let webOpenInProgress=false,webSaveInProgress=false;function workspaceNotice(s){notices.push(s)}function switchTab(id){switcher(id)}function showWebDocument(){show()}function getActiveTab(){return tabs[0]}"+identity+open+";return {openFileWithHandle,busy:()=>webOpenInProgress};")(tabs,()=>new Promise(resolve=>picked=resolve),notices,id=>switched=id,()=>opened++,TextDecoder);
  const pending=api.openFileWithHandle();assert.equal(api.busy(),true);assert.equal(await api.openFileWithHandle(),true);
  picked([handle]);assert.equal(await pending,true);assert.equal(api.busy(),false);assert.equal(switched,1);assert.equal(opened,0);assert.equal(original.content,'draft');
});
test('web save aborts staged bytes if disk changes during writing', async () => {
  const code=between('async function saveFile()', '// When opening a file');
  const tab={id:1,content:'draft',dirty:true,webDiskBytes:new Uint8Array([65])};
  let reads=0,aborts=0,closes=0;const notices=[];
  const handle={getFile:async()=>({arrayBuffer:async()=>new Uint8Array([++reads===1?65:66]).buffer}),createWritable:async()=>({write:async()=>{},abort:async()=>{aborts++},close:async()=>{closes++}})};
  const save=new Function('tab','handle','notices','Blob',"const tabs=[tab],window={navigator:{locks:{request:async(name,options,fn)=>fn({})}}},document={getElementById:()=>({value:'note.md'})};let activeTabId=1,fileHandle=handle,webSaveInProgress=false,webOpenInProgress=false;const editor={value:'draft'};function getActiveTab(){return tab}function workspaceNotice(s){notices.push(s)}function webSaveTargetAvailable(){return true}function finishDocumentSave(){throw Error('must not save')}"+code+";return saveFile;")(tab,handle,notices,Blob);
  assert.equal(await save(),false);assert.equal(aborts,1);assert.equal(closes,0);assert.equal(tab.dirty,true);assert.match(notices[0],/changed during saving/);
});

test('malformed workspace cannot partially restore or discard another document', () => {
  const code=between('function restoreWorkspace(', 'function availableWorkspaceRecoveries()');
  const current={id:1,name:'live.md',content:'live unsaved',dirty:true};
  const source={tabs:[{id:2,name:'valid.md',content:'valid'},{id:2,name:'other.md',content:'other unique body'}]};
  const api=new Function('current','source',"let tabs=[current],activeTabId=1;const WORKSPACE_KEY='primary',localStorage={getItem:()=>JSON.stringify(source)};function resetDocumentSplitWorkspace(){throw Error('must not reset')}"+code+";return {restoreWorkspace,state:()=>tabs};")(current,source);
  assert.equal(api.restoreWorkspace(),false);assert.equal(api.state()[0],current);
});
test('web save readback mismatch does not mark the document saved or allow closing', async () => {
  const code=between('async function saveFile()', '// When opening a file');
  const tab={id:1,content:'draft',dirty:true,webDiskBytes:new Uint8Array([65]),savedText:'A'};
  let reads=0,finished=0,closes=0;const notices=[];
  const handle={getFile:async()=>({arrayBuffer:async()=>new Uint8Array([++reads<=2?65:66]).buffer}),createWritable:async()=>({write:async()=>{},abort:async()=>{},close:async()=>{closes++}})};
  const save=new Function('tab','handle','notices','Blob','complete',"const tabs=[tab],window={navigator:{locks:{request:async(name,options,fn)=>fn({})}}},document={getElementById:()=>({value:'note.md'})};let activeTabId=1,fileHandle=handle,webSaveInProgress=false,webOpenInProgress=false;const editor={value:'draft'};function getActiveTab(){return tab}function workspaceNotice(s){notices.push(s)}function webSaveTargetAvailable(){return true}function finishDocumentSave(){complete()}"+code+";return saveFile;")(tab,handle,notices,Blob,()=>finished++);
  assert.equal(await save(),false);assert.equal(closes,1);assert.equal(finished,0);assert.equal(tab.dirty,true);assert.match(notices[0],/changed after saving/);
});

test('browser windows share the same exclusive write lock and reject a competing save before touching disk', async () => {
  const code=between('async function saveFile()', '// When opening a file');
  let held=false,writes=0,releaseWrite;const notices=[];
  const manager={request:async(name,opts,fn)=>{
    assert.equal(name,'leaf-document-write-v1');assert.equal(opts.mode,'exclusive');assert.equal(opts.ifAvailable,true);
    if(held)return fn(null);
    held=true;try{return await fn({})}finally{held=false}
  }};
  let body=new Uint8Array([65]);const handle={getFile:async()=>({arrayBuffer:async()=>body.buffer}),createWritable:async opts=>{
    assert.equal(opts.mode,'exclusive');writes++;let pending;
    return {write:async blob=>{pending=new Uint8Array(await blob.arrayBuffer());await new Promise(resolve=>releaseWrite=resolve)},close:async()=>{body=pending},abort:async()=>{}}
  }};
  const make=tab=>new Function('tab','handle','manager','notices','Blob',"const tabs=[tab],window={navigator:{locks:manager}},document={getElementById:()=>({value:'note.md'})};let activeTabId=1,fileHandle=handle,webSaveInProgress=false,webOpenInProgress=false;const editor={value:tab.content};function getActiveTab(){return tab}function workspaceNotice(s){notices.push(s)}function webSaveTargetAvailable(){return true}function finishDocumentSave(){tab.dirty=false}"+code+";return saveFile;")(tab,handle,manager,notices,Blob);
  const a={id:1,content:'first draft',dirty:true,webDiskBytes:new Uint8Array([65])},b={id:1,content:'second draft',dirty:true,webDiskBytes:new Uint8Array([65])};
  const saveA=make(a),saveB=make(b),pending=saveA();
  while(!releaseWrite)await Promise.resolve();
  assert.equal(await saveB(),false);assert.equal(writes,1);assert.equal(b.dirty,true);assert.match(notices[0],/Another Leaf window/);
  releaseWrite();assert.equal(await pending,true);assert.equal(a.dirty,false);
  assert.equal(await saveB(),false);assert.equal(writes,1);assert.equal(b.dirty,true);assert.match(notices[1],/changed/);
});

test('web save preserves CRLF and legacy CR and refuses incomplete Unicode before writing', async () => {
  const code=between('async function saveFile()', '// When opening a file');
  for(const [eol,expected] of [['crlf','a\r\nb'],['cr','a\rb'],['lf','a\nb']]){
    let body=new Uint8Array([65]),staged,writes=0,finished=0;
    const tab={id:1,content:'a\nb',dirty:true,webEol:eol,webDiskBytes:body};
    const handle={getFile:async()=>({arrayBuffer:async()=>body.buffer}),createWritable:async()=>({write:async blob=>{writes++;staged=new Uint8Array(await blob.arrayBuffer())},close:async()=>{body=staged},abort:async()=>{}})};
    const api=new Function('tab','handle','Blob','complete',"const tabs=[tab],window={navigator:{locks:{request:async(n,o,fn)=>fn({})}}},document={getElementById:()=>({value:'note.md'})};let activeTabId=1,fileHandle=handle,webSaveInProgress=false,webOpenInProgress=false;const editor={value:tab.content};function getActiveTab(){return tab}function workspaceNotice(){}function webSaveTargetAvailable(){return true}function finishDocumentSave(){complete()}"+code+";return {saveFile,text:s=>editor.value=s};")(tab,handle,Blob,()=>finished++);
    assert.equal(await api.saveFile(),true);assert.equal(Array.from(body).join(','),Array.from(expected,c=>c.charCodeAt(0)).join(','));
    api.text('bad'+String.fromCharCode(0xd800));assert.equal(await api.saveFile(),false);assert.equal(writes,1);assert.equal(finished,1);
  }
});

test('two independently loaded browser windows cannot overwrite each other in a single transaction',async()=>{
  const {store,data}=workspaceStoreForTest();
  await Promise.all([
    store.save(null,'writer:a',recoveryDraft('A'),'a','2026-12-11T00:00:00Z'),
    store.save(null,'writer:b',recoveryDraft('B'),'b','2026-12-11T00:01:00Z')
  ]);
  assert.equal(data.get('primary').workspace.tabs[0].content,'A');
  assert.equal(data.get('writer:b').workspace.tabs[0].content,'B');
});

test('internal keyboard layout defaults off, records shortcuts and remaps only eligible physical keys', () => {
  const source=between("  const LAYOUT_SETTINGS_KEY = 'leaf-internal-layout-v1';", '  // ── Internal layout UI and editor integration ──');
  const api=new Function(source+';return {normalizeLayoutSettings,layoutShortcutFromEvent,layoutShortcutMatches,layoutShortcutLabel,mappedLayoutCharacter,sameLayoutModifiers};')();
  const event=(code,key,mods={})=>({code,key,ctrlKey:false,shiftKey:false,altKey:false,metaKey:false,isComposing:false,getModifierState:k=>k==='CapsLock'?!!mods.caps:k==='AltGraph'?!!mods.altGraph:false,...mods});
  const s=api.normalizeLayoutSettings(null);
  assert.deepEqual(s,{enabled:false,language:'EN',hide:false,vertical:'bottom',horizontal:'right',shortcut:{code:'Space',ctrl:true,shift:false,alt:false,meta:false}});
  assert.equal(api.layoutShortcutLabel(s.shortcut),'Ctrl + Space');
  assert.equal(api.layoutShortcutMatches(event('Space',' ',{ctrlKey:true}),s.shortcut),true);
  assert.equal(api.layoutShortcutMatches(event('Space',' ',{ctrlKey:true,shiftKey:true}),s.shortcut),false);
  assert.equal(api.layoutShortcutMatches(event('Space',' ',{ctrlKey:true,isComposing:true}),s.shortcut),false);
  const f8=api.layoutShortcutFromEvent(event('F8','F8'));
  assert.equal(api.layoutShortcutMatches(event('F8','F8'),f8),true);
  const chord=api.layoutShortcutFromEvent(event('ShiftLeft','Shift',{altKey:true,shiftKey:true}));
  assert.equal(api.layoutShortcutLabel(chord),'Alt + Shift');
  assert.equal(api.layoutShortcutFromEvent(event('Escape','Escape')),null);
  const mapped=(code,key,language,mods)=>api.mappedLayoutCharacter(event(code,key,mods),language);
  assert.equal(mapped('KeyT','е','EN'),'t');
  assert.equal(mapped('KeyT','t','RU'),'е');
  assert.equal(mapped('KeyT','t','RU',{shiftKey:true}),'Е');
  assert.equal(mapped('KeyT','t','RU',{caps:true,shiftKey:true}),'е');
  assert.equal(mapped('Backquote','\x60','RU'),'ё');
  assert.equal(mapped('Digit3','3','RU',{shiftKey:true}),'№');
  assert.equal(mapped('Slash','/','RU',{shiftKey:true}),',');
  assert.equal(mapped('KeyT','t','RU',{ctrlKey:true}),null);
  assert.equal(mapped('KeyT','t','RU',{altGraph:true}),null);
  assert.equal(mapped('KeyT','t','RU',{isComposing:true}),null);
  assert.equal(mapped('KeyT','Dead','RU'),null);
  assert.equal(mapped('Backspace','Backspace','RU'),null);
  assert.deepEqual(api.normalizeLayoutSettings({enabled:true,language:'RU',hide:true,vertical:'top',horizontal:'left',shortcut:f8}),
    {enabled:true,language:'RU',hide:true,vertical:'top',horizontal:'left',shortcut:f8});
  assert.equal(api.normalizeLayoutSettings({enabled:'true',shortcut:{code:'Escape'}}).enabled,false);
  assert.equal(api.normalizeLayoutSettings({shortcut:{code:'Escape'}}).shortcut.code,'Space');
});


test('internal keyboard editor integration handles remapping, shortcut capture, persistence and hiding', () => {
  const source=between('// ── Optional internal physical keyboard layout','// ── Mobile writing mode: no permanent chrome');
  const storage={}, nodes={}, edits=[], listeners={};
  function node(id){
    if(nodes[id])return nodes[id];
    const events={};
    const n={id,checked:false,hidden:false,disabled:false,textContent:'help',value:'',dataset:{},
      style:{display:'none',setProperty(k,v){this[k]=v}},
      setAttribute(k,v){this[k]=v},addEventListener(k,fn){(events[k]??=[]).push(fn)},
      fire(k,e={}){for(const fn of events[k]||[])fn(e)},focus(){}};
    return nodes[id]=n;
  }
  const editor=node('editor');
  Object.assign(editor,{value:'abc',selectionStart:1,selectionEnd:2,readOnly:false,
    setRangeText(ch,a,b){this.value=this.value.slice(0,a)+ch+this.value.slice(b);this.selectionStart=this.selectionEnd=a+ch.length},
    dispatchEvent(e){edits.push([e.type,e.data,this.value])}});
  const doc={getElementById:node,activeElement:editor},win={innerHeight:900,addEventListener(k,fn){listeners[k]=fn}};
  let prepared=0;
  class Input{constructor(type,props){this.type=type;Object.assign(this,props)}}
  new Function('document','window','editor','localStorage','InputEvent','prepareDocumentEdit','updateCursor','updateSelection','workspaceNotice',
    'let documentComposition=null;'+source)(doc,win,editor,{getItem:k=>storage[k]||null,setItem(k,v){storage[k]=v}},Input,()=>prepared++,()=>{},()=>{},()=>{});
  const indicator=node('layout-indicator'), enabled=node('chk-internal-layout'), hide=node('chk-layout-hide'), record=node('layout-record');
  const key=(code,k,mods={})=>({code,key:k,ctrlKey:false,altKey:false,shiftKey:false,metaKey:false,isComposing:false,repeat:false,cancelable:true,defaultPrevented:false,
    preventDefault(){this.defaultPrevented=true},stopImmediatePropagation(){this.stopped=true},getModifierState(){return false},...mods});
  const press=(code,k,mods)=>{const event=key(code,k,mods);editor.fire('keydown',event);return event};
  assert.equal(enabled.checked,false);assert.equal(indicator.hidden,true);
  assert.equal(press('KeyT','е').defaultPrevented,false);assert.equal(prepared,0);
  enabled.checked=true;enabled.fire('change');
  assert.equal(indicator.hidden,false);assert.equal(indicator.textContent,'EN');
  assert.equal(press('KeyT','е').defaultPrevented,true);
  assert.equal(editor.value,'atc');assert.equal(prepared,1);assert.deepEqual(edits,[['input','t','atc']]);
  assert.equal(press('Space',' ',{ctrlKey:true}).defaultPrevented,true);assert.equal(indicator.textContent,'RU');
  press('Space',' ',{ctrlKey:true,repeat:true});assert.equal(indicator.textContent,'RU');
  assert.equal(press('KeyT','е').defaultPrevented,false);assert.equal(prepared,1);
  assert.equal(press('KeyT','t',{isComposing:true}).defaultPrevented,false);
  assert.equal(press('KeyZ','z',{ctrlKey:true}).defaultPrevented,false);
  editor.readOnly=true;assert.equal(press('KeyT','t').defaultPrevented,false);editor.readOnly=false;
  record.fire('click');const f8=key('F8','F8');record.fire('keydown',f8);
  assert.equal(f8.defaultPrevented,true);assert.equal(record.textContent,'F8');
  assert.equal(press('Space',' ',{ctrlKey:true}).defaultPrevented,false);
  assert.equal(press('F8','F8').defaultPrevented,true);assert.equal(indicator.textContent,'EN');
  record.fire('click');record.fire('keydown',key('Escape','Escape'));assert.equal(record.textContent,'F8');
  record.fire('click');record.fire('keydown',key('AltLeft','Alt',{altKey:true}));
  record.fire('keydown',key('ShiftLeft','Shift',{altKey:true,shiftKey:true}));
  record.fire('keyup',key('ShiftLeft','Shift',{altKey:true}));
  assert.equal(record.textContent,'Alt + Shift');
  press('AltLeft','Alt',{altKey:true});press('ShiftLeft','Shift',{altKey:true,shiftKey:true});
  editor.fire('keyup',key('ShiftLeft','Shift',{altKey:true}));assert.equal(indicator.textContent,'RU');
  press('AltLeft','Alt',{altKey:true});press('ShiftLeft','Shift',{altKey:true,shiftKey:true});press('KeyX','X',{altKey:true,shiftKey:true});
  editor.fire('keyup',key('ShiftLeft','Shift',{altKey:true}));assert.equal(indicator.textContent,'RU');
  const v=node('layout-vertical'),h=node('layout-horizontal');
  v.value='top';v.fire('change');h.value='left';h.fire('change');
  assert.equal(indicator.dataset.vertical,'top');assert.equal(indicator.dataset.horizontal,'left');
  hide.checked=true;hide.fire('change');assert.equal(indicator.hidden,true);assert.equal(v.disabled,true);
  const saved=JSON.parse(storage['leaf-internal-layout-v1']);
  assert.equal(saved.enabled,true);assert.equal(saved.hide,true);assert.equal(saved.vertical,'top');assert.equal(saved.horizontal,'left');
  enabled.checked=false;enabled.fire('change');assert.equal(press('KeyT','t').defaultPrevented,false);
});

test('Markdown tokens preserve literal code and URL destinations', () => {
  const {parseMarkdown}=markdownSafetyMethods();
  assert.equal(parseMarkdown('`x_y_z`'),'<p><code>x_y_z</code></p>');
  assert.equal(parseMarkdown('```\n**literal**\n# heading\n- list\n```'),'<pre><code>**literal**\n# heading\n- list</code></pre>');
  assert.ok(parseMarkdown('[a](https://example.com/a_b_c)').includes('href="https://example.com/a_b_c"'));
  assert.ok(parseMarkdown('**bold** and _italic_').includes('<strong>bold</strong> and <em>italic</em>'));
  assert.ok(parseMarkdown('[a](java\nscript:alert(1))').includes('href="#"'));
});

test('status message cancellation prevents stale timers from overwriting the new message', () => {
  const source=between('let statusMsgBusy = false;', 'const editor  = ');
  let id=0;const jobs=new Map(),nodes=new Map();
  const document={getElementById(name){if(!nodes.has(name))nodes.set(name,{textContent:'',style:{},checked:true,classList:{add(){},remove(){}}});return nodes.get(name);}};
  const api=new Function('document','setTimeout','clearTimeout',source+';return {typeStatusMessage,cancelStatusMessage};')(
    document,(fn,ms)=>{jobs.set(++id,{fn,ms});return id;},key=>jobs.delete(key));
  api.typeStatusMessage('OLD');const old=[...jobs.values()][0];
  api.cancelStatusMessage();assert.equal(jobs.size,0);
  api.typeStatusMessage('NEW');old.fn();
  assert.equal(document.getElementById('welcome-msg').textContent,'');
  const next=[...jobs.entries()][0];jobs.delete(next[0]);next[1].fn();
  assert.equal(document.getElementById('welcome-msg').textContent,'N');
});

test('Markdown preview preserves intraword underscores, titled links, nested lists and numbering',()=>{
  const {parseMarkdown}=markdownSafetyMethods();
  assert.equal(parseMarkdown('foo_bar_baz'),'<p>foo_bar_baz</p>');
  assert.ok(parseMarkdown('[a](https://example.com "title")').includes('href="https://example.com" title="title"'));
  assert.ok(parseMarkdown('[a](https://example.com/a(b(c)d)e)').includes('href="https://example.com/a(b(c)d)e"'));
  assert.equal(parseMarkdown('3. third\n4. fourth'),'<ol start="3"><li>third</li><li>fourth</li></ol>');
  assert.equal(parseMarkdown('- parent\n  - child\n- sibling'),'<ul><li>parent<ul><li>child</li></ul></li><li>sibling</li></ul>');
  assert.ok(parseMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |').includes('<table>'));
});
test('document statistics avoid split arrays and reuse unchanged results',()=>{
  const source=between('function countDocumentStats(', 'function updateStats()');
  const count=new Function(source+';return countDocumentStats;')();
  const first=count('one two\nthree  \n');assert.deepEqual(first,{words:3,lines:3});
  assert.equal(count('one two\nthree  \n'),first);assert.deepEqual(count(''),{words:0,lines:1});
});
test('ZIP size limit is enforced before emitting an oversized archive',()=>{
  const source=between('function getMarkdownExportEntries(', 'async function exportAllMarkdown()');
  const make=new Function('TextEncoder','Blob',source+';return makeMarkdownZip;')(TextEncoder,Blob);
  assert.throws(()=>make([{name:'a.md',content:'x'.repeat(200)}],128),/32 MB/);
});

test('latest text processing keeps one running and one newest pending request and ignores obsolete results',async()=>{
  const source=between('function createLatestTextJob(', 'function previewWorkerSource()');
  const create=new Function(source+';return createLatestTextJob;')();
  const pending=[],delivered=[],tab={};
  const submit=create(job=>new Promise(resolve=>pending.push({job,resolve})),(job,result)=>delivered.push(result),()=>{throw Error('unexpected failure');});
  submit({value:'A',tab,kind:'preview'});submit({value:'A',tab,kind:'preview'});
  submit({value:'B',tab,kind:'preview'});submit({value:'C',tab,kind:'preview'});
  assert.equal(pending.length,1);pending.shift().resolve('A');await Promise.resolve();
  assert.equal(pending.length,1);assert.equal(pending[0].job.value,'C');
  pending.shift().resolve('C');await Promise.resolve();
  assert.deepEqual(delivered,['C']);
});
test('unchanged transactional snapshots retain their existing durable revision',async()=>{
  const {store,data}=workspaceStoreForTest();
  await store.save(null,'writer:a',recoveryDraft('A'),'a1','2026-12-11T00:00:00Z');
  const second=await store.save('a1','writer:a',recoveryDraft('A'),'a2','2026-12-11T00:01:00Z');
  assert.equal(second.revision,'a1');assert.equal(data.get('primary').revision,'a1');
});

test('damaged primary is preserved as evidence when an independent valid backup is restored',async()=>{
  const {store,data}=workspaceStoreForTest();
  data.set('primary',{key:'primary',revision:'corrupt',workspace:{tabs:'invalid'},savedAt:'2026-12-11T00:00:00Z'});
  await store.save(null,'writer:other',recoveryDraft('valid backup'),'other','2026-12-11T00:01:00Z');
  const chosen=await store.get('writer:other');
  await store.restore(chosen,recoveryDraft('live'),'repaired','2026-12-11T00:02:00Z');
  assert.equal(data.get('primary').workspace.tabs[0].content,'valid backup');
  assert.equal(data.get('evidence:repaired:primary').workspace.tabs,'invalid');
  assert.ok(!(await store.list()).some(row=>row.key.startsWith('evidence:')));
});

test('sparse document checkpoints match reference cursor positions and count without newline-sized arrays',()=>{
  const source=between('function analyzeLargeDocument(', 'function queueLargeStats(');
  const api=new Function(source+';return {analyzeLargeDocument,cursorFromCheckpoint};')();
  const text='a\nb c\n'.repeat(25000);
  const data=api.analyzeLargeDocument(text);
  assert.equal(data.words,75000);assert.equal(data.lines,50001);
  assert.ok(data.checkpoints.length<100);
  for(const end of [0,1,2,16383,16384,65536,text.length]){
    const prefix=text.slice(0,end),lines=prefix.split('\n');
    assert.deepEqual(api.cursorFromCheckpoint(text,end,data.checkpoints),{line:lines.length,column:lines.at(-1).length+1});
  }
});
test('underscore emphasis preserves internal word underscores without consuming an invalid closing marker',()=>{
  const {parseMarkdown}=markdownSafetyMethods();
  assert.equal(parseMarkdown('foo_bar_baz'),'<p>foo_bar_baz</p>');
  assert.equal(parseMarkdown('_foo_bar_'),'<p><em>foo_bar</em></p>');
  assert.equal(parseMarkdown('__foo_bar__'),'<p><strong>foo_bar</strong></p>');
});

test('IndexedDB application callback failure aborts all writes and preserves the prior primary',async()=>{
  const {store,data,failPut}=workspaceStoreForTest();
  await store.save(null,'writer:a',recoveryDraft('A'),'a','2026-12-11T00:00:00Z');
  await store.save(null,'writer:b',recoveryDraft('B'),'b','2026-12-11T00:01:00Z');
  const chosen=await store.get('writer:b');
  failPut('primary');
  await assert.rejects(store.restore(chosen,recoveryDraft('live'),'r','2026-12-11T00:02:00Z'),/synthetic request creation failure/);
  assert.equal(data.get('primary').workspace.tabs[0].content,'A');
  assert.equal(data.has('history:r:primary'),false);
  assert.equal(data.has('history:r:live'),false);
});
test('a malformed primary with a missing revision is never overwritten by a normal save',async()=>{
  const {store,data}=workspaceStoreForTest();
  data.set('primary',{key:'primary',workspace:{tabs:[null]}});
  const result=await store.save(null,'writer:a',recoveryDraft('A'),'a','2026-12-11T00:00:00Z');
  assert.equal(result.conflict,true);
  assert.equal(data.get('primary').workspace.tabs[0],null);
  assert.equal(data.get('writer:a').workspace.tabs[0].content,'A');
});
test('tab admission refuses new editable native documents at capacity without blocking readonly help',()=>{
  const source=between('function canAddDocumentTab(', 'function newTab()');
  const tabs=Array.from({length:60},()=>({}));
  const notices=[];
  const canAdd=new Function('tabs','workspaceNotice','isLeafNativeDesktop',source+';return canAddDocumentTab;')(tabs,s=>notices.push(s),()=>true);
  assert.equal(canAdd(),false);assert.equal(canAdd(true),true);assert.equal(notices.length,1);
  tabs.pop();assert.equal(canAdd(),true);
});

test('browser recovery drains a newer accepted snapshot after an older write fails',async()=>{
  const code=between('function persistWorkspace() {','function scheduleWorkspaceSave()');
  let body='old',rejectFirst;const writes=[],notices=[];
  const store={save:async(_expected,_key,snapshot)=>{
    writes.push(snapshot);
    if(writes.length===1)return await new Promise((_,reject)=>{rejectFirst=reject});
    return {revision:'new',conflict:false};
  }};
  const persist=new Function('store','snapshot','notice', "let workspaceSaveTimer=null,workspaceFirstEditAt=0,browserWorkspaceRestoring=false,browserRecoveryBusy=false,browserWorkspaceWriteBlocked=false,browserWorkspaceStore=store,browserWorkspaceRevision=null,workspaceConflictKey='writer:a',latestBrowserSnapshot=null,workspaceSaveInFlight=null,storageWarningShown=false;function workspaceSnapshot(){return snapshot()}function nextWorkspaceRevision(){return 'rev'}function workspaceNotice(s){notice(s)}"+code+";return persistWorkspace;")(store,()=>body,s=>notices.push(s));
  const first=persist();await Promise.resolve();
  body='new';const next=persist();assert.equal(first,next);
  rejectFirst(Error('temporary write failure'));
  assert.equal(await next,true);assert.deepEqual(writes,['old','new']);assert.deepEqual(notices,[]);
});
test('browser save rejects an externally grown file before allocating its bytes or opening a writable stream',async()=>{
  const code=between('async function saveFile()', '// When opening a file');
  const notices=[];let reads=0,writes=0;
  const handle={getFile:async()=>({size:32*1024*1024+1,arrayBuffer:async()=>{reads++;throw Error('must not read')}}),createWritable:async()=>{writes++;throw Error('must not write')}};
  const tab={id:1,content:'draft',dirty:true,handle};
  const save=new Function('tab','handle','notices','Blob',"const tabs=[tab],window={navigator:{locks:{request:async(name,options,fn)=>fn({})}}},document={getElementById:()=>({value:'note.md'})};let activeTabId=1,fileHandle=handle,webSaveInProgress=false,webOpenInProgress=false;const editor={value:'draft'};function getActiveTab(){return tab}function workspaceNotice(s){notices.push(s)}function webSaveTargetAvailable(){return true}function finishDocumentSave(){throw Error('must not save')}"+code+";return saveFile;")(tab,handle,notices,Blob);
  assert.equal(await save(),false);assert.equal(reads,0);assert.equal(writes,0);assert.equal(tab.dirty,true);assert.ok(notices.length);
});

test('valid-looking workspace with absent revision remains protected and sparse workspaces are rejected',async()=>{
  const {store,data}=workspaceStoreForTest();
  data.set('primary',{key:'primary',workspace:recoveryDraft('older')});
  const result=await store.save(null,'writer:a',recoveryDraft('new'),'new','2026-12-11T00:00:00Z');
  assert.equal(result.conflict,true);
  assert.equal(data.get('primary').workspace.tabs[0].content,'older');
  assert.equal(data.get('writer:a').workspace.tabs[0].content,'new');
  const sparse=recoveryDraft('draft');sparse.tabs.length=2;
  await assert.rejects(store.save(null,'writer:b',sparse,'sparse','2026-12-11T00:01:00Z'),/Invalid workspace snapshot/);
  assert.equal(data.has('writer:b'),false);
});


test('reopening a changed web file refreshes only a clean tab and reconciles late input', async () => {
  const identity=between('async function findWebHandleOwner(', '// File writes');
  const open=between('async function openFileWithHandle(', 'function syncTabName()');
  for(const scenario of ['clean','dirty','late','same']){
    const original={id:1,handle:{key:'same'},content:'A',dirty:scenario==='dirty',webDiskBytes:new Uint8Array([65])};
    const bytes=new Uint8Array([scenario==='same'?65:66]);
    const handle={key:'same',isSameEntry:async other=>other.key==='same',getFile:async()=>({name:'note.md',size:1,arrayBuffer:async()=>bytes.buffer})};
    const notices=[],calls=[];
    const api=new Function('tabs','handle','notices','calls','scenario','TextDecoder',
      "const window={showOpenFilePicker:async()=>[handle]};let webOpenInProgress=false,webSaveInProgress=false;"+
      "function workspaceNotice(s){notices.push(s)}function switchTab(id){calls.push('switch')}"+
      "function saveActiveTabState(){calls.push('snapshot');if(scenario==='late'){tabs[0].content='new typing';tabs[0].dirty=true}}"+
      "function showWebDocument(name,text,handle,tab){calls.push('refresh');if(tab!==tabs[0])throw Error('wrong tab');tab.content=text;return true}"+
      identity+open+";return openFileWithHandle;"
    )([original],handle,notices,calls,scenario,TextDecoder);
    assert.equal(await api(),true);
    assert.deepEqual(calls,scenario==='clean'?['snapshot','switch','refresh']:['snapshot','switch']);
    assert.equal(original.content,scenario==='clean'?'B':scenario==='late'?'new typing':'A');
    assert.equal(original.webDiskBytes[0],scenario==='clean'?66:65);
    if(scenario==='dirty'||scenario==='late')assert.match(notices[0],/Unsaved edits remain intact/);
  }
});
