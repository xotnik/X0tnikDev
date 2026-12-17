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
let arenaType = 'city', arenaHalfX = 7, arenaHalfZ = 7;
const movingScenery = [], spinningWheels = [];

function clearSceneObjects() {
  for (const f of fighters) { for (const b of f.bodies) world.removeBody(b); scene.remove(f.visual); }
  fighters.length = 0;
  for (const r of remotePlayers.values()) scene.remove(r.group); remotePlayers.clear();
  if (floorBody) { world.removeBody(floorBody); floorBody = null; }
  for (const o of [...scene.children]) if (o.userData.arena) scene.remove(o);
}
function addArena(type = 'city') {
  arenaType = type; movingScenery.length = 0; spinningWheels.length = 0;
  const isVehicle = type === 'car' || type === 'train';
  arenaHalfX = type === 'car' ? 5.8 : type === 'train' ? 6.2 : 7;
  arenaHalfZ = type === 'car' ? 3.35 : type === 'train' ? 3.0 : 7;
  const deckW = arenaHalfX * 2, deckD = arenaHalfZ * 2;
  const deckColor = type === 'neon' ? 0x252849 : type === 'car' ? 0x3d4653 : type === 'train' ? 0x343c4b : 0x343b4b;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(deckW, .65, deckD), material(deckColor));
  deck.position.y = isVehicle ? .05 : -.5; deck.receiveShadow = true; deck.userData.arena = true; scene.add(deck);
  const top = new THREE.Mesh(new THREE.PlaneGeometry(deckW - .3, deckD - .3), material(type === 'neon' ? 0x393d78 : 0x596273, .92));
  top.rotation.x = -Math.PI / 2; top.position.y = isVehicle ? .38 : -.16; top.receiveShadow = true; top.userData.arena = true; scene.add(top);
  const railMat = material(type === 'neon' ? 0x54eaff : 0xffb52e, .3);
  const railY = isVehicle ? .48 : .04;
  for (let i = 0; i < 4; i++) {
    const alongX = i < 2, length = alongX ? deckW : deckD;
    const rail = new THREE.Mesh(new THREE.BoxGeometry(alongX ? length : .13, .13, alongX ? .13 : length), railMat);
    rail.position.set(alongX ? 0 : (i === 2 ? -arenaHalfX : arenaHalfX), railY, alongX ? (i === 0 ? -arenaHalfZ : arenaHalfZ) : 0);
    rail.userData.arena = true; scene.add(rail);
  }
  if (type === 'car' || type === 'train') {
    // The fighting platform is the roof/deck of a moving vehicle.
    const vehicle = new THREE.Group(); vehicle.userData.arena = true; scene.add(vehicle);
    const bodyMat = material(type === 'car' ? 0xd94a36 : 0x287caa, .42);
    const darkMat = material(0x202633, .55), glassMat = new THREE.MeshStandardMaterial({ color: 0x8fd8ed, roughness: .18, metalness: .25 });
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(deckW + .55, .72, deckD + .45), bodyMat);
    chassis.position.y = -.62; chassis.castShadow = true; vehicle.add(chassis);
    if (type === 'car') {
      const cab = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.25, 2.25), bodyMat);
      cab.position.set(0, -.02, -1.75); cab.castShadow = true; vehicle.add(cab);
      const windshield = new THREE.Mesh(new THREE.BoxGeometry(2.85, .72, .08), glassMat);
      windshield.position.set(0, .12, -.59); vehicle.add(windshield);
      for (const x of [-1.25, 1.25]) {
        const sideWindow = new THREE.Mesh(new THREE.BoxGeometry(.08, .68, 1.35), glassMat);
        sideWindow.position.set(x, .1, -1.75); vehicle.add(sideWindow);
      }
      for (const x of [-arenaHalfX + .25, arenaHalfX - .25]) for (const z of [-2.25, 2.25]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(.68, .68, .34, 18), darkMat);
        wheel.rotation.z = Math.PI / 2; wheel.position.set(x, -.75, z); wheel.castShadow = true; vehicle.add(wheel); spinningWheels.push(wheel);
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(.25, .25, .36, 12), material(0xaeb8c8, .3));
        hub.rotation.z = Math.PI / 2; hub.position.copy(wheel.position); vehicle.add(hub); spinningWheels.push(hub);
      }
      const bumper = new THREE.Mesh(new THREE.BoxGeometry(3.8, .22, .25), darkMat); bumper.position.set(0, -.65, -3.6); vehicle.add(bumper);
    } else {
      const roof = new THREE.Mesh(new THREE.BoxGeometry(deckW + .2, .25, deckD + .2), material(0x3b91b8));
      roof.position.y = .34; vehicle.add(roof);
      for (const side of [-1, 1]) {
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(.08, .42, deckD - .2), material(0xf0c64c));
        stripe.position.set(side * (arenaHalfX - .08), -.1, 0); vehicle.add(stripe);
      }
      // Train front and connected carriages make the location read as a moving train.
      const nose = new THREE.Mesh(new THREE.BoxGeometry(deckW * .55, .9, .8), bodyMat);
      nose.position.set(0, -.45, -deckD / 2 - .25); vehicle.add(nose);
      for (const z of [-deckD / 2 + .6, deckD / 2 - .6]) for (const x of [-4.4, -2.2, 0, 2.2, 4.4]) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(1.15, .48, .06), glassMat);
        win.position.set(x, -.12, z); vehicle.add(win);
      }
    }
    // Road/rail bed below the vehicle.
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(90, 110), material(0x242a36));
    ground.rotation.x = -Math.PI / 2; ground.position.set(0, -2.25, -18); ground.userData.arena = true; scene.add(ground);
    if (type === 'car') {
      for (const x of [-1.5, 1.5]) {
        const line = new THREE.Mesh(new THREE.BoxGeometry(.12, .025, 100), material(0xf3c85a));
        line.position.set(x, -2.22, -18); line.userData.arena = true; scene.add(line);
      }
    } else {
      for (const x of [-1.1, 1.1]) {
        const track = new THREE.Mesh(new THREE.BoxGeometry(.18, .15, 100), material(0x9aa3af));
        track.position.set(x, -2.1, -18); track.userData.arena = true; scene.add(track);
      }
    }
    // Repeating city blocks scroll in the opposite direction to simulate forward travel.
    for (let i = 0; i < 18; i++) {
      const h = 4 + Math.random() * 13, w = 2.5 + Math.random() * 4;
      const block = new THREE.Group(); block.userData.scroll = true; block.userData.arena = true;
      const building = new THREE.Mesh(new THREE.BoxGeometry(w, h, 3 + Math.random() * 3), material([0x46536a, 0x596276, 0x39465b, 0x68758a][i % 4]));
      building.position.y = h / 2 - 1; building.castShadow = true; block.add(building);
      for (let row = 0; row < Math.floor(h / 2); row++) for (let col = 0; col < Math.max(1, Math.floor(w / 1.2)); col++) {
        const windowMesh = new THREE.Mesh(new THREE.BoxGeometry(.35, .45, .04), material(0xffd88a, .3));
        windowMesh.position.set(-w / 2 + .6 + col * 1.1, -h / 2 + 1.2 + row * 1.7, 1.55); block.add(windowMesh);
      }
      block.position.set((Math.random() < .5 ? -1 : 1) * (9 + Math.random() * 9), 0, -50 + i * 6.5);
      scene.add(block); movingScenery.push(block);
    }
  } else if (type === 'city') {
    for (let i = 0; i < 20; i++) { const h = 2 + Math.random() * 8, w = 1.5 + Math.random() * 2; const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), material(i % 2 ? 0x414b61 : 0x596276)); b.position.set((Math.random() - .5) * 42, h / 2 - 1, -14 - Math.random() * 20); b.receiveShadow = true; b.userData.arena = true; scene.add(b); }
  } else if (type === 'neon') {
    const grid = new THREE.GridHelper(40, 40, 0x5bcbff, 0x414c99); grid.position.y = -.1; grid.userData.arena = true; scene.add(grid);
  } else if (type === 'crane') {
    const towerMat = material(0xe7a52e);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(.35, 15, .35), towerMat); tower.position.set(8, 7, -4); tower.userData.arena = true; scene.add(tower);
    const beam = new THREE.Mesh(new THREE.BoxGeometry(13, .3, .3), towerMat); beam.position.set(2, 14.5, -4); beam.userData.arena = true; scene.add(beam);
    const hook = new THREE.Mesh(new THREE.BoxGeometry(.12, 3, .12), material(0x303744)); hook.position.set(4, 12.8, -4); hook.userData.arena = true; scene.add(hook);
  }
  const floorY = isVehicle ? .05 : -.5;
  floorBody = new CANNON.Body({ mass: 0, material: floorMat, shape: new CANNON.Box(new CANNON.Vec3(arenaHalfX, .325, arenaHalfZ)), position: new CANNON.Vec3(0, floorY, 0) });
  world.addBody(floorBody);
}
function makePart(parent, name, color, geo, body, local = null) {
  const mesh = new THREE.Mesh(geo, material(color)); mesh.castShadow = true; mesh.receiveShadow = true;
  if (local) mesh.position.copy(local); parent.add(mesh); return { name, body, mesh };
}
function makeFighter(name, color, x, z, isPlayer = false, remote = false) {
  const visual = new THREE.Group(); scene.add(visual);
  const bodies = [], parts = [];
  const spawnY = arenaType === 'car' || arenaType === 'train' ? .875 : .325;
  const addBody = (shape, mass, pos, opts = {}) => {
    const b = new CANNON.Body({ mass, material: fighterMat, position: new CANNON.Vec3(...pos), linearDamping: opts.linearDamping ?? .18, angularDamping: opts.angularDamping ?? .08 });
    b.addShape(shape); b.allowSleep = false; world.addBody(b); bodies.push(b); return b;
  };
  const torso = addBody(new CANNON.Box(new CANNON.Vec3(.34, .40, .23)), 4.2, [x, spawnY + .92, z], { angularDamping: .07 });
  parts.push(makePart(visual, 'torso', color, new THREE.CapsuleGeometry(.34, .42, 6, 12), torso));
  const head = addBody(new CANNON.Sphere(.285), .85, [x, spawnY + 1.62, z]);
  parts.push(makePart(visual, 'head', 0xffd8b8, new THREE.SphereGeometry(.285, 20, 16), head));
  const arms = [], forearms = [], hands = [], legs = [], shins = [], feet = [];
  const joints = [];
  const joint = (a, b, pivotA, pivotB, maxForce = 26000) => {
    const c = new CANNON.PointToPointConstraint(a, new CANNON.Vec3(...pivotA), b, new CANNON.Vec3(...pivotB), maxForce);
    c.collideConnected = false;
    world.addConstraint(c); joints.push(c); return c;
  };
  joint(torso, head, [0, .39, 0], [0, -.22, 0], 45000);
  for (const side of [-1, 1]) {
    // Relaxed arms hang beside the body instead of forming a T-pose.
    const upper = addBody(new CANNON.Box(new CANNON.Vec3(.13, .25, .14)), .72, [x + side * .43, spawnY + .89, z]);
    const upperGeo = new THREE.CapsuleGeometry(.125, .30, 5, 10);
    parts.push(makePart(visual, side < 0 ? 'leftUpperArm' : 'rightUpperArm', color, upperGeo, upper)); arms.push(upper);
    joint(torso, upper, [side * .29, .22, 0], [0, .25, 0], 18000);
    const lower = addBody(new CANNON.Box(new CANNON.Vec3(.115, .23, .12)), .55, [x + side * .47, spawnY + .41, z + .015]);
    parts.push(makePart(visual, side < 0 ? 'leftForearm' : 'rightForearm', color, new THREE.CapsuleGeometry(.112, .29, 5, 10), lower)); forearms.push(lower);
    joint(upper, lower, [0, -.22, 0], [0, .21, 0], 13000);
    const hand = addBody(new CANNON.Sphere(.135), .22, [x + side * .48, spawnY + .21, z + .04]);
    parts.push(makePart(visual, side < 0 ? 'leftHand' : 'rightHand', 0xffd8b8, new THREE.SphereGeometry(.135, 14, 12), hand)); hands.push(hand);
    joint(lower, hand, [0, -.20, 0], [0, 0, 0], 9000);

    const thigh = addBody(new CANNON.Box(new CANNON.Vec3(.155, .27, .16)), 1.05, [x + side * .18, spawnY + .35, z]);
    parts.push(makePart(visual, side < 0 ? 'leftThigh' : 'rightThigh', color, new THREE.CapsuleGeometry(.15, .30, 5, 10), thigh)); legs.push(thigh);
    joint(torso, thigh, [side * .17, -.34, 0], [0, .23, 0], 24000);
    const shin = addBody(new CANNON.Box(new CANNON.Vec3(.13, .25, .14)), .72, [x + side * .18, spawnY - .15, z + .015]);
    parts.push(makePart(visual, side < 0 ? 'leftShin' : 'rightShin', color, new THREE.CapsuleGeometry(.125, .29, 5, 10), shin)); shins.push(shin);
    joint(thigh, shin, [0, -.23, 0], [0, .21, 0], 15000);
    const foot = addBody(new CANNON.Box(new CANNON.Vec3(.15, .105, .24)), .32, [x + side * .18, spawnY - .40, z + .105]);
    parts.push(makePart(visual, side < 0 ? 'leftFoot' : 'rightFoot', 0xffd8b8, new THREE.BoxGeometry(.30, .20, .48), foot)); feet.push(foot);
    joint(shin, foot, [0, -.22, 0], [0, .02, -.10], 11000);
  }
  const eyes = new THREE.Group(); const eyeMat = new THREE.MeshBasicMaterial({ color: 0x20212a });
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(.034, 10, 8), eyeMat);
    eye.position.set(side * .105, .035, .255); eyes.add(eye);
  }
  const headPart = parts.find(p => p.name === 'head'); headPart.mesh.add(eyes);
  // Small nose gives the face a readable forward direction.
  const nose = new THREE.Mesh(new THREE.SphereGeometry(.045, 10, 8), material(0xffbda8));
  nose.position.set(0, -.035, .28); headPart.mesh.add(nose);
  const f = { name, color, visual, bodies, parts, torso, head, arms, forearms, hands, legs, shins, feet, joints, isPlayer, remote, alive: true, grab: false, grabJoint: null, attack: 0, knockdown: 0, aiTimer: 0, walk: 0, lastSent: 0 };
  fighters.push(f); return f;
}
function destroyFighter(f) { if (!f.alive) return; f.alive = false; for (const b of f.bodies) world.removeBody(b); for (const j of f.joints) world.removeConstraint(j); if (f.grabJoint) world.removeConstraint(f.grabJoint); f.visual.visible = false; }
function clearGame() { for (const f of fighters) { for (const b of f.bodies) world.removeBody(b); for (const j of f.joints) world.removeConstraint(j); if (f.grabJoint) world.removeConstraint(f.grabJoint); scene.remove(f.visual); } fighters.length = 0; if (floorBody) { world.removeBody(floorBody); floorBody = null; } for (const o of [...scene.children]) if (o.userData.arena) scene.remove(o); }
function startGame(selectedMode = 'bots') {
  if (selectedMode !== 'online') disconnectNetwork(); clearGame(); mode = selectedMode; addArena($('#arena').value);
  makeFighter('ТЫ', palette[0], 0, 2, true);
  if (mode === 'local') makeFighter('ИГРОК 2', palette[1], -2, -1, true);
  else if (mode === 'bots') { const count = Number($('#botCount').value); for (let i = 0; i < count; i++) { const a = i / count * Math.PI * 2; const radius = (arenaType === 'car' || arenaType === 'train') ? 2.05 : 4; makeFighter(['БУЛКА', 'ЖЕЛЕЙКА', 'БАНАН', 'КОТЛЕТА', 'ПОНЧИК'][i % 5], palette[(i + 1) % palette.length], Math.cos(a) * radius, Math.sin(a) * radius); } }
  running = true; paused = false; $('#menu').classList.add('hidden'); $('#pauseScreen').classList.add('hidden'); $('#hud').classList.remove('hidden'); $('#result').classList.add('hidden'); $('#hint').textContent = mode === 'local' ? 'ИГРОК 1: WASD / E / F • ИГРОК 2: СТРЕЛКИ / ENTER / SHIFT' : mode === 'online' ? `КОМНАТА ${roomCode} • ОЖИДАНИЕ ИГРОКОВ` : 'ВЫБРОСЬ ВСЕХ С АРЕНЫ!';
}
function endGame(title) { running = false; $('#resultTitle').textContent = title; $('#result').classList.remove('hidden'); }
function applyHit(f, dx, dz, power = 9) {
  if (!f?.alive) return;
  f.knockdown = Math.max(f.knockdown || 0, .72);
  f.torso.applyImpulse(new CANNON.Vec3(dx * power, 3.2, dz * power), f.torso.position);
  for (const b of f.bodies) b.angularVelocity.scale(.82, b.angularVelocity);
  shake = .15;
}
function attack(f) { if (f.attack > 0 || !f.alive) return; f.attack = .55; for (const other of fighters) { if (other === f || !other.alive) continue; const dx = other.torso.position.x - f.torso.position.x, dz = other.torso.position.z - f.torso.position.z, d = Math.hypot(dx, dz); if (d < 1.65) applyHit(other, dx / (d || 1), dz / (d || 1), f.grab ? 15 : 10); } }
function tryGrab(f, held) {
  if (!held) { if (f.grabJoint) { world.removeConstraint(f.grabJoint); f.grabJoint = null; } f.grab = false; return; }
  f.grab = true; if (f.grabJoint) return;
  let best = null, bestD = 1.45;
  for (const other of fighters) { if (other === f || !other.alive) continue; const d = f.torso.position.distanceTo(other.torso.position); if (d < bestD) { bestD = d; best = other; } }
  if (best) { const hand = f.hands[1]; const anchor = new CANNON.Vec3(0, 0, 0); f.grabJoint = new CANNON.PointToPointConstraint(hand, new CANNON.Vec3(0, 0, 0), best.torso, anchor, 4500); world.addConstraint(f.grabJoint); }
}
function controlsFor(f, second = false) {
  if (second) return { x: (+!!keys.ArrowRight) - (+!!keys.ArrowLeft), z: (+!!keys.ArrowDown) - (+!!keys.ArrowUp), jump: !!keys.Numpad0, hit: !!keys.ShiftRight, grab: !!keys.Enter };
  return { x: (+!!keys.KeyD) - (+!!keys.KeyA), z: (+!!keys.KeyS) - (+!!keys.KeyW), jump: !!keys.Space, hit: !!keys.KeyF, grab: !!keys.KeyE };
}
// PD angular servo: Cannon damping is a *loss* coefficient, so keep it low.
// This motor restores an upright local Y axis without locking the character's yaw.
function applyAxisServo(body, targetUp, referenceAngularVelocity, kp, kd, maxTorque) {
  const localUp = new CANNON.Vec3(0, 1, 0);
  const bodyUp = new CANNON.Vec3();
  body.quaternion.vmult(localUp, bodyUp);
  const axis = bodyUp.cross(targetUp);
  // The cross product is zero for an exactly upside-down body; choose a safe recovery axis.
  if (bodyUp.dot(targetUp) < -.96 && axis.lengthSquared() < .01) axis.set(1, 0, 0);
  const relativeOmega = body.angularVelocity.vsub(referenceAngularVelocity);
  const torque = new CANNON.Vec3(
    axis.x * kp - relativeOmega.x * kd,
    axis.y * kp - relativeOmega.y * kd,
    axis.z * kp - relativeOmega.z * kd
  );
  const magnitude = torque.length();
  if (magnitude > maxTorque) torque.scale(maxTorque / magnitude, torque);
  body.applyTorque(torque);
}

