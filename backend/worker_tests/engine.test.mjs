import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
function child(mode) {
  const result=spawnSync(process.execPath,['--max-old-space-size=96',new URL('./engine-child.mjs',import.meta.url).pathname,mode],{timeout:15000,maxBuffer:8192});
  assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr.toString());assert.equal(result.stderr.length,0);
  return JSON.parse(result.stdout);
}
test('actual decoder OOM under 16 MiB engine cap is controlled; same resource settings work at 256 MiB',()=>{
  assert.deepEqual(child('oom'),{ok:false,code:'limit'});
  assert.deepEqual(child('control'),{ok:true,width:320});
});
test('production policy denies pseudoformats, host paths, external URLs, extra writers and disk spill',()=>{
  assert.deepEqual(child('policy'),{denied:10,memory:'201326592',disk:'0'});
});
