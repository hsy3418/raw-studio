import { expect, it } from 'vitest';
import cases from './fixtures/brush-geometry/oracle-cases.json';
import { StrokeSimplifier, quantizeCoordinate, simplify } from './brush-geometry';
const options={width:5796,height:3870,radius:.025};
const p=(x:number,y=.3)=>({x,y});
it.each(cases)('matches independent exact Fraction oracle: $name',c=>{
 const result=simplify(c.samples,c.options);
 expect(result.points).toEqual(c.expected);expect(result.accepted).toBe(c.expected.length>0);
 expect(result.stats.received).toBe(c.samples.length);
 expect(result.stats.maxPending).toBeLessThanOrEqual(c.options.maxPending);
 expect(result.stats.maxTestsPerSample).toBeLessThan(c.options.maxPending);
 expect(result.retainedSampleIndices.map(i=>({x:quantizeCoordinate(c.samples[i].x),y:quantizeCoordinate(c.samples[i].y)}))).toEqual(c.expected);
});
it('rounds exact IEEE values half-up, not rounded products, including exact binary ties',()=>{
 expect(quantizeCoordinate(.0000005)).toBe(0); // exact IEEE value is below the decimal tie
 expect(Math.round(.0000005*1e6)).toBe(1); // negative control for the former quantizer
 expect(quantizeCoordinate(1/128)).toBe(7813); // exactly 7812.5
 expect(quantizeCoordinate(1/128-Number.EPSILON)).toBe(7812);
 expect(quantizeCoordinate(1/128+Number.EPSILON)).toBe(7813);
 expect(quantizeCoordinate(Number.MIN_VALUE)).toBe(0);
 for(let q=0;q<=1000000;q+=997)expect(quantizeCoordinate(q/1e6)).toBe(q);
});
it('forces the latest validated endpoint at 128 pending and bounds live storage',()=>{
 const s=new StrokeSimplifier(options);for(let i=0;i<=128;i++)s.push(p(i/1000));
 expect(s.display()).toMatchObject({candidateVerticesIfReleasedNow:2,pendingRawPoints:0});
 expect(s.snapshot()).toEqual([p(0,300000),p(128000,300000)]);
 expect(s.finish(p(.129)).points).toEqual([p(0,300000),p(128000,300000),p(129000,300000)]);
});
it('snapshot is the exact current release geometry without finalizing or mutating state',()=>{
 const s=new StrokeSimplifier(options),samples=[p(.2),p(.3,.301),p(.4,.3),p(.5,.299)];
 for(let i=0;i<samples.length;i++){s.push(samples[i]);const before={...s.stats};expect(s.snapshot()).toEqual(simplify(samples.slice(0,i+1),options).points);expect(s.stats).toEqual(before);expect(s.display().candidateVerticesIfReleasedNow).toBe(s.snapshot().length);}
 expect(s.finish().points).toEqual(simplify(samples,options).points);
});
it('reserves pending endpoint and rejects whole candidate on release-only overflow',()=>{
 const s=new StrokeSimplifier({...options,committedVertices:62});s.push(p(.2));s.push(p(.8));
 expect(s.display()).toMatchObject({candidateVerticesIfReleasedNow:2,remainingAfterReleaseNow:0});
 expect(s.finish(p(.21))).toMatchObject({accepted:false,points:[],retainedSampleIndices:[]});expect(s.display().status).toBe('rejected whole stroke');
});
it('one last slot accepts repeated dots but not a second distinct endpoint',()=>{
 const s=new StrokeSimplifier({...options,committedVertices:63});for(let i=0;i<10000;i++)s.push(p(.2));expect(s.finish().points).toEqual([p(200000,300000)]);expect(s.stats.duplicates).toBe(9999);
 expect(simplify([p(.2),p(.3)],{...options,committedVertices:63})).toMatchObject({accepted:false,points:[]});
});
it('rejects at 32 committed strokes even with point capacity and consumes after rejection',()=>{
 const s=new StrokeSimplifier({...options,committedStrokes:32,committedVertices:32});for(let i=0;i<1000;i++)s.push(p(i/1000));expect(s.finish()).toMatchObject({accepted:false,points:[],stats:{received:1000,maxPending:0}});
});
it('consumes groups without event-group-dependent geometry, statistics, or certificates',()=>{
 const samples=Array.from({length:501},(_,i)=>p(.325+i*.25/500));const a=simplify(samples,options);
 for(const group of [1,7,128,501]){const s=new StrokeSimplifier(options);for(let i=0;i<samples.length;i+=group)s.pushBatch(samples.slice(i,i+group));expect(s.finish()).toEqual(a);}
 expect(a.points).toHaveLength(5);
});
it('finite resource fallback rejects a long straight stream without a prefix or raw cache',()=>{
 function* samples(){for(let i=0;i<=10000;i++)yield p(.325+i*.25/10000);}
 const r=simplify(samples(),options);expect(r).toMatchObject({accepted:false,points:[],stats:{received:10001}});expect(r.stats.maxPending).toBeLessThanOrEqual(128);expect(r.stats.maxLivePointRecords).toBeLessThanOrEqual(192);
});
it('validates safe dimensions and rejects invalid samples as a whole stroke',()=>{
 for(const width of [0,1.5,100001,Infinity])expect(()=>new StrokeSimplifier({...options,width})).toThrow();
 for(const bad of [p(NaN),p(1.1),p(-.1)])expect(simplify([p(.2),bad,p(.3)],options)).toMatchObject({accepted:false,points:[],stats:{received:3}});
});
