import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
import { createAtmosphere, createSky } from './atmosphere.js';
import { FinishPass, GodRaysPass, guardBloom } from './post.js';
import { SCENES } from './scenes/index.js';
import { makeRng, smoothstep } from './util.js';

const params = new URLSearchParams(location.search);
// Phones and tablets get a lower resolution ceiling and lighter anti-aliasing; the frame-time
// watcher below still raises or lowers the resolution to fit the device.
const COARSE = window.matchMedia('(pointer: coarse)').matches;
const MAX_PIXEL_RATIO = params.has('hq') ? 2 : COARSE ? 1.25 : 1.5;
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (sel) => document.querySelector(sel);
const canvas = $('#view');
const veil = $('#veil');
const caption = $('#caption');

// ---------------------------------------------------------------------------------------------
// Renderer and the post-processing chain

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
} catch (err) {
  veil.querySelector('.veil-text').textContent = 'Your browser could not start WebGL, which Dreamscapes needs.';
  veil.classList.add('error');
  throw err;
}
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;

let pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);

const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.5, 14000);

const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: COARSE ? 2 : 4 });
const composer = new EffectComposer(renderer, target);
composer.setPixelRatio(pixelRatio);
composer.setSize(window.innerWidth, window.innerHeight);
const renderPass = new RenderPass(new THREE.Scene(), camera);
const godRays = new GodRaysPass();
const bloom = guardBloom(new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.5, 0.5, 0.9));
const output = new OutputPass();
const finish = new FinishPass();
composer.addPass(renderPass);
composer.addPass(godRays);
composer.addPass(bloom);
composer.addPass(output);
composer.addPass(finish);

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(w, h);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(w, h);
}
window.addEventListener('resize', resize);

// ---------------------------------------------------------------------------------------------
// Scenes

let current = null; // { def, seed, scene, atmo, world, updaters }
let loading = 0;

function disposeScene(scene) {
  scene.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of list) {
        // data textures (height maps and the like) belong to the scene too
        for (const u of Object.values(m.uniforms ?? {})) if (u?.value?.isDataTexture) u.value.dispose();
        m.dispose();
      }
    }
    if (typeof obj.dispose === 'function') obj.dispose();
  });
}

// Skies are big shaders, and in most scenes hills, trees or water cover half of them. Draw the sky
// after everything solid, pinned to the far plane, so only the pixels you can see are worked out.
// (Glows, water spray and other see-through things still come later, on top of it.)
function drawSkyLast(scene) {
  const skies = scene.children.filter((o) => o.visible && o.renderOrder <= -999 && o.material?.side === THREE.BackSide && !o.material.depthTest);
  const top = skies.reduce((a, b) => (!a || b.renderOrder >= a.renderOrder ? b : a), null);
  if (!top) return;
  const put = /(gl_Position = projectionMatrix \* [^;]+;)/;
  if (!put.test(top.material.vertexShader ?? '')) return;
  for (const o of skies) if (o !== top) o.visible = false; // painted over completely by a scene's own sky
  top.material.vertexShader = top.material.vertexShader.replace(put, '$1\n        gl_Position.z = gl_Position.w;');
  top.material.depthTest = true;
  top.renderOrder = 1000;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function loadScene(id, seed, fallbackFrom) {
  const def = SCENES.find((s) => s.id === id) || SCENES[0];
  if (!Number.isFinite(seed)) seed = def.seed;
  const ticket = ++loading;
  veil.classList.add('show');
  veil.querySelector('.veil-text').textContent = def.title;
  await wait(current ? 650 : 50);
  if (ticket !== loading) return;

  if (current) {
    disposeScene(current.scene);
    current = null;
  }

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x000000, 1, 2); // turns fog code on; the atmosphere replaces the maths
  const atmo = createAtmosphere();
  scene.add(createSky(atmo));
  const rng = makeRng(seed);
  const noise = new SimplexNoise(rng);
  const updaters = [];
  let world;
  try {
    world = def.build({ scene, atmo, rng, noise, renderer, camera, addUpdater: (fn) => updaters.push(fn) });
  } catch (err) {
    console.error(err);
    disposeScene(scene);
    veil.querySelector('.veil-text').textContent = `${def.title} could not be drawn on this device.`;
    veil.classList.add('error');
    if (fallbackFrom !== def.id) {
      await wait(2200);
      if (ticket !== loading) return;
      const other = SCENES.find((s) => s.id !== def.id);
      veil.classList.remove('error');
      return loadScene(other.id, undefined, def.id);
    }
    return;
  }

  drawSkyLast(scene);

  const p = world.post || {};
  renderer.toneMappingExposure = p.exposure ?? 1;
  const [bs, br, bt] = p.bloom || [0.5, 0.5, 0.9];
  bloom.strength = bs;
  bloom.radius = br;
  bloom.threshold = bt;
  if (p.godRays) {
    godRays.enabled = true;
    godRays.strength = p.godRays.strength;
    godRays.threshold = p.godRays.threshold;
    godRays.tint.set(p.godRays.tint || '#ffffff');
  } else {
    godRays.enabled = false;
  }
  finish.vignette = p.vignette ?? 0.35;
  finish.grade = p.grade;

  current = { def, seed, scene, atmo, world, updaters, godRays: !!p.godRays };
  renderPass.scene = scene;
  clock.time = 0;
  placeCamera(0);
  try {
    // Compile for the target the frames are really drawn into: three builds a different version of every
    // shader for the screen itself, which would never be used.
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(composer.readBuffer);
    const ready = renderer.compileAsync(scene, camera);
    renderer.setRenderTarget(before);
    await ready;
  } catch {
    // compileAsync is only a head start; rendering compiles anything left over
  }
  if (ticket !== loading) return;

  history.replaceState(null, '', `#${def.id}/${seed}`);
  document.title = `${def.title} · Dreamscapes`;
  for (const b of document.querySelectorAll('.scene-btn')) {
    const on = b.dataset.id === def.id;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
    if (on) b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: REDUCED_MOTION ? 'auto' : 'smooth' });
  }
  showCaption(def);
  requestAnimationFrame(() => veil.classList.remove('show'));
}

