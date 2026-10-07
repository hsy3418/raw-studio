import { afterEach, expect, it, vi } from 'vitest';
import { brushWeight } from './local-masks';
import type { BrushMask } from './types';
afterEach(()=>vi.useRealTimers());
it('worker publishes exact sampled add/erase/invert coverage including subnormal feather, never partial cancelled work',async()=>{
 vi.useFakeTimers();vi.resetModules();
 const postMessage=vi.fn();const scope={postMessage,onmessage:null as null|((event:{data:unknown})=>void)};
 vi.stubGlobal('self',scope);
 await import('./brush-overlay.worker');
 const mask:BrushMask={id:'a',name:'test',kind:'brush',enabled:true,inverted:true,exposure:1,strokes:[{operation:'add',radius:.0625,feather:Number.MIN_VALUE,points:[{x:500000,y:562500}]},{operation:'erase',radius:.02,feather:.5,points:[{x:500000,y:500000},{x:800000,y:500000}]}]};
 scope.onmessage!({data:{id:1,mask,width:8,height:8}});
 scope.onmessage!({data:{cancel:1}});await vi.runAllTimersAsync();
 expect(postMessage.mock.calls.map(c=>c[0])).toEqual([{id:1,cancelled:true}]);
 scope.onmessage!({data:{id:2,mask,width:8,height:8}});await vi.runAllTimersAsync();
 const result=postMessage.mock.calls.at(-1)![0];expect(result).toMatchObject({id:2,width:640,height:640});
 const pixels=new Uint8ClampedArray(result.pixels);
 for(let y=0;y<640;y++)for(let x=0;x<640;x++)expect(pixels[(y*640+x)*4+3]).toBe(Math.round(255*.45*brushWeight(mask,{x:(x+.5)/640,y:(y+.5)/640},8,8)));
 expect(postMessage.mock.calls).toHaveLength(2);
});
