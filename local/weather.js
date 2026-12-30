'use strict';
// Real weather from the report (METAR) of Zurich airport: clouds, visibility, rain and snow.
// Loaded after tower.js and before live.js. It changes the shaders of tower.js in memory, not the file.
const AIRPORT_M = 424, METRE = 1 / 3.28084;
const wx = { layers: [], fog: 0, cover: 0, wind: [0, 0], fall: null };   // layers: [height above the eye in m, share of the sky]
let weatherText = '';

const GLSL_WX = `
uniform vec2 uWxL[3]; uniform vec2 uWxAt; uniform float uWxFog, uWxDull, uWxSee;
float wxH(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float wxN(vec2 p){ vec2 i=floor(p), f=p-i; f=f*f*(3.-2.*f);
  return mix(mix(wxH(i),wxH(i+vec2(1,0)),f.x),mix(wxH(i+vec2(0,1)),wxH(i+vec2(1,1)),f.x),f.y); }
float wxFbm(vec2 p){ float s=0., a=.5; for(int k=0;k<5;k++){ s+=a*wxN(p); p=mat2(1.6,1.2,-1.2,1.6)*p+17.; a*=.5; } return s/.97; }
// Clouds in direction d nearer than r metres: x how much they cover, y how thick they are, z how far away
vec3 wxClouds(vec3 d,float r){
  float open=1., thick=0., far=0.;
  for(int i=0;i<3;i++){
    float h=uWxL[i].x, share=uWxL[i].y; if(share<=0.) continue;
    float t=2.*h/(d.z+sqrt(d.z*d.z+2.*h/6371000.)); if(t>r) continue;   // the layer follows the curve of the earth
    float n=wxFbm((d.xy*t-uWxAt)/mix(1500.,2600.,share)+float(i)*31.);
    float edge=share>.95?.05:mix(.68,.36,share), near=exp(-t/40000.);
    float a=mix(share,smoothstep(edge-.07,edge+.09,n),near);
    thick+=open*a*mix(.5,smoothstep(edge,edge+.35,n),near); far+=open*a*t; open*=1.-a;
  }
  float a=1.-open; return vec3(a,a>0.?thick/a:0.,a>0.?far/a:0.);
}`;
// Needs skyColor()
const GLSL_WX_COLOR = `
vec3 wxGrey(vec3 d){
  vec3 b=.6*skyColor(normalize(vec3(normalize(d.xy+1e-6),.45)))+.4*skyColor(vec3(0.,0.,1.));
  return mix(vec3(dot(b,vec3(.25,.6,.15))),b,.3)*mix(1.25,1.,uNight);
}
vec3 wxOver(vec3 c,vec3 d,float r){
  vec3 g=wxGrey(d), k=wxClouds(d,r);
  c=mix(c,mix(g,g*mix(1.3,.6,k.y),exp(-k.z/30000.)),k.x);
  return mix(g,c,exp(-uWxFog*min(r,250./max(d.z,.002))));   // fog lies in the lowest 250 m
}`;

function swap(name, part, from, to) {
  if (!SHADERS[name][part].includes(from)) throw new Error(`weather: tower.js has changed, "${from}" is gone from ${name}`);
  SHADERS[name][part] = SHADERS[name][part].replace(from, () => to);
}
function patchShaders() {
  const old = Object.fromEntries(Object.keys(SHADERS).map(n => [n, SHADERS[n].slice()]));
  try {
    swap('sky', 1, 'void main(){', GLSL_WX + GLSL_WX_COLOR + '\nvoid main(){');
    swap('sky', 1, 'o=vec4(c,1.);', 'o=vec4(wxOver(c,d,1e9),1.);');
    // Clouds and fog also hide aircraft and lamps behind them
    for (const [name, part] of [['light', 0], ['beam', 1], ['mesh', 1], ['land', 1]]) {
      swap(name, part, 'float openAt(vec3 d,float r){', GLSL_WX + '\nfloat openLand(vec3 d,float r){');
      swap(name, part, 'float waterAt(vec2 p){', 'float openAt(vec3 d,float r){ return openLand(d,r)*(uWxSee>.5?1.:1.-wxClouds(d,r).x); }\nfloat waterAt(vec2 p){');
    }
    swap('mesh', 1, 'void main(){', GLSL_WX_COLOR + '\nvoid main(){');
    swap('mesh', 1, 'hazeColor(normalize(vW))*(1.-uT)', 'mix(hazeColor(normalize(vW)),wxGrey(normalize(vW)),uWxDull)*(1.-uT)');
    swap('land', 1, 'void main(){', GLSL_WX_COLOR + '\nvoid main(){');
    swap('land', 1, '  o=t;', `
  float far=metres(distTexel(floor((p-.5)/(uPic.xy/uDistSize)+.5))); if(far<1.) far=20000.;
  vec3 flat_=vec3(dot(t.rgb,vec3(.25,.6,.15)))*vec3(.92,.98,1.05)*.85;   // no direct sun: less colour and contrast
  t.rgb=mix(t.rgb,flat_,.6*uWxDull*(1.-uNight));
  t.rgb=wxOver(t.rgb/t.a,d,far)*t.a;
  o=t;`);
    for (const name of ['sky', 'light', 'beam', 'mesh', 'land']) {
      const { a } = prog[name];
      buildProgram(name);
      // The vertex arrays exist already, so every attribute has to keep its place
      const p = prog[name];
      if (Object.keys(a).some(k => a[k] !== p.a[k])) {
        for (const k in a) gl.bindAttribLocation(p.p, a[k], k);
        gl.linkProgram(p.p);
        for (const k in p.u) p.u[k] = gl.getUniformLocation(p.p, k);
        p.a = a;
      }
    }
    return true;
  } catch (e) {
    console.error(e);
    for (const n in old) { SHADERS[n] = old[n]; buildProgram(n); }
    return false;
  }
}

