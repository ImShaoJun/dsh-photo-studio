// Release-only bundle. Combine verified native ZIPs without exposing the
// checkout's node_modules, caches, photo folders or optional model weights.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const dist = join(root, 'dist');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const { name, version } = read(join(root, 'package.json'));
assert.equal(name, 'dsh-plugin-photograph');
assert.match(version, /^\d+\.\d+\.\d+$/);
if (process.env.RELEASE_TAG) assert.equal(process.env.RELEASE_TAG, 'v' + version);
const preview = process.argv[2] === '--preview-mac';
assert.ok(!preview || !process.env.GITHUB_ACTIONS);
const temp = mkdtempDisposableSync(join(tmpdir(), 'photo-market-'));
const target = join(temp.path, 'package');
const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';

try {
  for (const platform of ['win32-x64', 'darwin-arm64', 'darwin-x64']) {
    const suffix = preview && platform.startsWith('darwin-') ? '-preview-' : '-';
    const zip = join(dist, name + '-' + version + suffix + platform + '.zip');
    assert.equal(digest(zip), readFileSync(zip + '.sha256', 'utf8').split(' ')[0]);
    const work = join(temp.path, platform);
    mkdirSync(work);
    if (process.platform === 'win32') execFileSync(tar, ['-xf', zip, '-C', work]);
    else execFileSync('unzip', ['-q', zip, '-d', work]);
    const plugin = join(work, name);
    assert.equal(read(join(plugin, 'package.json')).version, version);
    assert.equal(digest(join(plugin, 'client.js')), digest(join(root, 'client.js')));
    const [os, cpu] = platform.split('-');
    const binaries = [
      '@img/sharp-' + platform,
      'lightdrift-libraw/prebuilds/' + platform,
      'onnxruntime-node/bin/napi-v6/' + os + '/' + cpu,
    ];
    if (os === 'darwin') binaries.push('@img/sharp-libvips-' + platform);
    for (const part of binaries) {
      const src = join(plugin, 'node_modules', part);
      assert.ok(readdirSync(src, { recursive: true }).some(f => /\.(node|dll|dylib)$/.test(f)), part);
      if (os === 'darwin') cpSync(src, join(target, 'node_modules', part), { recursive: true });
    }
    if (os === 'win32') renameSync(plugin, target);
  }
  // pnpm accepts bundled dependencies without executing their install hooks.
  const manifest = join(target, 'package.json');
  const pkg = read(manifest);
  pkg.bundledDependencies = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies });
  writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n');
  const filename = name + (preview ? '-preview' : '') + '.tgz';
  const output = join(dist, filename);
  execFileSync(tar, ['-czf', output, '-C', temp.path, 'package']);
  const hash = digest(output);
  writeFileSync(output + '.sha256', hash + '  ' + filename + '\n');
  console.log('Market package', filename, hash);
} finally {
  temp.remove();
}
