import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import './style.css';

const $ = (s) => document.querySelector(s);
const canvas = $('#game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.7));
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.12;
const scene = new THREE.Scene(); scene.background = new THREE.Color('#8795aa'); scene.fog = new THREE.Fog('#8795aa', 26, 65);
const camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, .1, 120); camera.position.set(0, 10.5, 19); camera.lookAt(0, .4, 0);
const hemi = new THREE.HemisphereLight(0xe8f1ff, 0x3a3444, 2.1); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffe8c5, 3.1); sun.position.set(-8, 16, 10); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.camera.left = -18; sun.shadow.camera.right = 18; sun.shadow.camera.top = 18; sun.shadow.camera.bottom = -18; scene.add(sun);

const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -18, 0) });
world.broadphase = new CANNON.SAPBroadphase(world); world.allowSleep = false;
world.solver.iterations = 12; world.defaultContactMaterial.friction = .72; world.defaultContactMaterial.restitution = .04;
const fighterMat = new CANNON.Material('fighter'), floorMat = new CANNON.Material('floor');
world.addContactMaterial(new CANNON.ContactMaterial(fighterMat, floorMat, { friction: .82, restitution: .02 }));
world.addContactMaterial(new CANNON.ContactMaterial(fighterMat, fighterMat, { friction: .6, restitution: .08 }));

const palette = [0xffb52e, 0x39c6ff, 0xff527b, 0x9c78ff, 0x65db91, 0xff7946, 0xf0d75a, 0xe9e9f4];
const material = (c, r = .62) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
const fighters = []; let running = false, paused = false, mode = 'bots', shake = 0, last = performance.now(), accumulator = 0;
let floorBody = null, network = null, myNetId = null, roomCode = '', remotePlayers = new Map(), sendTimer = 0;
const keys = Object.create(null);

