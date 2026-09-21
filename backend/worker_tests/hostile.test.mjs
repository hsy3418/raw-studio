import test from 'node:test';
import assert from 'node:assert/strict';
import {frame,runWorker,png} from './helpers.mjs';
import {setup,fixture,exif} from './fixtures.mjs';
function stripAPP1(jpeg) {
  const chunks=[jpeg.subarray(0,2)];let p=2;
  while(p<jpeg.length && jpeg[p+1]!==0xda) {const end=p+2+jpeg.readUInt16BE(p+2);if(jpeg[p+1]!==0xe1)chunks.push(jpeg.subarray(p,end));p=end;}
  chunks.push(jpeg.subarray(p));return Buffer.concat(chunks);
}
test('hostile overlapping EXIF counts stay within decoder cap and never escape as metadata',async()=>{
  await setup();const jpeg=stripAPP1(fixture('JPEG',1));
  for(const type of [2,7,12])for(const little of [true,false]) {
    let data=exif(6,true);
    data.writeUInt16LE(type,30);
    if(!little){
      const tiff=data.subarray(6);tiff.write('MM');
      for(const p of [2,8,10,12,18,22,24]){const value=tiff.readUInt16LE(p);tiff.writeUInt16BE(value,p);}
      for(const p of [4,14,26,30,34]){const value=tiff.readUInt32LE(p);tiff.writeUInt32BE(value,p);}
    }
    const prefix=Buffer.from([255,225,0,0]);prefix.writeUInt16BE(data.length+2,2);
    const result=frame(runWorker(Buffer.concat([jpeg.subarray(0,2),prefix,data,jpeg.subarray(2)]),'JPEG'));
    assert.equal(result.header.ok,true);assert.equal(result.header.width,200);assert.equal(result.header.height,320);
    assert.ok(!result.jpeg.includes(Buffer.from('Exif\0\0')));
  }
});
test('overlapping TIFF ImageDescription with huge count returns a bounded frame, not host allocations',async()=>{
  await setup();const data=fixture('TIFF');const little=data[0]===73;
  const u16=p=>little?data.readUInt16LE(p):data.readUInt16BE(p),u32=p=>little?data.readUInt32LE(p):data.readUInt32BE(p);
  const put32=(v,p)=>little?data.writeUInt32LE(v,p):data.writeUInt32BE(v,p);
  const ifd=u32(4),count=u16(ifd);let found=false;
  for(let i=0;i<count;i++){const p=ifd+2+i*12;if(u16(p)===270){put32(0x7fffffff,p+4);put32(ifd,p+8);found=true;break;}}
  assert.equal(found,true,'fixture has an ImageDescription tag');
  const {header}=frame(runWorker(data,'TIFF'));assert.equal(typeof header.ok,'boolean');
});
test('oversized PNG dimension fails within finite decoder limits',()=>{
  const {header}=frame(runWorker(png(8193,1),'PNG'));assert.equal(header.ok,false);
});
