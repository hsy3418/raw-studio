import { readFileSync } from 'node:fs';
import { initializeImageMagick, ConfigurationFiles, ImageMagick, MagickImageInfo, MagickReadSettings, ResourceLimits, ColorSpace } from '@imagemagick/magick-wasm';
import { capMemory } from './memory.mjs';
import { embeddedJPEG, tiffOrientation } from './raw.mjs';
import { copyICC } from './icc.mjs';

export const POLICY = `<policymap>
<policy domain="delegate" rights="none" pattern="*"/>
<policy domain="filter" rights="none" pattern="*"/>
<policy domain="path" rights="none" pattern="*"/>
<policy domain="coder" rights="none" pattern="*"/>
<policy domain="coder" rights="read" pattern="{JPEG,PNG,TIFF,WEBP}"/>
<policy domain="coder" rights="read|write" pattern="JPEG"/>
<policy domain="resource" name="disk" value="0"/>
<policy domain="resource" name="map" value="0"/>
<policy domain="resource" name="file" value="0"/>
<policy domain="resource" name="memory" value="192MiB"/>
<policy domain="resource" name="width" value="8192"/>
<policy domain="resource" name="height" value="8192"/>
<policy domain="resource" name="list-length" value="4"/>
<policy domain="system" name="max-profile-size" value="1MiB"/>
<policy domain="resource" name="time" value="10"/>
</policymap>`;

// pages is an internal test seam, never an environment variable or CLI option;
// capMemory rejects anything above the production maximum.
export async function initialize(pages=4096) {
  const manifest=JSON.parse(readFileSync(new URL('../node_modules/@imagemagick/magick-wasm/package.json',import.meta.url),'utf8'));
  if(manifest.version!=='0.0.43')throw Error('unavailable');
  const bytes=readFileSync(new URL('../node_modules/@imagemagick/magick-wasm/dist/x86/magick.wasm',import.meta.url));
  const configuration=ConfigurationFiles.default;
  configuration.policy.data=POLICY;
  await initializeImageMagick(new WebAssembly.Module(capMemory(bytes,pages)),configuration);
  ResourceLimits.disk=0n;
  ResourceLimits.memory=192n*1024n*1024n;
  ResourceLimits.maxProfileSize=1024n*1024n;
}

export function decode(input,format) {
  try { return decodeImage(input,format); }
  catch(error) {
    const code=error?.code==='limit' || error?.message==='limit' || error?.severity===400 || error?.severity===445 || error instanceof WebAssembly.RuntimeError ? 'limit' : 'invalid';
    throw Object.assign(Error(code),{code});
  }
}
function decodeImage(input,format) {
  let orientation;
  if(format==='RAW') { orientation=tiffOrientation(input);input=embeddedJPEG(input);format='JPEG'; }
  if(!['JPEG','PNG','TIFF','WEBP'].includes(format)) throw Error('invalid');
  const settings=new MagickReadSettings({format,frameIndex:0,frameCount:1});
  if(format==='JPEG') {
    // jpeg:size can upscale through libjpeg-turbo's scaled IDCT. Ping only in
    // capped WASM, then clamp each hint edge to the original dimensions.
    const info=MagickImageInfo.create(input,settings);
    settings.setDefine('jpeg:size',`${Math.min(320,info.width)}x${Math.min(320,info.height)}`);
  }
  let result;
  ImageMagick.read(input,settings,image=>{
    // Valid embedded EXIF wins, including identity. Only absent/invalid
    // embedded orientation falls back to bounded container IFD0 orientation.
    if(orientation!==undefined && !(image.orientation>=1 && image.orientation<=8)) image.orientation=orientation;
    image.autoOrient();
    if(image.width>320 || image.height>320) image.resize(320,320);
    if(image.width<1 || image.height<1 || image.width>320 || image.height>320) throw Error('limit');
    const profile=image.getProfile('icc');
    // getProfile returns a borrowed WASM view; copy before strip frees it.
    const signature=new Map([[ColorSpace.sRGB,0x52474220],[ColorSpace.Gray,0x47524159],[ColorSpace.CMYK,0x434d594b]]).get(image.colorSpace);
    const icc=copyICC(profile,signature);
    image.strip(); // Remove all attributes/profiles inside WASM, never enumerate metadata in JS.
    if(icc) image.setProfile('icc',icc);
    image.quality=82;
    image.write('JPEG',bytes=>{
      if(bytes.length>256*1024) throw Error('limit');
      if(bytes[0]!==255 || bytes[1]!==216 || bytes.at(-2)!==255 || bytes.at(-1)!==217) throw Error('invalid');
      result={width:image.width,height:image.height,jpeg:Buffer.from(bytes)};
    });
  });
  return result;
}
