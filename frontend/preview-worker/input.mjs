import * as fs from 'node:fs';
export const MAX_INPUT_BYTES=64*1024*1024;
// Only the inherited descriptor is used. Positional reads do not assume that
// /dev/fd opens produce independent offsets (not true on macOS).
export function readSnapshot(fd,io=fs) {
  if(!Number.isInteger(fd)||fd<3||fd>2147483647)throw Error('invalid');
  const before=io.fstatSync(fd,{bigint:true});
  if(!before.isFile() || before.size<=0n)throw Error('invalid');
  if(before.size>BigInt(MAX_INPUT_BYTES))throw Error('limit');
  const size=Number(before.size),input=Buffer.allocUnsafe(size);
  let offset=0;
  while(offset<size) {
    const length=Math.min(65536,size-offset),got=io.readSync(fd,input,offset,length,offset);
    if(!Number.isInteger(got)||got<=0||got>length)throw Error('invalid');
    offset+=got;
  }
  const after=io.fstatSync(fd,{bigint:true});
  if(['dev','ino','size','mtimeNs','ctimeNs'].some(key=>before[key]!==after[key]))throw Error('invalid');
  return input;
}
