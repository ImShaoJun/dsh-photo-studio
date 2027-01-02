import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const native = process.platform + '-' + process.arch;
const preview = process.argv[2];
if (preview) {
  assert.ok(!process.env.GITHUB_ACTIONS && /^--preview-mac=(arm64|x64)$/.test(preview), 'Only local macOS previews may be cross-built');
}
const target = preview ? 'darwin-' + preview.split('=')[1] : native;
assert.ok(['win32-x64', 'darwin-arm64', 'darwin-x64'].includes(target), 'Unsupported package target: ' + target);
if (process.env.PHOTOGRAPH_TARGET) assert.equal(target, process.env.PHOTOGRAPH_TARGET, 'Wrong Node architecture');
assert.equal(pkg.name, 'dsh-plugin-photograph');
assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
assert.ok(process.env.npm_execpath, 'Run npm run package:offline with Node.js 24.4+');
if (process.env.GITHUB_ACTIONS === 'true' && process.env.RELEASE_TAG) {
  assert.equal(process.env.RELEASE_TAG, 'v' + pkg.version, 'Release tag must match package.json');
}

const name = pkg.name + '-' + pkg.version + (preview ? '-preview-' : '-') + target + '.zip';
const mac = process.platform === 'darwin';
const tar = mac ? null : join(process.env.SystemRoot, 'System32', 'tar.exe');
const temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), 'photograph-build-'));
const stage = join(temp.path, 'build', pkg.name);
const unpack = join(temp.path, 'verify');
const zip = join(temp.path, name);
function run(cwd, command, args) {
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, NODE_PATH: '' } });
}

// ORT ships every OS and CPU in one npm archive. Trim only regular files
// in the disposable stage. Never touch the developer's node_modules.
function trimOnnx() {
  const bin = join(stage, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6');
  for (const os of ['linux', 'win32', 'darwin']) for (const arch of ['arm64', 'x64']) {
    if (os + '-' + arch === target) continue;
    const dir = join(bin, os, arch);
    assert.equal(realpathSync.native(dir), dir);
    for (const file of readdirSync(dir)) {
      const path = join(dir, file);
      assert.ok(lstatSync(path).isFile());
      unlinkSync(path);
    }
  }
}

// npm treats missing platform packages as optional. Check the actual native
// bindings in the extracted archive rather than relying on a successful ci.
function checkMacBinaries(plugin) {
  const cpu = target === 'darwin-arm64' ? 0x0100000c : 0x01000007;
  const root = join(plugin, 'node_modules');
  for (const [subdir, suffix] of [
    ['@img/sharp-' + target + '/lib', '.node'],
    ['@img/sharp-libvips-' + target + '/lib', '.dylib'],
    ['lightdrift-libraw/prebuilds/' + target, '.node'],
    ['onnxruntime-node/bin/napi-v6/darwin/' + target.slice(7), '.node'],
    ['onnxruntime-node/bin/napi-v6/darwin/' + target.slice(7), '.dylib'],
  ]) {
    const dir = join(root, subdir);
    const files = readdirSync(dir).filter(name => name.endsWith(suffix));
    assert.ok(files.length, 'Missing native dependency: ' + subdir);
    for (const file of files) {
      const bytes = readFileSync(join(dir, file));
      assert.equal(bytes.readUInt32LE(0), 0xfeedfacf, 'Not a Mach-O binary: ' + file);
      assert.equal(bytes.readUInt32LE(4), cpu, 'Wrong CPU: ' + file);
    }
  }
}

try {
  // Only copy tracked package inputs. Never copy a working node_modules, local data or Git credentials.
  const files = execFileSync('git', ['ls-files', '-z', '--', 'package.json', 'package-lock.json', ...pkg.files],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const file of files) {
    const source = join(root, file);
    assert.ok(lstatSync(source).isFile(), file);
    assert.ok(file === 'src/client/sample-atlas.jpg' || /\.(?:js|mjs|json|css|svg|yml|md)$/.test(file), file);
    const target = join(stage, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
  run(stage, process.execPath, [process.env.npm_execpath, 'ci', '--omit=dev', '--include=optional',
    ...(preview ? ['--os=darwin', '--cpu=' + target.slice(7)] : []),
    '--ignore-scripts', '--no-audit', '--no-fund']);
  trimOnnx();
  run(stage, process.execPath, ['scripts/check.mjs']);
  if (mac) run(dirname(stage), '/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', stage, zip]);
  else run(stage, tar, ['-a', '-cf', zip, '-C', dirname(stage), pkg.name]);

  // Verify the actual ZIP, away from the development checkout. Do not install anything here.
  mkdirSync(unpack);
  if (mac) run(unpack, '/usr/bin/ditto', ['-x', '-k', zip, unpack]);
  else run(unpack, tar, ['-xf', zip]);
  const plugin = join(unpack, pkg.name);
  run(plugin, process.execPath, ['scripts/check.mjs']);
  if (target.startsWith('darwin-')) checkMacBinaries(plugin);
  if (!preview) run(plugin, process.execPath, ['--input-type=module', '-e', [
    "import assert from 'node:assert/strict';",
    "import sharp from 'sharp';",
    "import * as ort from 'onnxruntime-node';",
    "assert.ok(ort.listSupportedBackends().some(x => x.name === 'cpu' && x.bundled));",
    "import { LibRaw } from 'lightdrift-libraw';",
    "import { apply } from './index.js';",
    "assert.equal(typeof apply, 'function');",
    "const {info} = await sharp('src/client/sample-atlas.jpg').resize(128).jpeg().toBuffer({resolveWithObject:true});",
    "assert.equal(info.width, 128);",
    "await new LibRaw().close();",
    "console.log('PASS: offline plugin entry, CPU inference, thumbnail and RAW libraries.');",
  ].join('\n')]);
  if (!preview) run(plugin, process.execPath, ['scripts/test.mjs']);
  if (!preview && process.env.PHOTOGRAPH_TEST_CLIP) {
    run(plugin, process.execPath, ['scripts/verify-semantic.mjs', process.env.PHOTOGRAPH_TEST_CLIP]);
  }

  const digest = createHash('sha256').update(readFileSync(zip)).digest('hex');
  mkdirSync(join(root, 'dist'), { recursive: true });
  const output = join(root, 'dist', name);
  copyFileSync(zip, output);
  writeFileSync(output + '.sha256', digest + '  ' + name + '\n');
  console.log(preview ? 'Preview only (static checks, no Mac execution):' : 'Verified:', output, digest);
} finally {
  temp.remove();
}
