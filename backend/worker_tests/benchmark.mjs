// Optional measured smoke benchmark, not a Node test. No application changes.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setup,fixture} from './fixtures.mjs';
import {decoder,frame} from './helpers.mjs';
await setup();
const report={node:process.version,platform:process.platform,architecture:process.arch,initializeMs:[],formats:[]};
for(let i=0;i<3;i++) {
  const child=spawnSync(process.execPath,[new URL('./engine-child.mjs',import.meta.url).pathname,'startup'],{timeout:15000,maxBuffer:8192});
  assert.equal(child.status,0);assert.equal(child.stderr.length,0);report.initializeMs.push(JSON.parse(child.stdout).initializeMs);
}
const root=fs.mkdtempSync(join(tmpdir(),'preview-benchmark-'));
try {
  for(const format of ['JPEG','PNG','TIFF','WEBP','RAW']) {
    const path=format==='RAW'?new URL('../../test-data/cr2/single/1P5A4470.CR2',import.meta.url):join(root,format);
    if(format!=='RAW')fs.writeFileSync(path,fixture(format));
    const fd=fs.openSync(path,'r'),runs=[];
    try {for(let i=0;i<3;i++) {
      const start=performance.now();
      const child=spawnSync(process.execPath,['--max-old-space-size=96','--max-semi-space-size=8','--v8-pool-size=1',decoder.pathname,'--fd','3','--format',format],{stdio:['ignore','pipe','pipe',fd],timeout:15000,maxBuffer:263168,env:{PATH:process.env.PATH,LANG:'C',OMP_NUM_THREADS:'1'}});
      const totalMs=performance.now()-start,{header}=frame(child);assert.equal(header.ok,true);
      runs.push({totalMs,width:header.width,height:header.height,jpegBytes:header.length});
    }}finally{fs.closeSync(fd);}
    report.formats.push({format,sourceBytes:fs.statSync(path).size,runs});
  }
} finally {fs.rmSync(root,{recursive:true,force:true});}
process.stdout.write(JSON.stringify(report,null,2)+'\n');
