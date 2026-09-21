import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {frame,runWorker,png,decoder} from './helpers.mjs';
const moduleURL=new URL('../../frontend/preview-worker/input.mjs',import.meta.url);
test('FD snapshot uses finite positional reads, independent of descriptor offset',async()=>{
  const {readSnapshot}=await import(moduleURL);
  const dir=fs.mkdtempSync(join(tmpdir(),'preview-fd-')),path=join(dir,'source'),data=png();fs.writeFileSync(path,data);const fd=fs.openSync(path,'r');
  try {
    fs.readSync(fd,Buffer.alloc(10),0,10,null);
    let total=0,calls=0;
    const actual=readSnapshot(fd,{fstatSync:fs.fstatSync,readSync:(descriptor,buffer,offset,length,position)=>{
      assert.equal(descriptor,fd);assert.ok(Number.isInteger(length)&&length>0&&length<=65536);assert.equal(position,total);calls++;
      // Actual short reads force repeated finite acquisition, not readFile(fd).
      const count=fs.readSync(descriptor,buffer,offset,Math.min(length,137),position);total+=count;return count;
    }});
    assert.deepEqual(actual,data);assert.equal(total,data.length);assert.ok(calls>1);
  } finally {fs.closeSync(fd);fs.rmSync(dir,{recursive:true,force:true});}
});
test('snapshot rejects oversized/nonregular sources before allocating or reading, early EOF and mutation',async()=>{
  const {readSnapshot}=await import(moduleURL);
  const base={dev:1n,ino:2n,size:8n,mtimeNs:3n,ctimeNs:4n,isFile:()=>true};
  for(const stat of [{...base,size:64n*1024n*1024n+1n},{...base,isFile:()=>false}]) {
    let reads=0;assert.throws(()=>readSnapshot(3,{fstatSync:()=>stat,readSync:()=>{reads++;return 0;}}));assert.equal(reads,0);
  }
  assert.throws(()=>readSnapshot(3,{fstatSync:()=>base,readSync:()=>0}),/invalid/);
  for(const field of ['dev','ino','size','mtimeNs','ctimeNs']) {
    let stats=0;assert.throws(()=>readSnapshot(3,{fstatSync:()=>stats++?{...base,[field]:base[field]+1n}:base,readSync:()=>8}),/invalid/);
  }
});
test('real sparse FD over 64 MiB emits a limit frame without decoder startup',()=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'preview-large-')),path=join(dir,'source');fs.writeFileSync(path,png(8,8));fs.truncateSync(path,64*1024*1024+1);const fd=fs.openSync(path,'r');
  try {
    const result=spawnSync(process.execPath,[decoder.pathname,'--fd','3','--format','PNG'],{stdio:['ignore','pipe','pipe',fd],timeout:15000,maxBuffer:263168});
    assert.deepEqual(frame(result).header,{ok:false,code:'limit',message:'Preview exceeds the decoder limits.'});
  }finally{fs.closeSync(fd);fs.rmSync(dir,{recursive:true,force:true});}
});
test('CLI rejects nondecimal descriptors, paths, extra arguments, unknown coders and nonregular FDs',()=>{
  for(const args of [[],['--fd','0','--format','PNG'],['--fd','-1','--format','PNG'],['--fd','3x','--format','PNG'],['--fd','03','--format','PNG'],['--fd','3','--format','https://secret'],['--fd','3','--format','PNG','/secret'],['--fd','2147483648','--format','PNG']]) {
    const result=spawnSync(process.execPath,[decoder.pathname,...args],{timeout:15000,maxBuffer:263168});
    assert.equal(frame(result).header.ok,false);
  }
  const fd=fs.openSync(tmpdir(),'r');
  try{const result=spawnSync(process.execPath,[decoder.pathname,'--fd','3','--format','PNG'],{stdio:['ignore','pipe','pipe',fd],timeout:15000,maxBuffer:263168});assert.equal(frame(result).header.code,'invalid');}
  finally{fs.closeSync(fd);}
  for(const bytes of [Buffer.alloc(0),Buffer.from('private source metadata https://secret /private/path')]) {
    const result=runWorker(bytes);assert.equal(frame(result).header.ok,false);assert.ok(!result.stdout.includes(Buffer.from('private')));
  }
});
