function disconnect() {
  if (peer) { peer.destroy(); peer = null; }
  calls.clear(); dcs.clear(); roster.clear();
  document.getElementById('audioBox').innerHTML = '';
  const b = document.getElementById('connBtn'); b.classList.remove('ok'); b.innerText = 'CONNECT TO GROUP CHANNEL';
  renderRoster();
}

async function joinGroup() {
  if (!ready()) return;
  if (typeof Peer === 'undefined') return alert('Check internet connection and retry.');
  await initMic(); disconnect();
  const base = (await sha256(`NX_V6_${ch}_${pin}`)).slice(0, 26);
  authToken = (await sha256(`AUTH_${pin}`)).slice(0, 16);
  setStatus(`SCANNING CH-${String(ch).padStart(2,'0')}...`);
  claim(base, 1);
}

function claim(base, slot) {
  if (slot > 6) return setStatus('CHANNEL FULL (6/6)');
  const p = new Peer(`nx6-${base}-s${slot}`);
  p.on('open', () => {
    peer = p;
    const b = document.getElementById('connBtn'); b.classList.add('ok'); b.innerText = `LINKED · SLOT ${slot}/6`;
    setStatus(`CH-${String(ch).padStart(2,'0')} ACTIVE`);
    p.on('call', c => { if (c.metadata?.auth !== authToken) return c.close(); c.answer(stream); regCall(c); });
    p.on('connection', dc => { if (dc.metadata?.auth !== authToken) return dc.close(); regDc(dc); });
    for (let s = 1; s <= 6; s++) if (s !== slot) {
      const tid = `nx6-${base}-s${s}`;
      const c = p.call(tid, stream, { metadata: { auth: authToken, c: callsign } }); if (c) regCall(c);
      const dc = p.connect(tid, { metadata: { auth: authToken, c: callsign } }); if (dc) regDc(dc);
    }
  });
  p.on('error', e => { if (e.type === 'unavailable-id') { p.destroy(); claim(base, slot + 1); } });
}

function regCall(c) {
  const id = c.peer;
  if (c.metadata?.c) roster.set(id, { ...roster.get(id), c: c.metadata.c });
  c.on('stream', st => {
    calls.set(id, c);
    let a = document.getElementById(`a-${id}`);
    if (!a) { a = document.createElement('audio'); a.id = `a-${id}`; a.autoplay = true; document.getElementById('audioBox').appendChild(a); }
    a.srcObject = st; renderRoster();
  });
  c.on('close', () => dropPeer(id));
}

function regDc(dc) {
  const id = dc.peer;
  dc.on('open', () => { dcs.set(id, dc); dc.send({ t: 'HI', c: callsign, lat: myPos?.lat, lon: myPos?.lon }); });
  dc.on('data', m => onSignal(m, id));
  dc.on('close', () => dropPeer(id));
}

function dropPeer(id) {
  calls.delete(id); dcs.delete(id); roster.delete(id);
  document.getElementById(`a-${id}`)?.remove(); renderRoster();
}

function broadcast(msg) {
  dcs.forEach(dc => { if (dc.open) dc.send(msg); });
  if (lanDc?.readyState === 'open') lanDc.send(JSON.stringify(msg));
}

function onSignal(m, id) {
  if (id) {
    const prev = roster.get(id) || {};
    roster.set(id, { c: m.c || prev.c || 'PEER', lat: m.lat ?? prev.lat, lon: m.lon ?? prev.lon });
    renderRoster();
  }
  if (m.t === 'TX1') setBanner(`🔊 RX: ${m.c} TALKING`, 'rx');
  else if (m.t === 'TX0') setBanner('STANDBY · FREQUENCY CLEAR', '');
  else if (m.t === 'PING') {
    setBanner(`📩 ${m.c}: ${m.lbl}`, 'rx'); tone(1400, 0.2, 'triangle');
    setTimeout(() => setBanner('STANDBY · FREQUENCY CLEAR', ''), 3500);
  }
}

function sendPing(lbl) {
  if (!ready()) return;
  if (lbl.includes('GPS') && !myPos) return toggleGps();
  const extra = (lbl.includes('GPS') && myPos) ? ` (${myPos.lat.toFixed(4)}, ${myPos.lon.toFixed(4)})` : '';
  broadcast({ t: 'PING', lbl: lbl + extra, c: callsign, lat: myPos?.lat, lon: myPos?.lon });
  setBanner(`SENT: ${lbl}${extra}`, 'tx'); tone(1300, 0.15, 'triangle');
  setTimeout(() => setBanner('STANDBY · FREQUENCY CLEAR', ''), 2500);
}

