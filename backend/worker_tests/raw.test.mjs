import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
test('public DNG thumbnail-only ping works on Canon but requires forbidden temporary paths',()=>{
  for(const mode of ['thumbnail','deny-paths']) {
    const result=spawnSync(process.execPath,['--max-old-space-size=96',new URL('./raw-api-child.mjs',import.meta.url).pathname,mode],{timeout:15000,maxBuffer:8192});
    assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr.toString());assert.equal(result.stderr.length,0);
    const report=JSON.parse(result.stdout);
    if(mode==='thumbnail'){assert.equal(report.ok,true);assert.equal(report.jpeg,true);assert.ok(report.length>1000000&&report.length<2*1024*1024);}
    else assert.deepEqual(report,{ok:false,temporaryPathDenied:true});
  }
});
import {frame,runWorker,png} from './helpers.mjs';
import {setup,fixture,exif,ImageMagick} from './fixtures.mjs';
const implementation=new URL('../../frontend/preview-worker/raw.mjs',import.meta.url);
test('entropy search never examines bytes outside the candidate byte budget',async()=>{
  const {embeddedJPEG}=await import(implementation);
  const source=Buffer.alloc(20*1024*1024,7);
  // One-component baseline frame, single scan; no EOI within 16 MiB.
  Buffer.from([255,216,255,192,0,11,8,0,8,0,8,1,1,0x11,0,255,218,0,8,1,1,0,0,63,0]).copy(source);
  const original=source.indexOf;
  source.indexOf=function(needle,start){assert.notEqual(needle,255,'entropy search must use a bounded slice');return original.call(this,needle,start);};
  assert.throws(()=>embeddedJPEG(source),/^Error: limit$/);
});
test('RAW rejects lossless sensor JPEGs, malformed framing and shared work-budget attacks',async()=>{
  const {embeddedJPEG}=await import(implementation);
  for(const data of [Buffer.from([255,216,255,195,0,8,8,0,1,0,1,0,255,217]),Buffer.from([255,216,255,217]),Buffer.from('bitmap only')])assert.throws(()=>embeddedJPEG(data),/invalid/);
  assert.throws(()=>embeddedJPEG(Buffer.from(Array(33).fill([255,216,0]).flat())),/limit/);
  assert.throws(()=>embeddedJPEG(Buffer.concat([Buffer.from([255,216]),Buffer.alloc(4098,255)])),/limit/);
  const app=Buffer.alloc(65537);app[0]=255;app[1]=225;app.writeUInt16BE(65535,2);
  assert.throws(()=>embeddedJPEG(Buffer.concat([Buffer.from([255,216]),...Array(33).fill(app)])),/limit/);
});
test('TIFF orientation follows no offsets or IFD chains; malformed/out-of-line values fall back',async()=>{
  const {tiffOrientation}=await import(implementation);
  for(let orientation=1;orientation<=8;orientation++)assert.equal(tiffOrientation(exif(orientation,true).subarray(6)),orientation);
  for(const mutate of [b=>b.writeUInt16LE(65535,8),b=>b.writeUInt32LE(0xfffffff0,4),b=>b.writeUInt32LE(0x7fffffff,14),b=>b.writeUInt16LE(42,10),b=>b.writeUInt16LE(9,18)]) {
    const data=Buffer.from(exif(6).subarray(6));mutate(data);assert.equal(tiffOrientation(data),undefined);
  }
  assert.equal(tiffOrientation(Buffer.from([77,77,0,43,0,8,0,0])),undefined);
});
test('actual supplied Canon CR2 produces embedded JPEG without RAW decoder',()=>{
  const source=readFileSync(new URL('../../test-data/cr2/single/1P5A4470.CR2',import.meta.url));
  const {header}=frame(runWorker(source,'RAW'));
  assert.equal(header.ok,true);assert.equal(header.width,320);assert.equal(header.height,213);
});
test('RAW picks largest DCT preview; embedded identity wins and invalid EXIF uses bounded IFD0 fallback',async()=>{
  await setup(); const {embeddedJPEG,tiffOrientation}=await import(implementation);
  let small;ImageMagick.read(png(8,8),'PNG',image=>image.write('JPEG',bytes=>{small=Buffer.from(bytes);}));
  for(const orientation of [1,0]) {
    const jpeg=fixture('JPEG',orientation), container=Buffer.concat([exif(6,true).subarray(6),small,jpeg]);
    assert.equal(tiffOrientation(container),6);
    assert.deepEqual(embeddedJPEG(container),jpeg);
    const {header}=frame(runWorker(container,'RAW'));assert.equal(header.ok,true);
    assert.equal(header.width,orientation===1?320:200);
    assert.equal(header.height,orientation===1?200:320);
  }
});
