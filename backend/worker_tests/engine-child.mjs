// Test-only entry point: production CLI has no knobs to change policy or cap.
import assert from 'node:assert/strict';
import { initialize, decode } from '../../frontend/preview-worker/engine.mjs';
import { ImageMagick, ResourceLimits } from '../../frontend/node_modules/@imagemagick/magick-wasm/dist/index.js';
import { png } from './helpers.mjs';
const mode=process.argv[2];
if(mode==='startup') {
  const start=performance.now();await initialize();
  process.stdout.write(JSON.stringify({initializeMs:performance.now()-start}));
} else if(mode==='oom'||mode==='control') {
  // Silence Emscripten abort diagnostics, same as production.
  console.error=()=>{};
  await initialize(mode==='oom'?256:4096);
  try {const result=decode(png(2048,2048),'PNG');process.stdout.write(JSON.stringify({ok:true,width:result.width}));}
  catch(error){process.stdout.write(JSON.stringify({ok:false,code:error.code}));}
} else if(mode==='policy') {
  await initialize();
  const denied=[];
  for(const input of ['xc:red','logo:','https://example.com/a.jpg','/etc/passwd','@/etc/passwd','JPEG:/etc/passwd','DNG:/etc/passwd','label:secret','caption:secret','mpr:secret']) {
    let called=false;
    assert.throws(()=>ImageMagick.read(input,()=>{called=true;}));
    assert.equal(called,false);denied.push(input);
  }
  assert.equal(ResourceLimits.disk,0n);
  ImageMagick.read(png(8,8),'PNG',image=>{
    let wrote=false;assert.throws(()=>image.write('PNG',()=>{wrote=true;}));assert.equal(wrote,false);
    assert.throws(()=>image.write('/tmp/preview-spill.jpg'));
  });
  process.stdout.write(JSON.stringify({denied:denied.length,memory:String(ResourceLimits.memory),disk:String(ResourceLimits.disk)}));
}