const started = Date.now(), clearAir = { day: DAY_LIGHT.hazeKm, dusk: PICTURE_LIGHT.hazeKm.dusk, night: PICTURE_LIGHT.hazeKm.night };
const weatherOK = !!gl && patchShaders();
if (weatherOK) {
  const camera = camUniforms, sky = skyState, mesh = drawMesh;
  let drawn = null;   // its lamps are drawn right after it
  drawMesh = (ac, ...rest) => { drawn = ac; mesh(ac, ...rest); };
  camUniforms = u => {   // every program that shows weather calls this one
    camera(u);
    if (!u.uWxL) return;
    const l = new Float32Array(6); wx.layers.forEach((v, i) => l.set(v, i * 2));
    const s = (Date.now() - started) / 1000;
    gl.uniform2fv(u.uWxL, l); gl.uniform2f(u.uWxAt, wx.wind[0] * s, wx.wind[1] * s);
    gl.uniform1f(u.uWxFog, wx.fog); gl.uniform1f(u.uWxDull, wx.cover);
    gl.uniform1f(u.uWxSee, drawn && drawn.id === S.target ? 1 : 0);   // clouds do not hide the chosen aircraft
  };
  let seen = null;
  skyState = (now, force) => {
    sky(now, force);
    if (astro === seen) return;
    seen = astro;
    const k = 1 - 0.95 * wx.cover;
    astro.starK *= k; astro.moonK *= k; astro.sunK *= k;
  };
}

