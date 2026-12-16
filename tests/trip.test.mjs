import test from 'node:test';
import assert from 'node:assert/strict';
import {compromise,sampleRoute} from '../public/engine.js';
import {makeGpx} from '../public/trip.js';

test('waypoint does not suppress the outgoing turn sample',()=>{
  const data={nodes:[{x:0,y:0},{x:7,y:0},{x:7,y:10}],edges:[
    {from:0,to:1,length:7,heading:0},{from:1,to:2,length:10,heading:Math.PI/2}
  ]};
  const split=sampleRoute(data,{legs:[{edgeIds:[0]},{edgeIds:[1]}]},28);
  assert.deepEqual(split,sampleRoute(data,{legs:[{edgeIds:[0,1]}]},28));
  assert.equal(split[1].distance,7);
  assert.equal(split[1].heading,Math.PI/2);
});
test('compromise uses incremental area and skips trivial savings',()=>{
  const best={area:200,length:150},base={area:100,length:100},alt={area:190,length:120};
  assert.equal(compromise([best,alt,{area:189,length:110}],base),alt);
  assert.equal(compromise([best,{...alt,length:121}],base),null);
  assert.equal(compromise([best,alt],best),null);
});
test('GPX follows snapped points and keeps latitude before longitude',()=>{
  const coordinates=[[35,139],[35.1,139.2],[35.2,139.3]];
  const file=makeGpx({coordinates},coordinates.map(coordinates=>({coordinates})));
  assert.equal(file.match(/<wpt /g).length,3);
  assert.equal(file.match(/<trkpt /g).length,3);
  assert.match(file,/<trkpt lat="35.1" lon="139.2"/);
});
