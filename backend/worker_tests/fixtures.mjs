import { readFileSync } from 'node:fs';
import { initializeImageMagick, ImageMagick, MagickReadSettings } from '../../frontend/node_modules/@imagemagick/magick-wasm/dist/index.js';
import { capMemory } from '../../frontend/preview-worker/memory.mjs';
import { png } from './helpers.mjs';
// Synthetic lcms sRGB profile ('No copyright, use freely'), not a camera profile.
export const icc=Buffer.from('AAACTGxjbXMEQAAAbW50clJHQiBYWVogB+oACQAVAAYAMQACYWNzcEFQUEwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1sY21zAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAALZGVzYwAAAQgAAAA2Y3BydAAAAUAAAABMd3RwdAAAAYwAAAAUY2hhZAAAAaAAAAAsclhZWgAAAcwAAAAUYlhZWgAAAeAAAAAUZ1hZWgAAAfQAAAAUclRSQwAAAggAAAAgZ1RSQwAAAggAAAAgYlRSQwAAAggAAAAgY2hybQAAAigAAAAkbWx1YwAAAAAAAAABAAAADGVuVVMAAAAaAAAAHABzAFIARwBCACAAYgB1AGkAbAB0AC0AaQBuAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAADAAAAAcAE4AbwAgAGMAbwBwAHkAcgBpAGcAaAB0ACwAIAB1AHMAZQAgAGYAcgBlAGUAbAB5WFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDEIAAAXe///zJQAAB5MAAP2Q///7of///aIAAAPcAADAblhZWiAAAAAAAABvoAAAOPUAAAOQWFlaIAAAAAAAACSfAAAPhAAAtsNYWVogAAAAAAAAYpcAALeHAAAY2XBhcmEAAAAAAAMAAAACZmYAAPKnAAANWQAAE9AAAApbY2hybQAAAAAAAwAAAACj1wAAVHsAAEzNAACZmgAAJmYAAA9c','base64');
let ready;
export function setup() {
  return ready ??= initializeImageMagick(new WebAssembly.Module(capMemory(readFileSync(new URL('../../frontend/node_modules/@imagemagick/magick-wasm/dist/x86/magick.wasm',import.meta.url)))));
}
export function exif(orientation=6, hostile=false) {
  const b=Buffer.alloc(hostile?44:32);b.write('Exif\0\0');b.write('II',6);b.writeUInt16LE(42,8);b.writeUInt32LE(8,10);b.writeUInt16LE(hostile?2:1,14);
  b.writeUInt16LE(274,16);b.writeUInt16LE(3,18);b.writeUInt32LE(1,20);b.writeUInt16LE(orientation,24);
  if(hostile){b.writeUInt16LE(270,28);b.writeUInt16LE(2,30);b.writeUInt32LE(0x7fffffff,32);b.writeUInt32LE(8,36);}
  return b;
}
export function fixture(format,orientation=6,profile=icc) {
  let result;
  ImageMagick.read(png(),new MagickReadSettings({format:'PNG'}),image=>{
    image.orientation=orientation;image.setProfile('exif',exif(orientation));
    if(profile) image.setProfile('icc',profile);
    image.setProfile('xmp',Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/">private metadata</x:xmpmeta>'));
    image.setAttribute('comment','private comment must not escape');
    image.write(format,bytes=>result=Buffer.from(bytes));
  });return result;
}
export function readJPEG(bytes,action) { return ImageMagick.read(bytes,new MagickReadSettings({format:'JPEG'}),action); }
export { ImageMagick };
