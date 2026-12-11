const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

test('web/PWA editor is self contained; desktop-only files stay separate', () => {
  const html = fs.readFileSync(path.join(root, 'editor.html'), 'utf8');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.ok(!html.includes('desktop-bridge.js'));
  assert.ok(!sw.includes('desktop-bridge.js'));
  // Documentation may mention Rust paths: only executable desktop imports are excluded.
  assert.ok(!/<script[^>]+src=["'][^"']*(?:desktop-bridge|src-tauri)/i.test(html));
  assert.ok(html.includes("if (!isLeafNativeDesktop() && 'serviceWorker' in navigator"));
  assert.ok(!sw.includes('src-tauri'));
});

test('desktop source bridge parses and implements OS file entry points', () => {
  const source = fs.readFileSync(path.join(root, 'desktop', 'desktop-bridge.js'), 'utf8');
  assert.doesNotThrow(() => new Function(source));
  for (const token of ['desktop_open_dialog','desktop_save','desktop_restore',
    'desktop_save_session', 'desktop_open_path', 'desktop_export_zip', 'desktop_open_external', 'nativePath', 'expectedRevision', 'onCloseRequested']) {
    assert.ok(source.includes(token), token);
  }
});

test('Tauri capabilities do not enable unrestricted file system APIs', () => {
  const capability = require('../src-tauri/capabilities/default.json');
  assert.deepEqual(capability.permissions, ['core:default', 'core:window:allow-destroy',
    'core:window:allow-close', 'core:window:allow-minimize',
    'core:window:allow-toggle-maximize', 'core:window:allow-is-maximized',
    'core:window:allow-start-dragging']);
  assert.deepEqual(capability.windows, ['main']);
});

test('Tauri and web release identifiers are coherent', () => {
  const config = require('../src-tauri/tauri.conf.json');
  const cargo = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  assert.match(config.version, /^\d+\.\d+\.\d+$/);
  assert.ok(cargo.includes('version = "'+config.version+'"'));
  assert.ok(fs.readFileSync(path.join(root, 'README.md'), 'utf8').includes('alt="v'+config.version+'"'));
});

test('desktop stage creates offline assets without adding web-only service worker', () => {
  const {execFileSync} = require('node:child_process');
  execFileSync(process.execPath, [path.join(root, 'desktop', 'stage.cjs')]);
  const dist = fs.readFileSync(path.join(root, 'desktop', 'dist', 'index.html'), 'utf8');
  assert.ok(dist.includes('desktop-bridge.js'));
  assert.ok(dist.includes('id="desktop-titlebar"'));
  // The portable ZIP and installed Setup share this exact staged UI: the PWA
  // installer must remain hidden even if WebView2 fires beforeinstallprompt.
  assert.match(dist, /<body\b[^>]*\bdata-leaf-desktop\s*=\s*["']true["']/i);
  assert.ok(dist.includes('id="leaf-native-install-guard"'));
  assert.match(dist, /#install-group, body\[data-leaf-desktop="true"\] #btn-install \{ display:none !important; \}/);
  assert.ok(dist.includes('function isLeafNativeDesktop()'));
  assert.ok(dist.includes("if (isLeafNativeDesktop()) {"));
  const webEditor = fs.readFileSync(path.join(root, 'editor.html'), 'utf8');
  assert.ok(!/<body\b[^>]*\bdata-leaf-desktop\s*=\s*["']true["']/i.test(webEditor));
  assert.ok(!webEditor.includes('id="leaf-native-install-guard"'));
  assert.ok(dist.includes('data-tauri-drag-region'));
  assert.ok(dist.includes('desktop-titlebar.css'));
  assert.ok(dist.includes('desktop-titlebar.js'));
  assert.ok(!fs.readFileSync(path.join(root, 'editor.html'), 'utf8').includes('desktop-titlebar.js'));
  assert.ok(dist.includes('btn-desktop-save-as'));
  assert.ok(dist.includes('btn-desktop-check-updates'));
  assert.ok(dist.includes('id="settings-panel-about"'));
  const aboutSection = dist.slice(dist.indexOf('id="settings-panel-about"'), dist.indexOf('<!-- About Modal -->'));
  assert.ok(aboutSection.includes('id="btn-desktop-check-updates"'), 'updater controls live in Settings About');
  assert.ok(aboutSection.includes('id="desktop-update-panel"'));
  assert.ok(dist.includes('id="about-install-type"'));
  assert.ok(dist.includes('id="about-dialog-install-type"'));
  assert.ok(dist.includes('id="chk-about-show-startup"'));
  assert.ok(dist.includes('id="about-dialog-version"'));
  assert.ok(dist.includes('const SETTINGS_TAB_NAMES = Array.from('), 'all six settings tabs must be interactive');
  assert.ok(dist.includes('id="about-dialog-version">v'+require('../src-tauri/tauri.conf.json').version), 'welcome popup must have actual new version');
  // Regressions seen in v1.11.1: old native startup defaults forced Welcome
  // back on, and Settings remained visible underneath the popup after restart.
  assert.ok(dist.includes("const ABOUT_STARTUP_KEY = 'leaf-about-startup-explicit-v1'"));
  assert.ok(dist.includes("if (readAboutStartupPreference()) showAboutDialog()"));
  assert.ok(dist.includes("document.getElementById('settings-overlay').style.display = 'none';"));
  assert.ok(dist.includes("document.getElementById('about-overlay').style.display = 'none';"));
  assert.ok(dist.includes("document.getElementById('settings-overlay').style.display='none';"));
  assert.ok(!dist.includes("aboutStartup.checked = document.body.dataset.leafDesktop === 'true'"));

  assert.ok(dist.includes('id="about-current-version">v'+require('../src-tauri/tauri.conf.json').version), 'Settings About must have current version');
  const popup = dist.slice(dist.indexOf('<!-- About Modal -->'),dist.indexOf('<script>',dist.indexOf('<!-- About Modal -->')));
  assert.ok(popup.includes('original repository') && popup.includes('fork repository'), 'welcome popup credits must not regress');
  assert.ok(!popup.includes('Version, repositories and updates are in Settings'));
  assert.ok(!popup.includes('buy me a coffee') && !popup.includes('buy Dan a coffee'));
  const original = aboutSection.indexOf('Original Leaf by Dan');
  const coffee = aboutSection.indexOf('>buy Dan a coffee</a>');
  assert.ok(original >= 0 && coffee > original && coffee-original < 500, 'support link stays beside original repository');
  const heading=aboutSection.indexOf('>Repositories</h4>');
  const actions=aboutSection.indexOf('class="settings-about-actions"');
  const fork=aboutSection.indexOf('Fork maintained by');
  assert.ok(heading>=0 && heading<actions && actions<fork && fork<original,
    'GitHub actions move directly under Repositories and before both credits');
  assert.match(aboutSection, /<p class="settings-about-repo">Original Leaf by Dan · [^\n]*buy Dan a coffee<\/a><\/p>/);


  assert.ok(dist.includes('id="settings-panel-about"'));
  assert.ok(!fs.readFileSync(path.join(root, 'editor.html'), 'utf8').includes('btn-desktop-check-updates'));
  assert.ok(dist.includes('id="btn-desktop-releases"'));
  assert.ok(!fs.readFileSync(path.join(root, 'editor.html'), 'utf8').includes('id="btn-desktop-releases"'));

  assert.ok(dist.includes("if(!isLeafNativeDesktop()){\n  initializeBrowserWorkspace();"));
  assert.ok(dist.includes("if(typeof isLeafNativeDesktop==='function'&&isLeafNativeDesktop())return Promise.resolve(false);"));
  const scripts=source=>[...source.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match=>match[1]);
  assert.deepEqual(scripts(dist),scripts(fs.readFileSync(path.join(root,'editor.html'),'utf8').replace(/\r\n/g,'\n')), 'desktop staging must not rewrite executable web code');
  // The website keeps the browser persistence path; desktop has separate restoration.
  const web = fs.readFileSync(path.join(root, 'editor.html'), 'utf8');
  assert.ok(web.includes("window.addEventListener('pagehide', persistWorkspace);"));
  assert.ok(web.includes("initializeBrowserWorkspace();"));
  assert.ok(!dist.includes('<link rel="manifest"'));
  assert.ok(!fs.existsSync(path.join(root, 'desktop', 'dist', 'sw.js')));
  const icon = fs.readFileSync(path.join(root, 'src-tauri', 'icons', 'icon.ico'));
  assert.equal(icon.readUInt16LE(2), 1);
  assert.equal(icon.readUInt32LE(18), 22);
  const png = fs.readFileSync(path.join(root, 'src-tauri', 'icons', 'icon.png'));
  assert.deepEqual(png, fs.readFileSync(path.join(root, 'leaf-icon-192.png')));
  assert.deepEqual(png.subarray(0, 8), Buffer.from([137,80,78,71,13,10,26,10]));
  assert.equal(png.readUInt32BE(16), 192);
  assert.equal(png.readUInt32BE(20), 192);
  assert.deepEqual(icon.subarray(22), png, 'native PNG and ICO must use the same source');
});

test('native drop reading requires a prior OS drag/drop authorization', () => {
  const source = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'main.rs'), 'utf8');
  assert.ok(source.includes('dropped: Mutex<HashSet<String>>'));
  assert.ok(source.includes('on_webview_event('));
  assert.ok(source.includes('tauri::DragDropEvent::Drop'));
  assert.ok(source.includes('.remove(&key)'));
  assert.ok(source.includes('authorized != expected'));
  assert.ok(source.includes('write_checked('));
});

test('desktop restart preserves a discarded dirty draft as a separate recovery tab', () => {
  const source = fs.readFileSync(path.join(root, 'desktop', 'desktop-bridge.js'), 'utf8');
  const start = source.indexOf('  function restoredTab(');
  const end = source.indexOf('\n  async function restore()', start);
  assert.ok(start >= 0 && end > start);
  const create = result => new Function('confirm', 'workspaceNotice', source.slice(start, end) + ';return restoredTab;')(() => result, () => {});
  const item = {
    saved: {name:'report.md',path:'example-path.md',dirty:true,draft:'my unsaved edit',
      revision:'before',label:'Journal',browserTitle:'Work'},
    disk: {name:'report.md',path:'example-path.md',content:'external change',revision:'after'}
  };
  const recoveries = [];
  const disk = create(false)(item, 1, recoveries);
  assert.equal(disk.content, 'external change');
  assert.equal(disk.dirty, false);
  assert.equal(disk.nativePath, 'example-path.md');
  assert.equal(recoveries.length, 1);
  assert.equal(recoveries[0].content, 'my unsaved edit');
  assert.equal(recoveries[0].dirty, true);
  assert.equal(recoveries[0].nativePath, null);
  assert.match(recoveries[0].name, /recovery/);

  const recovered = [];
  const draft = create(true)(item, 1, recovered);
  assert.equal(draft.content, 'my unsaved edit');
  assert.equal(draft.dirty, true);
  assert.equal(draft.nativePath, null); // external change requires Save As
  assert.equal(recovered.length, 0);

  const sameDisk = structuredClone(item);
  sameDisk.saved.revision = 'after';
  const ordinary = create(true)(sameDisk, 2, []);
  assert.equal(ordinary.nativePath, 'example-path.md');
  assert.equal(ordinary.dirty, true);
  assert.equal(ordinary.savedText,'external change');
  assert.equal(draft.savedText,undefined);

  const unknownRevision = structuredClone(item);
  unknownRevision.saved.revision = null;
  const unverified = create(true)(unknownRevision, 3, []);
  assert.equal(unverified.nativePath, null);
});

test('desktop restart never rebinds a removed file to an unsaved draft', () => {
  const source = fs.readFileSync(path.join(root, 'desktop', 'desktop-bridge.js'), 'utf8');
  const start = source.indexOf('  function restoredTab(');
  const end = source.indexOf('\n  async function restore()', start);
  const restoredTab = new Function('confirm', source.slice(start, end) +
    ';return restoredTab;')(() => { throw new Error('Missing files cannot be read from disk'); });
  const missing = restoredTab({
    saved: {name:'lost.md',path:'no-longer-present.md',dirty:true,draft:'important'},
    disk:null, error:'File was moved'
  }, 5, []);
  assert.equal(missing.content, 'important');
  assert.equal(missing.nativePath, null);
  assert.equal(missing.dirty, true);
  assert.equal(missing.name, 'lost.md');
});

test('desktop routes safe external links through OS while rejecting unsupported schemes', () => {
  const bridge = fs.readFileSync(path.join(root, 'desktop', 'desktop-bridge.js'), 'utf8');
  const native = fs.readFileSync(path.join(root, 'src-tauri','src','main.rs'), 'utf8');
  assert.ok(bridge.includes("invoke('desktop_open_external', {url:safeTarget})"));
  assert.ok(bridge.includes("link.id === 'btn-desktop-releases'"));
  assert.ok(bridge.includes("event.stopImmediatePropagation()"));
  assert.ok(native.includes('fn permitted_external_url('));
  assert.ok(native.includes('parsed.username().is_empty()'));
  assert.ok(native.includes('"mailto"'));
});

test('native file saves preserve original CRLF style', () => {
  const bridge = fs.readFileSync(path.join(root, 'desktop','desktop-bridge.js'), 'utf8');
  const backend = fs.readFileSync(path.join(root, 'src-tauri','src','main.rs'), 'utf8');
  assert.ok(bridge.includes("lineEnding: tab.nativeEol || 'lf'"));
  assert.ok(bridge.includes("tab.nativeEol = doc.lineEnding || 'lf'"));
  assert.ok(backend.includes('fn apply_line_ending('));
  assert.ok(backend.includes('fn source_line_endings_are_preserved_through_normalized_textarea_edits()'));
});

test('About distinguishes embedded README help from the actual changelog', () => {
  const html = fs.readFileSync(path.join(root, 'editor.html'), 'utf8');
  assert.ok(html.includes('<button type="button" id="btn-about-readme">README</button>'));
  assert.ok(html.includes("document.getElementById('btn-about-readme').addEventListener('click'"));
  assert.ok(html.includes('<button id="btn-about-dialog-readme" type="button">README</button>'));
  assert.ok(html.includes('id="about-dialog-version"'));
  assert.ok(html.includes('id="about-dialog-install-type"'));
  const popup=html.split('<!-- About Modal -->')[1].split('<script>')[0];
  assert.ok(!popup.includes('buy me a coffee'));
  assert.ok(!popup.includes('buy Dan a coffee'));
  assert.ok(html.includes('>buy Dan a coffee</a>'));

  assert.ok(html.includes('https://github.com/lgg/leaf/blob/main/CHANGELOG.md'));
  assert.ok(html.includes('https://github.com/lgg/leaf/releases'));
});

test('Windows release binaries are gated against real/embedded host paths', () => {
  const {countLeaks} = require('../desktop/check-binary.cjs');
  const synthetic = 'C:\\Users\\Example\\.cargo\\registry\\src\\crate.rs';
  assert.ok(countLeaks(Buffer.from(synthetic, 'utf8'), {}) > 0);
  assert.ok(countLeaks(Buffer.from(synthetic, 'utf16le'), {}) > 0);
  assert.ok(countLeaks(Buffer.from('D:\\build\\.cargo\\registry\\src\\file.rs'), {}) > 0);
  assert.ok(countLeaks(Buffer.concat([Buffer.from('a'),Buffer.from(synthetic, 'utf16le')]), {}) > 0);
  assert.ok(countLeaks(Buffer.from('D:\\build\\repo\\src\\main.rs'), {GITHUB_WORKSPACE:'D:\\build\\repo'}) > 0);
  assert.equal(countLeaks(Buffer.from('Windows build. Source maps: /leaf-source/lib.rs'), {}), 0);
});

test('desktop session persists through native commands only and migrates older previews safely', () => {
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(bridge.includes("invoke('desktop_save_session', {session: snapshot})"));
  assert.ok(bridge.includes("registerNativeWorkspaceScheduler(scheduleSession);"));
  assert.ok(!bridge.includes('browserSchedule()'));
  assert.ok(bridge.includes("const primaryRestored=typeof restoreWorkspace==='function'&&restoreWorkspace(null, workspace=>{"));
  assert.ok(bridge.includes('tab.nativePath = null;'));
  assert.ok(bridge.includes('if (!tab.readonly) tab.dirty = true;'));
});

test('desktop dirty tabs offer Save, Discard and Cancel without affecting web behavior', () => {
  const html = fs.readFileSync(path.join(root, 'editor.html'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(html.includes("if (!answer && !confirm('Discard unsaved changes in"));
  assert.ok(html.includes("!confirm('Discard unsaved changes in"));
  assert.ok(html.includes("if (answer) {\n      // Switch to it and save"));
});

test('Windows CI blocks public binaries until private-path scanning passes', () => {
  const yaml = fs.readFileSync(path.join(root, '.github/workflows/desktop-windows.yml'), 'utf8');
  const scan = yaml.indexOf('Verify compiled EXE contains no private workstation paths');
  const binaryUpload = yaml.indexOf('Retain Windows binary for smoke testing');
  const portableUpload = yaml.indexOf('Retain portable ZIP for smoke testing');
  assert.ok(scan > 0 && binaryUpload > scan && portableUpload > scan);
  assert.ok(yaml.includes('CARGO_ENCODED_RUSTFLAGS'));
  assert.ok(yaml.includes('node desktop/check-binary.cjs src-tauri/target/release/leaf-desktop.exe'));
  assert.ok(yaml.includes('retention-days: 3'));
  assert.ok(!yaml.includes('pull_request:'));
  assert.ok(yaml.includes('windows-2022'));
});

test('binary privacy diagnostic labels reveal no raw host folders', () => {
  const {privatePathCategories} = require('../desktop/check-binary.cjs');
  const fake = Buffer.from('D:\\Users\\SampleUser\\.cargo\\registry\\src\\x.rs');
  const categories = privatePathCategories(fake, {USERPROFILE:'D:\\Users\\SampleUser', CARGO_HOME:'D:\\Users\\SampleUser\\.cargo'});
  assert.ok(categories.includes('profile-directory'));
  assert.ok(categories.includes('cargo-cache'));
  assert.ok(categories.includes('environment:USERPROFILE'));
  assert.ok(categories.includes('environment:CARGO_HOME'));
  assert.ok(!categories.join(',').includes('SampleUser'));
  assert.ok(!categories.join(',').includes('D:'));
});

test('merged main and trusted desktop branches use the privacy-gated GitHub-hosted Windows runner', () => {
  const yaml = fs.readFileSync(path.join(root, '.github/workflows/desktop-windows.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(yaml.includes('workflow_call:'));
  assert.ok(yaml.includes('runs-on: windows-2022'));
  assert.ok(yaml.includes('permissions:' + String.fromCharCode(10) + '  contents: read'));
  assert.ok(!yaml.includes('actions: write'));
  assert.ok(!yaml.includes('cleanup-known-unsafe-artifacts'));
  assert.ok(!yaml.includes('needs: cleanup-known-unsafe-artifacts'));
  assert.ok(!yaml.includes('pull_request:'));
  const scan = yaml.indexOf('Verify compiled EXE contains no private workstation paths');
  const upload = yaml.indexOf('Retain Windows binary for smoke testing');
  assert.ok(scan > 0 && upload > scan);
});

test('closing a tab does not discard edits typed while an asynchronous save is in progress', async () => {
  const html = fs.readFileSync(path.join(root,'editor.html'),'utf8');
  const start = html.indexOf('async function closeTab(');
  const end = html.indexOf("\ndocument.getElementById('btn-new-tab')", start);
  assert.ok(start >= 0 && end > start);
  const source = html.slice(start,end);
  assert.ok(source.indexOf('const afterSave = tabs.find') > source.indexOf('await saveFile()'));
  const openTabs = [{id:1,name:'draft.md',content:'latest edit',dirty:true}];
  const harness = new Function('tabs','window','confirm','switchTab','saveFile','workspaceNotice',
    'let activeTabId = 1; let isDirty = true; ' + source +
    '; return {closeTab, getTabs: () => tabs};')(
      openTabs, {leafDesktop:true}, () => true, () => {},
      async () => true, () => {}
    );
  await harness.closeTab(1);
  assert.equal(harness.getTabs().length,1);
  assert.equal(harness.getTabs()[0].content,'latest edit');
});

test('native save calls are serialized so concurrent file writes cannot use stale revisions', async () => {
  const source = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start = source.indexOf('  function queuedSave(');
  const end = source.indexOf('\n  function restoredTab(', start);
  assert.ok(start >= 0 && end > start);
  const code = source.slice(start,end);
  assert.ok(source.includes('save: () => queuedSave(false)'));
  assert.ok(source.includes('saveAs: () => queuedSave(true)'));
  let active = 0;
  const observed = [];
  let focused={id:1};
  const targets=[];
  const call = new Function('save','current', 'let saveQueue = Promise.resolve(),closing=false,restoring=false,nativeOpenPending=false; ' + code +
    '; return queuedSave;')(async (saveAs,tab) => {
      targets.push(tab.id);
      active++;
      assert.equal(active, 1, 'overlapping native writes are forbidden');
      observed.push(saveAs ? 'save-as-start' : 'save-start');
      await new Promise(resolve => setImmediate(resolve));
      observed.push(saveAs ? 'save-as-end' : 'save-end');
      active--;
      return true;
    },()=>focused);
  const first=call(false);focused={id:2};const second=call(true);focused={id:3};
  assert.deepEqual(await Promise.all([first,second]),[true,true]);
  assert.deepEqual(targets,[1,2]);
  assert.deepEqual(observed,['save-start','save-end','save-as-start','save-as-end']);
});

test('privacy-gated smoke-test artifacts remain available for a three-day artifact retention window', () => {
  const yaml = fs.readFileSync(path.join(root,'.github/workflows/desktop-windows.yml'),'utf8');
  const scan = yaml.indexOf('Verify compiled EXE contains no private workstation paths');
  const binary = yaml.indexOf('Retain Windows binary for smoke testing');
  const portable = yaml.indexOf('Retain portable ZIP for smoke testing');
  assert.ok(scan > 0 && binary > scan && portable > scan);
  assert.match(yaml.slice(binary, portable), /retention-days: 3/);
  assert.match(yaml.slice(portable), /retention-days: 3/);
});

test('privacy diagnostics report only numeric counts, never workstation paths', () => {
  const {sanitizedLeakCounts} = require('../desktop/check-binary.cjs');
  const synthetic = 'D:' + String.fromCharCode(92) + 'Users' + String.fromCharCode(92) +
    'SyntheticPerson' + String.fromCharCode(92) + '.cargo' +
    String.fromCharCode(92) + 'registry' + String.fromCharCode(92) + 'src';
  const stats = sanitizedLeakCounts(Buffer.concat([
    Buffer.from(synthetic,'utf8'), Buffer.from(synthetic,'utf16le'),
    Buffer.from('/leaf-source/source.rs /cargo-cache/crate.rs', 'utf8')
  ]));
  assert.ok(stats.singleByte.profile > 0);
  assert.ok(stats.singleByte.cargo > 0);
  assert.ok(stats.utf16.profile > 0 || stats.utf16Offset.profile > 0);
  assert.ok(stats.singleByte.remappedSource > 0);
  assert.ok(stats.singleByte.remappedCargo > 0);
  assert.ok(!JSON.stringify(stats).includes('SyntheticPerson'));
  assert.ok(!JSON.stringify(stats).includes('Users'));
});

test('Windows CI verifies Rust path remapping before expensive native compilation', () => {
  const yaml = fs.readFileSync(path.join(root, '.github/workflows/desktop-windows.yml'), 'utf8');
  assert.ok(yaml.includes("$profileIndex = 0"));
  assert.ok(yaml.includes('Get-ChildItem -LiteralPath $root -Directory -Force'));
  assert.ok(yaml.includes('Sort-Object { $_.Source.Length }'));
  assert.ok(yaml.includes("Join-Path $directory.FullName '.cargo'"));
  assert.ok(!yaml.includes("Target='/sanitized-profiles-c'"));
  assert.ok(yaml.includes('leaf-privacy-canary.rs'));
  assert.ok(yaml.includes('leaf-privacy-canary.exe'));
  assert.ok(yaml.includes('fn main() { println!("{}", file!()); }'));
  const probe = yaml.indexOf('Rust path remapping canary passed');
  const build = yaml.indexOf("@('build','--release','--manifest-path'");
  assert.ok(probe > 0 && build > probe, 'fail early before the full Windows release build');
  assert.ok(yaml.includes('node desktop/check-binary.cjs $probeExe'));
  assert.ok(yaml.includes('node desktop/check-binary.cjs src-tauri/target/release/leaf-desktop.exe'));
  assert.ok(!yaml.includes('pull_request:'));
});

test('Rust path remap selection never leaves a bare Windows profile username behind', () => {
  const yaml = fs.readFileSync(path.join(root,'.github/workflows/desktop-windows.yml'), 'utf8');
  assert.ok(yaml.includes('Source=$directory.FullName'));
  assert.ok(yaml.includes('Target="/private-profile-$profileIndex"'));
  assert.ok(yaml.includes('Target="/private-cargo-$profileIndex"'));
  assert.ok(yaml.includes('Target="/private-rustup-$profileIndex"'));
  // File paths are supplied as runtime variables, not hardcoded workstation paths.
  assert.ok(!yaml.includes('Source=\'C:\\Users\''));
  assert.ok(yaml.indexOf('Sort-Object { $_.Source.Length }') <
    yaml.indexOf('foreach ($pair in $prefixes)'));
});

test('profile-path diagnostics distinguish a PDB linker record without exposing identities', () => {
  const {sanitizedProfilePathKinds} = require('../desktop/check-binary.cjs');
  const prefix = 'C:' + String.fromCharCode(92) + 'Users' + String.fromCharCode(92) +
    'ExamplePerson' + String.fromCharCode(92);
  const codeView = Buffer.concat([
    Buffer.from('RSDS'), Buffer.alloc(20),
    Buffer.from(prefix + 'leaf-desktop.pdb'), Buffer.from([0])
  ]);
  const rustSource = Buffer.from(prefix + 'src' + String.fromCharCode(92) + 'lib.rs');
  const summary = sanitizedProfilePathKinds(Buffer.concat([codeView,rustSource]));
  assert.equal(summary.codeViewPdb, 1);
  assert.ok(summary.rustSource >= 1);
  assert.ok(!JSON.stringify(summary).includes('ExamplePerson'));
  assert.ok(!JSON.stringify(summary).includes('leaf-desktop'));
});

test('Windows linker is configured to avoid embedding absolute PDB paths', () => {
  const yaml = fs.readFileSync(path.join(root,'.github/workflows/desktop-windows.yml'),'utf8');
  assert.ok(yaml.includes("Select-String '^host:'"));
  assert.ok(yaml.includes("Contains('windows-msvc')"));
  assert.ok(yaml.includes('link-arg=/PDBALTPATH:%_PDB%'));
  const flags = yaml.indexOf('link-arg=/PDBALTPATH:%_PDB%');
  const build = yaml.indexOf("@('build','--release','--manifest-path'");
  assert.ok(flags > 0 && build > flags);
});

test('Windows production binary is scanned as built and never rewritten', () => {
  const yaml = fs.readFileSync(path.join(root,'.github/workflows/desktop-windows.yml'),'utf8');
  const scanner = yaml.indexOf('node desktop/check-binary.cjs src-tauri/target/release/leaf-desktop.exe');
  const upload = yaml.indexOf('Retain Windows binary for smoke testing');
  assert.ok(scanner > 0 && upload > scanner);
  assert.ok(!yaml.includes('sanitize-binary.cjs'));
  assert.ok(yaml.includes('if ($LASTEXITCODE -ne 0) { throw "Private path scan failed'));
});

test('opening an already-open file refreshes clean tabs but preserves dirty edits', () => {
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start = bridge.indexOf('  function refreshCleanTabFromDisk(');
  const end = bridge.indexOf('\n  function showDocument(', start);
  assert.ok(start >= 0 && end > start);
  const refresh = new Function(bridge.slice(start,end) +
    ';return refreshCleanTabFromDisk;')();
  const disk = {path:'synthetic.md',name:'synthetic.md',content:'new disk text',revision:'next-revision',lineEnding:'crlf'};
  const clean = {content:'old text',name:'synthetic.md',nativeRev:'old-revision',nativeEol:'lf',dirty:false};
  assert.equal(refresh(clean,disk),true);
  assert.equal(clean.content,'new disk text');
  assert.equal(clean.nativeRev,'next-revision');
  assert.equal(clean.nativeEol,'crlf');
  assert.equal(refresh(clean,disk),false);
  const dirty = {content:'valuable unsaved edits',nativeRev:'old-revision',dirty:true};
  assert.equal(refresh(dirty,disk),false);
  const pending={content:'saving',nativeRev:'old-revision',dirty:false,nativeSavePending:1};
  assert.equal(refresh(pending,disk),false);
  assert.equal(pending.content,'saving');
  assert.equal(dirty.content,'valuable unsaved edits');
  assert.equal(dirty.nativeRev,'old-revision');
  const open = bridge.slice(end,bridge.indexOf('\n  async function open(',end));
  assert.ok(open.indexOf('switchTab(existing.id)') < open.indexOf('refreshCleanTabFromDisk(existing, doc)'));
});

test('native close blocks duplicate requests until recovery is flushed and permits retry on failure', async () => {
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8').replace(/\r\n/g, '\n');
  const start = bridge.indexOf('win.onCloseRequested(async event => {');
  const end = bridge.indexOf('});\n  }\n\n  // OS-native drop event',start);
  assert.ok(start >= 0 && end > start);
  const source = bridge.slice(start, end + 2);
  const create = new Function('win','tabs','confirm','saveActiveTabState','flushSession','alert','safeError',
    'let closing=false,restoring=false,startupRestore=null,saveQueue=Promise.resolve();const document={body:{inert:false}}; ' + source + '; return () => closing;');
  let callback;
  let discarded = 0;
  let prevented = 0;
  let destroyed = 0;
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const win = {
    onCloseRequested(handler) { callback = handler; return {catch() {}}; },
    async destroy() { destroyed++; }
  };
  const closing = create(win,[{dirty:true}],() => {discarded++; return true;},
    () => {},() => pending,() => {},String);
  const evt = () => ({preventDefault() {prevented++;}});
  const first = callback(evt());
  const duplicate = callback(evt());
  await Promise.resolve();
  assert.equal(prevented, 2, 'both OS close events must be intercepted');
  assert.equal(discarded, 1, 'prompt once while a close is pending');
  assert.equal(destroyed, 0);
  assert.equal(closing(), true);
  release();
  await Promise.all([first,duplicate]);
  assert.equal(destroyed, 1);

  let secondHandler;
  let errors = 0;
  let attempts = 0;
  const failed = create({
    onCloseRequested(handler) {secondHandler=handler;return {catch() {}};},
    async destroy() {throw Error('should not destroy');}
  },[{dirty:false}],() => true,()=>{},async () => {
    attempts++;
    if (attempts === 1) throw Error('session write failed');
  },()=>{errors++;},String);
  await secondHandler(evt());
  assert.equal(errors,1);
  assert.equal(failed(),false);
  // The user can attempt to close again after the session error.
  await secondHandler(evt());
  assert.equal(attempts,2);
});

test('a failed desktop restore blocks native session writes and prevents closing with unsaved drafts', async () => {
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  assert.ok(bridge.includes('sessionRecoveryBlocked = true'));
  assert.ok(bridge.includes('if (restoring || sessionRecoveryBlocked) return pendingSession'));
  assert.ok(bridge.includes('if (restoring || sessionRecoveryBlocked) return;'));
  const start = bridge.indexOf('  async function flushSession() {');
  const end = bridge.indexOf('\n  // Register the native storage adapter', start);
  assert.ok(start >= 0 && end > start);
  const code = bridge.slice(start,end);
  const factory = new Function('tabs','saveActiveTabState','clearTimeout','storeSession',
    'let sessionTimer=null;let sessionRecoveryBlocked=true;' + code + ';return flushSession;');
  let attempts=0;
  const dirty = factory([{readonly:false,dirty:true,nativePath:null,content:'draft'}],
    ()=>{},()=>{},()=>{attempts++;return Promise.resolve();});
  await assert.rejects(dirty(),/Use Save As/);
  assert.equal(attempts,0);
  const clean = factory([{readonly:false,dirty:false,nativePath:'synthetic.md',content:'saved'}],
    ()=>{},()=>{},()=>{attempts++;return Promise.resolve();});
  await clean();
  assert.equal(attempts,0,'unreadable original recovery file must not be overwritten');
});

test('Windows GUI acceptance fixture commands never overwrite edited or non-fixture documents', () => {
  const os = require('node:os');
  const fixtures = require('../desktop/acceptance-fixtures.cjs');
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-qa-'));
  const dir = path.join(parent, 'synthetic');
  try {
    fixtures.createFixtures(dir);
    assert.throws(() => fixtures.createFixtures(dir), /EEXIST/);
    assert.ok(fs.readFileSync(path.join(dir, '02-crlf.md'), 'utf8').includes('\r\n'));
    assert.equal(fixtures.verifyState(dir).originalSaveAsUnchanged, true);
    assert.equal(fixtures.verifyState(dir).conflictSimulated, false);
    fixtures.simulateExternalEdit(dir);
    assert.equal(fixtures.verifyState(dir).conflictSimulated, true);
    assert.throws(() => fixtures.simulateExternalEdit(dir), /Refusing to overwrite/);
    fixtures.simulateReopenRefresh(dir);
    fixtures.simulateMissingFile(dir);
    assert.deepEqual(fixtures.verifyState(dir), {
      originalSaveAsUnchanged: true, crlfPreserved: true,
      conflictSimulated: true, cleanReopenSimulated: true, missingFileSimulated: true
    });
    const nonFixture = path.join(parent, 'personal');
    fs.mkdirSync(nonFixture);
    fs.writeFileSync(path.join(nonFixture,'04-external-conflict.md'), 'DO NOT TOUCH');
    assert.throws(() => fixtures.simulateExternalEdit(nonFixture));
    assert.equal(fs.readFileSync(path.join(nonFixture,'04-external-conflict.md'),'utf8'), 'DO NOT TOUCH');
  } finally { fs.rmSync(parent, {recursive: true, force: true}); }
});



test('custom Leaf titlebar is desktop-only, safe, theme-aware and frameless', () => {
  const config = require('../src-tauri/tauri.conf.json');
  const capabilities = require('../src-tauri/capabilities/default.json');
  const stage = fs.readFileSync(path.join(root,'desktop','stage.cjs'),'utf8');
  const html = fs.readFileSync(path.join(root,'editor.html'),'utf8');
  const styles = fs.readFileSync(path.join(root,'desktop','desktop-titlebar.css'),'utf8');
  const logic = fs.readFileSync(path.join(root,'desktop','desktop-titlebar.js'),'utf8');
  assert.equal(config.app.windows[0].decorations, false);
  assert.ok(stage.includes('desktop-titlebar.css'));
  assert.ok(stage.includes('desktop-titlebar.js'));
  assert.doesNotMatch(html, /<(?:div|button)\b[^>]*\bid=["']desktop-(?:titlebar|window-)[^"']*["']/i);
  assert.doesNotMatch(html, /<(?:script|link)\b[^>]*(?:src|href)=["'][^"']*desktop-titlebar\.(?:js|css)["']/i);
  assert.equal((html.match(/<!-- leaf:desktop-titlebar -->/g)||[]).length,1, 'web source contains only an inert native markup slot');
  for (const p of ['core:window:allow-close','core:window:allow-minimize','core:window:allow-toggle-maximize']) {
    assert.ok(capabilities.permissions.includes(p),p);
  }
  for (const id of ['desktop-window-minimize','desktop-window-maximize','desktop-window-close']) {
    assert.ok(stage.includes('desktop-titlebar'),id);
    assert.ok(logic.includes(id),id);
  }
  assert.ok(styles.includes('background: var(--surface)'));
  assert.ok(styles.includes('color: var(--text)'));
  assert.ok(styles.includes('body.focus-mode #desktop-titlebar { display: none; }'));
  assert.ok(logic.includes('appWindow.close()'));
  assert.ok(!logic.includes('appWindow.destroy()'));
  assert.ok(logic.includes('appWindow.toggleMaximize()'));
  assert.ok(logic.includes('appWindow.minimize()'));
  assert.doesNotThrow(() => new Function(logic));
});


test('native Windows updater checks prereleases and requires separate download and install approval', () => {
  const rust = fs.readFileSync(path.join(root,'src-tauri','src','desktop_updater.rs'),'utf8');
  const helper = fs.readFileSync(path.join(root,'desktop','windows-update-agent.ps1'),'utf8');
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const stage = fs.readFileSync(path.join(root,'desktop','stage.cjs'),'utf8');
  const main = fs.readFileSync(path.join(root,'src-tauri','src','main.rs'),'utf8');
  const updateCss = fs.readFileSync(path.join(root,'desktop','desktop-updater.css'),'utf8');
  const release = fs.readFileSync(path.join(root,'.github','workflows','desktop-release.yml'),'utf8');
  assert.ok(rust.includes('concat!("LEAF_UPDATE_TAG=v", env!("CARGO_PKG_VERSION"), ";")'));
  for (const action of ['desktop_check_update','desktop_download_update','desktop_apply_update']) {
    assert.ok(main.includes('desktop_updater::'+action));
    assert.ok(bridge.includes("'"+action+"'"));
  }
  assert.ok(helper.includes('/releases?per_page=40'));
  assert.ok(!helper.includes('/releases/latest'));
  assert.ok(helper.includes('Leaf-Windows-10-11-x64-Setup.exe'));
  assert.ok(helper.includes('Leaf-Windows-10-11-x64-Portable.zip'));
  assert.ok(helper.includes('[IO.File]::Replace'));
  assert.ok(helper.includes('Wait-Process -Id $WaitPid'));
  assert.ok(helper.includes('Start-Process -FilePath $Package'));
  // CREATE_NO_WINDOW applies to all three native PowerShell interactions:
  // check, download and the detached final apply helper. WindowStyle Hidden
  // alone previously still flashed a full-sized blue console.
  assert.ok(rust.includes('use std::os::windows::process::CommandExt;'));
  assert.ok(rust.includes('const CREATE_NO_WINDOW: u32 = 0x0800_0000;'));
  assert.equal(rust.split('.creation_flags(CREATE_NO_WINDOW)').length-1, 2,
    'both synchronous checks/downloads and asynchronous apply must hide the console');
  assert.ok(helper.includes("if ($Mode -eq 'Apply')"));
  assert.ok(bridge.includes('setTimeout(() => { checkUpdates(false)'));
  assert.ok(bridge.includes('await flushSession()'));
  assert.ok(rust.includes('app.exit(0)'));
  assert.ok(!bridge.includes('updateApproved'));
  assert.ok(bridge.includes('if (tabs.some(tab => tab.dirty) &&'));
  assert.ok(main.includes('desktop_updater::desktop_installation_mode'));
  assert.ok(rust.includes('fn desktop_installation_mode() -> Result<String,String>'));
  assert.ok(bridge.includes("'desktop_installation_mode'"));
  assert.ok(bridge.includes("openAboutSettings()"));
  assert.ok(stage.includes('desktop-update-notice'));
  assert.ok(stage.includes('desktop-update-panel'));
  assert.ok(stage.includes('desktop-updater.css'));
  assert.ok(updateCss.includes('#desktop-update-panel'));
  assert.ok(!fs.readFileSync(path.join(root,'editor.html'),'utf8').includes('id="desktop-update-panel"'));
  assert.ok(release.includes('needs: [web, windows, linux, macos]'));
  assert.ok(release.includes('python3 desktop/publish-release.py'));
  const publisher = fs.readFileSync(path.join(root,'desktop','publish-release.py'),'utf8');
  assert.ok(publisher.includes('Native updater tag does not match release'));
  assert.ok(publisher.includes('Windows payload matches older release'));
  assert.ok(publisher.includes('Remote asset digest or size mismatch'));
  assert.doesNotThrow(() => new Function(bridge));
});


test('native Save returns metadata only and does not retransmit full Markdown contents', () => {
  const rust = fs.readFileSync(path.join(root,'src-tauri','src','main.rs'),'utf8');
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  assert.ok(rust.includes('struct SaveReceipt {'));
  assert.ok(rust.includes('Result<Option<SaveReceipt>, String>'));
  assert.ok(rust.includes('Ok(Some(saved.into()))'));
  assert.ok(rust.includes('save_receipt_contains_metadata_but_not_original_document_text'));
  for (const name of ['doc.path','doc.name','doc.revision','doc.lineEnding']) assert.ok(bridge.includes(name));
  assert.doesNotThrow(() => new Function(bridge));
});

test('native recovery session saves within two seconds even during continuous typing', () => {
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  assert.ok(bridge.includes('const remaining = Math.max(0, 2000 - (now - sessionFirstEditAt))'));
  assert.ok(bridge.includes('Math.min(350, remaining)'));
  const start = bridge.indexOf('  function scheduleSession() {');
  const end = bridge.indexOf('  async function flushSession() {', start);
  assert.ok(start >= 0 && end > start);
  const delays = [];
  let now = 1000;
  const factory = new Function('Date','clearTimeout','setTimeout','storeSession',
    'let restoring=false, sessionRecoveryBlocked=false, sessionTimer=null, sessionFirstEditAt=0;\n' +
    bridge.slice(start,end) + '\nreturn scheduleSession;');
  const schedule = factory({now: () => now}, () => {}, (_,delay) => {delays.push(delay);return delays.length;}, () => {});
  schedule();
  assert.equal(delays.at(-1),350);
  now = 2400;
  schedule();
  assert.equal(delays.at(-1),350);
  now = 2990;
  schedule();
  assert.equal(delays.at(-1),10);
  now = 3200;
  schedule();
  assert.equal(delays.at(-1),0);
});

test('desktop never writes browser recovery copies and retains legacy conflict backups', () => {
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  assert.ok(!bridge.includes('persistWorkspace = function'));
  assert.ok(!bridge.includes('refreshRecoveryControl = function'));
  assert.ok(bridge.includes('registerNativeWorkspaceScheduler(scheduleSession)'));
  assert.ok(bridge.includes('event.stopImmediatePropagation();'));
  assert.ok(bridge.includes('const backupCopies = typeof availableWorkspaceRecoveries'));
  assert.ok(bridge.includes("nativePath: null, nativeRev: null, nativeEol: 'lf'"));
  assert.ok(!bridge.includes('localStorage.setItem('));
});


test('desktop resolves only allowlisted embedded README relative links to GitHub', () => {
  const bridge = fs.readFileSync(path.join(root, 'desktop','desktop-bridge.js'),'utf8');
  for (const name of ['CHANGELOG.md','docs/DESKTOP.md','docs/SETTINGS_AUDIT.md']) {
    assert.ok(bridge.includes("'" + name + "'"));
  }
  assert.ok(bridge.includes("'https://github.com/lgg/leaf/blob/main/' + target"));
  assert.ok(bridge.includes('knownDocs.has(target)'));
  assert.ok(bridge.includes("invoke('desktop_open_external', {url:safeTarget})"));
});


test('native runtime identity hides Windows update UI/commands on Linux and macOS', () => {
  const native = fs.readFileSync(path.join(root,'src-tauri','src','main.rs'),'utf8');
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8').replace(/\r\n/g, '\n');
  const stage = fs.readFileSync(path.join(root,'desktop','stage.cjs'),'utf8');
  assert.ok(native.includes("fn desktop_platform() -> &'static str"));
  assert.ok(native.includes('desktop_open_external, desktop_platform, desktop_show_releases'));
  assert.ok(bridge.includes("const desktopPlatform = invoke('desktop_platform')"));
  assert.ok(bridge.includes("platform === 'macos'"));
  assert.ok(bridge.includes("platform === 'linux'"));
  assert.ok(bridge.includes("if (platform === 'windows') return checkUpdates(true)"));
  const startupCheck=bridge.slice(bridge.indexOf('  // One lightweight check after restoration'),bridge.indexOf('  async function registerCloseProtection()'));
  assert.ok(startupCheck.includes('if(startupRestore)await startupRestore;'));
  assert.ok(startupCheck.includes("platform === 'windows'&&!restoring&&!closing"));
  assert.ok(stage.includes('data-leaf-platform="'));
  assert.ok(stage.includes(':not([data-leaf-platform="windows"]) #about-desktop-update-slot'));
});

test('native file loader rejects non-regular files before OS file open', () => {
  const native = fs.readFileSync(path.join(root,'src-tauri','src','main.rs'),'utf8');
  const metadata = native.indexOf('let before = fs::symlink_metadata(path)?');
  const reject = native.indexOf('if !before.file_type().is_file()', metadata);
  const fileOpen = native.indexOf('let file = options.open(path)?', metadata);
  assert.ok(metadata >= 0 && reject > metadata && fileOpen > reject);
  assert.ok(native.includes('non_regular_markdown_paths_are_rejected_before_opening'));
});

test('Tauri direct window destruction is limited to guarded desktop close path', () => {
  const title = fs.readFileSync(path.join(root,'desktop','desktop-titlebar.js'),'utf8');
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8').replace(/\r\n/g, '\n');
  const capability = require('../src-tauri/capabilities/default.json');
  assert.ok(capability.permissions.includes('core:window:allow-destroy'));
  assert.ok(title.includes("appWindow.close()"));
  assert.ok(!title.includes('appWindow.destroy()'));
  assert.ok(bridge.includes('await flushSession();\n        await win.destroy();'));
});

test('native fonts use platform APIs and are exposed only through read-only desktop IPC', () => {
  const rust=fs.readFileSync(path.join(root,'src-tauri','src','system_fonts.rs'),'utf8');
  const native=fs.readFileSync(path.join(root,'src-tauri','src','main.rs'),'utf8');
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const html=fs.readFileSync(path.join(root,'editor.html'),'utf8');
  for(const symbol of ['DWriteCreateFactory','CTFontManagerCopyAvailableFontFamilyNames','FcFontList'])
    assert.ok(rust.includes(symbol));
  assert.ok(native.includes('async fn desktop_system_fonts()'));
  assert.ok(native.includes('spawn_blocking(system_fonts::list)'));
  assert.ok(native.includes('desktop_show_releases, desktop_system_fonts, desktop_save'));
  assert.ok(bridge.includes("await invoke('desktop_system_fonts')"));
  assert.ok(bridge.includes('if (!isNativeFontHost()) return;'));
  assert.ok(!html.includes("invoke('desktop_system_fonts')"));
  assert.ok(!html.includes('data-leaf-desktop="true" data-leaf-platform='));
});
test('desktop font refresh is single-flight, handles errors and allows explicit retry', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  function initializeSystemFonts()');
  const end=bridge.indexOf('  function current()',start);
  assert.ok(start>=0&&end>start);
  const button=()=>({disabled:false,addEventListener(_,fn){this.click=fn;}});
  const rows=[0,1].map(()=>{const b=button(),s={textContent:''};return {hidden:true,b,s,querySelector(q){return q==='.system-font-refresh'?b:s;}};});
  let calls=0,resolve,reject,updates=0;
  const invoke=()=>{calls++;return new Promise((ok,no)=>{resolve=ok;reject=no;});};
  const init=new Function('document','invoke','isNativeFontHost','updateSystemFontOptions',
    bridge.slice(start,end)+';return initializeSystemFonts;')(
    {querySelectorAll:()=>rows},invoke,()=>true,fonts=>{updates++;return fonts.length;});
  init();
  assert.equal(calls,1);
  assert.ok(rows.every(row=>!row.hidden&&row.b.disabled));
  await rows[0].b.click();
  assert.equal(calls,1);
  reject(new Error('offline native service'));
  await Promise.resolve();await Promise.resolve();
  assert.ok(rows.every(row=>!row.b.disabled&&row.s.textContent.includes('unavailable')));
  const retry=rows[1].b.click();
  assert.equal(calls,2);
  resolve(['Arial','Fira Code']);await retry;
  assert.equal(updates,1);
  assert.ok(rows.every(row=>!row.b.disabled&&row.s.textContent.includes('2 system font families')));
});

test('native file opening preserves named or whitespace-only drafts and uses originating save identity', () => {
  const source=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=source.indexOf('  function showDocument(doc)');
  const end=source.indexOf('\n  async function open()',start);
  assert.ok(start>=0&&end>start);
  const code=source.slice(start,end);
  for(const draft of [{name:'untitled.txt',content:'   '},{name:'named.md',content:''},{name:'untitled.txt',content:'',nativeSavePending:1},{name:'untitled.txt',content:''}]){
    const first={id:1,dirty:false,...draft},tabs=[first],editor={value:first.content},filename={};
    const show=new Function('tabs','editor','filename',
      "let active=tabs[0],fileHandle=null,isDirty=false,lastSavedContent='',currentMode='write';"+
      "const documentSplitPositions=new Map(),documentSplitScroll={scrollTop:0},document={getElementById:()=>filename};"+
      "function saveActiveTabState(){}function current(){return active}function newTab(){active={id:2};tabs.push(active)}"+
      "function seedMilestones(){}function updateStats(){}function renderTabs(){}function scheduleWorkspaceSave(){}"+
      "function restoreActiveDocumentPosition(){}function updateCursor(){}function updateSelection(){}"+
      code+";return showDocument;")(tabs,Object.assign(editor,{focus(){}}),filename);
    show({path:'test.md',name:'test.md',content:'opened',revision:'new'});
    const keep=!!draft.nativeSavePending||draft.name!=='untitled.txt'||draft.content!=='';
    assert.equal(tabs.length,keep?2:1);
    if(keep){assert.equal(first.name,draft.name);assert.equal(first.content,draft.content);}
    assert.equal(tabs[tabs.length-1].content,'opened');
  }
  assert.ok(source.includes('finishDocumentSave(tabId, contents, null, doc.name, tab)'));
});

test('desktop startup blocks editing until the recovery session settles and queues native drops', () => {
  const source=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=source.indexOf('  async function restore()');
  const end=source.indexOf('\n  window.leafDesktop',start);
  assert.ok(start>=0&&end>start);
  assert.ok(source.slice(start,end).includes("body.inert=true;"));
  assert.ok(source.slice(start,end).includes("body.inert=false;body.removeAttribute('aria-busy');"));
  assert.ok(source.includes('startupRestore=registerCloseProtection().then(()=>restore())'));
  assert.ok(source.includes('if(startupRestore)await startupRestore;'));
});

test('close waits for startup and accepted native saves, then snapshots the final document state', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8').replace(/\r\n/g, '\n');
  const start=bridge.indexOf('win.onCloseRequested(async event => {'),end=bridge.indexOf('});\n  }\n\n  // OS-native drop event',start);
  let onClose,restore,save;const startup=new Promise(ok=>restore=ok),pending=new Promise(ok=>save=ok);
  const order=[],body={inert:false};
  const getClosing=new Function('win','tabs','confirm','saveActiveTabState','flushSession','alert','safeError','document','startupRestore','saveQueue',
    'let closing=false,restoring=true;'+bridge.slice(start,end+2)+';return ()=>closing;')(
    {onCloseRequested(fn){onClose=fn;return {catch(){}}},destroy:async()=>order.push('destroy')},[{dirty:true}],()=>true,
    ()=>order.push('snapshot'),async()=>order.push('flush'),()=>{},String,{body},startup,pending);
  const result=onClose({preventDefault(){}});
  assert.equal(getClosing(),true);assert.deepEqual(order,[]);
  restore();await Promise.resolve();assert.equal(body.inert,true);assert.deepEqual(order,[]);
  save();await result;assert.deepEqual(order,['snapshot','flush','destroy']);
});
test('empty unsaved recovery draft is not silently marked clean', () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  function restoredTab('),end=bridge.indexOf('  async function restore()',start);
  const restored=new Function(bridge.slice(start,end)+';return restoredTab;')({}); 
  const tab=restored({saved:{name:'empty.txt',draft:'',dirty:true},disk:null},1,[]);
  assert.equal(tab.dirty,true);assert.equal(tab.content,'');
});

test('native reopen commits IME before testing dirty state and keeps the originating draft', () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  function refreshCleanTabFromDisk('),end=bridge.indexOf('\n  async function open()',start);
  const first={id:1,nativePath:'existing.md',nativeRev:'old',name:'existing.md',content:'original',dirty:false};
  const editor={value:'original'},order=[];
  const open=new Function('tabs','editor','order',
    "const documentSplitPositions=new Map();let isDirty=false;function current(){return tabs[0]}"+
    "function leaveDocumentComposition(){editor.value='draft 日';isDirty=true;order.push('ime')}"+
    "function saveActiveTabState(){current().content=editor.value;current().dirty=isDirty;order.push('save')}"+
    "function switchTab(){order.push('switch')}function rememberDocumentSplitPosition(){}function workspaceNotice(){order.push('notice')}"+
    bridge.slice(start,end)+";return showDocument;")([first],editor,order);
  open({path:'existing.md',name:'existing.md',content:'new disk',revision:'new'});
  assert.equal(first.content,'draft 日');assert.equal(first.nativeRev,'old');assert.equal(first.dirty,true);
  assert.deepEqual(order,['ime','save','switch','notice']);
});

test('queued native saves reserve blank tab identity immediately and release it on failure', async () => {
  const source=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=source.indexOf('  function queuedSave('),end=source.indexOf('\n  function restoredTab(',start);
  const tab={id:1};let finish;
  const queued=new Function('save','current','let saveQueue=Promise.resolve(),closing=false,restoring=false,nativeOpenPending=false;'+source.slice(start,end)+';return queuedSave;')(
    ()=>new Promise(resolve=>{finish=resolve}),()=>tab);
  const pending=queued(false);
  assert.equal(tab.nativeSavePending,1);
  while(!finish)await Promise.resolve();
  finish(false);assert.equal(await pending,false);assert.equal(tab.nativeSavePending,0);
});

test('native recovery and disk refresh use LF editor baselines while preserving CRLF disk metadata', () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  function restoredTab('),end=bridge.indexOf('  async function restore()',start);
  let prompts=0;const restore=new Function('confirm','workspaceNotice',bridge.slice(start,end)+';return restoredTab;')(()=>{prompts++;return true},()=>{});
  const disk={path:'example.md',name:'example.md',revision:'r1',lineEnding:'crlf',content:'one\r\ntwo\r\n'};
  const clean=restore({disk,saved:{dirty:false}},1,[]);
  assert.equal(clean.content,'one\ntwo\n');assert.equal(clean.savedText,clean.content);assert.equal(clean.nativeEol,'crlf');assert.equal(clean.nativeRev,'r1');
  const same=restore({disk,saved:{dirty:true,draft:'one\ntwo\n',revision:'r1'}},2,[]);
  assert.equal(same.dirty,false);assert.equal(prompts,0);
  const draft=restore({disk,saved:{dirty:true,draft:'one\r\nchanged\r\n',revision:'r1'}},3,[]);
  assert.equal(draft.dirty,true);assert.equal(draft.content,'one\nchanged\n');assert.equal(draft.savedText,'one\ntwo\n');assert.equal(draft.nativeEol,'crlf');assert.equal(prompts,1);
  const refreshStart=bridge.indexOf('  function refreshCleanTabFromDisk('),refreshEnd=bridge.indexOf('\n  function showDocument(',refreshStart);
  const refresh=new Function(bridge.slice(refreshStart,refreshEnd)+';return refreshCleanTabFromDisk;')();
  assert.equal(refresh(clean,{...disk,revision:'r2',content:'three\r\nfour'}),true);
  assert.equal(clean.content,'three\nfour');assert.equal(clean.nativeRev,'r2');assert.equal(clean.nativeEol,'crlf');
});

test('native Save As and legacy session deduplication detach obsolete file bindings without losing pane content', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  function detachNativePathConflicts('),end=bridge.indexOf('  // Native Save and Save As',start);
  const first={id:1,name:'new.md',content:'new body',dirty:true,nativePath:null};
  const second={id:2,name:'existing.md',content:'other pane unsaved',dirty:false,nativePath:'existing.md',nativeRev:'r1',savedText:'old body'};
  const tabs=[first,second],notices=[];let snapshot=0;
  const api=new Function('tabs','notices','invoke','snapshot',"let activeTabId=2,isDirty=false,lastSavedContent='old body';const editor={value:'other pane latest edit'};function current(){return tabs[1]}function saveActiveTabState(){snapshot();current().content=editor.value}function workspaceNotice(s){notices.push(s)}function finishDocumentSave(id,body,handle,name,tab){tab.dirty=false;tab.savedText=body}function scheduleSession(){}function alert(s){throw Error(s)}function safeError(e){return String(e)}"+bridge.slice(start,end)+";return {save,deduplicateNativePaths,dirty:()=>isDirty};")(tabs,notices,async()=>({path:'existing.md',revision:'r2',lineEnding:'lf',name:'existing.md'}),()=>snapshot++);
  assert.equal(await api.save(true,first),true);assert.equal(snapshot,1);assert.equal(first.nativePath,'existing.md');assert.equal(second.nativePath,null);assert.equal(second.nativeRev,null);assert.equal(second.savedText,undefined);assert.equal(second.content,'other pane latest edit');assert.equal(second.dirty,true);assert.equal(api.dirty(),true);assert.equal(notices.length,1);
  const a={nativePath:'same',nativeRev:'a',content:'A',savedText:'A'},b={nativePath:'same',nativeRev:'b',content:'B',savedText:'B'};
  assert.equal(api.deduplicateNativePaths([a,b],b),1);assert.equal(b.nativePath,'same');assert.equal(a.nativePath,null);assert.equal(a.content,'A');assert.equal(a.dirty,true);
});

test('native saves send all other open paths to the disk guard and retain drafts on rejection', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  function detachNativePathConflicts('),end=bridge.indexOf('  // Native Save and Save As',start);
  const a={id:1,content:'draft A',dirty:true,nativePath:'a.md',nativeRev:'r1'},b={id:2,content:'draft B',dirty:true,nativePath:'b.md',nativeRev:'r2'},c={id:3,content:'draft C',dirty:true};
  let payload;const notices=[];
  const save=new Function('tabs','invoke','alert',"let activeTabId=1;function current(){return tabs[0]}function saveActiveTabState(){}function safeError(e){return String(e)}function finishDocumentSave(){throw Error('must not mark saved')}"+bridge.slice(start,end)+";return save;")([a,b,c],async(command,args)=>{payload=args;throw Error('protected destination')},s=>notices.push(s));
  assert.equal(await save(true,a),false);assert.deepEqual(payload.protectedPaths,['b.md']);assert.equal(payload.path,'a.md');assert.equal(a.nativePath,'a.md');assert.equal(a.content,'draft A');assert.equal(b.content,'draft B');assert.equal(a.dirty,true);assert.equal(a.nativeWriteInProgress,false);assert.equal(notices.length,1);
});
test('native disk command checks destination identity before the serialized write', () => {
  const native=fs.readFileSync(path.join(root,'src-tauri','src','main.rs'),'utf8');
  const start=native.indexOf('async fn desktop_save('),end=native.indexOf('fn permitted_external_url(',start),save=native.slice(start,end);
  assert.ok(save.indexOf('reject_protected_destination(&destination, &protected_paths)?')<save.indexOf('write_serialized('));
  assert.ok(save.includes('let revisions = if same_source'));
  assert.ok(native.includes('temp.persist_noclobber(path)'));
  assert.ok(native.includes('saved.revision != digest(contents.as_bytes())'));
});

test('native recovery ownership prevents simultaneous session and document overwrites', () => {
  const native=fs.readFileSync(path.join(root,'src-tauri','src','main.rs'),'utf8');
  const restore=native.slice(native.indexOf('fn desktop_restore('),native.indexOf('fn desktop_save_session('));
  const session=native.slice(native.indexOf('fn desktop_save_session('),native.indexOf('fn main()'));
  const save=native.slice(native.indexOf('async fn desktop_save('),native.indexOf('fn permitted_external_url('));
  assert.ok(native.includes('fs2::FileExt::try_lock_exclusive(&lock)'));
  assert.ok(restore.includes('hold_session_lock(app, state).and_then'));
  assert.ok(session.includes('|| !owns_session_lock(&state)?'));
  assert.ok(save.includes('if owns_session_lock(&state)?'));
  assert.ok(save.includes('atomic_write_guarded(&destination, encoded.as_bytes(), None, true)'));
});

test('native recovery retains distinct draft content even if the historical dirty flag is false', () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  function restoredTab('),end=bridge.indexOf('  async function restore()',start);
  let prompts=0;const restore=new Function('confirm','workspaceNotice',bridge.slice(start,end)+';return restoredTab;')(()=>{prompts++;return false},()=>{});
  const copies=[];
  const tab=restore({disk:{path:'disk.md',name:'disk.md',revision:'r1',lineEnding:'lf',content:'disk body'},saved:{dirty:false,draft:'unmarked draft',revision:'r1'}},1,copies);
  assert.equal(prompts,1);assert.equal(tab.content,'disk body');assert.equal(copies.length,1);assert.equal(copies[0].content,'unmarked draft');assert.equal(copies[0].dirty,true);
});
test('native recovery validates required draft bodies before both restoration and persistence', () => {
  const native=fs.readFileSync(path.join(root,'src-tauri','src','main.rs'),'utf8');
  assert.ok(native.includes('(tab.dirty || tab.path.is_none()) && tab.draft.is_none()'));
  assert.ok(native.includes('.and_then(validate_session_shape)'));
  assert.ok(native.includes('let session = validate_session_shape(session)?;'));
});

test('native open and save reservations prevent stale file reads from racing a write', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const a=bridge.indexOf('  async function open()'),b=bridge.indexOf('  async function exportZip()',a);
  const c=bridge.indexOf('  function queuedSave('),d=bridge.indexOf('  function restoredTab(',c);
  const tab={id:1},notices=[],shown=[];let finishOpen,finishSave;
  const api=new Function('tabs','invoke','save','notices','shown',"let nativeOpenPending=false,closing=false,restoring=false,saveQueue=Promise.resolve();function current(){return tabs[0]}function workspaceNotice(s){notices.push(s)}function showDocument(doc){shown.push(doc)}function alert(s){throw Error(s)}function safeError(e){return String(e)}"+bridge.slice(a,b)+bridge.slice(c,d)+";return {open,queuedSave};")([tab],()=>new Promise(resolve=>finishOpen=resolve),()=>new Promise(resolve=>finishSave=resolve),notices,shown);
  const opening=api.open();assert.equal(await api.queuedSave(false),false);assert.equal(await api.open(),false);
  finishOpen({path:'a.md'});assert.equal(await opening,true);assert.equal(shown.length,1);
  const saving=api.queuedSave(false);assert.equal(await api.open(),false);
  while(!finishSave)await Promise.resolve();finishSave(true);assert.equal(await saving,true);
  assert.equal(tab.nativeSavePending,0);assert.equal(notices.length,3);
});

test('updater freezes editor and waits for accepted saves before recovery and handoff', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf("  if (installButton) installButton.addEventListener('click', async () => {");
  const end=bridge.indexOf('  // One lightweight check after restoration',start);
  assert.ok(start>=0&&end>start);
  for (const failure of ['none','recovery','handoff']) {
    const body={inert:false}, order=[];
    let install,releaseSave;
    const queue=new Promise(resolve=>releaseSave=resolve);
    const button={disabled:false,addEventListener:(_event,handler)=>{install=handler}};
    const invoke=async(command)=>{order.push(command);assert.equal(body.inert,true);if(failure==='handoff')throw Error('handoff failed')};
    const getState=new Function('installButton','document','confirm','saveQueue','flushSession','invoke','order',
      "let downloadedUpdate={mode:'portable',tag:'test'},closing=false,restoring=false,nativeOpenPending=false,updateStatus=null,downloadButton={hidden:true,disabled:true};let checking=false,downloading=false;"+
      "function saveActiveTabState(){order.push('snapshot')}function leaveDocumentComposition(){order.push('composition')}"+
      bridge.slice(start,end)+";return ()=>({closing,downloadedUpdate,downloadButton});")(
        button,{body},()=>true,queue,async()=>{order.push('flush');if(failure==='recovery')throw Error('recovery failed')},invoke,order);
    const pending=install();
    assert.equal(body.inert,true);
    assert.equal(getState().closing,true);
    assert.deepEqual(order,[]);
    releaseSave();
    await pending;
    if(failure!=='none'){
      assert.deepEqual(order,['composition','snapshot','flush',...(failure==='handoff'?['desktop_apply_update']:[])]);
      assert.equal(body.inert,false);
      assert.equal(button.disabled,false);
      assert.equal(getState().downloadedUpdate,null);
      assert.equal(getState().downloadButton.hidden,false);
    }else{
      assert.deepEqual(order,['composition','snapshot','flush','desktop_apply_update']);
      assert.equal(body.inert,true);
    }
    assert.equal(getState().closing,failure==='none');
  }
});

test('native recovery snapshots retain unbound and dirty drafts but not duplicate clean file bodies', () => {
  const bridge = fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start = bridge.indexOf('  function sessionSnapshot() {');
  const end = bridge.indexOf('  function storeSession() {', start);
  assert.ok(start >= 0 && end > start);
  const documents = [
    {id:1,name:'saved.md',content:'on disk',nativePath:'synthetic.md',nativeRev:'r1',dirty:false,label:'One',browserTitle:'Journal'},
    {id:2,name:'draft.txt',content:'unwritten text',nativePath:null,dirty:false},
    {id:3,name:'changed.md',content:'unsaved edit',nativePath:'other.md',nativeRev:'r2',dirty:true},
    {id:4,name:'README.md',content:'help',readonly:true}
  ];
  const result = new Function('saveActiveTabState','tabs','activeTabId',bridge.slice(start,end)+'return sessionSnapshot();')(()=>{},documents,3);
  assert.equal(result.activeIndex,2);
  assert.equal(result.tabs.length,3);
  assert.equal(result.tabs[0].draft,null);
  assert.equal(result.tabs[0].revision,'r1');
  assert.equal(result.tabs[1].draft,'unwritten text');
  assert.equal(result.tabs[2].draft,'unsaved edit');
  assert.equal(result.tabs[2].dirty,true);
});

test('native recovery queue coalesces slow writes and retries a newer snapshot after a failed write', async () => {
  const source=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=source.indexOf('  function createLatestSessionWriter(');
  const end=source.indexOf('  const submitSession=',start);
  const make=new Function(source.slice(start,end)+';return createLatestSessionWriter;')();
  const writes=[], pending=[];
  const submit=make(snapshot=>new Promise((resolve,reject)=>{writes.push(snapshot);pending.push({resolve,reject});}));
  const first=submit('one');await Promise.resolve();
  const two=submit('two'),three=submit('three');
  assert.equal(first,two);assert.equal(two,three);
  assert.deepEqual(writes,['one']);
  pending.shift().resolve();await Promise.resolve();
  assert.deepEqual(writes,['one','three']);
  pending.shift().reject(Error('disk error'));await assert.rejects(three,/disk error/);
  const four=submit('four');await Promise.resolve();const five=submit('five');
  pending.shift().reject(Error('temporary disk error'));await Promise.resolve();
  assert.deepEqual(writes,['one','three','four','five']);
  pending.shift().resolve();await Promise.all([four,five]);
});

test('installer uses one compilation path and resolves the application version before compiling', () => {
  const script=fs.readFileSync(path.join(root,'desktop','build-windows-installer.ps1'),'utf8');
  assert.equal((script.match(/\$provider = New-Object Microsoft\.CSharp\.CSharpCodeProvider/g)||[]).length,1);
  assert.match(script, /\$version -notmatch '\^\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$'/);
  assert.ok(script.indexOf("Replace('__LEAF_VERSION__', $version)")<script.indexOf('CompileAssemblyFromSource'));
});

test('repeated manual saves are coalesced, with at most one follow-up while a write is active', async () => {
  const source=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=source.indexOf('  function queuedSave('),end=source.indexOf('\n  function restoredTab(',start);
  const tab={id:1};const writes=[],pending=[];
  const request=new Function('save','current','let saveQueue=Promise.resolve(),closing=false,restoring=false,nativeOpenPending=false;'+source.slice(start,end)+';return queuedSave;')(
    (as)=>new Promise(resolve=>{writes.push(as);pending.push(resolve)}),()=>tab);
  const first=request(false);
  for(let i=0;i<50;i++)assert.equal(request(false),first);
  assert.equal(tab.nativeSavePending,1);
  while(!pending.length)await Promise.resolve();
  const next=request(false);for(let i=0;i<50;i++)assert.equal(request(false),next);
  assert.equal(tab.nativeSavePending,2);
  pending.shift()(true);while(!pending.length)await Promise.resolve();
  pending.shift()(true);await Promise.all([first,next]);
  assert.deepEqual(writes,[false,false]);assert.equal(tab.nativeSavePending,0);
});


test('release check and download cannot overlap or reset the selected update', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  let availableUpdate = null;');
  const end=bridge.indexOf("  if (installButton) installButton.addEventListener('click', async () => {",start);
  const control=()=>({hidden:false,disabled:false,addEventListener(_,fn){this.click=fn;}});
  const checkButton=control(),downloadButton=control(),installButton=control();
  const calls=[];
  let resolveCheck,resolveDownload;
  const info={tag:'v1.13.10',mode:'portable',bytes:4096};
  const api=new Function('checkButton','downloadButton','installButton','invoke','confirm',
    'let closing=false,updateStatus=null,updatePanel=null,updateNotes=null,updateNotice=null,updateNoticeText=null;const document={getElementById:()=>null};'+
    bridge.slice(start,end)+';return {checkUpdates,state:()=>({availableUpdate,downloadedUpdate,checking,downloading})};'
  )(checkButton,downloadButton,installButton,(cmd,args)=>{
    calls.push([cmd,args]);
    return new Promise(resolve=>{if(cmd==='desktop_check_update')resolveCheck=resolve;else resolveDownload=resolve;});
  },()=>true);
  const first=api.checkUpdates(true);
  await downloadButton.click();
  assert.equal(calls.length,1);
  resolveCheck(info);
  await first;
  const download=downloadButton.click();
  await api.checkUpdates(true);
  await downloadButton.click();
  assert.equal(calls.length,2);
  assert.equal(checkButton.disabled,true);
  assert.deepEqual(calls[1],['desktop_download_update',{tag:info.tag}]);
  resolveDownload(info);
  await download;
  assert.equal(api.state().downloadedUpdate,info);
  assert.equal(checkButton.disabled,false);
});


test('native startup migrates legacy drafts even with launch files and persists before confirming update readiness', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  async function restore()');
  const end=bridge.indexOf('  window.leafDesktop',start);
  for(const [sessionPresent,fail] of [[false,false],[false,true],[true,false]]){
    const order=[],notices=[];
    const document={body:{inert:false,setAttribute(){},removeAttribute(){}}};
    const restore=new Function('document','order','notices','fail','sessionPresent',
      "let restoring=true,sessionRecoveryBlocked=false,isDirty=false,nextTabId=2;const tabs=[{id:1,name:'legacy.md',content:'draft',dirty:false}];"+
      "function current(){return tabs[0]}function restoreWorkspace(){order.push('legacy');return true}function availableWorkspaceRecoveries(){return []}"+
      "function renderTabs(){}function workspaceNotice(s){notices.push(s)}function safeError(e){return String(e)}function scheduleSession(){order.push('schedule')}"+
      "function showDocument(doc){order.push(doc.path)}async function flushSession(){order.push('persist');if(fail)throw Error('disk full')}"+
      "async function invoke(cmd){order.push(cmd);if(cmd==='desktop_restore')return {sessionPresent,tabs:[],launchFiles:[{path:'launch.md'}],updateReadinessPending:true}}"+
      bridge.slice(start,end)+";return async()=>{await restore();return tabs[0];};"
    )(document,order,notices,fail,sessionPresent);
    const draft=await restore();
    assert.equal(draft.dirty,!sessionPresent);
    assert.equal(draft.nativePath,sessionPresent?undefined:null);
    assert.deepEqual(order,['desktop_restore',...(sessionPresent?[]:['legacy']),'launch.md','schedule','persist',...(fail?[]:['desktop_confirm_update_ready'])]);
    assert.equal(notices.some(s=>s.includes('previous executable is retained')),fail);
    assert.equal(document.body.inert,false);
  }
});


test('explicit legacy recovery is available after migration and never overwrites current drafts', () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const start=bridge.indexOf('  function legacyDraftChoices(');
  const end=bridge.indexOf('  const browserRecoveryRow=',start);
  assert.ok(start>=0&&end>start);
  const records=[{workspace:{tabs:[{name:'same',content:'draft'},{name:'same',content:'draft\r\n'},{name:'old',content:'old text'},{name:'old',content:'old text'},{name:'help',content:'help',readonly:true}]}},{workspace:{tabs:[{name:'autosave',content:'unsaved'}]}}];
  const tabs=[{id:1,name:'same',content:'draft',dirty:true}];
  const notices=[],calls=[];
  let capacity=false;
  const api=new Function('tabs','records','notices','calls','capacity',
    "let restoring=false,closing=false,nativeOpenPending=false,nextTabId=2;function saveActiveTabState(){}function canAddDocumentTab(){return capacity()}function legacyWorkspaceRecords(){return records}function prompt(){return '2'}function workspaceNotice(s){notices.push(s)}function switchTab(id){calls.push(id)}function scheduleSession(){calls.push('persist')}function safeError(e){return String(e)}"+
    bridge.slice(start,end)+";return {legacyDraftChoices,recoverLegacyDraft};")(tabs,records,notices,calls,()=>capacity);
  assert.deepEqual(api.legacyDraftChoices(records,tabs).map(x=>x.name),['same','old','autosave']);
  assert.equal(api.recoverLegacyDraft(),false);assert.equal(tabs.length,1);
  capacity=true;assert.equal(api.recoverLegacyDraft(),true);
  assert.equal(tabs[0].content,'draft');assert.equal(tabs[1].content,'old text');
  assert.equal(tabs[1].nativePath,null);assert.equal(tabs[1].dirty,true);
  assert.deepEqual(calls,[2,'persist']);
  assert.equal(records[0].workspace.tabs.length,5);
  assert.deepEqual(api.legacyDraftChoices(records,tabs).map(x=>x.name),['same','autosave']);
});


test('legacy primary startup respects the native editable tab limit and leaves overflow recoverable', async () => {
  const bridge=fs.readFileSync(path.join(root,'desktop','desktop-bridge.js'),'utf8');
  const html=fs.readFileSync(path.join(root,'editor.html'),'utf8');
  const start=bridge.indexOf('  async function restore()'),end=bridge.indexOf('  window.leafDesktop',start);
  const choiceStart=bridge.indexOf('  function legacyDraftChoices('),choiceEnd=bridge.indexOf('  function recoverLegacyDraft(',choiceStart);
  const sharedStart=html.indexOf('function restoreWorkspace('),sharedEnd=html.indexOf('function availableWorkspaceRecoveries()',sharedStart);
  assert.ok(start>=0&&end>start&&choiceStart>=0&&choiceEnd>choiceStart&&sharedStart>=0&&sharedEnd>sharedStart);
  for(const [count,active,readonly] of [[59,59,false],[60,60,false],[61,61,false],[100,100,false],[61,62,true]]){
    const payload={version:2,activeTabId:active,tabs:Array.from({length:count},(_,i)=>({id:i+1,name:'legacy-'+(i+1)+'.md',content:'draft-'+(i+1),dirty:false}))};
    if(readonly)payload.tabs.push({id:62,name:'help.md',content:'help',readonly:true});
    const raw=JSON.stringify(payload);
    const backups=[{raw:JSON.stringify({tabs:[{id:1,name:'legacy-1.md',content:'draft-1'},{id:2,name:'backup.md',content:'backup'}]})}];
    const state={notices:[],snapshots:[]};
    const run=new Function('raw','backups','state',
      "let restoring=true,sessionRecoveryBlocked=false,isDirty=false,nextTabId=2,activeTabId=1,fileHandle=null,lastSavedContent='',currentMode='write';"+
      "let tabs=[{id:1,name:'untitled.txt',content:'',dirty:false}];const editor={value:''},document={body:{inert:false,setAttribute(){},removeAttribute(){}},getElementById:()=>({value:''})};"+
      "const WORKSPACE_KEY='legacy',localStorage={getItem:()=>raw};function getActiveTab(){return tabs.find(t=>t.id===activeTabId)}function current(){return getActiveTab()}"+
      "function availableWorkspaceRecoveries(){return backups}function seedMilestones(){}function updateStats(){}function renderTabs(){}function syncDocumentTitles(){}"+
      "function workspaceNotice(s){state.notices.push(s)}function safeError(e){return String(e)}function scheduleSession(){state.snapshots.push(tabs.filter(t=>!t.readonly).length)}"+
      "async function invoke(){return {sessionPresent:false,tabs:[],launchFiles:[]}}"+
      html.slice(sharedStart,sharedEnd)+bridge.slice(choiceStart,choiceEnd)+bridge.slice(start,end)+
      ";return async()=>{await restore();return {tabs,activeTabId,editor,blocked:sessionRecoveryBlocked,choices:legacyDraftChoices([{workspace:JSON.parse(raw)},...backups.map(b=>({workspace:JSON.parse(b.raw)}))],tabs)};};"
    )(raw,backups,state);
    const result=await run();
    assert.equal(result.blocked,false);
    assert.equal(result.activeTabId,active);
    assert.equal(result.editor.value,readonly?'help':'draft-'+active);
    assert.equal(result.tabs.filter(t=>!t.readonly).length,60);
    assert.deepEqual(state.snapshots,[60]);
    assert.ok(result.tabs.filter(t=>!t.readonly).every(t=>t.dirty&&t.nativePath===null));
    const expected=payload.tabs.filter(t=>!t.readonly&&!result.tabs.some(open=>open.name===t.name)).map(t=>t.name);
    if(count>=60)expected.push('backup.md');
    assert.deepEqual(result.choices.map(t=>t.name),expected);
    assert.equal(JSON.stringify(payload),raw);
    if(count>=60)assert.ok(state.notices.some(s=>s.includes('recover legacy draft')));
    else assert.ok(result.tabs.some(t=>t.name==='backup.md'));
  }
});
