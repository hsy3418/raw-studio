import { expect } from '@playwright/test';
/** Independent finite-segment projection check, not the production sampler.
 * Checks every received quantized vertex in each retained-endpoint partition;
 * the capsule/continuity proof then bounds both polygonal paths. */
export function assertReceivedGeometry(received, points, width, height, radius) {
 expect(points.length).toBeGreaterThan(0);expect(points.length).toBeLessThanOrEqual(64);
 expect(points[0]).toEqual(received[0]);expect(points.at(-1)).toEqual(received.at(-1));
 const pixel=p=>({x:p.x*width/1e6,y:p.y*height/1e6});
 const distance=(p,a,b)=>{const dx=b.x-a.x,dy=b.y-a.y,l=dx*dx+dy*dy,t=l?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/l)):0;return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);};
 let start=0;
 for(let i=1;i<points.length;i++){
  let end=start+1;while(end<received.length&&(received[end].x!==points[i].x||received[end].y!==points[i].y))end++;
  expect(end,'retained vertices stay in received order').toBeLessThan(received.length);
  for(let j=start;j<=end;j++)expect(distance(pixel(received[j]),pixel(points[i-1]),pixel(points[i]))).toBeLessThanOrEqual(radius*Math.max(width,height)/50+1e-8);
  start=end;
 }
 expect(start).toBe(received.length-1);
}