function clearSceneObjects() {
  for (const f of fighters) { for (const b of f.bodies) world.removeBody(b); scene.remove(f.visual); }
  fighters.length = 0;
  for (const r of remotePlayers.values()) scene.remove(r.group); remotePlayers.clear();
  if (floorBody) { world.removeBody(floorBody); floorBody = null; }
  for (const o of [...scene.children]) if (o.userData.arena) scene.remove(o);
}
function addArena(type = 'city') {
  const deck = new THREE.Mesh(new THREE.BoxGeometry(14, .65, 14), material(type === 'neon' ? 0x252849 : 0x343b4b));
  deck.position.y = -.5; deck.receiveShadow = true; deck.userData.arena = true; scene.add(deck);
  const top = new THREE.Mesh(new THREE.PlaneGeometry(13.7, 13.7), material(type === 'neon' ? 0x393d78 : 0x596273, .92));
  top.rotation.x = -Math.PI / 2; top.position.y = -.16; top.receiveShadow = true; top.userData.arena = true; scene.add(top);
  const edgeMat = material(type === 'neon' ? 0x54eaff : 0xffb52e, .3);
  for (let i = 0; i < 4; i++) { const rail = new THREE.Mesh(new THREE.BoxGeometry(14, .13, .13), edgeMat); rail.position.set(0, .04, i < 2 ? (i === 0 ? -7 : 7) : 0); if (i >= 2) { rail.rotation.y = Math.PI / 2; rail.position.set(i === 2 ? -7 : 7, .04, 0); } rail.userData.arena = true; scene.add(rail); }
  if (type === 'city') {
    for (let i = 0; i < 20; i++) { const h = 2 + Math.random() * 8, w = 1.5 + Math.random() * 2; const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), material(i % 2 ? 0x414b61 : 0x596276)); b.position.set((Math.random() - .5) * 42, h / 2 - 1, -14 - Math.random() * 20); b.receiveShadow = true; b.userData.arena = true; scene.add(b); }
  } else { const grid = new THREE.GridHelper(40, 40, 0x5bcbff, 0x414c99); grid.position.y = -.1; grid.userData.arena = true; scene.add(grid); }
  floorBody = new CANNON.Body({ mass: 0, material: floorMat, shape: new CANNON.Box(new CANNON.Vec3(7, .325, 7)), position: new CANNON.Vec3(0, -.5, 0) }); world.addBody(floorBody);
}
function makePart(parent, name, color, geo, body, local = null) {
  const mesh = new THREE.Mesh(geo, material(color)); mesh.castShadow = true; mesh.receiveShadow = true;
  if (local) mesh.position.copy(local); parent.add(mesh); return { name, body, mesh };
}
function makeFighter(name, color, x, z, isPlayer = false, remote = false) {
  const visual = new THREE.Group(); scene.add(visual);
  const bodies = [], parts = [];
  const addBody = (shape, mass, pos, opts = {}) => { const b = new CANNON.Body({ mass, material: fighterMat, position: new CANNON.Vec3(...pos), linearDamping: opts.linearDamping ?? .48, angularDamping: opts.angularDamping ?? .91 }); b.addShape(shape); b.allowSleep = false; world.addBody(b); bodies.push(b); return b; };
  const torso = addBody(new CANNON.Box(new CANNON.Vec3(.34, .43, .25)), 4.2, [x, 1.25, z], { angularDamping: .97 });
  parts.push(makePart(visual, 'torso', color, new THREE.CapsuleGeometry(.34, .48, 5, 10), torso));
  const head = addBody(new CANNON.Sphere(.29), .9, [x, 1.95, z]); parts.push(makePart(visual, 'head', 0xffd8b8, new THREE.SphereGeometry(.29, 18, 14), head));
  const arms = [], legs = [];
  for (const side of [-1, 1]) {
    const arm = addBody(new CANNON.Box(new CANNON.Vec3(.34, .115, .13)), .75, [x + side * .62, 1.35, z]);
    const armGeo = new THREE.CapsuleGeometry(.12, .46, 4, 8); armGeo.rotateZ(Math.PI / 2); const armMesh = makePart(visual, side < 0 ? 'leftArm' : 'rightArm', color, armGeo, arm); parts.push(armMesh); arms.push(arm);
    const leg = addBody(new CANNON.Box(new CANNON.Vec3(.145, .32, .16)), 1.15, [x + side * .19, .66, z]);
    legs.push(leg); parts.push(makePart(visual, side < 0 ? 'leftLeg' : 'rightLeg', color, new THREE.CapsuleGeometry(.145, .34, 4, 8), leg));
    const hand = new THREE.Mesh(new THREE.SphereGeometry(.145, 12, 10), material(0xffd8b8)); hand.castShadow = true; armMesh.mesh.add(hand); hand.position.x = side * .31;
    const foot = new THREE.Mesh(new THREE.SphereGeometry(.16, 12, 10), material(0xffd8b8)); foot.castShadow = true; parts[parts.length - 1].mesh.add(foot); foot.position.y = -.27;
  }
  // Soft, limited joints make every limb a separate physical body.
  const joint = (a, b, pivotA, pivotB, maxForce = 1e6) => { const c = new CANNON.PointToPointConstraint(a, new CANNON.Vec3(...pivotA), b, new CANNON.Vec3(...pivotB), maxForce); world.addConstraint(c); return c; };
  const joints = [joint(torso, head, [0, .43, 0], [0, -.25, 0]), joint(torso, arms[0], [-.29, .15, 0], [.28, 0, 0]), joint(torso, arms[1], [.29, .15, 0], [-.28, 0, 0]), joint(torso, legs[0], [-.17, -.36, 0], [0, .28, 0]), joint(torso, legs[1], [.17, -.36, 0], [0, .28, 0])];
  const eyes = new THREE.Group(); const eyeMat = new THREE.MeshBasicMaterial({ color: 0x20212a });
  for (const s of [-1, 1]) { const eye = new THREE.Mesh(new THREE.SphereGeometry(.035, 8, 8), eyeMat); eye.position.set(s * .105, .035, .255); eyes.add(eye); }
  const headPart = parts.find(p => p.name === 'head'); headPart.mesh.add(eyes);
  const f = { name, color, visual, bodies, parts, torso, head, arms, legs, joints, isPlayer, remote, alive: true, grab: false, grabJoint: null, attack: 0, aiTimer: 0, walk: 0, lastSent: 0 };
  fighters.push(f); return f;
}
function destroyFighter(f) { if (!f.alive) return; f.alive = false; for (const b of f.bodies) world.removeBody(b); for (const j of f.joints) world.removeConstraint(j); if (f.grabJoint) world.removeConstraint(f.grabJoint); f.visual.visible = false; }
function clearGame() { for (const f of fighters) { for (const b of f.bodies) world.removeBody(b); for (const j of f.joints) world.removeConstraint(j); if (f.grabJoint) world.removeConstraint(f.grabJoint); scene.remove(f.visual); } fighters.length = 0; if (floorBody) { world.removeBody(floorBody); floorBody = null; } for (const o of [...scene.children]) if (o.userData.arena) scene.remove(o); }
function startGame(selectedMode = 'bots') {
  if (selectedMode !== 'online') disconnectNetwork(); clearGame(); mode = selectedMode; addArena($('#arena').value);
  makeFighter('ТЫ', palette[0], 0, 2, true);
  if (mode === 'local') makeFighter('ИГРОК 2', palette[1], -2, -1, true);
  else if (mode === 'bots') { const count = Number($('#botCount').value); for (let i = 0; i < count; i++) { const a = i / count * Math.PI * 2; makeFighter(['БУЛКА', 'ЖЕЛЕЙКА', 'БАНАН', 'КОТЛЕТА', 'ПОНЧИК'][i % 5], palette[(i + 1) % palette.length], Math.cos(a) * 4, Math.sin(a) * 4); } }
  running = true; paused = false; $('#menu').classList.add('hidden'); $('#pauseScreen').classList.add('hidden'); $('#hud').classList.remove('hidden'); $('#result').classList.add('hidden'); $('#hint').textContent = mode === 'local' ? 'ИГРОК 1: WASD / E / F • ИГРОК 2: СТРЕЛКИ / ENTER / SHIFT' : mode === 'online' ? `КОМНАТА ${roomCode} • ОЖИДАНИЕ ИГРОКОВ` : 'ВЫБРОСЬ ВСЕХ С АРЕНЫ!';
}
function endGame(title) { running = false; $('#resultTitle').textContent = title; $('#result').classList.remove('hidden'); }
function applyHit(f, dx, dz, power = 9) { if (!f?.alive) return; f.torso.applyImpulse(new CANNON.Vec3(dx * power, 3.2, dz * power), f.torso.position); for (const b of f.bodies) b.angularVelocity.scale(.65, b.angularVelocity); shake = .15; }
function attack(f) { if (f.attack > 0 || !f.alive) return; f.attack = .55; for (const other of fighters) { if (other === f || !other.alive) continue; const dx = other.torso.position.x - f.torso.position.x, dz = other.torso.position.z - f.torso.position.z, d = Math.hypot(dx, dz); if (d < 1.65) applyHit(other, dx / (d || 1), dz / (d || 1), f.grab ? 15 : 10); } }
function tryGrab(f, held) {
  if (!held) { if (f.grabJoint) { world.removeConstraint(f.grabJoint); f.grabJoint = null; } f.grab = false; return; }
  f.grab = true; if (f.grabJoint) return;
  let best = null, bestD = 1.45;
  for (const other of fighters) { if (other === f || !other.alive) continue; const d = f.torso.position.distanceTo(other.torso.position); if (d < bestD) { bestD = d; best = other; } }
  if (best) { const hand = f.arms[1]; const anchor = new CANNON.Vec3(0, 0, 0); f.grabJoint = new CANNON.PointToPointConstraint(hand, new CANNON.Vec3(.3, 0, 0), best.torso, anchor, 4500); world.addConstraint(f.grabJoint); }
}
function controlsFor(f, second = false) {
  if (second) return { x: (+!!keys.ArrowRight) - (+!!keys.ArrowLeft), z: (+!!keys.ArrowDown) - (+!!keys.ArrowUp), jump: !!keys.Numpad0, hit: !!keys.ShiftRight, grab: !!keys.Enter };
  return { x: (+!!keys.KeyD) - (+!!keys.KeyA), z: (+!!keys.KeyS) - (+!!keys.KeyW), jump: !!keys.Space, hit: !!keys.KeyF, grab: !!keys.KeyE };
}
function updateFighter(f, dt) {
  if (!f.alive || f.remote) return; f.attack = Math.max(0, f.attack - dt); let c = { x: 0, z: 0, jump: false, hit: false, grab: false };
  if (f.isPlayer) c = controlsFor(f, mode === 'local' && f.name === 'ИГРОК 2');
  else { f.aiTimer -= dt; if (f.aiTimer <= 0) { f.aiTimer = .22 + Math.random() * .25; const targets = fighters.filter(o => o !== f && o.alive); if (targets.length) { const t = targets.reduce((a, b) => a.torso.position.distanceSquared(f.torso.position) < b.torso.position.distanceSquared(f.torso.position) ? a : b); const dx = t.torso.position.x - f.torso.position.x, dz = t.torso.position.z - f.torso.position.z, d = Math.hypot(dx, dz) || 1; c.x = dx / d; c.z = dz / d; c.hit = d < 1.55 && Math.random() > .18; c.grab = d < 1.2 && Math.random() > .65; c.jump = Math.random() < .025; } } }
  if (c.x || c.z) { const len = Math.hypot(c.x, c.z) || 1; f.torso.applyForce(new CANNON.Vec3(c.x / len * 38, 0, c.z / len * 38), f.torso.position); f.walk += dt * 9; }
  if (c.jump && f.torso.position.y < 1.55) f.torso.applyImpulse(new CANNON.Vec3(0, 7.2, 0), f.torso.position);
  if (c.hit) attack(f); tryGrab(f, c.grab);
  // Upright PD-like damping: prevents the old uncontrolled pinwheel spin while retaining knockdowns.
  for (const b of f.bodies) { b.angularVelocity.scale(b === f.torso ? .91 : .94, b.angularVelocity); }
  const q = f.torso.quaternion; const up = new CANNON.Vec3(0, 1, 0); const currentUp = new CANNON.Vec3(0, 1, 0); q.vmult(currentUp, currentUp);
  const axis = currentUp.cross(up); f.torso.applyTorque(new CANNON.Vec3(axis.x * 13 - f.torso.angularVelocity.x * 3.2, -f.torso.angularVelocity.y * 1.2, axis.z * 13 - f.torso.angularVelocity.z * 3.2));
  if (Math.abs(f.torso.position.x) > 7.6 || Math.abs(f.torso.position.z) > 7.6 || f.torso.position.y < -3) destroyFighter(f);
}
function syncVisuals() {
  for (const f of fighters) { if (!f.alive) continue; for (const p of f.parts) { p.mesh.position.set(p.body.position.x, p.body.position.y, p.body.position.z); p.mesh.quaternion.set(p.body.quaternion.x, p.body.quaternion.y, p.body.quaternion.z, p.body.quaternion.w); } }
}
function addRemote(id, name, color) { const group = new THREE.Group(); const body = new THREE.Mesh(new THREE.CapsuleGeometry(.34, .48, 5, 10), material(color)); body.castShadow = true; group.add(body); const head = new THREE.Mesh(new THREE.SphereGeometry(.29, 16, 12), material(0xffd8b8)); head.position.y = .68; group.add(head); scene.add(group); remotePlayers.set(id, { group, name }); }
function connectOnline() {
  const url = (import.meta.env.VITE_GAME_SERVER_URL || '').trim();
  if (!url) { alert('Укажи VITE_GAME_SERVER_URL в настройках Vercel. Сервер комнат запускается отдельно (инструкция в README).'); return; }
  const code = ($('#roomCode').value.trim() || Math.random().toString(36).slice(2, 7)).toUpperCase(); roomCode = code;
  const ws = new WebSocket(url); network = ws;
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'join', room: code, name: ($('#playerName').value.trim() || 'Игрок').slice(0, 16) })); };
  ws.onmessage = (event) => { let msg; try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.type === 'welcome') { myNetId = msg.id; startGame('online'); }
    if (msg.type === 'state') { for (const p of msg.players) { if (p.id === myNetId) continue; if (!remotePlayers.has(p.id)) addRemote(p.id, p.name || 'Игрок', p.color || 0x39c6ff); const r = remotePlayers.get(p.id); r.group.position.set(p.x, p.y, p.z); r.group.rotation.y = p.ry || 0; } for (const [id, r] of remotePlayers) if (!msg.players.some(p => p.id === id)) { scene.remove(r.group); remotePlayers.delete(id); } $('#hint').textContent = `КОМНАТА ${roomCode} • ИГРОКОВ: ${msg.players.length}/8`; }
    if (msg.type === 'error') { alert(msg.message); disconnectNetwork(); }
  };
  ws.onerror = () => alert('Не удалось подключиться к игровому серверу. Проверь URL и доступность сервера.');
  ws.onclose = () => { if (mode === 'online' && running) $('#hint').textContent = 'СОЕДИНЕНИЕ ПОТЕРЯНО'; };
}
function disconnectNetwork() { if (network) { network.onclose = null; network.close(); network = null; } myNetId = null; roomCode = ''; }
function sendNetwork(dt) { if (!network || network.readyState !== WebSocket.OPEN || mode !== 'online') return; sendTimer += dt; if (sendTimer < 1 / 20) return; sendTimer = 0; const p = fighters.find(f => f.isPlayer); if (!p) return; network.send(JSON.stringify({ type: 'move', x: p.torso.position.x, y: p.torso.position.y, z: p.torso.position.z, ry: p.torso.quaternion.y, color: palette[0] })); }

