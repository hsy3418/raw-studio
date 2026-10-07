import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { LinearGradientDialog } from './LinearGradientDialog';
import { api } from './api';
import { defaults } from './types';
import './test/dialog';

async function setup() {
 const adjustments=defaults(); adjustments.local_masks!.items=[{id:'00000000-0000-4000-8000-000000000001',kind:'brush',name:'Brush',enabled:true,inverted:false,exposure:1,strokes:[]}];
 vi.spyOn(api,'preview').mockResolvedValue({image:'a',width:200,height:100,histogram:{red:[],green:[],blue:[],luminance:[]},clipping:{shadows:0,highlights:0}});
 const onChange=vi.fn(),onUndo=vi.fn(),onRedo=vi.fn();
 render(<LinearGradientDialog image={{id:'a',filename:'a',width:200,height:100,is_raw:false,created_at:'',adjustments}} adjustments={adjustments} disabled={false} canUndo={false} canRedo={false} onChange={onChange} onUndo={onUndo} onRedo={onRedo} onClose={vi.fn()}/>);
 const preview=await screen.findByTestId('linear-gradient-preview');
 fireEvent.click(screen.getByRole('checkbox',{name:'Show mask overlay'}));
 fireEvent.load(preview);
 return {user:userEvent.setup(),onChange,onUndo,onRedo,field:screen.getByRole('spinbutton',{name:'Brush size (%)'}),canvas:screen.getByRole('region',{name:'Brush mask canvas'})};
}
it('stages cleared and decimal size character by character; Enter and blur apply only to the next stroke',async()=>{
 const {user,field,canvas,onChange,onUndo,onRedo}=await setup();
 await user.click(field);await user.keyboard('{Control>}a{/Control}{Backspace}');expect(field).toHaveValue(null);
 await user.keyboard('0');expect(field).toHaveValue(0);await user.keyboard('.');await user.keyboard('2');expect(field).toHaveValue(.2);
 expect(screen.getByTestId('brush-cursor')).toHaveAttribute('r','5');
 await user.keyboard('{Enter}');expect(screen.getByTestId('brush-cursor')).toHaveAttribute('r','0.2');
 await user.tab();expect(onChange).not.toHaveBeenCalled();expect(onUndo).not.toHaveBeenCalled();expect(onRedo).not.toHaveBeenCalled();
 await user.click(field);await user.keyboard('{Control>}a{/Control}2.7');await user.tab();
 expect(screen.getByTestId('brush-cursor')).toHaveAttribute('r','2.7');expect(onChange).not.toHaveBeenCalled();
 fireEvent.keyDown(canvas,{key:' '});expect(onChange).toHaveBeenCalledTimes(1);
 expect(onChange.mock.calls[0][0].items[0].strokes[0].radius).toBe(2.7/200);
});
it('first pointer drag commits the size draft on focus before starting its stroke',async()=>{
 const {user,field,canvas,onChange}=await setup();
 class Pointer extends MouseEvent {
  readonly pointerId=1; readonly isPrimary=true;
 }
 vi.stubGlobal('PointerEvent',Pointer);
 const svg=canvas as unknown as SVGSVGElement;
 svg.setPointerCapture=vi.fn();svg.releasePointerCapture=vi.fn();svg.hasPointerCapture=()=>true;
 svg.getScreenCTM=()=>({inverse:()=>({})}) as DOMMatrix;
 svg.createSVGPoint=()=>({x:0,y:0,matrixTransform(this:{x:number;y:number}){return {x:this.x,y:this.y};}}) as DOMPoint;
 await user.click(field);await user.keyboard('{Control>}a{/Control}{Backspace}');
 await user.keyboard('0');await user.keyboard('.');await user.keyboard('2');
 expect(field).toHaveValue(.2);expect(field).toHaveFocus();expect(onChange).not.toHaveBeenCalled();
 // pointerdown itself focuses the canvas, synchronously blurring the dirty field.
 fireEvent.pointerDown(svg,{clientX:40,clientY:30,button:0});
 expect(svg).toHaveFocus();expect(screen.getByTestId('brush-cursor')).toHaveAttribute('r','0.2');
 const move=new Pointer('pointermove',{clientX:100,clientY:50,bubbles:true});
 Object.defineProperty(move,'getCoalescedEvents',{value:()=>[{clientX:60,clientY:40},{clientX:80,clientY:45}]});fireEvent(svg,move);
 expect(onChange).not.toHaveBeenCalled();fireEvent.pointerUp(svg,{clientX:140,clientY:60});
 expect(onChange).toHaveBeenCalledTimes(1);
 expect(onChange.mock.calls[0][0].items[0].strokes).toEqual([{operation:'add',radius:.001,feather:.5,points:[{x:200000,y:300000},{x:300000,y:400000},{x:700000,y:600000}]}]);
});
it('invalid size commit shows guidance, retains safe size and causes no edit',async()=>{
 const {user,field,onChange}=await setup();await user.clear(field);await user.type(field,'0');await user.keyboard('{Enter}');
 expect(screen.getByRole('alert')).toHaveTextContent('Use a brush size from 0.2 to 20%.');
 expect(screen.getByTestId('brush-cursor')).toHaveAttribute('r','5');expect(onChange).not.toHaveBeenCalled();
});
it('associates brush keyboard help with the canvas',async()=>{
 const {canvas}=await setup();expect(canvas).toHaveAccessibleDescription(/arrows move the ring.*Space stamps.*Escape cancels/);
});