function updateFighter(f, dt) {
  if (!f.alive || f.remote) return;
  f.attack = Math.max(0, f.attack - dt);
  f.knockdown = Math.max(0, (f.knockdown || 0) - dt);
  let c = { x: 0, z: 0, jump: false, hit: false, grab: false };
  if (f.isPlayer) c = controlsFor(f, mode === 'local' && f.name === 'ИГРОК 2');
  else {
    f.aiTimer -= dt;
    if (f.aiTimer <= 0) {
      f.aiTimer = .12 + Math.random() * .12;
      const targets = fighters.filter(o => o !== f && o.alive);
      if (targets.length) {
        const t = targets.reduce((a, b) => a.torso.position.distanceSquared(f.torso.position) < b.torso.position.distanceSquared(f.torso.position) ? a : b);
        const dx = t.torso.position.x - f.torso.position.x, dz = t.torso.position.z - f.torso.position.z, d = Math.hypot(dx, dz) || 1;
        c.x = dx / d; c.z = dz / d;
        c.hit = d < 1.55 && Math.random() > .18;
        c.grab = d < 1.2 && Math.random() > .65;
        c.jump = Math.random() < .025;
      }
    }
  }
  if (c.x || c.z) {
    const len = Math.hypot(c.x, c.z) || 1;
    f.torso.applyForce(new CANNON.Vec3(c.x / len * 38, 0, c.z / len * 38), f.torso.position);
    f.walk += dt * 9;
  }
  if (c.jump && f.torso.position.y < 1.55) f.torso.applyImpulse(new CANNON.Vec3(0, 7.2, 0), f.torso.position);
  if (c.hit) attack(f);
  tryGrab(f, c.grab);

  // When not stunned, keep pelvis/chest upright and gently align limbs with the torso.
  // On a hit these motors sleep briefly, so punches can still knock the jelly character down.
  if (f.knockdown <= 0) {
    const worldUp = new CANNON.Vec3(0, 1, 0);
    const torsoUp = new CANNON.Vec3();
    f.torso.quaternion.vmult(worldUp, torsoUp);
    const stillRecovering = torsoUp.y < .45;
    applyAxisServo(f.torso, worldUp, new CANNON.Vec3(0, 0, 0), stillRecovering ? 190 : 125, stillRecovering ? 18 : 13, stillRecovering ? 190 : 130);
    applyAxisServo(f.head, torsoUp, f.torso.angularVelocity, 22, 4, 38);
    for (const body of f.arms) applyAxisServo(body, torsoUp, f.torso.angularVelocity, 25, 4, 42);
    for (const body of f.forearms) applyAxisServo(body, torsoUp, f.torso.angularVelocity, 21, 3.5, 34);
    for (const body of f.legs) applyAxisServo(body, torsoUp, f.torso.angularVelocity, 38, 5, 62);
    for (const body of f.shins) applyAxisServo(body, torsoUp, f.torso.angularVelocity, 34, 4.5, 54);
    for (const body of f.feet) applyAxisServo(body, torsoUp, f.torso.angularVelocity, 18, 3, 28);
  }

  if (Math.abs(f.torso.position.x) > arenaHalfX + .6 || Math.abs(f.torso.position.z) > arenaHalfZ + .6 || f.torso.position.y < -3) destroyFighter(f);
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
  if (player && running) { const p = player.torso.position; const target = new THREE.Vector3(p.x * .28, (arenaType === 'car' || arenaType === 'train' ? 11.5 : 10.5) + p.y * .12, (arenaType === 'car' || arenaType === 'train' ? 16 : 19) + p.z * .28); camera.position.lerp(target, .055); camera.lookAt(p.x * .28, (arenaType === 'car' || arenaType === 'train' ? .8 : .35) + p.y * .12, p.z * .28); }
  if (shake > 0) shake = Math.max(0, shake - frame);
  if (running && !paused && (arenaType === 'car' || arenaType === 'train')) {
    for (const block of movingScenery) { block.position.z += frame * (arenaType === 'car' ? 15 : 11); if (block.position.z > 18) block.position.z = -95 - Math.random() * 12; }
    for (const wheel of spinningWheels) wheel.rotation.x += frame * 5;
  }
  renderer.render(scene, camera);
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
