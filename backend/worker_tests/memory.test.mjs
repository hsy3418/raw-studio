import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../../frontend/node_modules/@imagemagick/magick-wasm/dist/x86/magick.wasm', import.meta.url));
test('artifact changes and malformed, imported, shared or unlimited memories fail closed', async () => {
  const { capMemory, inspectMemory } = await import(implementation);
  const changed = Buffer.from(source); changed[changed.length - 1] ^= 1;
  assert.throws(() => capMemory(changed));
  for (const pages of [255, 4097, 65536, Infinity, 4096.5]) assert.throws(() => capMemory(source, pages));
  const header = [0,97,115,109,1,0,0,0];
  for (const section of [
    [5,3,1,0,1], // no max
    [5,4,1,3,1,2], // shared
    [5,4,1,5,1,2], // memory64
    [5,4,1,1,2,1], // max < min
    [5,4,1,1,1], // truncated
    [5,5,1,1,0x81,0,2], // noncanonical
    [5,4,1,1,1,2,5,4,1,1,1,2], // duplicate
    [2,8,1,1,97,1,98,2,0,1], // imported memory
  ]) assert.throws(() => inspectMemory(Buffer.from([...header, ...section])));
  assert.equal(inspectMemory(capMemory(source, 256)).max, 256);
});
const implementation = new URL('../../frontend/preview-worker/memory.mjs', import.meta.url);
test('only the pinned module memory maximum changes; real engine denies growth', async () => {
  const { capMemory, inspectMemory } = await import(implementation);
  const capped = capMemory(source);
  const before = inspectMemory(source), after = inspectMemory(capped);
  assert.equal(before.min, 256); assert.equal(before.max, 65536);
  assert.equal(after.max, 4096);
  assert.deepEqual(source.subarray(0, before.start), capped.subarray(0, after.start));
  assert.deepEqual(source.subarray(before.end), capped.subarray(after.end));
  const module = new WebAssembly.Module(capped);
  const bindings = {};
  for (const entry of WebAssembly.Module.imports(module)) {
    assert.equal(entry.kind, 'function');
    (bindings[entry.module] ??= {})[entry.name] = () => { throw Error('inert instance called an import'); };
  }
  const instance = new WebAssembly.Instance(module, bindings);
  const names = WebAssembly.Module.exports(module).filter(e => e.kind === 'memory');
  assert.equal(names.length, 1);
  const memory = instance.exports[names[0].name], size = memory.buffer.byteLength;
  assert.throws(() => memory.grow(4097 - size / 65536), RangeError);
  assert.equal(memory.buffer.byteLength, size);
});
