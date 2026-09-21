// This is only a finite ICC header/tag-directory extent check, not a rich ICC
// parser or color transform. No tag payload/string/LUT is interpreted in JS.
// Do not use magick-wasm ColorProfile getters: those parse profiles in JS.
export function copyICC(profile,expectedSpace) {
  if(!profile)return null;
  const data=profile.data;
  if(data.length>64*1024)throw Error('limit');
  if(data.length<132)throw Error('invalid');
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
  if(view.getUint32(0)!==data.length || view.getUint32(36)!==0x61637370)throw Error('invalid');
  if(view.getUint32(16)!==expectedSpace)throw Error('invalid');
  const count=view.getUint32(128), tableEnd=132+12*count;
  if(count>256 || tableEnd>data.length)throw Error('invalid');
  for(let i=0;i<count;i++) {
    const entry=132+i*12,offset=view.getUint32(entry+4),length=view.getUint32(entry+8);
    if(offset<tableEnd || length<8 || offset>data.length-length)throw Error('invalid');
  }
  return Buffer.from(data); // detach from WASM before strip destroys the profile
}
