import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BrushMaskCanvas } from './BrushMaskCanvas';
import type { BrushMask } from './types';
const mask = (): BrushMask => ({id:'00000000-0000-4000-8000-000000000001',name:'Brush',kind:'brush',enabled:true,inverted:false,exposure:1,strokes:[]});
const props=()=>({mask:mask(),width:200,height:100,src:'a',filename:'a',identity:'a',revision:'r',disabled:false,overlay:false,onChange:vi.fn(),onReject:vi.fn(),tool:{operation:'add' as const,radius:.025,feather:.5},remainingPoints:64,remainingStrokes:32});
class Pointer extends MouseEvent { readonly pointerId:number;readonly isPrimary:boolean;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;this.isPrimary=init.isPrimary??true;} }
function surface(){
 vi.stubGlobal('PointerEvent',Pointer);const svg=screen.getByRole('region',{name:'Brush mask canvas'}) as unknown as SVGSVGElement;
 svg.setPointerCapture=vi.fn();svg.releasePointerCapture=vi.fn();svg.hasPointerCapture=()=>true;
 svg.getScreenCTM=()=>({inverse:()=>({scale:2,x:20,y:30})}) as unknown as DOMMatrix;
 svg.createSVGPoint=()=>({x:0,y:0,matrixTransform(this:{x:number;y:number},m:{scale:number;x:number;y:number}){return {x:(this.x-m.x)/m.scale,y:(this.y-m.y)/m.scale};}}) as unknown as DOMPoint;
 return svg;
}
it('commits one constructed chord with exact endpoints and survives ordinary preview replacement',()=>{
 const p=props(),m=render(<BrushMaskCanvas {...p}/>),svg=surface();
 fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});fireEvent.pointerMove(svg,{clientX:220,clientY:130});
 expect(p.onChange).not.toHaveBeenCalled();expect(p.mask.strokes).toEqual([]);
 m.rerender(<BrushMaskCanvas {...p} src="replacement" previewAttempt={2}/>);expect(screen.getByRole('region')).toBe(svg);
 fireEvent.pointerUp(svg,{clientX:320,clientY:180});fireEvent.lostPointerCapture(svg,{pointerId:1});
 expect(p.onChange).toHaveBeenCalledExactlyOnceWith({...p.mask,strokes:[{...p.tool,points:[{x:250000,y:250000},{x:750000,y:750000}]}]});
});
it.each(['Escape','pointerCancel','lostPointerCapture','disabled','identity','revision','mask','unmount'] as const)('fences late release after %s',reason=>{
 const p=props(),m=render(<BrushMaskCanvas {...p}/>),svg=surface();
 fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});fireEvent.pointerMove(svg,{clientX:220,clientY:130});
 if(reason==='Escape')fireEvent.keyDown(document,{key:'Escape'});
 else if(reason==='pointerCancel'||reason==='lostPointerCapture')fireEvent[reason](svg,{pointerId:1});
 else if(reason==='unmount')m.unmount();
 else m.rerender(<BrushMaskCanvas {...p} {...{[reason]:reason==='disabled'?true:reason==='mask'?mask():'new'}}/>);
 fireEvent.pointerUp(svg,{clientX:320,clientY:180});expect(p.onChange).not.toHaveBeenCalled();
});
it('rejects a complete over-capacity stroke rather than saving its prefix',()=>{
 const p=props();render(<BrushMaskCanvas {...p} remainingPoints={2}/>);const svg=surface();
 fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});fireEvent.pointerMove(svg,{clientX:220,clientY:130});fireEvent.pointerUp(svg,{clientX:120,clientY:80});
 expect(p.onChange).not.toHaveBeenCalled();expect(p.onReject).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('64'));
});
it('leaving the canvas rejects the complete stroke without a connecting chord',()=>{
 const p=props();render(<BrushMaskCanvas {...p}/>);const svg=surface();fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});fireEvent.pointerMove(svg,{clientX:500,clientY:130});fireEvent.pointerUp(svg,{clientX:220,clientY:130});
 expect(p.onChange).not.toHaveBeenCalled();expect(p.onReject).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('inside'));
});
class OverlayWorker {
 static instances: OverlayWorker[]=[];
 onmessage: ((event: MessageEvent) => void) | null=null;
 onerror: (() => void) | null=null;
 onmessageerror: (() => void) | null=null;
 postMessage=vi.fn(); terminate=vi.fn();
 constructor(){OverlayWorker.instances.push(this);}
 reply(data: unknown){act(()=>this.onmessage?.({data} as MessageEvent));}
}
function overlaySetup(){
 OverlayWorker.instances=[];vi.stubGlobal('Worker',OverlayWorker);
 const putImageData=vi.fn(),clearRect=vi.fn();
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({putImageData,clearRect,createImageData:(w:number,h:number)=>({data:new Uint8ClampedArray(w*h*4)})} as unknown as CanvasRenderingContext2D);
 vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));vi.stubGlobal('cancelAnimationFrame',vi.fn());
 vi.stubGlobal('ImageData',class {constructor(public data:Uint8ClampedArray,public width:number,public height:number){}});
 const p=props();p.overlay=true;p.mask.strokes=[{...p.tool,points:Array.from({length:48},(_,i)=>({x:i%2?900000:100000,y:500000}))}];p.remainingPoints=16;
 const mounted=render(<BrushMaskCanvas {...p}/>),svg=surface();
 expect(OverlayWorker.instances).toHaveLength(1);
 return {p,mounted,svg,worker:OverlayWorker.instances[0],putImageData,clearRect};
}
it('overlay drawing uses one worker, bounded latest queue and no duplicate-coordinate redraw',()=>{
 const {p,svg,worker,putImageData}=overlaySetup();
 expect(worker.postMessage).toHaveBeenCalledTimes(1);
 const initial=worker.postMessage.mock.calls[0][0];
 fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});
 for(let i=1;i<=12;i++)fireEvent.pointerMove(svg,{clientX:120+i*10,clientY:80});
 // One physically unresolved render plus one cancel; pending geometry replaces,
 // never queues one render per delivered sample.
 expect(worker.postMessage).toHaveBeenCalledTimes(2);
 worker.reply({id:initial.id,cancelled:true});expect(worker.postMessage).toHaveBeenCalledTimes(3);
 const latest=worker.postMessage.mock.calls[2][0];expect(latest.mask.strokes.at(-1).points).toEqual([{x:250000,y:250000},{x:550000,y:250000}]);
 fireEvent.pointerMove(svg,{clientX:240,clientY:80});expect(worker.postMessage).toHaveBeenCalledTimes(3);
 worker.reply({id:initial.id,width:1,height:1,pixels:new ArrayBuffer(4)});expect(putImageData).not.toHaveBeenCalled();
 worker.reply({id:latest.id,width:640,height:320,pixels:new ArrayBuffer(640*320*4)});expect(putImageData).toHaveBeenCalledTimes(1);
 fireEvent.pointerUp(svg,{clientX:250,clientY:80});expect(p.onChange.mock.calls[0][0].strokes.at(-1).points).toEqual([{x:250000,y:250000},{x:575000,y:250000}]);
});
it.each(['Escape','pointerCancel','lostPointerCapture','disabled','identity','revision','tool','mask','unmount'] as const)('overlay ignores obsolete async result after %s',reason=>{
 const {p,mounted,svg,worker,putImageData,clearRect}=overlaySetup();
 worker.reply({id:worker.postMessage.mock.calls[0][0].id,cancelled:true});
 fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});
 const draft=worker.postMessage.mock.calls.at(-1)![0];
 if(reason==='Escape')fireEvent.keyDown(document,{key:'Escape'});
 else if(reason==='pointerCancel'||reason==='lostPointerCapture')fireEvent[reason](svg,{pointerId:1});
 else if(reason==='unmount')mounted.unmount();
 else mounted.rerender(<BrushMaskCanvas {...p} {...{[reason]:reason==='disabled'?true:reason==='mask'?mask():reason==='tool'?{...p.tool,operation:'erase'}:'new'}}/>);
 worker.reply({id:draft.id,width:1,height:1,pixels:new ArrayBuffer(4)});
 expect(putImageData).not.toHaveBeenCalled();expect(clearRect).toHaveBeenCalled();
 fireEvent.pointerUp(svg,{clientX:220,clientY:130});expect(p.onChange).not.toHaveBeenCalled();
});
it('overlay keeps coalesced samples and ordinary replacement; tool change cancels rather than mixing operations',()=>{
 const {p,mounted,svg}=overlaySetup();fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});
 const move=new Pointer('pointermove',{clientX:220,clientY:130,bubbles:true});
 Object.defineProperty(move,'getCoalescedEvents',{value:()=>[{clientX:140,clientY:90},{clientX:180,clientY:110}]});fireEvent(svg,move);
 mounted.rerender(<BrushMaskCanvas {...p} src="replacement" previewAttempt={2}/>);
 fireEvent.pointerUp(svg,{clientX:220,clientY:130});
 expect(p.onChange.mock.calls[0][0].strokes.at(-1).points).toEqual([{x:250000,y:250000},{x:500000,y:500000}]);
});
it('overlay watchdog clears and reports an unresponsive worker; old replies after unmount cannot paint',()=>{
 vi.useFakeTimers();
 try {
  const {p,worker,putImageData,mounted}=overlaySetup();const id=worker.postMessage.mock.calls[0][0].id;
  act(()=>vi.advanceTimersByTime(10000));expect(worker.terminate).toHaveBeenCalled();expect(p.onReject).toHaveBeenCalledWith(expect.stringContaining('Overlay unavailable.'));
  mounted.unmount();worker.reply({id,width:640,height:320,pixels:new ArrayBuffer(640*320*4)});expect(putImageData).not.toHaveBeenCalled();
 } finally {vi.useRealTimers();}
});
it('worker failure clears the raster, announces recovery and terminates owned work',()=>{
 const {p,worker,clearRect}=overlaySetup();act(()=>worker.onerror?.());
 expect(clearRect).toHaveBeenCalled();expect(worker.terminate).toHaveBeenCalled();
 expect(p.onReject).toHaveBeenCalledWith(expect.stringMatching(/Overlay unavailable.*toggle.*overlay/i));
});

