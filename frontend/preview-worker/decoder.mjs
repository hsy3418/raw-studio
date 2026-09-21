// One fresh process per request. No user-supplied filenames or decoder strings.
import { writeSync } from 'node:fs';
import { readSnapshot } from './input.mjs';

const messages = Object.freeze({invalid:'Preview data is invalid or unsupported.',limit:'Preview exceeds the decoder limits.',unavailable:'Preview decoder is unavailable.'});
let published = false;
function fail(code, exitCode=0) {
  if (!published) {
    published = true;
    try { writeSync(1, JSON.stringify({ok:false,code,message:messages[code]})+'\n'); } catch { exitCode=1; /* parent closed pipe */ }
  }
  // A handled failure completes IPC normally; nonzero exits remain crashes
  // and must never be trusted by the parent's protocol parser.
  process.exitCode = exitCode;
}
// ImageMagick/Emscripten diagnostics can contain image metadata. Never publish
// them, even during module initialization or an allocator abort.
console.log = console.warn = console.error = () => {};
process.on('uncaughtException', () => fail('invalid',1));
process.on('unhandledRejection', () => fail('invalid',1));

try {
  const args=process.argv.slice(2);
  if(args.length!==4 || args[0]!=='--fd' || !/^(0|[1-9][0-9]{0,9})$/.test(args[1]) || args[2]!=='--format' || !['JPEG','PNG','TIFF','WEBP','RAW'].includes(args[3])) throw Error('invalid');
  const fd=Number(args[1]); if(fd<3 || fd>2147483647) throw Error('invalid');
  const input=readSnapshot(fd);
  let engine;
  try { engine=await import('./engine.mjs'); await engine.initialize(); } catch { throw Error('unavailable'); }
  const result=engine.decode(input,args[3]);
  const header=Buffer.from(JSON.stringify({ok:true,width:result.width,height:result.height,length:result.jpeg.length})+'\n');
  if(header.length>1024) throw Error('limit');
  // Build/validate the complete bounded response before emitting any prefix.
  const output=Buffer.concat([header,result.jpeg]);
  published=true;
  let sent=0; while(sent<output.length) sent+=writeSync(1,output,sent,output.length-sent);
} catch(error) {
  const code=error?.code ?? error?.message;
  fail(Object.hasOwn(messages,code)?code:'invalid',published?1:0);
}