function parseHash() {
  const [id, s] = location.hash.replace(/^#/, '').split('/');
  const seed = s === undefined || s === '' ? NaN : parseInt(s, 10);
  return { id, seed };
}

function newSeed() {
  return Math.floor(Math.random() * 1e6);
}

// ---------------------------------------------------------------------------------------------
// Camera, pointer parallax and the frame loop

const clock = { time: 0, last: performance.now(), paused: false };
const camPos = new THREE.Vector3();
const camTarget = new THREE.Vector3();
const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
const forward = new THREE.Vector3();
const sunScreen = new THREE.Vector3();
const drawSize = new THREE.Vector2();

function placeCamera(t) {
  current.world.cameraAt(t, camPos, camTarget);
  camera.position.copy(camPos);
  camera.lookAt(camTarget);
  camera.rotateY(-pointer.sx * 0.05);
  camera.rotateX(-pointer.sy * 0.03);
  camera.updateMatrixWorld();
}

window.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
  wake();
});

// Frame-time watcher: lower the resolution when the machine struggles, raise it again when there is room.
const perf = { acc: 0, frames: 0, calm: 0 };
function adapt(dt) {
  perf.acc += dt;
  perf.frames++;
  if (perf.acc < 1.5) return;
  const avg = perf.acc / perf.frames;
  perf.acc = 0;
  perf.frames = 0;
  const cap = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
  if (avg > 1 / 42 && pixelRatio > 0.55) {
    pixelRatio = Math.max(0.55, pixelRatio * 0.85);
    perf.calm = 0;
    resize();
  } else if (avg < 1 / 57 && pixelRatio < cap) {
    if (++perf.calm >= 3) {
      pixelRatio = Math.min(cap, pixelRatio * 1.1);
      perf.calm = 0;
      resize();
    }
  } else {
    perf.calm = 0;
  }
}

let saveRequested = false;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - clock.last) / 1000, 0.1);
  clock.last = now;
  if (!current) return;
  if (!clock.paused) clock.time += REDUCED_MOTION ? dt * 0.5 : dt;
  const t = clock.time;

  pointer.sx += (pointer.x - pointer.sx) * Math.min(1, dt * 1.5);
  pointer.sy += (pointer.y - pointer.sy) * Math.min(1, dt * 1.5);

  current.atmo.uniforms.uTime.value = t;
  placeCamera(t);
  current.world.update?.(t, dt);
  renderer.getDrawingBufferSize(drawSize);
  for (const fn of current.updaters) fn(t, camera, drawSize.y);

  if (current.godRays) {
    const sun = current.atmo.uniforms.uSunDir.value;
    camera.getWorldDirection(forward);
    const facing = forward.dot(sun);
    godRays.visibility = smoothstep(0.35, 0.8, facing);
    godRays.enabled = godRays.visibility > 0.002;
    if (godRays.enabled) {
      sunScreen.copy(camera.position).addScaledVector(sun, 1000).project(camera);
      godRays.sun.set(sunScreen.x * 0.5 + 0.5, sunScreen.y * 0.5 + 0.5);
    }
  }

  composer.render(dt);

  if (saveRequested) {
    saveRequested = false;
    const name = `dreamscapes-${current.def.id}-${current.seed}.png`;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, 'image/png');
  }

  if (!document.hidden) adapt(dt);
}

// ---------------------------------------------------------------------------------------------
// Interface