async function hostLan() {
  if (!ready()) return; await initMic();
  const sig = (await sha256(`AUTH_${pin}`)).slice(0, 16);
  rtc = new RTCPeerConnection({ iceServers: [] });
  stream.getTracks().forEach(t => rtc.addTrack(t, stream));
  lanDc = rtc.createDataChannel('m');
  lanDc.onmessage = e => onSignal(JSON.parse(e.data), 'lan');
  rtc.ontrack = e => attachLanAudio(e.streams[0]);
  await rtc.setLocalDescription(await rtc.createOffer());
  rtc.onicecandidate = e => {
    if (!e.candidate) {
      document.getElementById('lanCode').value = LZString.compressToEncodedURIComponent(JSON.stringify({ t:'O', s:rtc.localDescription.sdp, p:sig, c:callsign }));
      setStatus('HOST CODE READY · TAP COPY');
    }
  };
}

async function joinLan() {
  if (!ready()) return; await initMic();
  const raw = document.getElementById('lanCode').value.trim();
  if (!raw) return alert('Tap PASTE first!');
  const data = JSON.parse(LZString.decompressFromEncodedURIComponent(raw));
  const sig = (await sha256(`AUTH_${pin}`)).slice(0, 16);
  if (data.p !== sig) return alert('Wrong Custom PIN!');
  if (data.t === 'O') {
    rtc = new RTCPeerConnection({ iceServers: [] });
    stream.getTracks().forEach(t => rtc.addTrack(t, stream));
    rtc.ondatachannel = e => { lanDc = e.channel; lanDc.onmessage = ev => onSignal(JSON.parse(ev.data), 'lan'); };
    rtc.ontrack = e => { attachLanAudio(e.streams[0]); roster.set('lan', { c: data.c }); renderRoster(); };
    await rtc.setRemoteDescription({ type: 'offer', sdp: data.s });
    await rtc.setLocalDescription(await rtc.createAnswer());
    rtc.onicecandidate = e => {
      if (!e.candidate) {
        document.getElementById('lanCode').value = LZString.compressToEncodedURIComponent(JSON.stringify({ t:'A', s:rtc.localDescription.sdp, p:sig, c:callsign }));
        setStatus('REPLY READY · COPY TO HOST');
      }
    };
  } else if (data.t === 'A' && rtc) {
    await rtc.setRemoteDescription({ type: 'answer', sdp: data.s });
    roster.set('lan', { c: data.c }); renderRoster(); setStatus('OFFLINE LAN LINKED!');
  }
}

function attachLanAudio(st) {
  let a = document.getElementById('lan-a');
  if (!a) { a = document.createElement('audio'); a.id = 'lan-a'; a.autoplay = true; document.getElementById('audioBox').appendChild(a); }
  a.srcObject = st; setStatus('OFFLINE LAN LINKED!');
}

function copyLan() { navigator.clipboard.writeText(document.getElementById('lanCode').value); setStatus('COPIED!'); }
async function pasteLan() { document.getElementById('lanCode').value = await navigator.clipboard.readText(); setStatus('PASTED! TAP 2. APPLY'); }

const ptt = document.getElementById('pttBtn');
async function startTx(e) {
  if (e) e.preventDefault(); if (!ready()) return; if (!stream) await initMic();
  tx = true; stream.getAudioTracks()[0].enabled = true;
  ptt.classList.add('active'); document.getElementById('pillTx').classList.add('tx');
  setBanner(`🎙️ TX: ${callsign} BROADCASTING`, 'tx');
  broadcast({ t: 'TX1', c: callsign });
  if (navigator.vibrate) navigator.vibrate(40);
}
function stopTx(e) {
  if (e) e.preventDefault(); if (!tx) return;
  tx = false; if (stream) stream.getAudioTracks()[0].enabled = false;
  ptt.classList.remove('active'); document.getElementById('pillTx').classList.remove('tx');
  setBanner('STANDBY · FREQUENCY CLEAR', '');
  broadcast({ t: 'TX0', c: callsign });
  if (feat.beep) { tone(1100, 0.08, 'sine', 0); tone(1480, 0.13, 'sine', 0.09); }
}
ptt.onmousedown = startTx; ptt.onmouseup = stopTx; ptt.onmouseleave = stopTx;
ptt.ontouchstart = startTx; ptt.ontouchend = stopTx;
