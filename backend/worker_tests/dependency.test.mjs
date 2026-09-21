import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {frame,png} from './helpers.mjs';
const source=new URL('../../frontend/',import.meta.url);
test('changed package version, changed WASM hash, and absent dependency emit only static unavailable frames',()=>{
  const root=fs.mkdtempSync(join(tmpdir(),'preview-dependency-'));
  try {
    fs.cpSync(new URL('preview-worker/',source),join(root,'preview-worker'),{recursive:true});
    const pkg=join(root,'node_modules/@imagemagick/magick-wasm');fs.mkdirSync(join(pkg,'dist/x86'),{recursive:true});
    fs.copyFileSync(new URL('node_modules/@imagemagick/magick-wasm/dist/index.js',source),join(pkg,'dist/index.js'));
    const manifest=JSON.parse(fs.readFileSync(new URL('node_modules/@imagemagick/magick-wasm/package.json',source),'utf8'));
    const wasm=fs.readFileSync(new URL('node_modules/@imagemagick/magick-wasm/dist/x86/magick.wasm',source));
    const path=join(root,'source');fs.writeFileSync(path,png());const fd=fs.openSync(path,'r');
    try {for(const mode of ['version','hash','missing']) {
      fs.writeFileSync(join(pkg,'package.json'),JSON.stringify({...manifest,version:mode==='version'?'0.0.44':manifest.version}));
      fs.writeFileSync(join(pkg,'dist/x86/magick.wasm'),mode==='hash'?Buffer.from('bad hash private contents'):wasm);
      if(mode==='missing')fs.rmSync(join(pkg,'dist/index.js'));
      const result=spawnSync(process.execPath,[join(root,'preview-worker/decoder.mjs'),'--fd','3','--format','PNG'],{stdio:['ignore','pipe','pipe',fd],timeout:15000,maxBuffer:263168});
      assert.deepEqual(frame(result).header,{ok:false,code:'unavailable',message:'Preview decoder is unavailable.'},mode);
    }} finally {fs.closeSync(fd);}
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