addEventListener('keydown', e => { keys[e.code] = true; if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault(); if (e.code === 'Escape' && running) togglePause(); });
addEventListener('keyup', e => keys[e.code] = false);
function togglePause() { paused = !paused; $('#pauseScreen').classList.toggle('hidden', !paused); }
function loop(now) {
  requestAnimationFrame(loop); const frame = Math.min((now - last) / 1000, .05); last = now;
  if (running && !paused) { accumulator += frame; const step = 1 / 60; let count = 0; while (accumulator >= step && count < 4) { for (const f of fighters) updateFighter(f, step); world.step(step); accumulator -= step; count++; } syncVisuals(); sendNetwork(frame);
    if (mode === 'bots') { const alive = fighters.filter(f => f.alive), playerAlive = fighters.some(f => f.isPlayer && f.name === 'ТЫ' && f.alive); if (!playerAlive || alive.length === 1) endGame(playerAlive ? 'ПОБЕДА!' : 'ТЕБЯ ВЫБРОСИЛИ!'); }
    if (mode === 'local' && fighters.filter(f => f.alive).length <= 1) endGame(`${fighters.find(f => f.alive)?.name || 'НИКТО'} ПОБЕДИЛ!`);
  }
  const player = fighters.find(f => f.isPlayer && f.name === 'ТЫ') || fighters.find(f => f.isPlayer);
  if (player && running) { const p = player.torso.position; const target = new THREE.Vector3(p.x * .28, 10.5 + p.y * .12, 19 + p.z * .28); camera.position.lerp(target, .055); camera.lookAt(p.x * .28, .35 + p.y * .12, p.z * .28); }
  if (shake > 0) shake = Math.max(0, shake - frame); renderer.render(scene, camera);
}
function resize() { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); }
addEventListener('resize', resize); resize();

