import {CITIES,cityById} from './cities.js';
import {regionCovers as covers,requestBounds,normalizeMapData,MAX_IMPORT_BYTES} from './regions.js';
import {MAX_WAYPOINTS,parseCoordinate,validateRoutePoints} from './waypoints.js';
import {CalculationClock,durationText} from './progress-estimate.js';
import {makeGpx} from './trip.js';
const $=id=>document.getElementById(id);
const markers={},waypoints=[];
let waypointSequence=0,calculationClock=null,etaInterval=null,lastCalculationMs=null;
const pointKeys=()=>['start',...waypoints.map(p=>p.key),'end'];
const pointLabel=key=>key==='start'?'起点':key==='end'?'终点':'途经点 '+(waypoints.findIndex(p=>p.key===key)+1);
let worker,sequence=0,pending=new Map(),rawData=null,metadata=null,loadReady=false,busy=false,result=null,selected='best',picking=null,drawScheduled=null,activeFetch=null,viewRequest=0,selectedCity='tokyo';
const map=L.map('map',{zoomControl:true,preferCanvas:true,attributionControl:true}).setView([35.712,139.803],16);
const tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(map);
const buildingLayer=L.layerGroup().addTo(map),roadsLayer=L.layerGroup().addTo(map),coverageLayer=L.layerGroup().addTo(map),routeLayer=L.layerGroup().addTo(map),baselineLayer=L.layerGroup().addTo(map),viewLayer=L.layerGroup().addTo(map),connectorLayer=L.layerGroup().addTo(map);
const renderer=L.canvas({padding:.4}),mapShapes={roads:[],buildings:[]};
function createWorker(){worker=new Worker('./worker.js',{type:'module'});worker.onmessage=event=>{const message=event.data;if(message.kind==='progress'){const item=pending.get(message.id);if(item)item.progress?.(message);return;}const item=pending.get(message.id);if(!item)return;pending.delete(message.id);if(message.kind==='error')item.reject(new Error(message.message));else item.resolve(message);};worker.onerror=event=>{showError('计算模块加载失败：'+event.message);for(const item of pending.values())item.reject(new Error(event.message));pending.clear();setBusy(false);};}
function send(kind,data={},progress){const id=++sequence;return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject,progress});worker.postMessage({id,kind,...data});});}
function setBusy(value,text='正在计算…'){busy=value;$('edit-trip').textContent=value?'查看进度':'编辑行程';if(!value&&result)$('compare').hidden=false;for(const field of document.querySelectorAll('#route-form input,#route-form select,#route-form button:not(#cancel),[data-route],#download,#gpx,#reverse'))field.disabled=value;for(const marker of Object.values(markers))if(value)marker.dragging.disable();else marker.dragging.enable();if(value&&picking)setPicking(picking);syncWaypointControls();$('progress-area').hidden=!value;clearInterval(etaInterval);if(value){calculationClock=new CalculationClock(performance.now());$('progress-text').textContent=text;$('progress-bar').style.width='5%';refreshEta();etaInterval=setInterval(refreshEta,1000);}else{$('progress-bar').style.width='100%';calculationClock=null;}}
function refreshEta(){if(!calculationClock)return;const state=calculationClock.read(performance.now());let eta=state.stage==='fetch'?'等待地图服务，剩余时间未知':state.stage==='load'?'加载数据中，剩余时间未知':'剩余时间评估中';if(state.remainingMs!==null)eta=state.remainingMs>1000?'预计还需约 '+durationText(state.remainingMs)+'（估算）':'计算仍在继续，正在更新估算';$('progress-eta').textContent='已用时 '+durationText(state.elapsedMs)+' · '+eta;}
function progress(message){calculationClock?.observe(message,performance.now());refreshEta();$('progress-bar').style.width=(message.progress||8)+'%';$('progress-text').textContent=message.text;}
function timingKey(pts,opt){return [selectedCity,pts.length,opt.quality,opt.radius,opt.fov,opt.detour,opt.backtrack,opt.repeat].join(':');}
function timingRead(key){try{return JSON.parse(localStorage.getItem('city-walk-timings')||'[]').find(r=>r.key===key)?.ms;}catch{return null;}}
function timingSave(key,ms){try{const previous=JSON.parse(localStorage.getItem('city-walk-timings')||'[]'),old=previous.find(r=>r.key===key);localStorage.setItem('city-walk-timings',JSON.stringify([{key,ms:old?(old.ms+ms)/2:ms},...previous.filter(r=>r.key!==key)].slice(0,12)));}catch{}}
function showError(text){$('error').hidden=!text;$('error').textContent=text||'';}
function parsePoint(key){return {...parseCoordinate($(key).value,pointLabel(key)),key};}
function points(){return validateRoutePoints(pointKeys().map(parsePoint));}
function options(){return {detour:Number($('detour').value)/100,backtrack:Number($('backtrack').value),radius:Number($('radius').value),fov:Number($('fov').value),repeat:$('repeat').value,quality:$('quality').value};}
function syncMarkers(){const keys=pointKeys();for(const key of Object.keys(markers))if(!keys.includes(key)){map.removeLayer(markers[key]);delete markers[key];}keys.forEach((key,i)=>{let point;try{point=parsePoint(key);}catch{if(markers[key])map.removeLayer(markers[key]);delete markers[key];return;}const coords=[point.lat,point.lon],kind=key.startsWith('via-')?'via':key,icon=L.divIcon({className:'',html:`<span class="map-pin ${kind}">${i+1}</span>`,iconSize:[28,28],iconAnchor:[14,14]});if(markers[key]){markers[key].setLatLng(coords).setIcon(icon).setTooltipContent(pointLabel(key));}else markers[key]=L.marker(coords,{draggable:true,icon}).addTo(map).bindTooltip(pointLabel(key));markers[key].off('dragend').on('dragend',event=>{const p=event.target.getLatLng();$(key).value=p.lat.toFixed(6)+', '+p.lng.toFixed(6);$(key+'-name').textContent='地图选点';invalidate();});});}
function rememberWaypoints(){for(const p of waypoints){if($(p.key))p.value=$(p.key).value;if($(p.key+'-name'))p.name=$(p.key+'-name').textContent;}}
function syncWaypointControls(){$('add-waypoint').disabled=busy||waypoints.length>=MAX_WAYPOINTS;$('add-waypoint').title=waypoints.length>=MAX_WAYPOINTS?'已达到 '+MAX_WAYPOINTS+' 个途经点上限':'';for(const [i,p] of waypoints.entries()){const row=$(p.key).closest('.waypoint-field');for(const button of row.querySelectorAll('[data-waypoint-action]'))button.disabled=busy||button.dataset.waypointAction==='up'&&i===0||button.dataset.waypointAction==='down'&&i===waypoints.length-1;}}
function renderWaypoints(){rememberWaypoints();$('waypoint-list').replaceChildren();waypoints.forEach((p,i)=>{const row=document.createElement('div');row.className='point-field waypoint-field';row.dataset.waypoint=p.key;row.innerHTML=`<label for="${p.key}"><span>途经点 ${i+1}</span><span class="waypoint-tools"><button type="button" data-waypoint-action="up" aria-label="上移途经点 ${i+1}" title="上移">↑</button><button type="button" data-waypoint-action="down" aria-label="下移途经点 ${i+1}" title="下移">↓</button><button type="button" data-waypoint-action="remove" aria-label="删除途经点 ${i+1}" title="删除">×</button><span class="point-dot via-dot">${i+2}</span></span></label><div class="point-row"><input id="${p.key}" name="waypoint" data-waypoint-input required aria-label="途经点 ${i+1} 纬度，经度" placeholder="纬度, 经度"><button type="button" class="pick-button" data-pick="${p.key}" aria-label="在地图选择途经点 ${i+1}">地图选点</button></div><small id="${p.key}-name"></small>`;$('waypoint-list').append(row);$(p.key).value=p.value;$(p.key+'-name').textContent=p.name||'输入坐标或使用地图选点';});$('waypoint-count').textContent=waypoints.length+' / '+MAX_WAYPOINTS;$('no-waypoints').hidden=waypoints.length>0;$('end-number').textContent=waypoints.length+2;syncWaypointControls();syncMarkers();}
function replaceWaypoints(values,names=[]){if(picking?.startsWith('via-'))setPicking(picking);for(const p of waypoints)if(markers[p.key]){map.removeLayer(markers[p.key]);delete markers[p.key];}waypoints.splice(0,waypoints.length,...values.map((value,i)=>({key:'via-'+(++waypointSequence),value,name:names[i]})));$('waypoint-list').replaceChildren();renderWaypoints();}
$('add-waypoint').addEventListener('click',()=>{if(busy||waypoints.length>=MAX_WAYPOINTS)return;rememberWaypoints();const key='via-'+(++waypointSequence);waypoints.push({key,value:''});renderWaypoints();invalidate();$(key).focus();});
$('waypoint-list').addEventListener('click',event=>{const button=event.target.closest('[data-waypoint-action]');if(!button||busy)return;rememberWaypoints();const key=button.closest('[data-waypoint]').dataset.waypoint,i=waypoints.findIndex(p=>p.key===key),action=button.dataset.waypointAction;if(action==='remove'){if(picking===key)setPicking(key);waypoints.splice(i,1);}else{const j=i+(action==='up'?-1:1);if(j<0||j>=waypoints.length)return;[waypoints[i],waypoints[j]]=[waypoints[j],waypoints[i]];}renderWaypoints();if(picking)$('pick-hint').textContent='点击地图设置'+pointLabel(picking)+' · 取消 ×';invalidate();});
function clearResult(){$('compare').hidden=true;result=null;lastCalculationMs=null;viewRequest++;for(const layer of [routeLayer,baselineLayer,coverageLayer,viewLayer,connectorLayer])layer.clearLayers();$('results').hidden=true;$('observation').hidden=true;}
function updateSource(){
  const note=$('source-note');
  try{
    const pts=points(),margin=options().radius+100;
    const city=CITIES.find(c=>c.snapshot&&covers(pts,c,margin));
    note.textContent=loadReady&&covers(pts,metadata,margin)?'当前地图已覆盖全部点位':city?'可用内置地图 · '+city.district:'超出内置范围，可能需要在线获取地图或导入 OSM。';
  }catch{note.textContent='';}
}
function invalidate(){
  showError('');clearResult();updateSource();
  $('data-pill').textContent='待计算路线';
  $('accuracy-detail').textContent='设置点位后重新计算';
}
function jumpToPanel(el){
  el.scrollIntoView({block:'start'});
}
const mobile=()=>matchMedia('(max-width:700px)').matches;
$('compare').onclick=()=>jumpToPanel($('results'));
$('edit-trip').onclick=()=>jumpToPanel(busy?$('calculate'):$('route-form'));
$('reverse').onclick=()=>{
  const keys=pointKeys(),values=keys.map(k=>[$(k).value,$(k+'-name').textContent]).reverse();
  keys.forEach((k,i)=>{[$(k).value,$(k+'-name').textContent]=values[i];});
  syncMarkers();invalidate();
};
$('pick-hint').onclick=()=>{if(picking){const key=picking;setPicking(key);$(key).focus();}};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&picking)$('pick-hint').click();});
function setPicking(key){picking=picking===key?null:key;for(const b of document.querySelectorAll('[data-pick]'))b.classList.toggle('active',b.dataset.pick===picking);$('pick-hint').hidden=!picking;if(picking){$('pick-hint').textContent='点击地图设置'+pointLabel(picking)+' · 取消 ×';if(mobile())jumpToPanel($('map'));}map.getContainer().style.cursor=picking?'crosshair':'';}
map.on('click',event=>{if(!picking||busy)return;const key=picking,p=event.latlng;$(key).value=p.lat.toFixed(6)+', '+p.lng.toFixed(6);$(key+'-name').textContent='地图选点';setPicking(key);syncMarkers();invalidate();if(mobile())$(key).scrollIntoView({block:'center'});});
$('route-form').addEventListener('click',event=>{const button=event.target.closest('[data-pick]');if(button&&!busy)setPicking(button.dataset.pick);});
$('route-form').addEventListener('input',event=>{const field=event.target;if(field.id==='start'||field.id==='end'||field.hasAttribute('data-waypoint-input')){syncMarkers();$(field.id+'-name').textContent='自定义坐标';invalidate();}});
$('detour').addEventListener('input',()=>{$('detour-value').value=$('detour').value+'%';invalidate();});
for(const key of ['radius','fov','backtrack','repeat','quality'])$(key).addEventListener('change',invalidate);
$('tokyo-example').addEventListener('click',()=>{$('city-search').value='';populateCities();chooseCity('tokyo');});
function shapeBounds(rings){const pts=rings.flat();let south=Infinity,north=-Infinity,west=Infinity,east=-Infinity;for(const [lat,lon] of pts){south=Math.min(south,lat);north=Math.max(north,lat);west=Math.min(west,lon);east=Math.max(east,lon);}return {south,north,west,east};}
// Keep unchanged geometry across pans. A dedicated lower pane prevents
// newly visible roads and buildings from painting over the selected walk.
map.createPane('context').style.zIndex='350';
const contextRenderer=L.canvas({pane:'context',padding:.4});
const displayed=new Map();
function clearContext(){
  clearTimeout(drawScheduled);
  displayed.clear();
  buildingLayer.clearLayers();roadsLayer.clearLayers();
}
function updateShapes(){
  clearTimeout(drawScheduled);
  drawScheduled=setTimeout(()=>{
    const b=map.getBounds().pad(.15);
    const visible=({box})=>box.south<=b.getNorth()&&box.north>=b.getSouth()&&box.west<=b.getEast()&&box.east>=b.getWest();
    for(const [shape,layer] of displayed){
      if(visible(shape))continue;
      (shape.rings?buildingLayer:roadsLayer).removeLayer(layer);
      displayed.delete(shape);
    }
    for(const shape of mapShapes.buildings){
      if(displayed.has(shape)||!visible(shape))continue;
      const layer=L.polygon(shape.rings,{renderer:contextRenderer,color:'#6a7c71',weight:.45,fillColor:'#718177',fillOpacity:.40,interactive:false});
      displayed.set(shape,layer.addTo(buildingLayer));
    }
    for(const shape of mapShapes.roads){
      if(displayed.has(shape)||!visible(shape))continue;
      const weight=['footway','path','pedestrian','steps'].includes(shape.highway)?1:1.5;
      const layer=L.polyline(shape.points,{renderer:contextRenderer,color:'#657b68',opacity:.45,weight,interactive:false});
      displayed.set(shape,layer.addTo(roadsLayer));
    }
  },60);
}
map.on('moveend',updateShapes);
async function cacheGet(pts,radius){try{return await new Promise(resolve=>{const request=indexedDB.open('city-walk-maps',1);request.onupgradeneeded=()=>request.result.createObjectStore('maps');request.onerror=()=>resolve(null);request.onsuccess=()=>{const db=request.result,store=db.transaction('maps').objectStore('maps'),keys=store.getAllKeys();keys.onerror=()=>{db.close();resolve(null);};keys.onsuccess=()=>{const key=keys.result.find(k=>{if(!String(k).startsWith('region:'))return false;const [south,west,north,east]=String(k).slice(7).split(',').map(Number);return covers(pts,{bounds:{south,west,north,east}},radius);});if(!key){db.close();resolve(null);return;}const read=db.transaction('maps').objectStore('maps').get(key);read.onsuccess=()=>{db.close();const raw=read.result;resolve(raw&&Date.now()-Date.parse(raw.metadata.fetchedAt)<2*86400000?raw:null);};read.onerror=()=>{db.close();resolve(null);};};};});}catch{return null;}}
async function cachePut(raw){try{await new Promise(resolve=>{const request=indexedDB.open('city-walk-maps',1);request.onupgradeneeded=()=>request.result.createObjectStore('maps');request.onerror=()=>resolve();request.onsuccess=()=>{const db=request.result,tx=db.transaction('maps','readwrite'),store=tx.objectStore('maps'),b=raw.metadata.bounds,key='region:'+['south','west','north','east'].map(k=>b[k]).join(',');const keys=store.getAllKeys();keys.onsuccess=()=>{const remaining=keys.result.filter(k=>k!==key);while(remaining.length>=5)store.delete(remaining.shift());store.put(raw,key);};tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();resolve();};};});}catch{}}
async function loadRaw(raw,meta){raw=normalizeMapData(raw,meta||raw.metadata);loadReady=false;const response=await send('load',{raw,metadata:raw.metadata});rawData=raw;metadata=response.metadata;loadReady=true;clearContext();mapShapes.roads=response.roads.map(r=>({...r,box:shapeBounds([r.points])}));mapShapes.buildings=response.buildings.map(rings=>({rings,box:shapeBounds(rings)}));updateShapes();const s=response.stats;$('data-pill').textContent='真实地图已接入';$('data-detail').textContent=`${metadata.title} · ${s.roadWays.toLocaleString()} 条道路 · ${s.buildings.toLocaleString()} 栋建筑`;const date=new Date(metadata.timestamp);$('data-pill').title='OSM 数据时间：'+date.toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong'});}
async function ensureDataset(pts,opt,signal){
  if(loadReady&&covers(pts,metadata,opt.radius+100))return;
  if(!loadReady&&rawData&&covers(pts,metadata,opt.radius+100)){await loadRaw(rawData,metadata);return;}
  const cached=await cacheGet(pts,opt.radius+100);signal.throwIfAborted();if(cached){progress({text:'使用本地缓存的真实区域…'});await loadRaw(cached);return;}
  const city=CITIES.find(c=>c.snapshot&&covers(pts,{bounds:c.bounds},opt.radius+100));
  if(city){progress({text:'加载 '+city.name+' · '+city.district+' 的真实数据…'});const response=await fetch('./data/'+city.snapshot,{signal});if(!response.ok)throw new Error(city.name+' 数据包加载失败，请重试或导入数据。');const raw=await response.json();signal.throwIfAborted();await loadRaw(raw);return;}
  await fetchArea(pts,opt);
}
async function fetchArea(pts,opt,extra=1){const bounds=requestBounds(pts,opt,extra),bbox=[bounds.south,bounds.west,bounds.north,bounds.east].map(n=>n.toFixed(6)).join(',');progress({stage:'fetch',progress:8,text:'正在获取所选区域的真实道路和建筑，通常需要数十秒…'});const controller=new AbortController();activeFetch=controller;let timedOut=false;const timer=setTimeout(()=>{timedOut=true;controller.abort();},140000);const services=[$('endpoint').value],failures=[];
  try{for(const service of services){try{const response=await fetch('/api/map-data?'+new URLSearchParams({bbox,service}),{signal:controller.signal});const body=await response.text();let raw;try{raw=JSON.parse(body);}catch{throw new Error('返回了错误页面而非地图数据');}if(!response.ok)throw new Error(raw.error||'HTTP '+response.status);if(raw.remark||!raw.elements?.length)throw new Error(raw.remark||'未返回地图数据');raw.metadata={bounds,title:'自定义真实区域',source:response.headers.get('X-Map-Source')||service,fetchedAt:new Date().toISOString(),license:'ODbL 1.0',attribution:'© OpenStreetMap contributors'};await loadRaw(raw);cachePut(raw);return;}catch(error){if(controller.signal.aborted){if(timedOut)throw new Error('地图服务响应超时。请缩小区域、切换服务或稍后重试。');throw error;}failures.push(error.message==='Failed to fetch'?'网络连接失败':error.message);}}throw new Error('真实地图加载失败。'+failures.join('；')+'。请稍后重试。');}finally{clearTimeout(timer);if(activeFetch===controller)activeFetch=null;}}
const km=n=>(n/1000).toFixed(2)+' km',hectares=n=>(n/10000).toFixed(2)+' ha';
let task;
async function calculate(){if(busy)return;showError('');let pts,opt;try{pts=points();opt=options();}catch(error){showError(error.message);return;}clearResult();setBusy(true,loadReady?'正在搜索路线…':'正在加载真实地图…');
  task=new AbortController();const {signal}=task;
  try{await ensureDataset(pts,opt,signal);signal.throwIfAborted();const computeStarted=performance.now(),key=timingKey(pts,opt);calculationClock?.beginCompute(computeStarted,timingRead(key));refreshEta();const response=await send('plan',{input:{points:pts,options:opt}},progress);timingSave(key,performance.now()-computeStarted);lastCalculationMs=calculationClock?.read(performance.now()).elapsedMs;result=response.result;selected='best';$('results').hidden=false;$('observation').hidden=false;fillResults();drawRoute(true);if(result.clipped)showError('部分视野接近数据边界，面积可能低估。可调整选点或加载更大的区域。');const date=new Date(result.timestamp);$('data-detail').textContent=`${metadata.title} · ${result.stats.roadWays.toLocaleString()} 条道路 · ${result.stats.buildings.toLocaleString()} 栋建筑 · ${date.toLocaleDateString('zh-CN',{timeZone:'Asia/Hong_Kong'})}`;$('accuracy-detail').textContent=`视距 ${opt.radius} 米 · ${opt.fov}° · 栅格 ${result.cellSize} 米 · ${result.candidatesEvaluated} 条候选`+(result.candidateSearchTruncated?' · 限宽搜索':'');}
  catch(error){if(!signal.aborted&&error.name!=='AbortError'&&error.message!=='已取消')showError(error.message);}
  finally{if(!signal.aborted){setBusy(false);if(!result)$('data-pill').textContent='未完成规划';}}}
function fillResults(){
  $('compare').hidden=false;
  const alt=result.balanced;
  document.querySelector('[data-route="balanced"]').hidden=!alt;
  if(alt){
    $('balanced-length').textContent=km(alt.length);
    $('balanced-area').textContent=hectares(alt.area);
    $('balanced-extra').textContent='比视野优先少走 '+Math.round(result.best.length-alt.length)+' 米';
  }
  updateSource();
const best=result.best,base=result.baseline;$('data-pill').textContent='真实路线已计算';$('best-length').textContent=km(best.length);$('base-length').textContent=km(base.length);$('best-area').textContent=hectares(best.area);$('base-area').textContent=hectares(base.area);$('best-extra').textContent='多走 '+Math.round((best.length/base.length-1)*100)+'%';$('base-time').textContent='约 '+Math.ceil(base.length/75)+' 分钟';}
function drawRoute(fit=false){if(!result)return;routeLayer.clearLayers();baselineLayer.clearLayers();coverageLayer.clearLayers();connectorLayer.clearLayers();viewLayer.clearLayers();const route=result[selected];L.geoJSON(route.coverage,{renderer,style:{stroke:false,fillColor:'#138568',fillOpacity:.36},interactive:false}).addTo(coverageLayer);L.polyline(result.baseline.coordinates,{renderer,color:'#616e69',weight:3,opacity:.85,dashArray:'7 7'}).addTo(baselineLayer);L.polyline(route.coordinates,{renderer,color:'#116653',weight:5,opacity:1}).addTo(routeLayer);
  const extra=Math.round(route.length-result.baseline.length),area=route.area-result.baseline.area;
  const gain=result.baseline.area?100*area/result.baseline.area:null;
  $('gain-label').textContent=selected==='baseline'?'最短参考':gain===null?'按面积比较':'可见面积 '+(gain>0?'+':'')+gain.toFixed(1)+'%';
  $('tradeoff').textContent=selected==='baseline'?'按途经顺序计算的最短步行距离':('比最短路'+(extra?'多走 '+extra+' 米':'等长')+' · '+(area>=0?'多看 ':'少看 ')+hectares(Math.abs(area)));
  $('compare').textContent=km(route.length)+' · 约 '+Math.ceil(route.length/75)+' 分钟 · 对比 ›';
  const ps=result.inputPoints;result.snaps.forEach((s,i)=>{if(s.offset>2)L.polyline([[ps[i].lat,ps[i].lon],s.coordinates],{renderer,color:'#8a8d75',weight:1.5,dashArray:'3 4',interactive:false}).addTo(connectorLayer);});
  for(const card of document.querySelectorAll('[data-route]')){const active=card.dataset.route===selected;card.classList.toggle('selected',active);card.setAttribute('aria-pressed',String(active));}
  const maxOffset=Math.max(...result.snaps.map(s=>s.offset));$('route-details').textContent=`约 ${Math.ceil(route.length/75)} 分钟 · 投影回头 ${Math.round(route.backtracking)} 米 · 重复 ${Math.round(route.repeated)} 米。点位吸附偏移最大 ${Math.round(maxOffset)} 米。`;
  $('route-details').textContent+=' 按顺序经过 '+(result.inputPoints.length-2)+' 个途经点'+(lastCalculationMs!==null?' · 计算耗时 '+durationText(lastCalculationMs)+'。':'。');
  if(selected==='baseline'&&(route.repeated>.001&&result.options.repeat==='none'||result.options.repeat==='small'&&route.repeated>route.length*.05||route.backtracking>result.options.backtrack))$('route-details').textContent+='此参考路线不满足当前回头或重复限制。';
  if(fit)fitRoute(route);$('position').value='0';updateObservation().catch(()=>{});syncLayers();}
function fitRoute(route){const narrow=map.getSize().x<550;map.fitBounds(route.coordinates,{paddingTopLeft:[narrow?28:55,75],paddingBottomRight:[narrow?28:55,205],maxZoom:17});}
function syncLayers(){for(const [id,layer] of [['show-buildings',buildingLayer],['show-coverage',coverageLayer],['show-base',baselineLayer]]){if($(id).checked&&!map.hasLayer(layer))layer.addTo(map);if(!$(id).checked&&map.hasLayer(layer))map.removeLayer(layer);}}
for(const id of ['show-buildings','show-coverage','show-base'])$(id).addEventListener('change',syncLayers);
for(const card of document.querySelectorAll('[data-route]'))card.addEventListener('click',()=>{selected=card.dataset.route;drawRoute(true);if(mobile())jumpToPanel($('map'));});
async function updateObservation(){if(!result)return;const route=result[selected],fraction=Number($('position').value)/100,target=route.length*fraction;let sample=route.samples[0];for(const candidate of route.samples){if(Math.abs(candidate.distance-target)<Math.abs(sample.distance-target))sample=candidate;}$('position-value').value=$('position').value+'%';$('observation-detail').textContent='已走 '+Math.round(sample.distance)+' 米 · 建筑遮挡下的当前视野';const request=++viewRequest;const response=await send('view',{sample,options:result.options});if(request!==viewRequest)return;viewLayer.clearLayers();if(response.polygon.length)L.polygon(response.polygon,{renderer,stroke:false,fillColor:'#df851d',fillOpacity:.52,interactive:false}).addTo(viewLayer);const degrees=90-sample.heading*180/Math.PI;L.marker(sample.coordinates,{icon:L.divIcon({className:'walker-icon',html:`<span class="walker-triangle" style="transform:rotate(${degrees}deg)"></span>`,iconSize:[20,20],iconAnchor:[10,10]}),interactive:false}).addTo(viewLayer);}
$('position').addEventListener('input',()=>updateObservation().catch(()=>{}));
$('gpx').onclick=()=>{
  if(!result)return;
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([makeGpx(result[selected],result.snaps)],{type:'application/gpx+xml'}));
  a.download='CityWalker-'+selected+'.gpx';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
$('download').addEventListener('click',()=>{if(!result)return;const route=result[selected],geo={type:'FeatureCollection',name:'CityWalker route',attribution:'© OpenStreetMap contributors',license:'ODbL 1.0',features:[{type:'Feature',properties:{application:'CityWalker',route:selected,length_m:route.length,visible_area_m2:route.area,projection_backtrack_m:route.backtracking,repeated_m:route.repeated,optimality:result.optimality,source_timestamp:result.timestamp,osm_way_ids:route.wayIds},geometry:{type:'LineString',coordinates:route.coordinates.map(p=>[p[1],p[0]])}},...route.coverage.features]};const url=URL.createObjectURL(new Blob([JSON.stringify(geo)],{type:'application/geo+json'})),a=document.createElement('a');a.href=url;a.download='CityWalker-route.geojson';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
$('route-form').addEventListener('submit',async event=>{event.preventDefault();await calculate();if(result&&mobile()&&!busy)jumpToPanel($('results'));});
$('cancel').addEventListener('click',()=>{
  $('map-file').value='';clearResult();task?.abort();activeFetch?.abort();worker.terminate();
  for(const item of pending.values())item.reject(new Error('已取消'));
  pending.clear();createWorker();setBusy(false);loadReady=false;
  $('data-pill').textContent='已取消计算';
});
createWorker();replaceWaypoints(['35.71465, 139.80177'],['隅田公园河岸']);map.fitBounds(points().map(p=>[p.lat,p.lon]),{padding:[80,85]});
let resizeFit;const observer=new ResizeObserver(()=>{map.invalidateSize({animate:false});clearTimeout(resizeFit);resizeFit=setTimeout(()=>{if(result)fitRoute(result[selected]);},120);});observer.observe($('map'));
const priority=['tokyo','seoul','sapporo','london','amsterdam','paris','new-york','hangzhou','singapore','kyoto'];
function populateCities(){const search=$('city-search').value.trim().toLowerCase();$('city-select').replaceChildren();for(const c of [...CITIES].sort((a,b)=>(priority.includes(a.id)?priority.indexOf(a.id):100)-(priority.includes(b.id)?priority.indexOf(b.id):100))){if(search&&!`${c.name} ${c.english}`.toLowerCase().includes(search))continue;const option=document.createElement('option');option.value=c.id;option.textContent=c.name+' / '+c.english+(c.snapshot?' · 内置城区示例':' · 在线获取');$('city-select').append(option);}if([...$('city-select').options].some(o=>o.value===selectedCity))$('city-select').value=selectedCity;}
function labelLocation(english,name){const span=document.createElement('span');span.textContent=name;$('location-label').replaceChildren(document.createTextNode(english.toUpperCase()),span);}
function chooseCity(id){if(busy)return;const city=cityById(id);if(!city)return;if(id!==selectedCity){clearContext();mapShapes.buildings=[];mapShapes.roads=[];loadReady=false;}selectedCity=id;$('city-select').value=id;labelLocation(city.english,city.name);clearResult();showError('');if(picking)setPicking(picking);
  ['start','end'].forEach((key,i)=>{$(key).value=city.points?city.points[i===0?0:city.points.length-1].join(', '):'';$(key+'-name').textContent=city.points?city.name+' · 真实城区示例点位':'请在该城市地图上设置'+pointLabel(key);});replaceWaypoints(city.points?city.points.slice(1,-1).map(p=>p.join(', ')):[],city.points?city.points.slice(1,-1).map(()=>city.name+' · 真实城区示例点位'):[]);syncMarkers();
  if(city.points)map.fitBounds(city.points,{padding:[60,75]});else map.setView(city.center,15);
  $('city-note').textContent=city.snapshot?city.district+' · 内置真实局部数据。范围外按需加载；不代表整座城市已覆盖。':'快捷定位城市；请选步行点位，计算时获取实际道路和建筑。';$('data-pill').textContent='待计算 '+city.name+' 路线';$('map-center').value=city.center.join(', ');updateSource();$('data-detail').textContent=city.name+' · 等待加载区域数据';$('accuracy-detail').textContent='';
}
$('city-search').addEventListener('input',()=>{
  populateCities();
  const select=$('city-select');
  if(select.value!==selectedCity)select.selectedIndex=-1;
  $('city-note').textContent=select.options.length?'找到 '+select.options.length+' 座城市，请从列表选择。':'没有匹配的城市，可用下方坐标跳转。';
});
$('city-search').addEventListener('keydown',event=>{
  if(event.key==='Enter'){
    event.preventDefault();
    const first=$('city-select').options[0];
    if(first)chooseCity(first.value);
  }
});$('city-select').addEventListener('change',()=>chooseCity($('city-select').value));
function jumpTo(lat,lon){if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>85||Math.abs(lon)>180)throw new Error('请输入有效的纬度, 经度（纬度 ±85°，经度 ±180°）。');map.setView([lat,lon],16);labelLocation('WORLD','自定义地点');showError('');}
$('jump-map').addEventListener('click',()=>{try{const value=$('map-center').value.trim().split(/[,，\s]+/).filter(Boolean).map(Number);if(value.length!==2)throw new Error('请输入地图中心的纬度, 经度。');jumpTo(...value);}catch(error){showError(error.message);}});
$('locate-me').addEventListener('click',()=>{if(!navigator.geolocation){showError('浏览器不支持定位，请输入坐标。');return;}navigator.geolocation.getCurrentPosition(position=>{if(busy)return;$('map-center').value=position.coords.latitude.toFixed(6)+', '+position.coords.longitude.toFixed(6);jumpTo(position.coords.latitude,position.coords.longitude);},()=>showError('定位未获授权或不可用，请输入坐标。'),{timeout:12000,maximumAge:60000});});
$('import-map').addEventListener('click',()=>$('map-file').click());
$('map-file').addEventListener('change',async()=>{const file=$('map-file').files[0];if(!file||busy)return;setBusy(true,'验证并加载真实 OSM 文件…');clearResult();task=new AbortController();const {signal}=task;try{if(file.size>MAX_IMPORT_BYTES)throw new Error('导入文件上限 25 MiB，请先截取局部步行区域。');let raw;try{raw=JSON.parse(await file.text());}catch{throw new Error('文件不是有效 JSON；请使用 Overpass JSON，而不是 GeoJSON 或 XML。');}signal.throwIfAborted();raw=normalizeMapData(raw,{...raw.metadata,title:raw.metadata?.title||file.name,source:'用户导入的 OSM 文件',fetchedAt:new Date().toISOString()});await loadRaw(raw);await cachePut(raw);signal.throwIfAborted();const b=metadata.bounds;map.fitBounds([[b.south,b.west],[b.north,b.east]]);labelLocation('IMPORTED','本地真实数据');$('city-note').textContent='已导入 '+metadata.title+'。文件未上传；请在其数据边界内设置路线点。';}catch(error){if(!signal.aborted)showError(error.message);}finally{if(!signal.aborted){$('map-file').value='';setBusy(false);}}});
populateCities();$('map-center').value=cityById('tokyo').center.join(', ');
async function bootstrap(){updateSource();await calculate();}
bootstrap();
