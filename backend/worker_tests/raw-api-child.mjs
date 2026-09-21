// Investigation only: not imported by production. The DNG coder is forbidden
// in engine.mjs. Matched upstream dng.c calls ReadLibRawThumbnail then returns
// on image_info->ping BEFORE libraw_unpack (7.1.2-30, lines 538-552).
import {readFileSync} from 'node:fs';
import {initializeImageMagick,ConfigurationFiles,MagickImageCollection,MagickReadSettings} from '../../frontend/node_modules/@imagemagick/magick-wasm/dist/index.js';
import {capMemory} from '../../frontend/preview-worker/memory.mjs';
const config=ConfigurationFiles.default;
if(process.argv[2]==='deny-paths')config.policy.data='<policymap><policy domain="path" rights="none" pattern="*"/><policy domain="delegate" rights="none" pattern="*"/></policymap>';
await initializeImageMagick(new WebAssembly.Module(capMemory(readFileSync(new URL('../../frontend/node_modules/@imagemagick/magick-wasm/dist/x86/magick.wasm',import.meta.url)))),config);
const collection=MagickImageCollection.create(),settings=new MagickReadSettings({format:'DNG',frameCount:1});
settings.setDefine('dng:read-thumbnail','true');
try {
  collection.ping(readFileSync(new URL('../../test-data/cr2/single/1P5A4470.CR2',import.meta.url)),settings);
  const bytes=collection[0].getProfile('dng:thumbnail')?.data;
  process.stdout.write(JSON.stringify({ok:true,length:bytes?.length,jpeg:bytes?.[0]===255&&bytes?.[1]===216}));
} catch(error) {
  process.stdout.write(JSON.stringify({ok:false,temporaryPathDenied:/NotAuthorized.*\/tmp\/magick-/.test(error.message)}));
} finally {collection.dispose();}
