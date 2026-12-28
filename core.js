let mode = 'on', ch = 1, callsign = '', pin = '', locked = false;
let stream = null, peer = null, authToken = '', tx = false;
let gpsId = null, myPos = null, rtc = null, lanDc = null;
const calls = new Map(), dcs = new Map(), roster = new Map();
const feat = { beep: true, vox: false };
const freqs = ["462.562","462.587","462.612","462.637","462.662","462.687","462.712","467.562","467.587","467.612"];
const actx = new (window.AudioContext || window.webkitAudioContext)();

window.onload = () => {
  const c = localStorage.getItem('wt_call'), p = localStorage.getItem('wt_pin');
  if (c) document.getElementById('callIn').value = c;
  if (p) document.getElementById('pinIn').value = p;
  if (c && p) applyLock(c, p);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
};

function toggleLock() {
  const ci = document.getElementById('callIn'), pi = document.getElementById('pinIn'), b = document.getElementById('lockBtn');
  if (locked) {
    locked = false; ci.disabled = pi.disabled = false; b.innerText = 'LOCK'; b.classList.remove('edit');
    setStatus('EDIT CALLSIGN / PIN'); disconnect(); return;
  }
  const c = ci.value.trim().toUpperCase(), p = pi.value.trim();
  if (c.length < 2 || p.length < 4) return alert('Enter Callsign (2+ chars) & PIN (4+ chars).');
  localStorage.setItem('wt_call', c); localStorage.setItem('wt_pin', p);
  applyLock(c, p); tone(1100, 0.08);
}

function applyLock(c, p) {
  callsign = c; pin = p; locked = true;
  const ci = document.getElementById('callIn'), pi = document.getElementById('pinIn'), b = document.getElementById('lockBtn');
  ci.value = c; ci.disabled = pi.disabled = true; b.innerText = 'EDIT'; b.classList.add('edit');
  setStatus(`LOCKED: ${c} · READY`); renderRoster();
}

function toggleEye() {
  const p = document.getElementById('pinIn');
  p.type = p.type === 'password' ? 'text' : 'password';
}

function ready() {
  if (!locked) { alert('Lock your Callsign & Custom PIN first.'); return false; }
  return true;
}

function toggleGps() {
  const b = document.getElementById('bGps');
  if (gpsId !== null) {
    navigator.geolocation.clearWatch(gpsId); gpsId = null; myPos = null;
    b.classList.remove('on'); document.getElementById('gpsTxt').innerText = 'GPS: OFF';
    renderRoster(); return;
  }
  if (!('geolocation' in navigator)) return alert('GPS not supported.');
  b.classList.add('on'); document.getElementById('gpsTxt').innerText = 'GPS: LOCKING...';
  gpsId = navigator.geolocation.watchPosition(pos => {
    myPos = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    document.getElementById('gpsTxt').innerText = `${myPos.lat.toFixed(4)}, ${myPos.lon.toFixed(4)}`;
    broadcast({ t: 'GPS', c: callsign, lat: myPos.lat, lon: myPos.lon });
    renderRoster();
  }, () => {
    b.classList.remove('on'); gpsId = null; document.getElementById('gpsTxt').innerText = 'GPS: DENIED';
  }, { enableHighAccuracy: true, maximumAge: 5000 });
}

function getDistDir(lat1, lon1, lat2, lon2) {
  const R = 6371000, rad = d => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat/2)**2 + Math.cos(rad(lat1))*Math.cos(rad(lat2))*Math.sin(dLon/2)**2;
  const d = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const y = Math.sin(dLon) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1))*Math.sin(rad(lat2)) - Math.sin(rad(lat1))*Math.cos(rad(lat2))*Math.cos(dLon);
  const dirs = ['N','NE','E','SE','S','SW','W','NW'];
  const dir = dirs[Math.round(((Math.atan2(y, x)*180/Math.PI)+360)%360 / 45) % 8];
  return (d < 1000 ? `${Math.round(d)}m` : `${(d/1000).toFixed(1)}km`) + ` ${dir}`;
}

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function tone(f, dur, type = 'sine', del = 0) {
  if (actx.state === 'suspended') actx.resume();
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.setValueAtTime(f, actx.currentTime + del);
  g.gain.setValueAtTime(0.14, actx.currentTime + del);
  g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + del + dur);
  o.connect(g); g.connect(actx.destination);
  o.start(actx.currentTime + del); o.stop(actx.currentTime + del + dur);
}

async function initMic() {
  if (stream) return stream;
  stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  stream.getAudioTracks()[0].enabled = false;
  const src = actx.createMediaStreamSource(stream), an = actx.createAnalyser();
  an.fftSize = 64; src.connect(an);
  const arr = new Uint8Array(an.frequencyBinCount), cv = document.getElementById('viz'), ctx = cv.getContext('2d');
  (function draw() {
    requestAnimationFrame(draw); an.getByteFrequencyData(arr);
    ctx.clearRect(0, 0, cv.width, cv.height);
    let x = 0, sum = 0, w = (cv.width / arr.length) * 1.6;
    for (let i = 0; i < arr.length; i++) {
      const h = (arr[i] / 255) * cv.height; sum += arr[i];
      ctx.fillStyle = tx ? '#ef4444' : '#38bdf8';
      ctx.fillRect(x, cv.height - h, w - 2, h); x += w;
    }
    if (feat.vox && stream) {
      const avg = sum / arr.length;
      if (avg > 35 && !tx) startTx();
      else if (avg <= 20 && tx) { clearTimeout(window.vt); window.vt = setTimeout(stopTx, 800); }
    }
  })();
  if ('wakeLock' in navigator) navigator.wakeLock.request('screen').catch(()=>{});
  return stream;
}

function setMode(m) {
  mode = m;
  document.getElementById('tOn').classList.toggle('active', m === 'on');
  document.getElementById('tOff').classList.toggle('active', m === 'off');
  document.getElementById('onBox').style.display = m === 'on' ? 'block' : 'none';
  document.getElementById('offBox').classList.toggle('show', m === 'off');
}

function changeCh(d) {
  ch = ((ch - 1 + d + 10) % 10) + 1;
  document.getElementById('freqTxt').innerText = `CH-${String(ch).padStart(2,'0')} · ${freqs[ch-1]}`;
  tone(850, 0.05); if (peer) joinGroup();
}

function toggleFeat(f) {
  feat[f] = !feat[f];
  document.getElementById(f === 'beep' ? 'bBeep' : 'bVox').classList.toggle('on', feat[f]);
  if (f === 'vox' && feat.vox) initMic();
}

function setStatus(s) { document.getElementById('statusTxt').innerText = s; }
function setBanner(s, cls) {
  const b = document.getElementById('bannerTxt'); b.innerText = s; b.className = 'banner ' + cls;
  document.getElementById('pillRx').classList.toggle('rx', cls === 'rx');
}

function renderRoster() {
  let h = `<div class="chip">● ${callsign || 'YOU'} ${myPos ? '📍' : ''}</div>`;
  roster.forEach(v => {
    const d = (myPos && v.lat != null) ? ` · ${getDistDir(myPos.lat, myPos.lon, v.lat, v.lon)}` : '';
    h += `<div class="chip peer">● ${v.c}${d}</div>`;
  });
  document.getElementById('rosterBox').innerHTML = h;
  document.getElementById('grpCount').innerText = `${1 + Math.max(calls.size, roster.size)}/6`;
}
