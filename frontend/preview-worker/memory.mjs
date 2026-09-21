import { createHash } from 'node:crypto';

export const STOCK_SHA256 = '5a4ed1017eda113144c86ae839c22c610afebcfebfa22b1da18e00e98d78b0f7';
export const MAX_PAGES = 4096; // 256 MiB, engine-enforced, not a process RSS cap.
function deny() { throw new Error('Unsupported decoder artifact'); }
function uleb(value) {
  const bytes = [];
  do { const part = value % 128; value = Math.floor(value / 128); bytes.push(part | (value ? 128 : 0)); } while (value);
  return Buffer.from(bytes);
}

// Validate section bounds/canonical u32s before examining memory. The public
// engine validator additionally checks imports, section ordering and types.
export function inspectMemory(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 8).equals(Buffer.from([0,97,115,109,1,0,0,0]))) deny();
  let position = 8, memory;
  function uint(end) {
    const start = position;
    let value = 0;
    for (let i = 0; i < 5; i++) {
      if (position >= end) deny();
      const part = bytes[position++];
      if (i === 4 && (part & 240)) deny();
      value += (part & 127) * 2 ** (i * 7);
      if (!(part & 128)) {
        if (!bytes.subarray(start, position).equals(uleb(value))) deny();
        return value;
      }
    }
    deny();
  }
  while (position < bytes.length) {
    const start = position, id = bytes[position++], length = uint(bytes.length), end = position + length;
    if (end > bytes.length || id === 8) deny(); // No start function, including in cap proof.
    if (id === 5) {
      if (memory || uint(end) !== 1 || uint(end) !== 1) deny(); // one unshared wasm32, explicit max
      const min = uint(end), max = uint(end);
      if (position !== end || min > max) deny();
      memory = { start, end, min, max };
    }
    position = end;
  }
  if (!memory || !WebAssembly.validate(bytes)) deny();
  const module = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(module).some(entry => entry.kind !== 'function')) deny();
  return memory;
}

export function capMemory(bytes, pages = MAX_PAGES) {
  if (!Number.isInteger(pages) || pages < 256 || pages > MAX_PAGES) deny();
  if (createHash('sha256').update(bytes).digest('hex') !== STOCK_SHA256) deny();
  const memory = inspectMemory(bytes);
  if (memory.min !== 256 || memory.max !== 65536) deny();
  const body = Buffer.concat([uleb(1), uleb(1), uleb(memory.min), uleb(pages)]);
  const result = Buffer.concat([bytes.subarray(0, memory.start), Buffer.from([5]), uleb(body.length), body, bytes.subarray(memory.end)]);
  const after = inspectMemory(result);
  if (after.max !== pages || after.min !== memory.min ||
      !bytes.subarray(0, memory.start).equals(result.subarray(0, after.start)) ||
      !bytes.subarray(memory.end).equals(result.subarray(after.end))) deny();
  return result;
}
