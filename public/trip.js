export function makeGpx(route,snaps){
  const coords=([lat,lon])=>'lat="'+lat+'" lon="'+lon+'"';
  const stops=snaps.map(({coordinates},i)=>
    '<wpt '+coords(coordinates)+'><name>'+(i===0?'起点':i===snaps.length-1?'终点':'途经点 '+i)+'</name></wpt>');
  const track=route.coordinates.map(p=>'<trkpt '+coords(p)+'/>');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="CityWalker" xmlns="http://www.topografix.com/GPX/1/1">',
    '<metadata><desc>© OpenStreetMap contributors · ODbL 1.0</desc></metadata>',
    ...stops,'<trk><name>CityWalker</name><trkseg>',...track,'</trkseg></trk></gpx>'
  ].join('\n');
}
