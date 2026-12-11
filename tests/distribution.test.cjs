'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const workflow = p => read('.github/workflows/' + p + '.yml');

test('packaging preserves product, version and native targets', () => {
  const base = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(base.productName, 'Leaf');
  assert.match(base.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(JSON.parse(read('src-tauri/tauri.linux.conf.json')).bundle.targets, ['deb','appimage']);
  const mac = JSON.parse(read('src-tauri/tauri.macos.conf.json')).bundle;
  assert.deepEqual(mac.targets, ['app','dmg']);
  assert.equal(mac.macOS.signingIdentity, '-');
  assert.ok(!base.bundle.fileAssociations || base.bundle.fileAssociations.length === 0);
});

test('one entrypoint uses only standard hosted runners and read-only builds', () => {
  const release = workflow('desktop-release');
  assert.match(release, /needs: \[web, windows, linux, macos\]/);
  assert.match(release, /cancel-in-progress: true/);
  assert.match(release, /refs\/heads\/main/);
  assert.match(release, /github.event_name != 'pull_request'/);
  for (const [file, runner] of [['desktop-windows','windows-2022'], ['desktop-linux','ubuntu-24.04'], ['desktop-macos','macos-15-intel'], ['web-pwa','ubuntu-24.04']]) {
    const source = workflow(file);
    assert.ok(source.includes('runs-on: ' + runner));
    assert.match(source, /workflow_call:/);
    assert.match(source, /contents: read/);
    assert.doesNotMatch(source, /self-hosted|leaf-runner-ci|leaf-runner-macos-ci/);
    for (const line of source.match(/retention-days: \d+/g) || []) assert.equal(line, 'retention-days: 3');
    assert.ok(release.includes('./.github/workflows/' + file + '.yml'));
  }
  assert.doesNotMatch(release, /self-hosted/);
});

test('release builds enable Tauri production protocol instead of embedding development directories', () => {
  assert.match(read('src-tauri/Cargo.toml'), /custom-protocol = \["tauri\/custom-protocol"\]/);
  const win = workflow('desktop-windows');
  assert.match(win, /@\('build','--release','--manifest-path','src-tauri\/Cargo\.toml','--features','custom-protocol','--locked'\)/);
  assert.match(win, /@\('test','--manifest-path','src-tauri\/Cargo\.toml','--features','custom-protocol','--locked'\)/);
  for (const platform of ['desktop-linux', 'desktop-macos']) assert.match(workflow(platform), /tauri build --ci --features custom-protocol/);
});

test('Windows retains integrity-gated installer, portable and privacy checks', () => {
  const win = workflow('desktop-windows');
  assert.match(win, /Verify compiled EXE contains no private workstation paths/);
  assert.ok(win.indexOf('Verify compiled EXE contains no private workstation paths') < win.indexOf('Build unsigned Windows 10/11 user installer'));
  assert.match(read('desktop/build-windows-installer.ps1'), /CSharpCodeProvider/);
  assert.match(read('desktop/windows-installer.cs'), /VerifyPayload/);
  assert.match(win, /leaf-windows-user-setup/);
  assert.match(win, /leaf-windows-portable-smoke-test/);
});

test('Linux and macOS are native, test packages and verify manifests', () => {
  const linux = workflow('desktop-linux');
  const mac = workflow('desktop-macos');
  assert.match(linux, /libwebkit2gtk-4.1-dev/);
  assert.match(linux, /dpkg-deb --info/);
  assert.match(linux, /sha256sum -c SHA256SUMS\.linux\.txt/);
  assert.match(mac, /rustup target add aarch64-apple-darwin x86_64-apple-darwin/);
  const nativeTest = mac.indexOf('cargo test --manifest-path');
  for (const step of ['iconutil -c icns', 'node desktop/stage.cjs', 'test -s src-tauri/icons/icon.png', 'test -s src-tauri/icons/icon.icns']) {
    assert.ok(mac.indexOf(step) >= 0 && mac.indexOf(step) < nativeTest, step + ' must precede Rust tests');
  }
  assert.match(mac, /lipo "\$appbin" -verify_arch arm64 x86_64/);
  assert.match(mac, /codesign --verify --deep --strict/);
  assert.match(mac, /hdiutil verify/);
  assert.match(mac, /shasum -a 256 -c SHA256SUMS\.macos\.txt/);
});

test('publisher verifies exact source, complete inventory and remote digests before stable release', () => {
  const release = workflow('desktop-release');
  const publisher = read('desktop/publish-release.py');
  for (const name of ['leaf-windows-portable-smoke-test','leaf-windows-user-setup','leaf-linux-x64-release-candidate','leaf-macos-universal-release-candidate']) assert.ok(release.includes(name));
  for (const text of ['Producer SHA-256 mismatch','Native updater tag does not match release','Remote asset digest or size mismatch','require(len(packages) == 6','current_main()','ensure_exact_tag(repo, tag, sha)','--draft=false','--prerelease=false','--latest','SHA256SUMS.txt']) assert.ok(publisher.includes(text));
  assert.doesNotMatch(publisher, /--clobber/);
});


test('native builds use committed dependencies and pinned Rust/CLI, without duplicating Ubuntu web tests', () => {
  const lock=read('src-tauri/Cargo.lock').replace(/\r\n/g,'\n');
  const config=JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.ok(lock.includes('name = "leaf-desktop"\nversion = "'+config.version+'"'));
  for(const platform of ['desktop-windows','desktop-linux','desktop-macos']){
    const source=workflow(platform);
    assert.ok(source.includes('rustup toolchain install 1.100.1 --profile minimal'));
    assert.ok(source.includes('rustup default 1.100.1'));
    assert.ok(source.includes('--locked'));
    if(platform!=='desktop-windows'){
      assert.ok(source.includes('@tauri-apps/cli@2.13.0'));
      assert.ok(source.includes('git diff --exit-code -- src-tauri/Cargo.lock'));
    }
  }
  assert.ok(workflow('web-pwa').includes('node --test tests/leaf.test.cjs'));
  assert.ok(!workflow('desktop-linux').includes('tests/leaf.test.cjs'));
  for(const platform of ['desktop-windows','desktop-macos'])assert.ok(workflow(platform).includes('tests/leaf.test.cjs'));
});


test('future releases use plain version tags and preserve the already published legacy version', () => {
  const release=workflow('desktop-release');
  assert.ok(release.includes('tag="v$version"'));
  assert.ok(!release.includes('tag="v$version-lgg.1"'));
  assert.ok(release.includes('for existing_tag in "$tag" "$tag-lgg.1"'));
  assert.ok(release.includes('gh release view "$existing_tag"'));
  const rust=read('src-tauri/src/desktop_updater.rs');
  assert.ok(rust.includes('concat!("LEAF_UPDATE_TAG=v", env!("CARGO_PKG_VERSION"), ";")'));
  assert.ok(read('desktop/publish-release.py').includes('("LEAF_UPDATE_TAG=" + tag + ";").encode()'));
});

test('README uses stable latest URLs for the exact published package names', () => {
  const links = Array.from(read('README.md').matchAll(/https:\/\/github\.com\/lgg\/leaf\/releases\/latest\/download\/([^ )]+)/g), match => match[1]).sort();
  assert.deepEqual(links, ['Leaf-Windows-10-11-x64-Portable.zip','Leaf-Windows-10-11-x64-Setup.exe','Leaf-linux-x64.AppImage','Leaf-linux-x64.deb','Leaf-macos-universal-app.tar.gz','Leaf-macos-universal.dmg'].sort());
  for(const name of links) assert.ok(read('desktop/publish-release.py').includes(name));
});
