import test from 'node:test';
import assert from 'node:assert/strict';
import {frame, runWorker, png} from './helpers.mjs';
import {setup,fixture,icc,readJPEG} from './fixtures.mjs';
test('all four raster formats orient inside WASM, retain ICC, strip profiles and private comments',async()=>{
  await setup();
  for(const format of ['JPEG','PNG','TIFF','WEBP']) {
    const {header,jpeg}=frame(runWorker(fixture(format),format));
    assert.equal(header.ok,true,format);assert.equal(header.width,200);assert.equal(header.height,320);
    readJPEG(jpeg,image=>{
      assert.deepEqual(image.profileNames,['icc'],format);assert.deepEqual(Buffer.from(image.getProfile('icc').data),icc);
      assert.ok(image.orientation===0||image.orientation===1);
      assert.equal(image.getAttribute('comment'),null);
    });
    assert.ok(!jpeg.includes(Buffer.from('private')));
  }
});
test('invalid or oversized ICC is rejected rather than fabricating a color profile',async()=>{
  await setup(); const original=fixture('JPEG',1,null);
  for(const profile of [Buffer.from('invalid ICC private contents'),Buffer.concat([icc,Buffer.alloc(65536)])]) {
    const payload=Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01'),profile]);
    // Larger-than-one-segment profile uses standard ICC chunk numbering.
    const segments=[];
    for(let p=0,index=1;p<profile.length;p+=60000,index++) {
      const body=Buffer.concat([payload.subarray(0,12),Buffer.from([index,Math.ceil(profile.length/60000)]),profile.subarray(p,p+60000)]);
      const prefix=Buffer.from([255,226,0,0]);prefix.writeUInt16BE(body.length+2,2);segments.push(prefix,body);
    }
    const source=Buffer.concat([original.subarray(0,2),...segments,original.subarray(2)]);
    const {header}=frame(runWorker(source,'JPEG'));assert.equal(header.ok,false);
  }
});
test('multipage TIFF and animated WebP use first frame or fail explicitly',async()=>{
  await setup();
  const {ImageMagick,MagickImageCollection}=await import('../../frontend/node_modules/@imagemagick/magick-wasm/dist/index.js');
  for(const format of ['TIFF','WEBP']) {
    let bytes;
    ImageMagick.read(png(640,400),'PNG',first=>ImageMagick.read(png(640,400),'PNG',second=>{
      second.negate();first.animationDelay=10;second.animationDelay=10;
      const collection=MagickImageCollection.create();collection.push(first,second);
      collection.write(format,data=>bytes=Buffer.from(data));
      collection.length=0;collection.dispose(); // images remain owned by read callbacks
    }));
    const {header,jpeg}=frame(runWorker(bytes,format));
    if(format==='TIFF')assert.equal(header.ok,true);
    if(header.ok){assert.equal(header.width,320);assert.equal(header.height,200);readJPEG(jpeg,image=>image.getPixels(p=>{const color=p.getColor(8,8);assert.ok(color.r<100&&color.g<100,'not the inverted second frame');}));}
  }
});
test('ICC channel-space mismatch is rejected, never assigned to unrelated pixels',async()=>{
  await setup();const wrong=Buffer.from(icc);wrong.write('CMYK',16);
  const {header}=frame(runWorker(fixture('TIFF',1,wrong),'TIFF'));assert.equal(header.ok,false);
});
test('small and thin raster inputs are never enlarged by IDCT hints or resize',async()=>{
  await setup();
  const {ImageMagick}=await import('./fixtures.mjs');
  for(const format of ['JPEG','PNG','TIFF','WEBP']) {
    for(const [width,height] of [[1,1],[60,40],[400,20]]) {
      let input;
      ImageMagick.read(png(width,height),'PNG',image=>image.write(format,bytes=>{input=Buffer.from(bytes);}));
      const {header}=frame(runWorker(input,format));
      assert.equal(header.ok,true,`${format} ${width}x${height}`);
      assert.equal(header.width,Math.min(width,320));
      assert.equal(header.height,width>320?16:height);
    }
  }
});
test('fresh FD worker produces one bounded JPEG frame from real PNG bytes',()=>{
  const {header}=frame(runWorker(png())); assert.equal(header.ok,true); assert.equal(header.width,320);assert.equal(header.height,200);
});
