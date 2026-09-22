import test from 'node:test';
import assert from 'node:assert/strict';
import {frame,runWorker} from './helpers.mjs';
import {setup,fixture,readJPEG} from './fixtures.mjs';
function pixels(jpeg) {let result;readJPEG(jpeg,image=>image.getPixels(p=>{result={width:image.width,height:image.height,bytes:Buffer.from(p.toByteArray(0,0,image.width,image.height,'RGB'))};}));return result;}
function sourceXY(orientation,x,y,w,h) {
  return [null,[x,y],[w-1-x,y],[w-1-x,h-1-y],[x,h-1-y],[y,x],[y,h-1-x],[w-1-y,h-1-x],[w-1-y,x]][orientation];
}
for(const format of ['JPEG','PNG','TIFF','WEBP']) test(`${format}: all eight EXIF orientations verified by decoded pixels`,async()=>{
  await setup();const base=pixels(frame(runWorker(fixture(format,1),format)).jpeg);
  for(let orientation=1;orientation<=8;orientation++) {
    const {header,jpeg}=frame(runWorker(fixture(format,orientation),format));assert.equal(header.ok,true);
    const result=pixels(jpeg),swapped=orientation>=5;
    assert.equal(result.width,swapped?base.height:base.width);assert.equal(result.height,swapped?base.width:base.height);
    let error=0;
    for(let y=0;y<result.height;y++)for(let x=0;x<result.width;x++) {
      const [sx,sy]=sourceXY(orientation,x,y,base.width,base.height);
      for(let c=0;c<3;c++)error+=Math.abs(result.bytes[(y*result.width+x)*3+c]-base.bytes[(sy*base.width+sx)*3+c]);
    }
    assert.ok(error/result.bytes.length<8,`${format} orientation ${orientation}: MAE ${error/result.bytes.length}`);
  }
});