const picker = $('#picker');
SCENES.forEach((s, i) => {
  const b = document.createElement('button');
  b.className = 'scene-btn';
  b.dataset.id = s.id;
  const key = keyFor(i);
  b.title = key ? `${s.title} (${key})` : s.title;
  b.setAttribute('aria-label', s.title);
  b.setAttribute('aria-pressed', 'false');
  b.innerHTML = `<span class="swatch" style="--a:${s.swatch[0]};--b:${s.swatch[1]}"></span><span class="label"><span class="name">${s.title}</span>${key ? `<span class="key">${key}</span>` : ''}</span>`;
  b.addEventListener('click', () => loadScene(s.id));
  picker.appendChild(b);
});

// There are more scenes than fit across the dock: a mouse wheel scrolls the row, and its ends fade
// wherever there is more to see.
picker.addEventListener(
  'wheel',
  (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    picker.scrollLeft += e.deltaMode === 1 ? e.deltaY * 24 : e.deltaY;
  },
  { passive: false },
);
function showPickerEnds() {
  const { scrollLeft, scrollWidth, clientWidth } = picker;
  picker.style.setProperty('--fade-left', scrollLeft > 4 ? '28px' : '0px');
  picker.style.setProperty('--fade-right', scrollLeft < scrollWidth - clientWidth - 4 ? '28px' : '0px');
}
picker.addEventListener('scroll', showPickerEnds, { passive: true });
new ResizeObserver(showPickerEnds).observe(picker);

// Number keys reach the first ten scenes (0 is the tenth); the arrow keys step through all of them.
function keyFor(i) {
  return i < 9 ? String(i + 1) : i === 9 ? '0' : '';
}

function step(dir) {
  const i = SCENES.indexOf(current?.def ?? SCENES[0]);
  loadScene(SCENES[(i + dir + SCENES.length) % SCENES.length].id);
}

const actions = {
  remix: () => current && loadScene(current.def.id, newSeed()),
  save: () => {
    saveRequested = true;
  },
  hide: () => document.body.classList.toggle('bare'),
  fullscreen: () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
  },
  pause: () => {
    clock.paused = !clock.paused;
    document.body.classList.toggle('paused', clock.paused);
  },
};
for (const b of document.querySelectorAll('[data-action]')) {
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    actions[b.dataset.action]();
  });
}

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.('input, textarea')) return;
  const n = e.key === '0' ? 10 : parseInt(e.key, 10);
  if (n >= 1 && n <= Math.min(10, SCENES.length)) loadScene(SCENES[n - 1].id);
  else if (e.key === 'r' || e.key === 'R') actions.remix();
  else if (e.key === 's' || e.key === 'S') actions.save();
  else if (e.key === 'h' || e.key === 'H') actions.hide();
  else if (e.key === 'f' || e.key === 'F') actions.fullscreen();
  else if (e.key === ' ') {
    e.preventDefault();
    actions.pause();
  } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    if (e.target.closest?.('#picker')) e.preventDefault();
    step(e.key === 'ArrowRight' ? 1 : -1);
  } else return;
  wake();
});

let captionTimer = 0;
function showCaption(def) {
  caption.querySelector('.title').textContent = def.title;
  caption.querySelector('.subtitle').textContent = def.subtitle;
  caption.classList.add('show');
  clearTimeout(captionTimer);
  captionTimer = setTimeout(() => caption.classList.remove('show'), 5200);
}

let idleTimer = 0;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => document.body.classList.add('idle'), COARSE ? 6000 : 3200);
}
window.addEventListener('pointerdown', wake);

// On touch screens, swipe sideways across the view to change scene; a tap brings the interface back.
const swipe = { id: -1, x: 0, y: 0, t: 0 };
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  Object.assign(swipe, { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() });
});
canvas.addEventListener('pointerup', (e) => {
  if (e.pointerId !== swipe.id) return;
  swipe.id = -1;
  const dx = e.clientX - swipe.x;
  const dy = e.clientY - swipe.y;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && performance.now() - swipe.t < 700) step(dx < 0 ? 1 : -1);
});
canvas.addEventListener('pointercancel', () => {
  swipe.id = -1;
});

// If the graphics driver drops the WebGL context (common on phones when the tab is in the
// background), wait for it to come back and redraw the current scene.
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  veil.querySelector('.veil-text').textContent = 'Waking the graphics up again…';
  veil.classList.add('show');
});
canvas.addEventListener('webglcontextrestored', () => {
  if (current) loadScene(current.def.id, current.seed);
});
window.addEventListener('hashchange', () => {
  const { id, seed } = parseHash();
  if (!current || id !== current.def.id || seed !== current.seed) loadScene(id, seed);
});

// ---------------------------------------------------------------------------------------------

const start = parseHash();
loadScene(start.id, start.seed);
wake();
requestAnimationFrame(frame);

// Handy for poking at things from the console.
window.dreamscapes = { renderer, camera, composer, loadScene, clock, get current() { return current; } };
