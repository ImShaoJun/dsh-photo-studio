import assert from 'node:assert/strict';
import {readFile, stat} from 'node:fs/promises';
import {Script} from 'node:vm';
import { buildClient } from './build.mjs';
const root = new URL('../', import.meta.url);
const read = p => readFile(new URL(p,root), 'utf8');
const pkg = JSON.parse(await read('package.json'));
assert.equal(pkg.name, 'dsh-plugin-photograph');
assert.equal(pkg.dsh.client.platform, 'web');
assert.deepEqual(pkg.dependencies, { sharp: '0.35.5', 'onnxruntime-node': '1.23.2', undici: '7.30.5' });
assert.deepEqual(pkg.optionalDependencies, { 'lightdrift-libraw': '1.0.1' });
const locked = JSON.parse(await read('package-lock.json')).packages[''];
assert.equal(locked.version, pkg.version);
assert.deepEqual(locked.engines, pkg.engines);
assert.deepEqual(locked.dependencies, pkg.dependencies);
assert.deepEqual(locked.optionalDependencies, pkg.optionalDependencies);
assert.equal(Object.keys(pkg.devDependencies ?? {}).length, 0);
assert.equal(pkg.scripts?.postinstall, undefined);
for (const name of ['clip-model', 'clip-worker', 'clip-runtime', 'semantic-index']) {
  assert.ok((await stat(new URL('src/host/' + name + '.js', root))).isFile());
}
for (const path of ['./index.js','./client.js','./icon.svg','./cordis.patch.yml','./README.md','./src/host/raw-process.js','./src/host/rw2.js']) assert.ok((await stat(new URL(path,root))).isFile());
for(const lang of ['zh','en']) {
  const locale = JSON.parse(await read(`locale/${lang}.json`));
  assert.ok(locale.meta.title && locale.meta.description);
  assert.equal(locale.meta.detail,undefined);
}
const client = await read('client.js');
new Script(client, {filename:'client.js'}); // Parse only, do not emulate the DSH page.
assert.equal(client, await buildClient(), 'Client artifact must match current sources; run build first');
assert.ok(client.includes("dsh-plugin-photograph"));
assert.ok(!/\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(|\b(?:localStorage|indexedDB)\s*(?:\.|\[)/.test(client), 'Prototype must not access network or persistent browser storage');
const shared = [...client.matchAll(/\brequire\(['"](@deepseek-ai\/[^'"]+)['"]\)/g)].map(match => match[1]);
assert.deepEqual(shared, ['@deepseek-ai/dsh-client-ui-primitives'], 'Only import the public host control library');
assert.ok(!/document\.body\.(?:append|replace)/.test(client));
const icon = await read('icon.svg');
assert.ok(icon.includes('viewBox="0 0 36 36"'));
assert.ok(!/<(?:script|image|foreignObject|style)\b/.test(icon));
console.log('PASS: package resources, metadata, client syntax, dependency and prototype safety checks.');
