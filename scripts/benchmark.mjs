import {CITIES} from '../public/cities.js';
const {buildDataset,planRoute}=await import(process.env.BENCH_ENGINE||'../public/engine.js');
import fs from 'node:fs';
for(const c of CITIES.filter(c=>c.snapshot&&(!process.argv[2]||c.id===process.argv[2]))){
const raw=JSON.parse(fs.readFileSync('public/data/'+c.snapshot));
const data=buildDataset(raw,raw.metadata),start=performance.now();
try{
const r=await planRoute(data,{points:c.points.map(([lat,lon])=>({lat,lon}))});
console.log(c.id,Math.round(performance.now()-start),r.best.area,r.baseline.area,Math.round(r.best.length),r.observerCount,r.clipped,Math.round(r.balanced?.length||0))
}catch(e){console.error(c.id,e.message);process.exitCode=1}
}
