import { expect, it } from 'vitest';
import { validateLocalMasks, linearMaskWeight, BRUSH_CAPACITY_MESSAGE } from './local-masks';
export const brush = () => ({ id:'00000000-0000-4000-8000-000000000001',name:'Brush',kind:'brush',enabled:true,inverted:false,exposure:1,strokes:[{operation:'add',radius:.1,feather:.5,points:[{x:200000,y:500000},{x:800000,y:500000}]}] });
it.each([Number.MIN_VALUE, 1e-310, 1e-100, .5, 1, 0])('finite brush samples including exact support at feather %s',feather=>{
 const raw=brush();raw.strokes=[{operation:'add',radius:.0625,feather,points:[{x:500000,y:562500}]}];
 for(const inverted of [false,true]) {
  raw.inverted=inverted;
  const mask=validateLocalMasks(JSON.parse(JSON.stringify({version:1,items:[raw]}))).items[0];
  for(let y=0;y<8;y++)for(let x=0;x<8;x++) {
   const weight=linearMaskWeight(mask,{x:(x+.5)/8,y:(y+.5)/8},8,8);
   expect(Number.isFinite(weight)).toBe(true);
   const base=feather===0&&y===4&&(x===3||x===4)?1:0;
   expect(weight).toBe(inverted?1-base:base);
  }
  for(const distance of [0,.03125,.062499999999,.0625,.062500000001,1]) {
   const weight=linearMaskWeight(mask,{x:.5+distance,y:.5625},8,8);
   expect(Number.isFinite(weight)).toBe(true);expect(weight).toBeGreaterThanOrEqual(0);expect(weight).toBeLessThanOrEqual(1);
  }
 }
});
it('capacity guidance only names available recovery actions',()=>{ expect(BRUSH_CAPACITY_MESSAGE).not.toMatch(/delete strokes/i);expect(BRUSH_CAPACITY_MESSAGE).toContain('Delete mask'); });
it('counts vertices and strokes across every brush mask, even disabled',()=>{
 const a=brush(),b=brush();b.id='00000000-0000-4000-8000-000000000002';b.enabled=false;
 a.strokes[0].points=Array(33).fill({x:1,y:1});b.strokes[0].points=Array(32).fill({x:1,y:1});
 expect(()=>validateLocalMasks({version:1,items:[a,b]})).toThrow(/64/);
 a.strokes=Array(17).fill({...a.strokes[0],points:[{x:1,y:1}]});b.strokes=Array(16).fill({...b.strokes[0],points:[{x:1,y:1}]});
 expect(()=>validateLocalMasks({version:1,items:[a,b]})).toThrow(/32/);
});
it('ordered eraser maxes segments before composition; empty invert is safe',()=>{
 const raw=brush(); raw.strokes[0].feather=0;
 raw.strokes.push({operation:'erase',radius:.1,feather:.5,points:Array(4).fill({x:525000,y:500000})});
 const group=validateLocalMasks({version:1,items:[raw]});
 expect(linearMaskWeight(group.items[0],{x:.45,y:.5},10,5)).toBeCloseTo(.5);
 raw.strokes.reverse(); expect(linearMaskWeight(validateLocalMasks({version:1,items:[raw]}).items[0],{x:.45,y:.5},10,5)).toBe(1);
 raw.strokes=[];raw.inverted=true;expect(linearMaskWeight(validateLocalMasks({version:1,items:[raw]}).items[0],{x:.45,y:.5},10,5)).toBe(0);
});
it('roundtrips and deep clones a brush; weights are isotropic source capsules',()=>{
 const raw=brush();const group=validateLocalMasks({version:1,items:[raw]});expect(group.items[0]).toEqual(raw);
 expect(linearMaskWeight(group.items[0],{x:.5,y:.5},50,25)).toBe(1);
 expect(linearMaskWeight(group.items[0],{x:.5,y:.65},50,25)).toBeCloseTo(.5);
 expect(linearMaskWeight(group.items[0],{x:0,y:0},50,25)).toBe(0);
 raw.strokes[0].points[0].x=1;expect(group.items[0]).not.toEqual(raw);
});