// Blender-exported GLB/GLTF models can be placed in public/models and loaded here.
// Set VITE_FIGHTER_MODEL=/models/fighter.glb to replace the procedural display model in a future art pass.
const modelUrl = import.meta.env.VITE_FIGHTER_MODEL;
if (modelUrl) new GLTFLoader().load(modelUrl, gltf => { window.jellyBrawlBlenderModel = gltf.scene; }, undefined, err => console.warn('Blender model could not be loaded:', err));

addArena('city'); const demo = makeFighter('DEMO', palette[0], 0, 1); demo.bodies.forEach(b => { b.type = CANNON.Body.KINEMATIC; b.mass = 0; b.updateMassProperties(); });
const demo2 = makeFighter('DEMO2', palette[2], 2, -1); demo2.bodies.forEach(b => { b.type = CANNON.Body.KINEMATIC; b.mass = 0; b.updateMassProperties(); });
syncVisuals();
// Menu characters are static; no timer or per-frame rotation is applied.
$('#bots').onclick = () => startGame('bots'); $('#local').onclick = () => startGame('local');
$('#online').onclick = connectOnline; $('#pause').onclick = togglePause; $('#resume').onclick = togglePause;
$('#quit').onclick = () => { running = false; paused = false; disconnectNetwork(); clearGame(); addArena('city'); $('#hud').classList.add('hidden'); $('#pauseScreen').classList.add('hidden'); $('#menu').classList.remove('hidden'); };
$('#home').onclick = $('#quit').onclick; $('#again').onclick = () => startGame(mode);
requestAnimationFrame(loop);
