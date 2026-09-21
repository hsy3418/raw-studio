import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { openSync, closeSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
export const decoder = new URL('../../frontend/preview-worker/decoder.mjs', import.meta.url);
function crc32(bytes) { let crc = 0xffffffff; for (const b of bytes) { crc ^= b; for (let i=0;i<8;i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
export function png(width=640, height=400) {
  function chunk(name, data) { const type=Buffer.from(name), size=Buffer.alloc(4), crc=Buffer.alloc(4); size.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([type,data]))); return Buffer.concat([size,type,data,crc]); }
  const ihdr=Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height,4); ihdr[8]=8; ihdr[9]=2;
  const pixels=Buffer.alloc((width*3+1)*height); for(let y=0;y<height;y++) for(let x=0;x<width;x++) {const p=y*(width*3+1)+1+x*3; pixels[p]=x%256; pixels[p+1]=y%256; pixels[p+2]=(x+y)%256;}
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
export function runWorker(bytes, format='PNG', extra=[]) {
  const dir=mkdtempSync(join(tmpdir(),'preview-test-')), path=join(dir,'input'); writeFileSync(path,bytes); const fd=openSync(path,'r');
  try { return spawnSync(process.execPath,['--max-old-space-size=96','--max-semi-space-size=8','--v8-pool-size=1',decoder.pathname,'--fd','3','--format',format,...extra],{stdio:['ignore','pipe','pipe',fd],timeout:15000,maxBuffer:263168,env:{PATH:process.env.PATH,LANG:'C',OMP_NUM_THREADS:'1'}}); }
  finally {closeSync(fd);rmSync(dir,{recursive:true,force:true});}
}
export function frame(result) {
  assert.equal(result.error,undefined); assert.equal(result.stderr.length,0);
  const end=result.stdout.indexOf(10); assert.ok(end>=0 && end<1024, result.stderr.toString());
  const header=JSON.parse(result.stdout.subarray(0,end)); const jpeg=result.stdout.subarray(end+1);
  if(header.ok){assert.equal(result.status,0);assert.deepEqual(Object.keys(header).sort(),['height','length','ok','width']); assert.equal(jpeg.length,header.length); assert.ok(jpeg.length<=256*1024); assert.deepEqual([...jpeg.subarray(0,2)],[255,216]);assert.deepEqual([...jpeg.subarray(-2)],[255,217]);assert.ok(header.width>=1&&header.width<=320&&header.height>=1&&header.height<=320);}
  else {assert.equal(result.status,0,'handled failure must finish the IPC protocol normally');assert.equal(jpeg.length,0);assert.deepEqual(Object.keys(header).sort(),['code','message','ok']);assert.ok(['invalid','limit','unavailable'].includes(header.code));assert.ok(header.message.length<100);}
  return {header,jpeg};
}