// --- The report ---
const SHARE = { FEW: 0.2, SCT: 0.42, BKN: 0.72, OVC: 1, VV: 1 };
const COVER_WORD = { FEW: 'few clouds', SCT: 'scattered clouds', BKN: 'broken clouds', OVC: 'overcast' };
function readMetar(raw) {
  const now = raw.split(/\s(?:NOSIG|TEMPO|BECMG|RMK)\b/)[0] + ' ';   // what follows is a forecast
  const wind = now.match(/\s(\d{3}|VRB)(\d{2,3})(?:G\d+)?KT\s/), temp = now.match(/\s(M?)(\d{2})\/(?:M?\d{2})?\s/);
  const vis = /\sCAVOK\s/.test(now) ? 9999 : +(now.match(/\s(\d{4})(?:NDV)?\s/)?.[1] ?? 9999);
  const clouds = [...now.matchAll(/\s(?=(FEW|SCT|BKN|OVC|VV)(\d{3}))/g)].map(m => ({ kind: m[1], ft: m[2] * 100 }));
  const falls = now.match(/\s([-+]?)(?:SH|TS|FZ|DR|BL)*((?:DZ|RA|SN|SG|PL|GR|GS)+)(?=\s)/);
  return { vis, clouds, temp: temp && (temp[1] ? -temp[2] : +temp[2]),
    wind: wind && wind[1] !== 'VRB' ? { from: +wind[1], kt: +wind[2] } : null,
    fall: falls && { snow: /S[NG]/.test(falls[2]), strength: { '-': 0.35, '': 0.7, '+': 1 }[falls[1]] * (falls[2] === 'DZ' ? 0.5 : 1) } };
}
let lastReport = null;
function setWeather(raw, time) {
  if (raw === lastReport) return;   // nothing new, so a running long exposure goes on
  lastReport = raw;
  const r = readMetar(raw);
  let vis = r.vis, inCloud = false;
  wx.layers = [];
  for (const c of r.clouds) {
    const up = AIRPORT_M + c.ft * METRE - TOWER.eye;
    if (up > 30) wx.layers.push([up, SHARE[c.kind]]);
    else if (SHARE[c.kind] > 0.5) inCloud = true;   // the cloud base is below the tower
  }
  // The shader has room for three: keep those that cover most, lowest first
  wx.layers = wx.layers.sort((a, b) => b[1] - a[1]).slice(0, 3).sort((a, b) => a[0] - b[0]);
  if (inCloud) vis = Math.min(vis, 200);
  wx.fog = vis >= 9999 ? 0 : Math.max(0, 3 / vis - 1 / 30000);
  wx.cover = Math.max(1 - wx.layers.reduce((k, l) => k * (1 - l[1]), 1), smooth(5000, 1500, vis));
  if (r.wind) { const a = (r.wind.from + 180) * DEG, v = r.wind.kt * KT * 1.5; wx.wind = [Math.sin(a) * v, Math.cos(a) * v]; }   // stronger up there
  else wx.wind = [2, 1];
  wx.fall = r.fall;
  const thicker = km => 1 / (1 / km + wx.fog * 1000);   // the same air for aircraft and lamps
  DAY_LIGHT.hazeKm = thicker(clearAir.day); PICTURE_LIGHT.hazeKm.dusk = thicker(clearAir.dusk); PICTURE_LIGHT.hazeKm.night = thicker(clearAir.night);
  const most = r.clouds.filter(c => COVER_WORD[c.kind]).sort((a, b) => SHARE[b.kind] - SHARE[a.kind])[0];
  weatherText = `Weather at Zurich airport${time ? `, ${time}` : ''}: ` + [
    most ? `${COVER_WORD[most.kind]} at ${most.ft.toLocaleString('en-US')} ft` : 'no low clouds',
    r.fall && (r.fall.snow ? 'snow' : 'rain'), r.vis < 9999 && `visibility ${(r.vis / 1000).toFixed(1)} km`, inCloud && 'the tower is in cloud',
    r.temp !== null && `${r.temp} °C`].filter(Boolean).join(', ');
  skyState(performance.now(), true); dropExposure();
}
async function pollWeather() {
  if (document.hidden || !weatherOK) return;
  try {
    const d = await (await fetch('/api/weather', { cache: 'no-store' })).json();
    if (d.raw) setWeather(d.raw, new Date(d.time * 1000).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zurich' }));
    else { setWeather(''); weatherText = 'No weather report'; }
  } catch (e) { console.error('Weather:', e); }
}

// --- Rain and snow, on a canvas of their own ---
const fallCanvas = document.createElement('canvas'), drops = Array.from({ length: 500 }, () => [Math.random(), Math.random(), 0.5 + Math.random() / 2]);
fallCanvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none';
canvas.after(fallCanvas);
let fallAt = 0;
function drawFall(now) {
  requestAnimationFrame(drawFall);
  const dt = Math.min(0.1, (now - fallAt) / 1000); fallAt = now;
  if (fallCanvas.hidden = !wx.fall) return;
  const w = fallCanvas.width = innerWidth, h = fallCanvas.height = innerHeight, c = fallCanvas.getContext('2d'), { snow, strength } = wx.fall;
  c.strokeStyle = c.fillStyle = `rgba(215,225,235,${(snow ? 0.7 : 0.28) * (1 - 0.5 * night)})`; c.beginPath();
  for (const p of drops.slice(0, drops.length * strength)) {
    p[1] += dt * p[2] * (snow ? 0.12 : 1.6); p[0] += dt * (snow ? 0.02 * Math.sin(now / 900 + p[2] * 40) : 0.06);
    if (p[1] > 1) { p[1] = -0.05; p[0] = Math.random(); }
    const x = p[0] * w, y = p[1] * h;
    if (snow) { c.moveTo(x, y); c.arc(x, y, 1.8 * p[2], 0, 7); } else { c.moveTo(x, y); c.lineTo(x + 1, y + 20 * p[2]); }
  }
  snow ? c.fill() : c.stroke();
}
requestAnimationFrame(drawFall);
pollWeather();
setInterval(pollWeather, 300000);
document.addEventListener('visibilitychange', pollWeather);
