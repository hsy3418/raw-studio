// Bounded framing only: never parse arbitrary TIFF values or decode pixels in
// JS. The selected JPEG's rich metadata and pixels are parsed in capped WASM.
// Port of the repository's validated embedded_jpeg algorithm; shared budgets
// survive failed candidates so overlapping SOIs cannot multiply unbounded work.
export const RAW_LIMITS=Object.freeze({source:64*1024*1024,jpeg:16*1024*1024,candidates:32,markers:4096,headers:2*1024*1024,scan:64*1024*1024});
const SOI=Buffer.from([255,216]);
function invalid(){throw Error('invalid');}
function spend(budget,key,count=1){budget[key]-=count;if(budget[key]<0)throw Error('limit');}

export function tiffOrientation(data) {
  if(data.length<8) return undefined;
  const little=data[0]===73&&data[1]===73;
  if(!little && !(data[0]===77&&data[1]===77)) return undefined;
  const u16=p=>little?data.readUInt16LE(p):data.readUInt16BE(p);
  const u32=p=>little?data.readUInt32LE(p):data.readUInt32BE(p);
  if(u16(2)!==42) return undefined; // classic TIFF only, not BigTIFF
  const offset=u32(4);
  if(offset<8 || offset>data.length-2) return undefined;
  const count=u16(offset);
  if(count>256 || offset+2+count*12+4>data.length) return undefined;
  for(let i=0;i<count;i++) {
    const p=offset+2+i*12;
    if(u16(p)===274 && u16(p+2)===3 && u32(p+4)===1) {
      const orientation=u16(p+8);
      return orientation>=1&&orientation<=8?orientation:undefined;
    }
  }
  return undefined;
}

function extent(data,start,budget) {
  const limit=Math.min(data.length,start+RAW_LIMITS.jpeg);
  let p=start+2, width=0,height=0,components=0,scanned=false,entropy=false;
  while(p<limit) {
    spend(budget,'markers');
    if(entropy) {
      // indexOf is a native bounded linear search. Every searched byte and each
      // stuffed pair is charged once; no regex strings or entropy copies.
      while(p<limit) {
        const end=Math.min(limit,p+budget.scan);
        if(end===p) throw Error('limit');
        const relative=data.subarray(p,end).indexOf(255);
        if(relative<0){
          spend(budget,'scan',end-p);p=end;
          // The next byte has not been examined: a depleted search budget is
          // a limit, not evidence that the JPEG framing is malformed.
          if(p<limit)throw Error('limit');
          break;
        }
        const marker=p+relative;
        spend(budget,'scan',relative+1);p=marker;
        if(p+1<limit && data[p+1]===0){spend(budget,'scan');p+=2;continue;}
        break;
      }
    }
    if(p>=limit)break;
    if(data[p++]!==255)invalid();
    if(p>=limit)break; // classify an edge split as byte-limit vs source EOF below
    while(p<limit && data[p]===255){spend(budget,'markers');p++;}
    if(p>=limit)break;
    const marker=data[p++];
    if(entropy && marker>=0xd0 && marker<=0xd7)continue;
    entropy=false;
    if(marker===0xd9){if(!width||!scanned)invalid();return {end:p,area:width*height};}
    if(![0xc0,0xc1,0xc2,0xc4,0xda,0xdb,0xdd,0xfe].includes(marker) && !(marker>=0xe0 && marker<=0xef))invalid();
    if(p+2>limit)break;
    const length=data.readUInt16BE(p),end=p+length;
    if(end>start+RAW_LIMITS.jpeg)throw Error('limit');
    if(length<2 || end>limit)invalid();
    spend(budget,'headers',length+2);
    if(marker>=0xc0 && marker<=0xc2) {
      if(width || length<8)invalid();
      components=data[p+7];
      if(data[p+2]!==8 || ![1,3].includes(components) || length!==8+3*components)invalid();
      height=data.readUInt16BE(p+3);width=data.readUInt16BE(p+5);
      if(!width||!height)invalid();
      if(width>8192||height>8192)throw Error('limit');
    }
    if(marker===0xda) {
      if(!width || length<6)invalid();
      const count=data[p+2];if(count<1||count>components||length!==6+2*count)invalid();
      scanned=entropy=true;
    }
    p=end;
  }
  if(limit===start+RAW_LIMITS.jpeg)throw Error('limit');
  invalid();
}
export function embeddedJPEG(data) {
  if(!Buffer.isBuffer(data))invalid();
  if(data.length>RAW_LIMITS.source)throw Error('limit');
  let p=0,candidates=0,best=null,area=0;
  const budget={markers:RAW_LIMITS.markers,headers:RAW_LIMITS.headers,scan:RAW_LIMITS.scan};
  while(p<data.length) {
    const start=data.indexOf(SOI,p);if(start<0)break;
    if(++candidates>RAW_LIMITS.candidates)throw Error('limit');
    p=start+2;
    try {
      const result=extent(data,start,budget);
      if(result.area>area){area=result.area;best=[start,result.end];}
      p=result.end;
    } catch(error) {if(error.message!=='invalid')throw error;}
  }
  if(!best)invalid();
  return data.subarray(best[0],best[1]); // bounded borrowed slice, no source copy
}