it('freezes committed capacity for a gesture and consumes all coalesced reversals before drawing',()=>{
 const p=props(),mounted=render(<BrushMaskCanvas {...p} remainingPoints={3}/>),svg=surface();
 fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});
 mounted.rerender(<BrushMaskCanvas {...p} remainingPoints={1}/>);
 const move=new Pointer('pointermove',{clientX:140,clientY:80,bubbles:true});
 Object.defineProperty(move,'getCoalescedEvents',{value:()=>[{clientX:220,clientY:80},{clientX:320,clientY:80}]});fireEvent(svg,move);
 fireEvent.pointerUp(svg,{clientX:140,clientY:80});
 expect(p.onReject).not.toHaveBeenCalled();expect(p.onChange).toHaveBeenCalledExactlyOnceWith({...p.mask,strokes:[{...p.tool,points:[{x:250000,y:250000},{x:750000,y:250000},{x:300000,y:250000}]}]});
});
it('reserves exactly the pending endpoint in the live budget, not received samples',()=>{
 const p=props(),onDraftUsage=vi.fn();render(<BrushMaskCanvas {...p} onDraftUsage={onDraftUsage}/>);const svg=surface();
 fireEvent.pointerDown(svg,{clientX:120,clientY:80,button:0});
 for(let i=1;i<=60;i++)fireEvent.pointerMove(svg,{clientX:120+i,clientY:80});
 expect(onDraftUsage).toHaveBeenLastCalledWith({points:2,strokes:1,rejected:false});
 fireEvent.keyDown(document,{key:'Escape'});expect(onDraftUsage).toHaveBeenLastCalledWith(null);expect(p.onChange).not.toHaveBeenCalled();
});
it('keyboard cursor stamps an eraser with finer movement; repeated Space does not flow',()=>{
 const p=props();render(<BrushMaskCanvas {...p} tool={{...p.tool,operation:'erase'}}/>);const svg=surface();svg.focus();fireEvent.keyDown(svg,{key:'ArrowRight',shiftKey:true});fireEvent.keyDown(svg,{key:' '});fireEvent.keyDown(svg,{key:' ',repeat:true});
 expect(p.onChange).toHaveBeenCalledExactlyOnceWith({...p.mask,strokes:[{...p.tool,operation:'erase',points:[{x:501000,y:500000}]}]});
 expect(fireEvent.keyDown(svg,{key:' ',repeat:true})).toBe(false);
});
