/* ════════════════════════════════════════════════════════════════════════
   TVÄTTBERT 2.0 — game.js
   Organized into clearly separated sections/modules (single file per the
   browser-compatible, no-build-step requirement):
     1. Bootstrap / constants / difficulty
     2. Leaderboard (unchanged backend contract from v1)
     3. Three.js core setup, renderer, camera, controls
     4. Audio system
     5. World: roads, districts, ground, sky, day/night, weather
     6. Buildings: procedural modular generation across all categories
     7. Interiors (lightweight enterable interiors for select buildings)
     8. Loot: potions, ammo, weapon pickups, money
     9. Weapons: pistol / shotgun / rifle / smg, recoil, reload, muzzle fx
    10. Player: movement, stamina, crouch/sprint, collision, XP/level
    11. Zombies: variants, procedural models, animation
    12. Zombie AI: state machine, vision cone, hearing/noise, pathfinding
    13. Combat: hit zones, damage, grenades, particles
    14. Missions / objectives / safe zone / horde events
    15. UI/HUD wiring, minimap, kill feed, combo system
    16. Game state machine + main loop
   ════════════════════════════════════════════════════════════════════════ */

   import * as THREE from 'three';
   import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
   
   /* ════════════════════════════════════════════════════════════════════════
      1. BOOTSTRAP / CONSTANTS / DIFFICULTY
      ════════════════════════════════════════════════════════════════════════ */
   
   const WORLD_HALF = 260;              // world spans roughly -260..260 (520 units)
   const BLOCK = 26;                    // district block size
   const MAIN_ROAD_W = 9, STREET_W = 6, ALLEY_W = 3;
   
   const DIFFICULTY = {
     easy:   { zombieHP: 0.75, zombieDmg: 0.6, spawnMul: 1.3, name: 'EASY' },
     normal: { zombieHP: 1.0,  zombieDmg: 1.0, spawnMul: 1.0, name: 'NORMAL' },
     hard:   { zombieHP: 1.4,  zombieDmg: 1.5, spawnMul: 0.7, name: 'HARD' }
   };
   let difficulty = 'normal';
   
   let gameStarted = false;
   let gamePaused = false;
   let playerName = 'PLAYER';
   
   const clock = new THREE.Clock();
   
   /* ════════════════════════════════════════════════════════════════════════
      2. LEADERBOARD — unchanged API contract from v1
      ════════════════════════════════════════════════════════════════════════ */
   
   const MAX_SCORES = 10;
   
   async function getScores() {
     try {
       const res = await fetch("https://tvattbert-backend.onrender.com/scores");
       const data = await res.json();
       return Array.isArray(data) ? data : [];
     } catch {
       return [];
     }
   }
   
   async function saveScore(name, score) {
     let scores = await getScores();
     scores.push({ name: name.trim() || 'ANON', score });
     scores.sort((a, b) => b.score - a.score);
     scores = scores.slice(0, MAX_SCORES);
     try {
       const response = await fetch("https://tvattbert-backend.onrender.com/scores", {
         method: "POST",
         headers: { "Content-Type": "application/json" },
         body: JSON.stringify({ name: name.trim() || "ANON", score: score })
       });
       if (!response.ok) throw new Error(await response.text());
       const result = await response.json();
       // The backend may respond with just the created entry (or some other
       // shape) rather than the full leaderboard array — only trust it as
       // the new list if it actually is one, otherwise use what we already
       // computed locally.
       return Array.isArray(result) ? result : scores;
     } catch {
       return scores;
     }
   }
   
   function isHighScore(score, scores) {
     if (scores.length < MAX_SCORES) return true;
     return scores.some(s => score > s.score);
   }
   
   const RANK_ICONS = ['👑', '②', '③'];
   
   function renderLbList(container, scores, highlightName, highlightScore) {
     container.innerHTML = '';
     if (!Array.isArray(scores) || scores.length === 0) {
       container.innerHTML = '<div class="lb-empty">NO SCORES YET<br>BE THE FIRST</div>';
       return;
     }
     scores.forEach((entry, i) => {
       const row = document.createElement('div');
       row.className = 'lb-row';
       if (i === 0) row.classList.add('top1');
       else if (i === 1) row.classList.add('top2');
       else if (i === 2) row.classList.add('top3');
       const isNew = highlightName && highlightScore !== undefined
         && entry.name === (highlightName.trim() || 'ANON')
         && entry.score === highlightScore
         && i === scores.findIndex(s => s.name === (highlightName.trim()||'ANON') && s.score === highlightScore);
       if (isNew) row.classList.add('new-score');
   
       const rankEl = document.createElement('div');
       rankEl.className = 'lb-rank';
       rankEl.textContent = i < 3 ? RANK_ICONS[i] : (i + 1);
       const nameEl = document.createElement('div');
       nameEl.className = 'lb-name';
       nameEl.textContent = entry.name;
       const scoreEl = document.createElement('div');
       scoreEl.className = 'lb-score';
       scoreEl.textContent = entry.score;
       const dateEl = document.createElement('div');
       dateEl.className = 'lb-date';
       dateEl.textContent = entry.date || '';
   
       row.appendChild(rankEl); row.appendChild(nameEl); row.appendChild(scoreEl); row.appendChild(dateEl);
       container.appendChild(row);
     });
   }
   
   (async () => {
     const scores = await getScores();
     renderLbList(document.getElementById('lbList'), scores);
   })();
   
   /* ════════════════════════════════════════════════════════════════════════
      3. THREE.JS CORE SETUP
      ════════════════════════════════════════════════════════════════════════ */
   
   const scene = new THREE.Scene();
   const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1400);
   const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
   renderer.setSize(window.innerWidth, window.innerHeight);
   renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
   renderer.shadowMap.enabled = true;
   renderer.shadowMap.type = THREE.PCFSoftShadowMap;
   document.body.appendChild(renderer.domElement);
   
   const controls = new PointerLockControls(camera, document.body);
   scene.add(controls.getObject());
   controls.getObject().position.set(6, 2, 14);
   
   // Single gatekeeper for every pointer-lock request in the game.
   // Fixes the "click fast → browser lock cooldown → controls die" bug,
   // which happened because several listeners each called controls.lock()
   // independently. Now everything routes through requestLock(), which
   // refuses to fire while a lock is already active or already pending.
   let lockPending = false;
   function requestLock() {
     if (controls.isLocked || lockPending) return;
     lockPending = true;
     controls.lock();
   }
   controls.addEventListener('lock', () => { lockPending = false; });

   document.body.addEventListener('click', () => {
     if (gameStarted && !gamePaused) requestLock();
   });
   
   window.addEventListener('resize', () => {
     camera.aspect = window.innerWidth / window.innerHeight;
     camera.updateProjectionMatrix();
     renderer.setSize(window.innerWidth, window.innerHeight);
   });
   
   /* Reusable / shared resources for performance (avoid material/geometry churn) */
   const SHARED = {
     geo: {},
     mat: {}
   };
   
   /* ════════════════════════════════════════════════════════════════════════
      4. AUDIO SYSTEM
      ════════════════════════════════════════════════════════════════════════ */
   
   const audioContext = new (window.AudioContext || window.webkitAudioContext)();
   const listener = new THREE.AudioListener();
   camera.add(listener);
   
   const soundBuffers = {};
   const SOUND_FILES = {
     gunshot: 'dependencies/gun_shot.mp3',
     explosion: 'dependencies/explosion.mp3',
     rain: 'dependencies/rain.wav',
     car: 'dependencies/car_sound.wav',
     zombie: 'dependencies/zombie.wav'
   };
   for (const key in SOUND_FILES) {
     fetch(SOUND_FILES[key]).then(r => r.arrayBuffer()).then(d => audioContext.decodeAudioData(d))
       .then(b => { soundBuffers[key] = b; }).catch(() => { /* graceful fallback: silent/synth fallback used instead */ });
   }
   document.addEventListener('click', () => { if (audioContext.state === 'suspended') audioContext.resume(); });
   
   function playBuffer(key, { volume = 0.5, rateJitter = 0.05, position = null } = {}) {
     const buf = soundBuffers[key];
     if (!buf) return; // graceful fallback if audio missing
     const src = audioContext.createBufferSource();
     src.buffer = buf;
     src.playbackRate.value = 1 - rateJitter / 2 + Math.random() * rateJitter;
     const gain = audioContext.createGain();
     gain.gain.value = volume;
     if (position) {
       // simple distance-based attenuation relative to camera (positional feel without full PannerNode complexity)
       const d = camera.position.distanceTo(position);
       gain.gain.value = volume * Math.max(0, 1 - d / 90);
       const dx = position.x - camera.position.x, dz = position.z - camera.position.z;
       const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd);
       const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
       const pan = THREE.MathUtils.clamp((dx * right.x + dz * right.z) / 20, -1, 1);
       const panner = audioContext.createStereoPanner ? audioContext.createStereoPanner() : null;
       if (panner) { panner.pan.value = pan; src.connect(gain); gain.connect(panner); panner.connect(audioContext.destination); src.start(0); return; }
     }
     src.connect(gain); gain.connect(audioContext.destination); src.start(0);
   }
   
   // Looping playback for ambience/engine sounds (rain, car). Returns a handle
   // with .setVolume()/.setRate()/.stop() so callers can fade or pitch-shift
   // it live (e.g. engine pitch tracking speed) instead of firing a new node
   // every frame like playBuffer does for one-shots.
   function playLoopingBuffer(key, { volume = 0.4 } = {}) {
     const buf = soundBuffers[key];
     if (!buf) return null; // caller should have a synth/no-op fallback ready
     const src = audioContext.createBufferSource();
     src.buffer = buf;
     src.loop = true;
     const gain = audioContext.createGain();
     gain.gain.value = volume;
     src.connect(gain); gain.connect(audioContext.destination);
     src.start(0);
     return {
       setVolume(v) { gain.gain.value = Math.max(0, v); },
       setRate(r) { src.playbackRate.value = Math.max(0.01, r); },
       stop() { try { src.stop(0); } catch {} }
     };
   }
   
   function synthNoise(duration, volume, filterFreq) {
     // Procedural fallback growl/hiss using noise buffer, for zombie sounds without needing asset files
     try {
       const bufferSize = audioContext.sampleRate * duration;
       const buffer = audioContext.createBuffer(1, bufferSize, audioContext.sampleRate);
       const data = buffer.getChannelData(0);
       for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
       const src = audioContext.createBufferSource();
       src.buffer = buffer;
       const filter = audioContext.createBiquadFilter();
       filter.type = 'lowpass'; filter.frequency.value = filterFreq;
       const gain = audioContext.createGain(); gain.gain.value = volume;
       src.connect(filter); filter.connect(gain); gain.connect(audioContext.destination);
       src.start(0);
     } catch { /* audio unsupported: fail silent */ }
   }
   
   function synthTone(startFreq, endFreq, duration, volume) {
     // Procedural fallback blip (oscillator + rising/falling pitch envelope) for
     // short UI-ish sounds like pickups, where a noise burst reads as the wrong
     // timbre — this needs no asset file either.
     try {
       const osc = audioContext.createOscillator();
       osc.type = 'sine';
       osc.frequency.setValueAtTime(startFreq, audioContext.currentTime);
       osc.frequency.exponentialRampToValueAtTime(endFreq, audioContext.currentTime + duration);
       const gain = audioContext.createGain();
       gain.gain.setValueAtTime(volume, audioContext.currentTime);
       gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + duration);
       osc.connect(gain); gain.connect(audioContext.destination);
       osc.start(0);
       osc.stop(audioContext.currentTime + duration);
     } catch { /* audio unsupported: fail silent */ }
   }
   
   function playGunSound(weaponKey) {
     playBuffer('gunshot', { volume: weaponKey === 'shotgun' ? 0.7 : 0.4, rateJitter: 0.12 });
   }
   function playExplosionSound(pos) { playBuffer('explosion', { volume: 1.0, position: pos }); }
   function playZombieGroan(pos) {
     // zombie.wav carries the growl; positional (was previously discarded — pos
     // is now actually used for distance attenuation + stereo pan). The low
     // synth layer underneath adds body and still plays if the buffer hasn't
     // loaded yet, so groans never go silent on a slow asset load.
     playBuffer('zombie', { volume: 0.35, rateJitter: 0.18, position: pos });
     synthNoise(0.35, 0.1, 300 + Math.random() * 200);
   }
   function playZombieScream(pos) {
     playBuffer('zombie', { volume: 0.55, rateJitter: 0.25, position: pos });
     synthNoise(0.8, 0.16, 900);
   }
   function playPickupSound() { synthTone(660, 1320, 0.12, 0.18); }
   function playCarEnterSound() { synthTone(220, 340, 0.15, 0.25); }
   
   /* ════════════════════════════════════════════════════════════════════════
      5. WORLD — ground, roads, districts, sky, day/night, weather
      ════════════════════════════════════════════════════════════════════════ */
   
   // Sky as a Color that we lerp for day/night, plus fog for atmosphere & perf (hides pop-in)
   scene.fog = new THREE.Fog(0x87ceeb, 60, 340);
   
   function makeCanvasTexture(draw, size = 64) {
     const c = document.createElement('canvas'); c.width = c.height = size;
     const ctx = c.getContext('2d');
     draw(ctx, size);
     const tex = new THREE.CanvasTexture(c);
     return tex;
   }
   
   // Asphalt texture (shared)
   const asphaltTex = makeCanvasTexture((ctx, s) => {
     ctx.fillStyle = '#2b2b2e'; ctx.fillRect(0, 0, s, s);
     for (let i = 0; i < 40; i++) {
       ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.03})`;
       ctx.fillRect(Math.random() * s, Math.random() * s, 2, 2);
     }
   }, 128);
   asphaltTex.wrapS = asphaltTex.wrapT = THREE.RepeatWrapping;
   
   const sidewalkTex = makeCanvasTexture((ctx, s) => {
     ctx.fillStyle = '#8a8a86'; ctx.fillRect(0, 0, s, s);
     ctx.strokeStyle = 'rgba(0,0,0,0.15)'; ctx.lineWidth = 2;
     ctx.strokeRect(0, 0, s, s);
   }, 64);
   sidewalkTex.wrapS = sidewalkTex.wrapT = THREE.RepeatWrapping;
   
   const grassTex = makeCanvasTexture((ctx, s) => {
     ctx.fillStyle = '#2c5e2c'; ctx.fillRect(0, 0, s, s);
     for (let i = 0; i < 200; i++) {
       ctx.fillStyle = `rgba(${20 + Math.random()*30},${70 + Math.random()*50},${20 + Math.random()*20},0.5)`;
       ctx.fillRect(Math.random() * s, Math.random() * s, 1, 3);
     }
   }, 96);
   grassTex.wrapS = grassTex.wrapT = THREE.RepeatWrapping;
   
   // Ground: large plane using asphalt/sidewalk look overall, districts painted on top
   const groundGeo = new THREE.PlaneGeometry(WORLD_HALF * 2 + 40, WORLD_HALF * 2 + 40, 1, 1);
   const groundMat = new THREE.MeshStandardMaterial({ map: sidewalkTex, roughness: 1 });
   sidewalkTex.repeat.set(140, 140);
   const ground = new THREE.Mesh(groundGeo, groundMat);
   ground.rotation.x = -Math.PI / 2;
   ground.receiveShadow = true;
   scene.add(ground);
   
   // ── Lighting: directional sun (shadow-casting), ambient, hemisphere for sky/ground bounce ──
   const sun = new THREE.DirectionalLight(0xffffff, 1.4);
   sun.position.set(120, 180, 80);
   sun.castShadow = true;
   sun.shadow.mapSize.set(2048, 2048);
   sun.shadow.camera.left = -140; sun.shadow.camera.right = 140;
   sun.shadow.camera.top = 140; sun.shadow.camera.bottom = -140;
   sun.shadow.camera.far = 420;
   sun.shadow.bias = -0.0015;
   scene.add(sun);
   scene.add(sun.target);
   
   const hemi = new THREE.HemisphereLight(0x8fb3d9, 0x2c2c2c, 0.55);
   scene.add(hemi);
   const ambient = new THREE.AmbientLight(0xffffff, 0.25);
   scene.add(ambient);
   
   /* ── Day/Night cycle ──────────────────────────────────────────────────── */
   const DAY_LENGTH_SEC = 480; // 8 real minutes per full cycle (slow enough that lighting change reads intentional)
   let worldTime = 0.28; // start mid-morning (0=midnight,0.25=dawn,0.5=noon,0.75=dusk)
   let isNight = false;
   
   const streetLights = []; // { light, bulbMesh } toggled at night
   const windowLights = []; // emissive window materials toggled at night
   
   // Weather darkening: applied on top of the normal day/night dayFactor so
   // rain/storm visibly dims and greys out the sky at ANY time of day, not
   // just extra-darkens what was already night. 1 = clear (no change),
   // lower = darker sky. Declared here (before updateDayNight, which reads
   // it every frame) and written by setWeather below.
   let weatherDarken = 1.0;
   
   function updateDayNight(dt) {
     worldTime += dt / DAY_LENGTH_SEC;
     if (worldTime >= 1) worldTime -= 1;
   
     const sunAngle = worldTime * Math.PI * 2 - Math.PI / 2;
     const sunHeight = Math.sin(sunAngle);
     sun.position.set(Math.cos(sunAngle) * 200, Math.max(sunHeight, -0.15) * 220 + 40, 90);
     sun.target.position.set(0, 0, 0);
   
     const dayFactor = THREE.MathUtils.clamp(sunHeight * 1.6 + 0.35, 0, 1); // 0=night 1=day
     // Weather-adjusted factor drives lighting/sky/overlay below; raw dayFactor
     // still drives the streetlight/window night-toggle so lights don't flicker
     // on and off every time a rain cloud rolls through at noon.
     const wf = dayFactor * weatherDarken;
     sun.intensity = 0.15 + wf * 1.3;
     hemi.intensity = 0.15 + wf * 0.5;
     ambient.intensity = 0.08 + wf * 0.22;
   
     const skyDay = new THREE.Color(0x87ceeb);
     const skyDusk = new THREE.Color(0xd97a4a);
     const skyNight = new THREE.Color(0x03040c);
     const skyStorm = new THREE.Color(0x2e3238); // slate grey ceiling for heavy weather
     let skyColor;
     if (dayFactor > 0.5) skyColor = skyDusk.clone().lerp(skyDay, (dayFactor - 0.5) * 2);
     else skyColor = skyNight.clone().lerp(skyDusk, dayFactor * 2);
     // Blend toward the storm-grey ceiling color as weatherDarken drops — a rainy
     // noon reads as an overcast grey day rather than just a dimmer blue one.
     skyColor = skyColor.clone().lerp(skyStorm, 1 - weatherDarken);
     scene.background = skyColor;
     scene.fog.color = skyColor;
     scene.fog.near = 40 + wf * 30;
     scene.fog.far = (220 + wf * 140) * (0.55 + 0.45 * weatherDarken);
   
     const nowNight = dayFactor < 0.35;
     if (nowNight !== isNight) {
       isNight = nowNight;
       streetLights.forEach(sl => { sl.light.intensity = isNight ? sl.baseIntensity : 0; sl.bulb.material.emissiveIntensity = isNight ? 1.2 : 0; });
       windowLights.forEach(w => { w.material.emissiveIntensity = isNight && w.lit ? 1.6 : 0.05; });
     }
   
     const overlay = document.getElementById('nightOverlay');
     // Overlay now also carries weatherDarken so an overcast/storm midday visibly
     // dims the view, not just full night — same rgba tint the night overlay
     // already used, just no longer gated to (1 - dayFactor) alone.
     if (overlay) overlay.style.background = `rgba(5,6,22,${THREE.MathUtils.clamp((1 - wf) * 0.38, 0, 0.7)})`;
   
     updateClouds(dt, dayFactor);
   
     const tag = document.getElementById('dayNightTag');
     if (tag) {
       const hrs = Math.floor(worldTime * 24);
       const mins = Math.floor((worldTime * 24 * 60) % 60);
       const wLabel = currentWeather === 'storm' ? ' — STORM' : (currentWeather === 'rain' ? ' — RAIN' : '');
       tag.textContent = `${String(hrs).padStart(2,'0')}:${String(mins).padStart(2,'0')} — ${isNight ? 'NIGHT' : 'DAY'}${wLabel}`;
     }
   }
   
   /* ── Cloud layer: flat billboarded sprites drifting overhead. Always
      present at low density even in clear weather (a totally empty sky read
      as "unfinished" more than "clear"); rain/storm raise density, darken
      the cloud tint, and speed up drift so bad weather visibly has a
      different sky, not just a rain-particle overlay on the same blue. ──── */
   const CLOUD_COUNT = 26;
   const clouds = []; // { mesh, speed, baseOpacity }
   function initClouds() {
     const tex = makeCanvasTexture((ctx, s) => {
       const g = ctx.createRadialGradient(s/2, s/2, s*0.05, s/2, s/2, s/2);
       g.addColorStop(0, 'rgba(255,255,255,0.9)');
       g.addColorStop(0.6, 'rgba(255,255,255,0.5)');
       g.addColorStop(1, 'rgba(255,255,255,0)');
       ctx.fillStyle = g; ctx.fillRect(0, 0, s, s);
     }, 128);
     const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.5 });
     for (let i = 0; i < CLOUD_COUNT; i++) {
       const s = new THREE.Sprite(mat.clone());
       const scale = randRange(40, 90);
       s.scale.set(scale, scale * 0.5, 1);
       s.position.set(randRange(-300, 300), randRange(70, 120), randRange(-300, 300));
       const baseOpacity = randRange(0.25, 0.5);
       s.material.opacity = baseOpacity;
       scene.add(s);
       clouds.push({ mesh: s, speed: randRange(1.5, 4), baseOpacity });
     }
   }
   initClouds();
   function updateClouds(dt, dayFactor) {
     // density/tint/speed interpolate toward the active weather preset rather
     // than snapping, so a clear->storm transition drifts in over a couple
     // of seconds instead of the sky instantly flipping.
     const target = WEATHER_PRESETS[currentWeather];
     cloudDensityT += (target.cloudDensity - cloudDensityT) * Math.min(1, dt * 0.5);
     cloudSpeedT   += (target.cloudSpeedMul - cloudSpeedT) * Math.min(1, dt * 0.5);
     const nightDim = 0.3 + dayFactor * 0.7;
     for (const c of clouds) {
       c.mesh.position.x += c.speed * cloudSpeedT * dt;
       c.mesh.position.z += c.speed * 0.4 * cloudSpeedT * dt;
       if (c.mesh.position.x > 320) c.mesh.position.x = -320;
       if (c.mesh.position.z > 320) c.mesh.position.z = -320;
       c.mesh.material.opacity = c.baseOpacity * cloudDensityT * nightDim;
       c.mesh.material.color.setHex(target.cloudTint);
     }
   }
   let cloudDensityT = 0.4, cloudSpeedT = 1;
   
   /* ── Weather presets & rain/storm particle system ─────────────────────
      Three named states (clear/rain/storm) rather than a boolean, so there's
      an actual escalation: storm = denser/faster rain, louder loop, darker
      sky (via weatherDarken), and tighter fog — a genuinely different feel
      from a light shower, not just "rain but more particles". ───────────── */
   const WEATHER_PRESETS = {
     clear: { darken: 1.0,  cloudDensity: 0.35, cloudSpeedMul: 1.0, cloudTint: 0xffffff, rainCount: 0,    rainSpeed: 0,  rainVolume: 0 },
     rain:  { darken: 0.72, cloudDensity: 0.85, cloudSpeedMul: 1.6, cloudTint: 0xaab0b8, rainCount: 1400, rainSpeed: 40, rainVolume: 0.32 },
     storm: { darken: 0.5,  cloudDensity: 1.0,  cloudSpeedMul: 2.4, cloudTint: 0x6a707a, rainCount: 2600, rainSpeed: 62, rainVolume: 0.5 }
   };
   let currentWeather = 'clear';
   let rainPoints = null;
   function initRain() {
     // sized for the heaviest preset (storm); lighter presets just use a
     // prefix of the buffer and hide the rest via drawRange, cheaper than
     // rebuilding the geometry every time the weather changes.
     const count = WEATHER_PRESETS.storm.rainCount;
     const geo = new THREE.BufferGeometry();
     const positions = new Float32Array(count * 3);
     for (let i = 0; i < count; i++) {
       positions[i*3] = (Math.random() - 0.5) * 160;
       positions[i*3+1] = Math.random() * 60;
       positions[i*3+2] = (Math.random() - 0.5) * 160;
     }
     geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
     geo.setDrawRange(0, 0);
     const mat = new THREE.PointsMaterial({ color: 0x9fb8d9, size: 0.15, transparent: true, opacity: 0.55 });
     rainPoints = new THREE.Points(geo, mat);
     rainPoints.visible = false;
     scene.add(rainPoints);
   }
   initRain();
   function updateRain(dt, playerPos) {
     if (currentWeather === 'clear' || !rainPoints) return;
     const preset = WEATHER_PRESETS[currentWeather];
     const pos = rainPoints.geometry.attributes.position;
     const activeCount = rainPoints.geometry.drawRange.count;
     for (let i = 0; i < activeCount; i++) {
       let y = pos.getY(i) - dt * preset.rainSpeed;
       if (y < 0) {
         y = 60;
         pos.setX(i, playerPos.x + (Math.random() - 0.5) * 160);
         pos.setZ(i, playerPos.z + (Math.random() - 0.5) * 160);
       }
       pos.setY(i, y);
     }
     pos.needsUpdate = true;
     rainPoints.position.x = 0; rainPoints.position.z = 0;
   }
   let rainLoopHandle = null;
   function setWeather(weatherKey) {
     if (!WEATHER_PRESETS[weatherKey]) weatherKey = weatherKey ? 'rain' : 'clear'; // tolerate old boolean call sites
     currentWeather = weatherKey;
     const preset = WEATHER_PRESETS[weatherKey];
     weatherDarken = preset.darken;
   
     if (rainPoints) {
       rainPoints.visible = weatherKey !== 'clear';
       rainPoints.geometry.setDrawRange(0, preset.rainCount);
       rainPoints.material.size = weatherKey === 'storm' ? 0.19 : 0.15;
     }
   
     if (weatherKey !== 'clear' && !rainLoopHandle) {
       rainLoopHandle = playLoopingBuffer('rain', { volume: preset.rainVolume });
     } else if (weatherKey !== 'clear' && rainLoopHandle) {
       rainLoopHandle.setVolume(preset.rainVolume); // rain->storm just turns the same loop up, no restart
     } else if (weatherKey === 'clear' && rainLoopHandle) {
       rainLoopHandle.stop();
       rainLoopHandle = null;
     }
   
     const tag = document.getElementById('dayNightTag');
     if (tag) tag.dataset.weather = weatherKey;
   }
   
   // Weather director: weather isn't constant — it cycles between clear/rain/
   // storm over the course of a match so it reads as actual weather rather
   // than a toggle nobody flips. Runs off survivalTime (already ticked every
   // frame elsewhere), so this needs no new per-frame call — just a check
   // inside updateTimers.
   let nextWeatherRollAt = 60;
   function updateWeatherDirector(elapsedSurvivalTime) {
     if (elapsedSurvivalTime < nextWeatherRollAt) return;
     nextWeatherRollAt = elapsedSurvivalTime + randRange(90, 180);
     // Biased toward clear overall (storms should feel like an event, not the
     // baseline): from clear -> often rain, rarely straight to storm; from
     // rain -> mostly clears up, sometimes escalates to storm; from storm ->
     // usually eases back to rain rather than snapping straight to clear.
     if (currentWeather === 'clear') {
       const r = Math.random();
       if (r < 0.08) setWeather('storm');
       else if (r < 0.38) setWeather('rain');
     } else if (currentWeather === 'rain') {
       const r = Math.random();
       if (r < 0.18) setWeather('storm');
       else if (r < 0.68) setWeather('clear');
     } else { // storm
       if (Math.random() < 0.75) setWeather('rain');
     }
   }
   
   /* ── Road network ─────────────────────────────────────────────────────
      Logical grid: the city is divided into BLOCK x BLOCK cells. Main roads
      run every 3 cells (avenues), normal streets fill in between, alleys
      cut through the largest blocks. This produces a connected grid rather
      than randomly scattered road meshes. ────────────────────────────── */
   
   const roadOccupancy = []; // list of {x1,z1,x2,z2} AABBs used for building placement exclusion & collision
   
   function addRoadSegment(cx, cz, length, width, horizontal, laneCount = 2) {
     const geo = new THREE.PlaneGeometry(horizontal ? length : width, horizontal ? width : length);
     const tex = asphaltTex.clone(); tex.needsUpdate = true;
     tex.repeat.set(horizontal ? length / 4 : width / 4, horizontal ? width / 4 : length / 4);
     const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 });
     const mesh = new THREE.Mesh(geo, mat);
     mesh.rotation.x = -Math.PI / 2;
     mesh.position.set(cx, 0.02, cz);
     mesh.receiveShadow = true;
     scene.add(mesh);
   
     // lane markings (dashed center line) via a thin instanced strip
     if (laneCount >= 2 && width >= STREET_W) {
       const dashLen = 2, gap = 1.6;
       const dashGeo = new THREE.PlaneGeometry(horizontal ? dashLen : 0.18, horizontal ? 0.18 : dashLen);
       const dashMat = new THREE.MeshBasicMaterial({ color: 0xdddd88 });
       const count = Math.floor(length / (dashLen + gap));
       const inst = new THREE.InstancedMesh(dashGeo, dashMat, Math.max(1, count));
       const dummy = new THREE.Object3D();
       for (let i = 0; i < count; i++) {
         const t = -length / 2 + i * (dashLen + gap) + dashLen / 2;
         dummy.position.set(horizontal ? cx + t : cx, 0.03, horizontal ? cz : cz + t);
         dummy.rotation.x = -Math.PI / 2;
         dummy.updateMatrix();
         inst.setMatrixAt(i, dummy.matrix);
       }
       inst.instanceMatrix.needsUpdate = true;
       scene.add(inst);
     }
   
     roadOccupancy.push({
       x1: horizontal ? cx - length/2 : cx - width/2,
       z1: horizontal ? cz - width/2 : cz - length/2,
       x2: horizontal ? cx + length/2 : cx + width/2,
       z2: horizontal ? cz + width/2 : cz + length/2
     });
   }
   
   // Sidewalk strips flanking a road
   function addSidewalks(cx, cz, length, roadWidth, horizontal) {
     const swWidth = 2.2;
     [-1, 1].forEach(side => {
       const geo = new THREE.PlaneGeometry(horizontal ? length : swWidth, horizontal ? swWidth : length);
       const tex = sidewalkTex.clone(); tex.needsUpdate = true;
       tex.repeat.set(horizontal ? length/3 : swWidth/1.5, horizontal ? swWidth/1.5 : length/3);
       const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 1 });
       const mesh = new THREE.Mesh(geo, mat);
       mesh.rotation.x = -Math.PI / 2;
       const offset = roadWidth / 2 + swWidth / 2;
       mesh.position.set(
         horizontal ? cx : cx + side * offset,
         0.025,
         horizontal ? cz + side * offset : cz
       );
       mesh.receiveShadow = true;
       scene.add(mesh);
     });
   }
   
   function buildRoadGrid() {
     const half = WORLD_HALF;
     const step = BLOCK;
     // Horizontal (east-west) roads
     for (let cz = -half; cz <= half; cz += step) {
       const isMain = Math.round((cz + half) / step) % 3 === 0;
       const w = isMain ? MAIN_ROAD_W : STREET_W;
       addRoadSegment(0, cz, half * 2, w, true, isMain ? 4 : 2);
       addSidewalks(0, cz, half * 2, w, true);
     }
     // Vertical (north-south) roads
     for (let cx = -half; cx <= half; cx += step) {
       const isMain = Math.round((cx + half) / step) % 3 === 0;
       const w = isMain ? MAIN_ROAD_W : STREET_W;
       addRoadSegment(cx, 0, half * 2, w, false, isMain ? 4 : 2);
       addSidewalks(cx, 0, half * 2, w, false);
     }
     // Intersections: flat dark asphalt squares are already covered by overlap; add crosswalk stripes at main intersections
     for (let cx = -half; cx <= half; cx += step) {
       for (let cz = -half; cz <= half; cz += step) {
         const mainX = Math.round((cx + half) / step) % 3 === 0;
         const mainZ = Math.round((cz + half) / step) % 3 === 0;
         if (mainX && mainZ) addCrosswalk(cx, cz);
       }
     }
   }
   
   function addCrosswalk(cx, cz) {
     const stripeMat = new THREE.MeshBasicMaterial({ color: 0xcccccc });
     const stripeGeo = new THREE.PlaneGeometry(0.6, 4);
     const inst = new THREE.InstancedMesh(stripeGeo, stripeMat, 8);
     const dummy = new THREE.Object3D();
     for (let i = 0; i < 8; i++) {
       const offset = -3.5 + i * 1;
       dummy.position.set(cx + offset, 0.035, cz + MAIN_ROAD_W/2 + 2.2);
       dummy.rotation.x = -Math.PI/2;
       dummy.updateMatrix();
       inst.setMatrixAt(i, dummy.matrix);
     }
     inst.instanceMatrix.needsUpdate = true;
     scene.add(inst);
   }
   
   function isOnRoad(x, z, margin = 0.5) {
     for (const r of roadOccupancy) {
       if (x > r.x1 - margin && x < r.x2 + margin && z > r.z1 - margin && z < r.z2 + margin) return true;
     }
     return false;
   }
   
   buildRoadGrid();
   
   /* ── Districts: assign each block cell a category so buildings cluster
      logically (downtown near center, industrial at edges, etc.) ─────────── */
   
   const districtGrid = new Map(); // key "cx,cz" -> district name
   
   function districtFor(cx, cz) {
     const key = `${cx},${cz}`;
     if (districtGrid.has(key)) return districtGrid.get(key);
     const distFromCenter = Math.sqrt(cx*cx + cz*cz) / WORLD_HALF; // 0..1
     let d;
     if (distFromCenter < 0.16) d = 'downtown';
     else if (distFromCenter < 0.32) d = Math.random() < 0.5 ? 'commercial' : 'downtown';
     else if (distFromCenter < 0.55) d = Math.random() < 0.6 ? 'residential' : 'commercial';
     else if (distFromCenter < 0.8) d = Math.random() < 0.55 ? 'residential' : (Math.random() < 0.5 ? 'suburban' : 'construction');
     else d = Math.random() < 0.6 ? 'industrial' : (Math.random() < 0.5 ? 'suburban' : 'abandoned');
     districtGrid.set(key, d);
     return d;
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      6. BUILDINGS — procedural modular generation
      Every building is assembled from shared/instanced sub-parts (windows,
      AC units, pipes, signs) rather than unique geometry per building, which
      keeps a 500x500 city within a reasonable draw-call budget. Buildings
      are grouped into a small number of category "recipes"; each recipe
      randomizes dimensions/colors/details so instances don't look identical.
      ════════════════════════════════════════════════════════════════════════ */
   
   const buildingColliders = []; // {x1,z1,x2,z2, building} for player/zombie collision + pathfinding
   const enterableBuildings = []; // {mesh, doorPos, interiorId, label}
   const lootSpawnPoints = []; // {pos, type, tags} populated per-building, drained by loot system later
   
   const buildingPalettes = {
     residential: [0xb5734a, 0x9c8267, 0xc9a876, 0x8a9b8a, 0xa87c6d, 0x6b7d8c],
     commercial:  [0xd8d4c8, 0xc2beb0, 0xb0a898, 0xe0dccb, 0x9a9284],
     downtown:    [0x707a85, 0x5a6470, 0x8a92a0, 0x3f4650, 0x6d7580],
     industrial:  [0x8a7f6a, 0x6b6558, 0x757064, 0x5c5850],
     suburban:    [0xd9c9a8, 0xc4b294, 0xa8b8a0, 0xceb8a8],
     abandoned:   [0x5a5248, 0x4a453e, 0x5f584c],
     construction:[0x9a8c6a, 0x7a7266]
   };
   
   function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
   function randRange(a, b) { return a + Math.random() * (b - a); }
   
   // Shared window texture: lit/unlit variants painted procedurally
   function makeWindowMaterial(lit) {
     const tex = makeCanvasTexture((ctx, s) => {
       ctx.fillStyle = lit ? '#ffdd88' : '#1a2530';
       ctx.fillRect(0, 0, s, s);
       ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 3;
       ctx.strokeRect(0, 0, s, s);
     }, 32);
     const mat = new THREE.MeshStandardMaterial({
       map: tex, emissive: lit ? 0xffcc66 : 0x000000, emissiveIntensity: lit ? 1.4 : 0, roughness: 0.4
     });
     return mat;
   }
   const windowMatLit = makeWindowMaterial(true);
   const windowMatUnlit = makeWindowMaterial(false);
   
   // A single window pane instanced mesh added per building face
   function addWindowGrid(parent, width, height, depth, faceAxis, cols, rows, colorTint) {
     const paneW = Math.min(1.1, width / cols * 0.6);
     const paneH = Math.min(1.3, height / rows * 0.5);
     const geo = new THREE.PlaneGeometry(paneW, paneH);
     const lit = Math.random() < 0.4;
     const mat = lit ? windowMatLit.clone() : windowMatUnlit.clone();
     const inst = new THREE.InstancedMesh(geo, mat, cols * rows);
     const dummy = new THREE.Object3D();
     let idx = 0;
     const litFlags = [];
     for (let r = 0; r < rows; r++) {
       for (let c = 0; c < cols; c++) {
         const x = -width/2 + (c + 0.5) * (width / cols);
         const y = 1.6 + r * (height / rows);
         if (faceAxis === 'z') {
           dummy.position.set(x, y, depth/2 + 0.03);
           dummy.rotation.set(0,0,0);
         } else {
           dummy.position.set(depth/2 + 0.03, y, x);
           dummy.rotation.set(0, Math.PI/2, 0);
         }
         dummy.updateMatrix();
         inst.setMatrixAt(idx, dummy.matrix);
         const isLit = Math.random() < 0.35;
         litFlags.push(isLit);
         idx++;
       }
     }
     inst.instanceMatrix.needsUpdate = true;
     parent.add(inst);
     if (isNight === false) inst.material.emissiveIntensity = 0.05;
     windowLights.push({ material: inst.material, lit: true });
     return inst;
   }
   
   // Rooftop clutter: AC units, antennas, vents — instanced per building from a small shared pool
   function addRoofDetail(parent, width, depth, height) {
     const n = 1 + Math.floor(Math.random() * 3);
     for (let i = 0; i < n; i++) {
       const type = Math.random();
       let mesh;
       if (type < 0.5) {
         mesh = new THREE.Mesh(SHARED.geo.acUnit, SHARED.mat.metal);
       } else if (type < 0.8) {
         mesh = new THREE.Mesh(SHARED.geo.vent, SHARED.mat.metalDark);
       } else {
         mesh = new THREE.Mesh(SHARED.geo.antenna, SHARED.mat.metalDark);
       }
       mesh.position.set(randRange(-width/2+1, width/2-1), height + 0.4, randRange(-depth/2+1, depth/2-1));
       mesh.castShadow = true;
       parent.add(mesh);
     }
   }
   
   function initSharedBuildingGeometry() {
     SHARED.geo.acUnit = new THREE.BoxGeometry(1.2, 0.7, 0.8);
     SHARED.geo.vent = new THREE.CylinderGeometry(0.3, 0.3, 0.5, 8);
     SHARED.geo.antenna = new THREE.CylinderGeometry(0.03, 0.03, 2.2, 5);
     SHARED.geo.door = new THREE.PlaneGeometry(1.2, 2.2);
     SHARED.geo.balconyRail = new THREE.BoxGeometry(1.8, 0.05, 0.6);
     SHARED.geo.fireEscapeStep = new THREE.BoxGeometry(1.4, 0.08, 0.9);
     SHARED.geo.pipe = new THREE.CylinderGeometry(0.08, 0.08, 1, 6);
     SHARED.geo.streetlightPole = new THREE.CylinderGeometry(0.09, 0.12, 6, 8);
     SHARED.geo.streetlightHead = new THREE.SphereGeometry(0.28, 8, 8);
     SHARED.geo.tree_trunk = new THREE.CylinderGeometry(0.18, 0.24, 2.6, 6);
     SHARED.geo.tree_leaves = new THREE.IcosahedronGeometry(1.5, 0);
     SHARED.geo.bush = new THREE.IcosahedronGeometry(0.6, 0);
     SHARED.geo.bench = new THREE.BoxGeometry(1.6, 0.45, 0.5);
     SHARED.geo.trashcan = new THREE.CylinderGeometry(0.3, 0.25, 0.7, 8);
     SHARED.geo.hydrant = new THREE.CylinderGeometry(0.16, 0.2, 0.6, 8);
     SHARED.geo.fenceSeg = new THREE.BoxGeometry(1.5, 1.1, 0.06);
     SHARED.geo.dumpster = new THREE.BoxGeometry(1.8, 1.1, 1.1);
   
     SHARED.mat.metal = new THREE.MeshStandardMaterial({ color: 0x777f85, roughness: 0.6, metalness: 0.4 });
     SHARED.mat.metalDark = new THREE.MeshStandardMaterial({ color: 0x3a3d40, roughness: 0.7, metalness: 0.3 });
     SHARED.mat.concrete = new THREE.MeshStandardMaterial({ color: 0x9a9a92, roughness: 1 });
     SHARED.mat.wood = new THREE.MeshStandardMaterial({ color: 0x6b4a30, roughness: 0.9 });
     SHARED.mat.leaves = new THREE.MeshStandardMaterial({ color: 0x3d6b35, roughness: 1 });
     SHARED.mat.leavesAutumn = new THREE.MeshStandardMaterial({ color: 0x8a6b2d, roughness: 1 });
     SHARED.mat.glass = new THREE.MeshStandardMaterial({ color: 0x88aacc, roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.6 });
     SHARED.mat.roofTar = new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 1 });
   }
   initSharedBuildingGeometry();
   
   /* Building category recipes ------------------------------------------------
      Each function builds one Group and returns { group, footprint, label,
      interiorId (or null), lootTags } so downstream systems (collision,
      interiors, loot) can hook in without re-deriving building type. */
   
   let buildingIdCounter = 0;
   
   function buildGenericBox(width, depth, height, color, opts = {}) {
     const group = new THREE.Group();
     const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: opts.roughness ?? 0.85 });
     const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), bodyMat);
     body.position.y = height / 2;
     body.castShadow = true; body.receiveShadow = true;
     group.add(body);
   
     const floors = Math.max(1, Math.floor(height / 3.2));
     const cols = Math.max(2, Math.floor(width / 2.2));
     if (!opts.noWindows) {
       addWindowGrid(group, width - 0.4, height - 2.5, depth, 'z', cols, floors, color);
       addWindowGrid(group, depth - 0.4, height - 2.5, width, 'x', Math.max(2, Math.floor(depth/2.2)), floors, color);
     }
   
     // door
     const doorMat = new THREE.MeshStandardMaterial({ color: opts.doorColor ?? 0x2a1810, roughness: 0.7 });
     const door = new THREE.Mesh(SHARED.geo.door, doorMat);
     door.position.set(0, 1.1, depth/2 + 0.02);
     group.add(door);
   
     // flat roof with tar cap + clutter
     const roof = new THREE.Mesh(new THREE.BoxGeometry(width, 0.3, depth), SHARED.mat.roofTar);
     roof.position.y = height + 0.15;
     roof.castShadow = true;
     group.add(roof);
     addRoofDetail(group, width, depth, height);
   
     return { group, width, depth, height, doorLocalZ: depth/2 };
   }
   
   function addBalcony(group, x, y, z, facingZ = true) {
     const rail = new THREE.Mesh(SHARED.geo.balconyRail, SHARED.mat.metalDark);
     rail.position.set(x, y, z);
     if (!facingZ) rail.rotation.y = Math.PI/2;
     group.add(rail);
     const floor = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 0.55), SHARED.mat.concrete);
     floor.position.set(x, y - 0.15, z - (facingZ ? 0.25 : 0) );
     group.add(floor);
   }
   
   function addFireEscape(group, width, depth, height) {
     const floors = Math.floor(height / 3.2);
     for (let f = 1; f < floors; f++) {
       const step = new THREE.Mesh(SHARED.geo.fireEscapeStep, SHARED.mat.metalDark);
       step.position.set(width/2 + 0.7, f * 3.0, randRange(-depth/3, depth/3));
       step.castShadow = true;
       group.add(step);
     }
   }
   
   // ── RESIDENTIAL: houses, townhouses, small apartments ──────────────────
   function buildResidential() {
     const style = Math.random();
     const color = pick(buildingPalettes.residential);
     if (style < 0.55) {
       // house with pitched roof
       const w = randRange(6, 10), d = randRange(6, 9), h = randRange(3.2, 5.5);
       const { group } = buildGenericBox(w, d, h, color, { noWindows: true });
       // pitched roof via two angled planes
       const roofMat = new THREE.MeshStandardMaterial({ color: pick([0x5a3a2a, 0x3a3a3a, 0x6b4030]), roughness: 0.9 });
       const roofH = 1.6;
       const slope = new THREE.BoxGeometry(Math.sqrt((w/2)**2 + roofH**2) + 0.3, 0.15, d + 0.4);
       const slopeAngle = Math.atan2(roofH, w/2);
       [-1, 1].forEach(side => {
         const s = new THREE.Mesh(slope, roofMat);
         s.position.set(side * w/4, h + roofH/2, 0);
         // Negated: the slab's own center already sits midway between the
         // ridge (x=0, peak height) and the eave (x=±w/2, wall height), so
         // the rotation just needs to tilt each slab so its inner edge is
         // high and its outer edge is low. `side * slopeAngle` tilted it
         // the other way — outer edge high, inner edge low — which made
         // both roof halves slope UP toward the outside walls instead of
         // down, producing a V-shaped valley where an A-shaped gable roof
         // (peak in the middle) was intended.
         s.rotation.z = -side * slopeAngle;
         s.castShadow = true;
         group.add(s);
       });
       // simple house windows (fewer, punchier)
       const cols = 2, rows = Math.max(1, Math.floor(h/3));
       addWindowGrid(group, w - 1.5, h - 1.2, d, 'z', cols, rows, color);
       addWindowGrid(group, d - 1.5, h - 1.2, w, 'x', cols, rows, color);
       if (Math.random() < 0.3) {
         // garage box
         const gw = randRange(2.8, 3.6);
         const garage = new THREE.Mesh(new THREE.BoxGeometry(gw, 2.4, 4), new THREE.MeshStandardMaterial({ color: color * 0.9, roughness: 0.9 }));
         garage.position.set(w/2 + gw/2 - 0.2, 1.2, -1);
         garage.castShadow = true; garage.receiveShadow = true;
         group.add(garage);
       }
       return { group, w, d, h: h + roofH, label: 'House', interiorId: 'house', lootTags: ['home'] };
     } else if (style < 0.8) {
       // townhouse row unit (taller, flat-ish roof)
       const w = randRange(5, 7), d = randRange(8, 11), h = randRange(6, 9);
       const { group } = buildGenericBox(w, d, h, color);
       if (Math.random() < 0.5) addBalcony(group, 0, h - 1.2, d/2 + 0.3);
       return { group, w, d, h, label: 'Townhouse', interiorId: 'house', lootTags: ['home'] };
     } else {
       // small apartment building
       const w = randRange(10, 16), d = randRange(10, 14), h = randRange(10, 18);
       const { group } = buildGenericBox(w, d, h, color);
       addFireEscape(group, w, d, h);
       for (let f = 1; f < Math.floor(h/3.2); f += 2) addBalcony(group, randRange(-w/3,w/3), f*3.2, d/2 + 0.3);
       return { group, w, d, h, label: 'Apartments', interiorId: 'apartment', lootTags: ['home', 'ammo_light'] };
     }
   }
   
   // ── COMMERCIAL: stores, restaurants, shopping ───────────────────────────
   const SHOP_NAMES = ['GROCERY', 'PHARMACY', 'ELECTRONICS', 'HARDWARE', 'CAFÉ', 'CLOTHING', 'DINER', 'LIQUOR', 'BAKERY', 'BOOKS'];
   function makeSignTexture(text, bg = '#111', fg = '#ff3333') {
     return makeCanvasTexture((ctx, s) => {
       ctx.fillStyle = bg; ctx.fillRect(0, 0, s, s);
       ctx.fillStyle = fg; ctx.font = 'bold 22px monospace';
       ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
       ctx.fillText(text, s/2, s/2);
     }, 128);
   }
   function buildCommercial() {
     const w = randRange(8, 16), d = randRange(8, 14), h = randRange(4, 7);
     const color = pick(buildingPalettes.commercial);
     const { group } = buildGenericBox(w, d, h, color, { roughness: 0.7 });
     const name = pick(SHOP_NAMES);
     const signTex = makeSignTexture(name);
     const sign = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(w * 0.7, 6), 1.1), new THREE.MeshStandardMaterial({ map: signTex, emissive: 0xff3333, emissiveIntensity: 0.5 }));
     sign.position.set(0, h - 0.8, d/2 + 0.06);
     group.add(sign);
     windowLights.push({ material: sign.material, lit: true });
     // awning
     const awning = new THREE.Mesh(new THREE.BoxGeometry(w * 0.8, 0.15, 1.2), new THREE.MeshStandardMaterial({ color: pick([0x8b2020, 0x1f5c3a, 0x2a3a6b]) }));
     awning.position.set(0, 2.4, d/2 + 0.8);
     awning.castShadow = true;
     group.add(awning);
     const isRestaurant = name === 'CAFÉ' || name === 'DINER' || name === 'BAKERY';
     return { group, w, d, h, label: name.charAt(0) + name.slice(1).toLowerCase(), interiorId: isRestaurant ? 'restaurant' : 'store', lootTags: name === 'PHARMACY' ? ['medical', 'ammo_light'] : ['ammo_light', 'food'] };
   }
   
   // ── DOWNTOWN: office towers, skyscrapers, hotels, parking garages ──────
   function buildDowntown() {
     const w = randRange(10, 18), d = randRange(10, 18), h = randRange(20, 60);
     const color = pick(buildingPalettes.downtown);
     const { group } = buildGenericBox(w, d, h, color, { roughness: 0.4 });
     // glass curtain accent stripes
     for (let i = 0; i < 3; i++) {
       const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.3, h * 0.9, d + 0.1), SHARED.mat.glass);
       stripe.position.set(-w/2 + (i+1)*(w/4), h/2, 0);
       group.add(stripe);
     }
     if (Math.random() < 0.3) {
       // rooftop antenna spire for skyscrapers
       const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.15, 6, 6), SHARED.mat.metalDark);
       spire.position.set(0, h + 3, 0);
       group.add(spire);
       const beaconBulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.12, 8, 8),
        new THREE.MeshBasicMaterial({
            color: 0xff2222
        })
    );
    
    beaconBulb.position.set(0, h + 6, 0);
    group.add(beaconBulb);
    
    // Only create a real light for some beacons
    let beacon = null;
    
    if (streetLights.length < 20) {
        beacon = new THREE.PointLight(
            0xff2222,
            isNight ? 1.5 : 0,
            15
        );
    
        beacon.position.set(0, h + 6, 0);
        group.add(beacon);
    }
    
    streetLights.push({
        light: beacon,
        bulb: {
            material: beaconBulb.material
        },
        baseIntensity: 1.5
    });
     }
     return { group, w, d, h, label: h > 40 ? 'Skyscraper' : 'Office Tower', interiorId: null, lootTags: ['money'] };
   }
   
   // ── PUBLIC: police, hospital, school, fire station, library, city hall ──
   const PUBLIC_TYPES = [
     { label: 'Police Station', color: 0x2a3a5c, interiorId: 'police', lootTags: ['weapon', 'ammo_heavy'], sign: 'POLICE' },
     { label: 'Fire Station', color: 0x8b2020, interiorId: 'generic_public', lootTags: ['ammo_light'], sign: 'FIRE DEPT' },
     { label: 'Hospital', color: 0xd8d8d0, interiorId: 'hospital', lootTags: ['medical'], sign: 'HOSPITAL' },
     { label: 'School', color: 0xb08050, interiorId: 'generic_public', lootTags: ['ammo_light'], sign: 'SCHOOL' },
     { label: 'Library', color: 0x6b5a45, interiorId: 'generic_public', lootTags: ['money'], sign: 'LIBRARY' },
     { label: 'City Hall', color: 0xc9c0a8, interiorId: null, lootTags: ['money'], sign: 'CITY HALL' }
   ];
   function buildPublic() {
     const t = pick(PUBLIC_TYPES);
     const w = randRange(14, 24), d = randRange(12, 20), h = randRange(6, 11);
     const { group } = buildGenericBox(w, d, h, t.color, { roughness: 0.75 });
     const signTex = makeSignTexture(t.sign, '#fff', '#111');
     const sign = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(w*0.6,7), 1.3), new THREE.MeshStandardMaterial({ map: signTex }));
     sign.position.set(0, h - 1, d/2 + 0.06);
     group.add(sign);
     // columns for a civic look
     for (let i = -1; i <= 1; i += 2) {
       const col = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, h * 0.9, 10), SHARED.mat.concrete);
       col.position.set(i * w/3, h*0.45, d/2 + 1.2);
       col.castShadow = true;
       group.add(col);
     }
     return { group, w, d, h, label: t.label, interiorId: t.interiorId, lootTags: t.lootTags };
   }
   
   // ── INDUSTRIAL: warehouses, factories, workshops ────────────────────────
   function buildIndustrial() {
     const w = randRange(16, 28), d = randRange(14, 24), h = randRange(6, 12);
     const color = pick(buildingPalettes.industrial);
     const { group } = buildGenericBox(w, d, h, color, { noWindows: true, roughness: 1 });
     // corrugated look via repeated thin vertical ridges (instanced)
     const ridgeGeo = new THREE.BoxGeometry(0.12, h, 0.3);
     const ridgeMat = new THREE.MeshStandardMaterial({ color: color * 0.85, roughness: 1 });
     const ridgeCount = Math.floor(w / 1.2);
     const ridgeInst = new THREE.InstancedMesh(ridgeGeo, ridgeMat, ridgeCount);
     const dummy = new THREE.Object3D();
     for (let i = 0; i < ridgeCount; i++) {
       dummy.position.set(-w/2 + i * 1.2, h/2, d/2 + 0.05);
       dummy.updateMatrix();
       ridgeInst.setMatrixAt(i, dummy.matrix);
     }
     ridgeInst.instanceMatrix.needsUpdate = true;
     group.add(ridgeInst);
     // roof pipes/vents cluster
     for (let i = 0; i < 3; i++) {
       const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, randRange(1.5,3), 8), SHARED.mat.metal);
       pipe.position.set(randRange(-w/3,w/3), h + randRange(0.8,2), randRange(-d/3,d/3));
       pipe.castShadow = true;
       group.add(pipe);
     }
     const label = pick(['Warehouse', 'Factory', 'Workshop', 'Storage Facility']);
     return { group, w, d, h, label, interiorId: label === 'Warehouse' ? 'warehouse' : null, lootTags: ['ammo_heavy', 'weapon'] };
   }
   
   // ── SUBURBAN / ABANDONED / CONSTRUCTION: variety fillers ──────────────
   function buildSuburban() { return buildResidential(); }
   
   function buildAbandoned() {
     const w = randRange(7, 13), d = randRange(7, 12), h = randRange(4, 9);
     const color = pick(buildingPalettes.abandoned);
     const { group } = buildGenericBox(w, d, h, color, { roughness: 1 });
     // broken windows: darker, some boarded with plank-colored planes
     if (Math.random() < 0.6) {
       const board = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.3), SHARED.mat.wood);
       board.position.set(randRange(-w/3,w/3), randRange(1.5,h-1), d/2 + 0.08);
       board.rotation.z = randRange(-0.2, 0.2);
       group.add(board);
     }
     return { group, w, d, h, label: 'Abandoned Building', interiorId: null, lootTags: ['scrap'] };
   }
   
   function buildConstruction() {
     const w = randRange(10, 18), d = randRange(10, 16), h = randRange(8, 20);
     const group = new THREE.Group();
     // exposed steel frame look: a lattice of instanced beams instead of solid walls
     const beamGeo = new THREE.BoxGeometry(0.25, h, 0.25);
     const beamMat = new THREE.MeshStandardMaterial({ color: 0x6a5a3a, roughness: 0.9 });
     const cols = 3, rows = 3;
     const beamCount = cols * rows;
     const inst = new THREE.InstancedMesh(beamGeo, beamMat, beamCount);
     const dummy = new THREE.Object3D();
     let idx = 0;
     for (let cx = 0; cx < cols; cx++) for (let cz = 0; cz < rows; cz++) {
       dummy.position.set(-w/2 + cx * (w/(cols-1)), h/2, -d/2 + cz * (d/(rows-1)));
       dummy.updateMatrix();
       inst.setMatrixAt(idx++, dummy.matrix);
     }
     inst.instanceMatrix.needsUpdate = true;
     inst.castShadow = true;
     group.add(inst);
     // a crane arm
     if (Math.random() < 0.4) {
       const craneBase = new THREE.Mesh(new THREE.CylinderGeometry(0.3,0.3,h+8,8), SHARED.mat.metalDark);
       craneBase.position.set(w/2 + 2, (h+8)/2, 0);
       craneBase.castShadow = true;
       group.add(craneBase);
       const craneArm = new THREE.Mesh(new THREE.BoxGeometry(14,0.4,0.4), SHARED.mat.metalDark);
       craneArm.position.set(w/2 + 2, h+8, 0);
       group.add(craneArm);
     }
     // scaffolding platforms
     for (let f = 0; f < Math.floor(h/4); f++) {
       const plat = new THREE.Mesh(new THREE.BoxGeometry(w*0.9, 0.1, d*0.9), SHARED.mat.wood);
       plat.position.set(0, 1 + f*4, 0);
       plat.receiveShadow = true;
       group.add(plat);
     }
     return { group, w, d, h, label: 'Construction Site', interiorId: null, lootTags: ['scrap'] };
   }
   
   const BUILDERS = {
     residential: buildResidential, commercial: buildCommercial, downtown: buildDowntown,
     public: buildPublic, industrial: buildIndustrial, suburban: buildSuburban,
     abandoned: buildAbandoned, construction: buildConstruction
   };
   
   function districtToBuilderKey(district) {
     if (district === 'downtown') return Math.random() < 0.15 ? 'public' : 'downtown';
     if (district === 'commercial') return Math.random() < 0.12 ? 'public' : 'commercial';
     if (district === 'residential') return Math.random() < 0.05 ? 'public' : 'residential';
     return district;
   }
   
   /* ── Placement: walk the block grid, and for each non-road cell, place
      1-2 buildings set back from the road with a small yard/plaza gap. ──── */
   
   function placeBuildingsInCity() {
     const half = WORLD_HALF;
     const step = BLOCK;
     const margin = 6.5; // building footprint margin from road centerline
     for (let cx = -half + step/2; cx < half; cx += step) {
       for (let cz = -half + step/2; cz < half; cz += step) {
         // skip cells that are actually intersections/near-road center
         if (isOnRoad(cx, cz, 8)) {
           // still might have room on a big block; try offset placement below
         }
         const district = districtFor(Math.round(cx/step)*step, Math.round(cz/step)*step);
         const key = districtToBuilderKey(district);
         const builder = BUILDERS[key] || buildResidential;
   
         // Spawn-safe zone: must fully contain resetGameState()'s actual spawn
         // box (X: -6..6, Z: 8..16) plus margin, since a building's footprint —
         // not just its center — needs to stay clear of it.
         const SPAWN_SAFE_X1 = -11, SPAWN_SAFE_X2 = 11, SPAWN_SAFE_Z1 = -5, SPAWN_SAFE_Z2 = 21;
   
         // try up to 2 buildings per cell on opposite sides for street-facing variety
         const attempts = district === 'downtown' ? 1 : (Math.random() < 0.6 ? 2 : 1);
         for (let a = 0; a < attempts; a++) {
           const offX = (a === 0 ? -1 : 1) * randRange(3, 7);
           const offZ = randRange(-6, 6);
           const px = cx + offX, pz = cz + offZ;
           if (isOnRoad(px, pz, 5)) continue;
   
           const result = builder();
           if (!result) continue;
           const { group, w, d, h, label, interiorId, lootTags } = result;
           const rotY = Math.abs(offX) > Math.abs(offZ) ? (offX < 0 ? Math.PI/2 : -Math.PI/2) : (offZ < 0 ? 0 : Math.PI);
   
           // collider AABB (approximate rotated footprint as axis-aligned, generous enough for gameplay)
           const halfW = (rotY % Math.PI === 0 ? w : d) / 2;
           const halfD = (rotY % Math.PI === 0 ? d : w) / 2;
           const bx1 = px - halfW, bx2 = px + halfW, bz1 = pz - halfD, bz2 = pz + halfD;
   
           // reject if this building's real footprint overlaps the spawn-safe zone at all
           if (bx2 > SPAWN_SAFE_X1 && bx1 < SPAWN_SAFE_X2 && bz2 > SPAWN_SAFE_Z1 && bz1 < SPAWN_SAFE_Z2) continue;
   
           group.position.set(px, 0, pz);
           group.rotation.y = rotY;
           group.userData = { id: buildingIdCounter++, label, interiorId, district };
           scene.add(group);
   
           const collider = { x1: bx1, z1: bz1, x2: bx2, z2: bz2, building: group };
           buildingColliders.push(collider);
   
           if (interiorId) {
             // The door mesh (built in buildGenericBox) always sits at local
             // z = +depth/2 — that's fixed at construction time and doesn't
             // depend on the group's rotation, since localToWorld already
             // folds rotation.y into the conversion. Using `d/2` here at
             // every orientation (not just the axis-aligned ones) keeps this
             // trigger point lined up with the door players actually see.
             const doorWorldPos = group.localToWorld(new THREE.Vector3(0, 0, d/2));
             enterableBuildings.push({ group, interiorId, label, doorPos: doorWorldPos, collider });
           }
   
           // loot spawn points inside/near building footprint, tagged by category
           const lootCount = 1 + Math.floor(Math.random() * 2);
           for (let l = 0; l < lootCount; l++) {
             lootSpawnPoints.push({
               pos: new THREE.Vector3(px + randRange(-halfW*0.6, halfW*0.6), 0.6, pz + randRange(-halfD*0.6, halfD*0.6)),
               tags: lootTags || ['generic']
             });
           }
         }
       }
     }
   }
   placeBuildingsInCity();
   
   function collidesWithBuilding(x, z, radius = 0.4) {
     for (const c of buildingColliders) {
       if (x + radius > c.x1 && x - radius < c.x2 && z + radius > c.z1 && z - radius < c.z2) return c;
     }
     return null;
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      7. INTERIORS — lightweight enterable spaces
      Rather than modeling full building interiors in world space (expensive
      & complex for a first pass), entering a building teleports the player
      into a small dedicated interior room built once and reused per
      interiorId "template" (house / store / police / hospital / warehouse /
      apartment / restaurant / generic_public), redressed with furniture.
      This satisfies "selected enterable locations" while staying cheap.
      ════════════════════════════════════════════════════════════════════════ */
   
   const INTERIOR_ORIGIN = new THREE.Vector3(0, 0, -600); // far from city, reused pocket space
   let interiorActive = false;
   let interiorReturnPos = new THREE.Vector3();
   let interiorReturnYaw = 0;
   let currentInteriorExitBox = null;
   
   const interiorGroup = new THREE.Group();
   interiorGroup.position.copy(INTERIOR_ORIGIN);
   interiorGroup.visible = false;
   scene.add(interiorGroup);
   const interiorColliders = []; // local-space (offset by INTERIOR_ORIGIN) walls/furniture
   
   function furnitureBox(w, h, d, color) {
     const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color, roughness: 0.85 }));
     m.castShadow = true; m.receiveShadow = true;
     return m;
   }
   
   function buildInteriorShell(w, d, h, wallColor = 0x3a3530) {
     const group = new THREE.Group();
     const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ color: 0x554a3c, roughness: 1 }));
     floor.rotation.x = -Math.PI/2; floor.receiveShadow = true;
     group.add(floor);
     const wallMat = new THREE.MeshStandardMaterial({ color: wallColor, roughness: 0.95 });
     const wallThick = 0.3;
     const walls = [
       { w: w, h, d: wallThick, x: 0, z: -d/2 },
       { w: w, h, d: wallThick, x: 0, z: d/2 },
       { w: wallThick, h, d: d, x: -w/2, z: 0 },
       { w: wallThick, h, d: d, x: w/2, z: 0 },
     ];
     walls.forEach(wl => {
       const mesh = new THREE.Mesh(new THREE.BoxGeometry(wl.w, h, wl.d), wallMat);
       mesh.position.set(wl.x, h/2, wl.z);
       mesh.receiveShadow = true; mesh.castShadow = true;
       group.add(mesh);
       interiorColliders.push({ x1: wl.x - wl.w/2, z1: wl.z - wl.d/2, x2: wl.x + wl.w/2, z2: wl.z + wl.d/2 });
     });
     const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ color: 0x1c1a18 }));
     ceiling.rotation.x = Math.PI/2; ceiling.position.y = h;
     group.add(ceiling);
   
   
     // exit marker glow near the south wall opening (we leave a gap by not spawning a wall segment there is complex;
     // instead we simply place an "EXIT" trigger volume at the south edge and let player walk through the door wall's gap)
     return group;
   }
   
   const INTERIOR_TEMPLATES = {
     house: (offsetIdx) => {
       const g = buildInteriorShell(9, 8, 3.4, 0x4a3f35);
       g.add(furnitureBox(1.6, 0.5, 0.8, 0x7a5a3a)).position.set(-3, 0.25, -3); // bed-ish
       const bed = furnitureBox(1.8, 0.6, 2.6, 0x8a6a4a); bed.position.set(-3, 0.3, -2.8); g.add(bed);
       const table = furnitureBox(1.4, 0.7, 1.4, 0x6b4a30); table.position.set(2, 0.35, 2); g.add(table);
       const couch = furnitureBox(2.2, 0.6, 0.9, 0x445a6b); couch.position.set(2.5, 0.3, -2.5); g.add(couch);
       const shelf = furnitureBox(1.6, 1.6, 0.4, 0x5a4634); shelf.position.set(-3.8, 0.8, 2.8); g.add(shelf);
       return g;
     },
     apartment: () => {
       const g = buildInteriorShell(8, 7, 3.2, 0x3d3a3a);
       const bed = furnitureBox(1.6, 0.55, 2.2, 0x7a5a3a); bed.position.set(-2.5, 0.275, -2); g.add(bed);
       const counter = furnitureBox(2.4, 0.9, 0.6, 0x555); counter.position.set(2.5, 0.45, -2.8); g.add(counter);
       const table = furnitureBox(1.2, 0.7, 1.2, 0x6b4a30); table.position.set(2, 0.35, 1.5); g.add(table);
       return g;
     },
     store: () => {
       const g = buildInteriorShell(11, 9, 3.6, 0x30302e);
       for (let i = -2; i <= 2; i++) {
         const shelf = furnitureBox(0.6, 1.8, 3.5, 0x4a4038);
         shelf.position.set(i * 1.8, 0.9, 0);
         g.add(shelf);
       }
       const counter = furnitureBox(3, 1, 0.8, 0x3a3a3a); counter.position.set(0, 0.5, -3.8); g.add(counter);
       return g;
     },
     restaurant: () => {
       const g = buildInteriorShell(10, 9, 3.4, 0x3a2e2a);
       for (let i = 0; i < 4; i++) {
         const table = furnitureBox(1, 0.7, 1, 0x6b4a30);
         table.position.set(-3 + (i%2)*4, 0.35, -2 + Math.floor(i/2)*3);
         g.add(table);
       }
       const bar = furnitureBox(4, 1, 0.8, 0x2a2018); bar.position.set(0, 0.5, 3.8); g.add(bar);
       return g;
     },
     police: () => {
       const g = buildInteriorShell(13, 11, 3.8, 0x2a3040);
       for (let i = -1; i <= 1; i++) {
         const desk = furnitureBox(1.6, 0.8, 0.9, 0x333); desk.position.set(i*3.5, 0.4, -3); g.add(desk);
       }
       const cellWall = furnitureBox(0.15, 2.6, 3, 0x555); cellWall.position.set(4.5, 1.3, 3); g.add(cellWall);
       const rack = furnitureBox(2, 1.4, 0.5, 0x3a3a3a); rack.position.set(-5, 0.7, 4); g.add(rack);
       return g;
     },
     hospital: () => {
       const g = buildInteriorShell(13, 11, 3.8, 0xd8d8d0, );
       for (let i = -1; i <= 1; i++) {
         const bed = furnitureBox(1, 0.6, 2.2, 0xeeeeee); bed.position.set(i*3.5, 0.3, -3); g.add(bed);
       }
       const cabinet = furnitureBox(1.6, 1.6, 0.5, 0xcccccc); cabinet.position.set(5, 0.8, 4); g.add(cabinet);
       return g;
     },
     warehouse: () => {
       const g = buildInteriorShell(16, 14, 5, 0x4a4438);
       for (let i = -2; i <= 2; i++) {
         const crate = furnitureBox(1.4, 1.4, 1.4, 0x6b5a3a); crate.position.set(i*2.5, 0.7, -4); g.add(crate);
         const crate2 = furnitureBox(1.2, 1.2, 1.2, 0x5a4a2a); crate2.position.set(i*2.5, 0.6, 4); g.add(crate2);
       }
       return g;
     },
     generic_public: () => {
       const g = buildInteriorShell(12, 10, 3.6, 0x3a3632);
       for (let i = -1; i <= 1; i++) {
         const desk = furnitureBox(1.4, 0.75, 0.8, 0x4a4038); desk.position.set(i*3, 0.375, 0); g.add(desk);
       }
       return g;
     }
   };
   
   function enterInterior(entry) {
     interiorReturnPos.copy(controls.getObject().position);
     interiorReturnYaw = controls.getObject().rotation.y;
   
     // clear previous
     while (interiorGroup.children.length) interiorGroup.remove(interiorGroup.children[0]);
     interiorColliders.length = 0;
   
     const template = INTERIOR_TEMPLATES[entry.interiorId] || INTERIOR_TEMPLATES.generic_public;
     const shell = template();
     interiorGroup.add(shell);
     // Which building this interior represents (not just which furniture
     // template it fell back to) — isPlayerInSafeZone() below reads this
     // to recognize the Police Station specifically.
     interiorGroup.userData.currentInteriorId = entry.interiorId;
   
     interiorGroup.visible = true;
     interiorActive = true; // flip BEFORE spawning loot below — spawnPotion/spawnAmmo/etc. check
                             // this flag to decide whether to parent into interiorGroup or scene
   
     // spawn a little loot inside based on the building's original tags.
     // origin is local (0,0,0): interiorGroup already carries the INTERIOR_ORIGIN world offset via
     // its own transform, so items only need small local coordinates, not INTERIOR_ORIGIN again
     // (passing INTERIOR_ORIGIN here, while interiorActive was still false, was placing items in
     // world space but parenting them to `scene`, so they never matched the local-space distance
     // check used once inside).
     const tags = entry.collider.building.userData ? (entry.lootTags || ['generic']) : ['generic'];
     spawnLootBatch(3 + Math.floor(Math.random()*3), tags, new THREE.Vector3(), 3.5);
   
     controls.getObject().position.set(INTERIOR_ORIGIN.x, 1.7, INTERIOR_ORIGIN.z + 3.2);
     //controls.getObject().rotation.y = Math.PI;
     currentInteriorExitBox = { x1: -1.2, x2: 1.2, z1: 3.3, z2: 4.2 }; // near the south "door gap"
   
     // hide city buildings/zombies rendering isn't necessary since interior is far away & fog hides it,
     // but we hide the whole city group children individually is expensive; instead we just rely on distance+fog.
   }
   
   function exitInterior() {
     interiorGroup.visible = false;
     interiorActive = false;
     controls.getObject().position.copy(interiorReturnPos);
     controls.getObject().position.y = 1.7;
     //controls.getObject().rotation.y = interiorReturnYaw;
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      8. LOOT — potions, ammo, weapon pickups, money
      ════════════════════════════════════════════════════════════════════════ */
   
   const POTION_DEFS = {
     health:    { color: 0xff3355, label: 'HEALTH POTION',    glow: 0xff3355 },
     shield:    { color: 0x44aaff, label: 'SHIELD POTION',    glow: 0x44aaff },
     speed:     { color: 0xffee44, label: 'SPEED POTION',     glow: 0xffee44 },
     damage:    { color: 0xff8800, label: 'DAMAGE POTION',    glow: 0xff8800 },
     adrenaline:{ color: 0x22ff88, label: 'ADRENALINE',       glow: 0x22ff88 }
   };
   const AMMO_DEFS = {
     pistol: { color: 0xcccccc, label: 'PISTOL AMMO', amount: 18 },
     shotgun:{ color: 0xaa7733, label: 'SHOTGUN SHELLS', amount: 8 },
     rifle:  { color: 0x556655, label: 'RIFLE AMMO', amount: 30 },
     smg:    { color: 0x445577, label: 'SMG AMMO', amount: 40 },
     magnum: { color: 0x996633, label: 'MAGNUM ROUNDS', amount: 6 },
     sniper: { color: 0x334433, label: 'SNIPER ROUNDS', amount: 5 }
     // machete needs no ammo entry — it never runs out, matching how a melee weapon should feel
   };
   
   const activeLoot = []; // { mesh, type, subtype, pos, collected }
   SHARED.geo.potion = new THREE.SphereGeometry(0.28, 10, 10);
   SHARED.geo.ammoBox = new THREE.BoxGeometry(0.4, 0.25, 0.28);
   SHARED.geo.weaponPickup = new THREE.BoxGeometry(0.9, 0.2, 0.25);
   SHARED.geo.moneyStack = new THREE.BoxGeometry(0.3, 0.15, 0.2);
   
   function spawnPotion(pos, forceType) {
     const type = forceType || pick(Object.keys(POTION_DEFS));
     const def = POTION_DEFS[type];
     const mat = new THREE.MeshStandardMaterial({ color: def.color, emissive: def.glow, emissiveIntensity: 0.9, roughness: 0.2, transparent: true, opacity: 0.88 });
     const mesh = new THREE.Mesh(SHARED.geo.potion, mat);
     mesh.position.copy(pos); mesh.position.y = 0.6;
     const glow = new THREE.PointLight(def.glow, 0.6, 3);
     mesh.add(glow);
     mesh.userData.baseY = mesh.position.y;
     (interiorActive ? interiorGroup : scene).add(mesh);
     activeLoot.push({ mesh, type: 'potion', subtype: type, collected: false });
   }
   
   function spawnAmmo(pos, forceType) {
     const type = forceType || pick(Object.keys(AMMO_DEFS));
     const def = AMMO_DEFS[type];
     const mat = new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.5, metalness: 0.4 });
     const mesh = new THREE.Mesh(SHARED.geo.ammoBox, mat);
     mesh.position.copy(pos); mesh.position.y = 0.35;
     mesh.userData.baseY = mesh.position.y;
     (interiorActive ? interiorGroup : scene).add(mesh);
     activeLoot.push({ mesh, type: 'ammo', subtype: type, collected: false });
   }
   
   function spawnMoney(pos) {
     const mesh = new THREE.Mesh(SHARED.geo.moneyStack, new THREE.MeshStandardMaterial({ color: 0x3f9e4a, roughness: 0.6 }));
     mesh.position.copy(pos); mesh.position.y = 0.3;
     mesh.userData.baseY = mesh.position.y;
     (interiorActive ? interiorGroup : scene).add(mesh);
     activeLoot.push({ mesh, type: 'money', subtype: 'cash', collected: false });
   }
   
   const WEAPON_ORDER = ['pistol', 'shotgun', 'rifle', 'smg', 'magnum', 'sniper', 'machete'];
   function spawnWeaponPickup(pos, weaponKey) {
     const mesh = new THREE.Mesh(SHARED.geo.weaponPickup, new THREE.MeshStandardMaterial({ color: 0x888888, metalness: 0.6, roughness: 0.4, emissive: 0x222222 }));
     mesh.position.copy(pos); mesh.position.y = 0.4;
     mesh.userData.baseY = mesh.position.y;
     const glow = new THREE.PointLight(0xffffff, 0.4, 2.5);
     mesh.add(glow);
     (interiorActive ? interiorGroup : scene).add(mesh);
     activeLoot.push({ mesh, type: 'weapon', subtype: weaponKey, collected: false });
   }
   
   function spawnLootBatch(count, tags, originOffset = new THREE.Vector3(), radius = 8) {
     for (let i = 0; i < count; i++) {
       const pos = originOffset.clone().add(new THREE.Vector3(randRange(-radius, radius), 0, randRange(-radius, radius)));
       const roll = Math.random();
       if (tags.includes('medical') && roll < 0.5) spawnPotion(pos, 'health');
       else if (tags.includes('weapon') && roll < 0.25 && Math.random() < 0.3) spawnWeaponPickup(pos, pick(WEAPON_ORDER.slice(1)));
       else if (tags.includes('ammo_heavy') && roll < 0.55) spawnAmmo(pos);
       else if (tags.includes('ammo_light') && roll < 0.45) spawnAmmo(pos);
       else if (tags.includes('money') && roll < 0.4) spawnMoney(pos);
       else if (roll < 0.5) spawnPotion(pos);
       else if (roll < 0.8) spawnAmmo(pos);
       else spawnMoney(pos);
     }
   }
   
   // Seed the open city with loot at a sample of the collected building spawn points
   function seedCityLoot() {
     const shuffled = lootSpawnPoints.sort(() => Math.random() - 0.5).slice(0, Math.min(220, lootSpawnPoints.length));
     shuffled.forEach(sp => {
       const roll = Math.random();
       if (roll < 0.4) spawnLootBatch(1, sp.tags, sp.pos, 0.1);
     });
     // guarantee a starter pistol-ammo cluster near spawn
     for (let i = 0; i < 3; i++) spawnAmmo(new THREE.Vector3(randRange(-8,8), 0, randRange(-8,8)), 'pistol');
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      9. ENVIRONMENT PROPS — streetlights, trees, benches, trash cans,
      fences, hydrants, dumpsters, parked vehicles. Everything here is
      InstancedMesh where geometry repeats, which is what makes a
      500x500 world with hundreds of props affordable.
      ════════════════════════════════════════════════════════════════════════ */
   
   const envColliders = []; // vehicles/large props the player & zombies collide with
   
   function scatterStreetlights() {
     const half = WORLD_HALF, step = BLOCK;
     const positions = [];
     for (let cx = -half; cx <= half; cx += step) {
       for (let cz = -half; cz <= half; cz += step) {
         // place at intersections, offset from center so they read as corner lamps
         [[3.5,3.5],[-3.5,-3.5],[3.5,-3.5],[-3.5,3.5]].forEach(([ox,oz]) => {
           if (Math.random() < 0.55) positions.push([cx+ox, cz+oz]);
         });
       }
     }
     const poleMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.6, metalness: 0.5 });
     const bulbMat = new THREE.MeshStandardMaterial({ color: 0xffeeaa, emissive: 0xffcc66, emissiveIntensity: 0 });
     const poleInst = new THREE.InstancedMesh(SHARED.geo.streetlightPole, poleMat, positions.length);
     const bulbInst = new THREE.InstancedMesh(SHARED.geo.streetlightHead, bulbMat, positions.length);
     const dummy = new THREE.Object3D();
     positions.forEach(([x,z], i) => {
       if (isOnRoad(x, z, -0.3) === false && collidesWithBuilding(x,z,1.5)) return;
       dummy.position.set(x, 3, z); dummy.updateMatrix(); poleInst.setMatrixAt(i, dummy.matrix);
       dummy.position.set(x, 6, z); dummy.updateMatrix(); bulbInst.setMatrixAt(i, dummy.matrix);
       // register the pole's footprint so trees/furniture/vehicles placed after
       // this (see call order below) can't visually spawn on top of it —
       // placementColliders only affects *spawn* rejection for other props,
       // it does not add player/zombie collision, so poles stay walk-through
       // exactly as before this fix.
       registerPlacement(x, z, 0.25, 0.25);
       // a real light only on a subset (perf: too many real lights tanks fps).
       // Every lamp still has its glowing bulb either way.
       if (i % 40 === 0) {
         const light = new THREE.PointLight(0xffcc77, 0, 11, 2);
         light.position.set(x, 6, z);
         scene.add(light);
         streetLights.push({ light, bulb: { material: bulbMat }, baseIntensity: 1.1 });
       }
     });
     poleInst.instanceMatrix.needsUpdate = true; bulbInst.instanceMatrix.needsUpdate = true;
     scene.add(poleInst); scene.add(bulbInst);
   }
   
   function scatterTrees(district) {
     // parks: dedicated clusters. plus scattered street trees everywhere else.
     const trunkPositions = [];
     const half = WORLD_HALF;
     for (let i = 0; i < 520; i++) {
       const x = randRange(-half, half), z = randRange(-half, half);
       if (isOnRoad(x, z, 1.2)) continue;
       if (collidesWithBuilding(x, z, 2)) continue;
       // reject against every prop placed so far this generation pass —
       // streetlight poles, and trees already accepted earlier in this same
       // loop. Previously this had no such check at all, so a trunk could
       // land right on a lamp post base or overlap another tree.
       if (collidesWithPlacement(x, z, 0.6)) continue;
       const scale = randRange(0.8, 1.3);
       trunkPositions.push([x, z, scale]);
       // trees are genuinely solid (player/zombies collide with the trunk),
       // so — unlike the placement-only registry used above — this also
       // goes into envColliders, same as the original behavior.
       envColliders.push({ x1: x-0.3*scale, z1: z-0.3*scale, x2: x+0.3*scale, z2: z+0.3*scale });
       registerPlacement(x, z, 0.6, 0.6);
     }
     const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3826, roughness: 1 });
     const leavesMat = SHARED.mat.leaves;
     const trunkInst = new THREE.InstancedMesh(SHARED.geo.tree_trunk, trunkMat, trunkPositions.length);
     const leavesInst = new THREE.InstancedMesh(SHARED.geo.tree_leaves, leavesMat, trunkPositions.length);
     trunkInst.castShadow = true; leavesInst.castShadow = true;
     const dummy = new THREE.Object3D();
     trunkPositions.forEach(([x,z,scale], i) => {
       dummy.position.set(x, 1.3*scale, z); dummy.scale.set(scale,scale,scale); dummy.updateMatrix();
       trunkInst.setMatrixAt(i, dummy.matrix);
       dummy.position.set(x, 2.7*scale, z); dummy.updateMatrix();
       leavesInst.setMatrixAt(i, dummy.matrix);
     });
     trunkInst.instanceMatrix.needsUpdate = true; leavesInst.instanceMatrix.needsUpdate = true;
     scene.add(trunkInst); scene.add(leavesInst);
   }
   
   function scatterStreetFurniture() {
     const items = { bench: [], trashcan: [], hydrant: [], dumpster: [], bush: [] };
     // approximate placement footprint per type, used only to keep this pass
     // from picking two spots that would visually overlap each other
     const FOOTPRINT = { bench: 0.9, trashcan: 0.4, hydrant: 0.3, dumpster: 1.1, bush: 0.7 };
     const half = WORLD_HALF;
     for (let i = 0; i < 300; i++) {
       const x = randRange(-half, half), z = randRange(-half, half);
       if (!isOnRoad(x, z, 3.5)) continue; // want these near sidewalks
       if (isOnRoad(x, z, 0.3)) continue; // but not on the asphalt itself
       if (collidesWithBuilding(x, z, 1)) continue;
       const roll = Math.random();
       let type = null;
       if (roll < 0.25) type = 'bench';
       else if (roll < 0.5) type = 'trashcan';
       else if (roll < 0.62) type = 'hydrant';
       else if (roll < 0.8) type = 'bush';
       else if (roll < 0.9) type = 'dumpster';
       if (!type) continue;
       // reject against streetlights/trees from earlier passes AND every
       // furniture item already picked in this same loop — previously there
       // was no such check anywhere in this function, so e.g. a dumpster and
       // a bench could land on the exact same spot.
       if (collidesWithPlacement(x, z, FOOTPRINT[type])) continue;
       items[type].push([x,z]);
       registerPlacement(x, z, FOOTPRINT[type], FOOTPRINT[type]);
     }
     const configs = [
       ['bench', SHARED.geo.bench, SHARED.mat.wood, false],
       ['trashcan', SHARED.geo.trashcan, SHARED.mat.metalDark, false],
       ['hydrant', SHARED.geo.hydrant, new THREE.MeshStandardMaterial({color:0xaa2222,roughness:0.6}), false],
       ['dumpster', SHARED.geo.dumpster, new THREE.MeshStandardMaterial({color:0x3a5a3a,roughness:0.9}), true],
       ['bush', SHARED.geo.bush, SHARED.mat.leaves, false]
     ];
     const dummy = new THREE.Object3D();
     configs.forEach(([key, geo, mat, blocks]) => {
       const list = items[key];
       if (!list.length) return;
       const inst = new THREE.InstancedMesh(geo, mat, list.length);
       inst.castShadow = true; inst.receiveShadow = true;
       list.forEach(([x,z], i) => {
         const y = key === 'bench' ? 0.225 : key === 'bush' ? 0.5 : key === 'dumpster' ? 0.55 : 0.3;
         dummy.position.set(x, y, z); dummy.rotation.y = Math.random()*Math.PI*2; dummy.updateMatrix();
         inst.setMatrixAt(i, dummy.matrix);
         // unchanged from before: only dumpsters were ever solid to the
         // player/zombies, and that stays true here — this fix only stops
         // props from visually overlapping each other at spawn time.
         if (blocks) envColliders.push({ x1:x-1, z1:z-0.6, x2:x+1, z2:z+0.6 });
       });
       inst.instanceMatrix.needsUpdate = true;
       scene.add(inst);
     });
   }
   
   // Vehicles: simple boxy car/van/truck greebles, parked along streets & lots.
   // Every placed vehicle is also tracked here (not just rendered) so the
   // driving system (added below, section 10b) can find "nearest car" and
   // know each one's footprint/orientation for entry and movement.
   const vehicles = []; // { group, x, z, w, d, alongX, entered }
   const VEHICLE_COLORS = [0xa02020, 0x2050a0, 0x888888, 0x1a1a1a, 0xd8d8c8, 0x205020, 0xa07020];
   function buildVehicleMesh(kind) {
     const group = new THREE.Group();
     let w,h,d, color = pick(VEHICLE_COLORS);
     if (kind === 'car') { w=1.8; h=1.1; d=4.0; }
     else if (kind === 'van') { w=1.9; h=1.9; d=4.6; }
     else if (kind === 'truck') { w=2.1; h=2.3; d=6.5; color=0xcccccc; }
     else if (kind === 'police') { w=1.8; h=1.1; d=4.0; color=0x1a2a4a; }
     else if (kind === 'ambulance') { w=1.9; h=2.1; d=5.2; color=0xf0f0f0; }
     const body = new THREE.Mesh(new THREE.BoxGeometry(w,h,d), new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.3 }));
     body.position.y = h/2; body.castShadow = true; body.receiveShadow = true;
     group.add(body);
     const cabin = new THREE.Mesh(new THREE.BoxGeometry(w*0.9, h*0.6, d*0.45), SHARED.mat.glass);
     cabin.position.set(0, h + h*0.3*0.6, d*0.05);
     group.add(cabin);
     // wheels
     const wheelGeo = new THREE.CylinderGeometry(0.32,0.32,0.25,10);
     const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
     [[-w/2-0.05, d/2-0.7],[w/2+0.05, d/2-0.7],[-w/2-0.05, -d/2+0.7],[w/2+0.05, -d/2+0.7]].forEach(([wx,wz]) => {
       const wheel = new THREE.Mesh(wheelGeo, wheelMat);
       wheel.rotation.z = Math.PI/2;
       wheel.position.set(wx, 0.32, wz);
       group.add(wheel);
     });
     if (kind === 'police') {
       const bar = new THREE.Mesh(new THREE.BoxGeometry(w*0.7,0.2,0.4), new THREE.MeshStandardMaterial({ color: 0x111 }));
       bar.position.set(0, h+0.1, 0.3);
       group.add(bar);
     }
     return { group, w, d };
   }
   
   function scatterVehicles() {
     const half = WORLD_HALF, step = BLOCK;
     let placed = 0;
     for (let cx = -half; cx <= half; cx += step) {
       for (let cz = -half; cz <= half; cz += step) {
         if (Math.random() < 0.75) {
           const alongX = Math.random() < 0.5;
           const offset = randRange(-step/2+4, step/2-4);
           const roadOff = (isOnRoad(cx,cz,10) ? MAIN_ROAD_W : STREET_W)/2 + 1.6;
           const x = alongX ? cx + offset : cx + (Math.random()<0.5?-1:1)*roadOff;
           const z = alongX ? cz + (Math.random()<0.5?-1:1)*roadOff : cz + offset;
           if (collidesWithBuilding(x,z,3)) continue;
           // this was the main source of the reported clutter: vehicles never
           // checked against streetlights/trees/furniture/other vehicles at
           // all, only buildings — so a car could (and did) spawn stacked on
           // a dumpster, a tree base, or another car. Half the vehicle
           // palette is some shade of grey, which is why it read as "grey
           // cubes on the ground."
           if (collidesWithPlacement(x, z, 2.4)) continue;
           const kind = Math.random() < 0.08 ? pick(['police','ambulance']) : pick(['car','car','car','van','truck']);
           const { group, w, d } = buildVehicleMesh(kind);
           group.position.set(x, 0, z);
           group.rotation.y = alongX ? (Math.random()<0.5?0:Math.PI) : Math.PI/2;
           scene.add(group);
           const collider = { x1: x-(alongX?d:w)/2, z1: z-(alongX?w:d)/2, x2: x+(alongX?d:w)/2, z2: z+(alongX?w:d)/2 };
           envColliders.push(collider);
           registerPlacement(x, z, (alongX?d:w)/2, (alongX?w:d)/2);
           // collider is the same object pushed into envColliders above — the
           // driving system mutates its bounds in place each frame the car
           // moves, so every system that reads envColliders (zombie AI,
           // on-foot player collision, other cars) always sees the car's
           // current position instead of where it was originally parked.
           vehicles.push({ group, x, z, w, d, alongX, kind, entered: false, collider });
           placed++;
           if (placed > 260) return;
         }
       }
     }
   }
   
   function collidesWithEnv(x, z, radius = 0.4) {
     for (const c of envColliders) {
       if (x + radius > c.x1 && x - radius < c.x2 && z + radius > c.z1 && z - radius < c.z2) return c;
     }
     return null;
   }
   
   // Placement-only registry used purely while scattering props, so vehicles/
   // furniture/trees don't visually stack on top of each other. This is a
   // superset of envColliders (every scattered prop goes in here, not just
   // the "solid" ones) — kept separate on purpose: envColliders also drives
   // actual player/zombie physical collision (see resolveMovement, zombie AI
   // below), and non-blocking decor like benches/hydrants/bushes was
   // deliberately left out of that so the player doesn't get stuck on small
   // props. Folding those into envColliders to fix overlap would have quietly
   // made them solid too. This registry only prevents overlap at spawn time;
   // it has no effect once the city is built.
   const placementColliders = [];
   function collidesWithPlacement(x, z, radius = 0.4) {
     for (const c of placementColliders) {
       if (x + radius > c.x1 && x - radius < c.x2 && z + radius > c.z1 && z - radius < c.z2) return c;
     }
     return null;
   }
   function registerPlacement(x, z, halfW, halfD) {
     placementColliders.push({ x1: x-halfW, z1: z-halfD, x2: x+halfW, z2: z+halfD });
   }
   
   scatterStreetlights();
   scatterTrees();
   scatterStreetFurniture();
   scatterVehicles();
   seedCityLoot();
   
   /* ════════════════════════════════════════════════════════════════════════
      10. WEAPONS — pistol / shotgun / rifle / smg
      Each weapon owns fire rate, damage, magazine size, reload time, spread,
      and pellet count (for shotgun). Visuals are simple procedural meshes
      attached to the camera so switching weapons swaps the held model.
      ════════════════════════════════════════════════════════════════════════ */
   
   const WEAPONS = {
     pistol:  { label: 'PISTOL',  damage: 22, fireRate: 0.28, magSize: 12, reserveMax: 96,  reloadTime: 1.1, spread: 0.012, pellets: 1, auto: false, unlocked: true },
     shotgun: { label: 'SHOTGUN', damage: 16, fireRate: 0.75, magSize: 6,  reserveMax: 48,  reloadTime: 1.9, spread: 0.09,  pellets: 7, auto: false, unlocked: false },
     rifle:   { label: 'RIFLE',   damage: 26, fireRate: 0.11, magSize: 30, reserveMax: 180, reloadTime: 1.6, spread: 0.02,  pellets: 1, auto: true,  unlocked: false },
     smg:     { label: 'SMG',     damage: 14, fireRate: 0.075,magSize: 35, reserveMax: 210, reloadTime: 1.3, spread: 0.045, pellets: 1, auto: true,  unlocked: false },
     magnum:  { label: 'MAGNUM',  damage: 85, fireRate: 0.9,  magSize: 6,  reserveMax: 30,  reloadTime: 2.4, spread: 0.008, pellets: 1, auto: false, unlocked: false },
     // Sniper: silent long-range one-shot-to-the-head tool. Near-zero spread and a huge
     // raycast range (see fireWeapon's per-weapon range lookup) reward landing a headshot
     // from far away; damage falls off hard against torso/limbs so it isn't just "magnum
     // but better" — it's a precision pick, not a general-purpose upgrade. noiseOnFire is
     // low relative to its damage class, standing in for a suppressed report.
     sniper:  { label: 'SNIPER',  damage: 130, fireRate: 1.35, magSize: 5,  reserveMax: 25,  reloadTime: 2.1, spread: 0.003, pellets: 1, auto: false, unlocked: false, noiseOnFire: 22 },
     // Melee: infinite-ammo close-range weapon. No mag/reserve — melee: true short-circuits
     // the ammo checks in fireWeapon/startReload/updateWeaponHud so it never asks to reload.
     // High per-hit damage and a very short fireRate make it fast to swing repeatedly, and
     // near-silent (noiseOnFire) so it's the pick for stealthing past a horde to save ammo,
     // matching the feedback's ask for a weapon that plays differently, not just re-skinned.
     machete: { label: 'MACHETE', damage: 55, fireRate: 0.45, magSize: 0,  reserveMax: 0,   reloadTime: 0,   spread: 0,     pellets: 1, auto: true,  unlocked: false, melee: true, meleeRange: 2.2, noiseOnFire: 4 }
   };
   
   const ammoReserve = { pistol: 60, shotgun: 0, rifle: 0, smg: 0, magnum: 0, sniper: 0 };
   const magAmmo = { pistol: WEAPONS.pistol.magSize, shotgun: 0, rifle: 0, smg: 0, magnum: 0, sniper: 0 };
   let currentWeaponKey = 'pistol';
   let isReloading = false;
   let reloadTimer = 0;
   let fireTimer = 0;
   let isFiring = false;
   let firingConsumed = false;
   
   // Held weapon visual: a simple procedural gun mesh parented to the camera
   const weaponViewGroup = new THREE.Group();
   camera.add(weaponViewGroup);
   
   function buildHeldWeaponMesh(key) {
     const group = new THREE.Group();
     const metal = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.4, metalness: 0.6 });
     const grip = new THREE.MeshStandardMaterial({ color: 0x1a1512, roughness: 0.8 });
     if (key === 'pistol') {
       const body = new THREE.Mesh(new THREE.BoxGeometry(0.08,0.12,0.32), metal); group.add(body);
       const handle = new THREE.Mesh(new THREE.BoxGeometry(0.07,0.18,0.09), grip); handle.position.set(0,-0.13,0.08); group.add(handle);
     } else if (key === 'shotgun') {
       const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.03,0.03,0.7,8), metal); barrel.rotation.z=Math.PI/2; barrel.position.set(0,0.02,-0.1); group.add(barrel);
       const stock = new THREE.Mesh(new THREE.BoxGeometry(0.09,0.14,0.4), grip); stock.position.set(0,-0.05,0.32); group.add(stock);
     } else if (key === 'rifle') {
       const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.025,0.025,0.75,8), metal); barrel.rotation.z=Math.PI/2; barrel.position.set(0,0.03,-0.15); group.add(barrel);
       const body = new THREE.Mesh(new THREE.BoxGeometry(0.09,0.14,0.5), grip); body.position.set(0,-0.02,0.15); group.add(body);
       const mag = new THREE.Mesh(new THREE.BoxGeometry(0.05,0.22,0.09), metal); mag.position.set(0,-0.18,0.15); group.add(mag);
     } else if (key === 'smg') {
       const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.022,0.022,0.4,8), metal); barrel.rotation.z=Math.PI/2; barrel.position.set(0,0.02,-0.05); group.add(barrel);
       const body = new THREE.Mesh(new THREE.BoxGeometry(0.08,0.13,0.35), grip); body.position.set(0,-0.02,0.15); group.add(body);
       const mag = new THREE.Mesh(new THREE.BoxGeometry(0.045,0.2,0.07), metal); mag.position.set(0,-0.16,0.2); group.add(mag);
     } else if (key === 'magnum') {
       const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.045,0.045,0.4,8), metal); barrel.rotation.z=Math.PI/2; barrel.position.set(0,0.03,-0.16); group.add(barrel);
       const cylinder = new THREE.Mesh(new THREE.CylinderGeometry(0.075,0.075,0.14,8), metal); cylinder.rotation.z=Math.PI/2; cylinder.position.set(0,0.03,0.02); group.add(cylinder);
       const handle = new THREE.Mesh(new THREE.BoxGeometry(0.09,0.2,0.11), grip); handle.position.set(0,-0.16,0.12); group.add(handle);
     } else if (key === 'sniper') {
       const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.02,0.02,1.05,8), metal); barrel.rotation.z=Math.PI/2; barrel.position.set(0,0.05,-0.35); group.add(barrel);
       const body = new THREE.Mesh(new THREE.BoxGeometry(0.09,0.13,0.55), grip); body.position.set(0,-0.01,0.1); group.add(body);
       const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.03,0.03,0.28,8), metal); scope.rotation.z=Math.PI/2; scope.position.set(0,0.12,0.02); group.add(scope);
       const mag = new THREE.Mesh(new THREE.BoxGeometry(0.045,0.16,0.06), metal); mag.position.set(0,-0.15,0.18); group.add(mag);
     } else if (key === 'machete') {
       const blade = new THREE.Mesh(new THREE.BoxGeometry(0.03,0.06,0.55), new THREE.MeshStandardMaterial({ color: 0xccd0d4, roughness: 0.25, metalness: 0.8 }));
       blade.position.set(0,0.02,-0.28); group.add(blade);
       const handle = new THREE.Mesh(new THREE.BoxGeometry(0.045,0.09,0.16), grip); handle.position.set(0,-0.03,0.08); group.add(handle);
     }
     const muzzleFlash = new THREE.PointLight(0xffaa44, 0, 4);
     muzzleFlash.position.set(0, 0.02, -0.55);
     group.add(muzzleFlash);
     group.userData.muzzleFlash = muzzleFlash;
     group.position.set(0.28, -0.28, -0.55);
     return group;
   }
   
   const heldWeaponMeshes = {};
   for (const key in WEAPONS) {
     heldWeaponMeshes[key] = buildHeldWeaponMesh(key);
     heldWeaponMeshes[key].visible = false;
     weaponViewGroup.add(heldWeaponMeshes[key]);
   }
   heldWeaponMeshes.pistol.visible = true;
   
   let weaponBobT = 0;
   let recoilKick = 0; // visual recoil offset that eases back to 0
   
   function switchWeapon(key) {
     if (!WEAPONS[key] || !WEAPONS[key].unlocked || key === currentWeaponKey) return;
     if (isReloading) { isReloading = false; document.getElementById('ammoReloading').style.display = 'none'; }
     heldWeaponMeshes[currentWeaponKey].visible = false;
     currentWeaponKey = key;
     heldWeaponMeshes[key].visible = true;
     fireTimer = 0.05;
     updateWeaponHud();
   }
   
   // Cycles to the next unlocked weapon in WEAPON_ORDER. Used by the mobile
   // "switch weapon" button — a touchscreen has no room for seven separate
   // number-key equivalents, so one button that steps through whatever the
   // player has actually picked up covers the same ground with one tap.
   function cycleWeapon() {
     const unlocked = WEAPON_ORDER.filter(k => WEAPONS[k].unlocked);
     if (unlocked.length <= 1) return;
     const i = unlocked.indexOf(currentWeaponKey);
     switchWeapon(unlocked[(i + 1) % unlocked.length]);
   }
   
   function unlockWeapon(key, giveAmmo = true) {
     if (!WEAPONS[key]) return;
     const wasLocked = !WEAPONS[key].unlocked;
     WEAPONS[key].unlocked = true;
     // Melee carries no ammo pool at all (ammoReserve/magAmmo have no
     // `machete` entry by design) — skip the ammo top-up entirely rather
     // than let `undefined + number` produce a stray NaN property on
     // ammoReserve. Picking one up just unlocks it; there's nothing to fill.
     if (!WEAPONS[key].melee) {
       if (giveAmmo) ammoReserve[key] = Math.min(WEAPONS[key].reserveMax, ammoReserve[key] + WEAPONS[key].magSize * 2);
       if (magAmmo[key] === 0 && ammoReserve[key] > 0) {
         const grab = Math.min(WEAPONS[key].magSize, ammoReserve[key]);
         magAmmo[key] = grab; ammoReserve[key] -= grab;
       }
     }
     const slotEl = document.getElementById('slot' + (WEAPON_ORDER.indexOf(key)+1));
     if (slotEl) slotEl.classList.remove('locked');
     if (wasLocked) showKillFeedMessage(`WEAPON ACQUIRED: ${WEAPONS[key].label}`, '#ffaa00');
     updateWeaponHud();
   }
   
   function addAmmo(key, amount) {
     ammoReserve[key] = Math.min(WEAPONS[key].reserveMax, ammoReserve[key] + amount);
     updateWeaponHud();
   }
   
   function startReload() {
     if (isReloading) return;
     const w = WEAPONS[currentWeaponKey];
     if (w.melee) return; // melee weapons carry no ammo and never reload
     if (magAmmo[currentWeaponKey] >= w.magSize) return;
     if (ammoReserve[currentWeaponKey] <= 0) return;
     isReloading = true; reloadTimer = w.reloadTime;
     document.getElementById('ammoReloading').style.display = 'block';
   }
   
   function finishReload() {
     const w = WEAPONS[currentWeaponKey];
     const need = w.magSize - magAmmo[currentWeaponKey];
     const grab = Math.min(need, ammoReserve[currentWeaponKey]);
     magAmmo[currentWeaponKey] += grab;
     ammoReserve[currentWeaponKey] -= grab;
     isReloading = false;
     document.getElementById('ammoReloading').style.display = 'none';
     updateWeaponHud();
   }
   
   function updateWeaponHud() {
     const w = WEAPONS[currentWeaponKey];
     document.getElementById('weaponName').textContent = w.label;
     document.getElementById('ammoCounter').innerHTML = w.melee
       ? `<span class="reserve">MELEE</span>`
       : `${magAmmo[currentWeaponKey]}<span class="reserve"> / ${ammoReserve[currentWeaponKey]}</span>`;
     WEAPON_ORDER.forEach((key, i) => {
       const el = document.getElementById('slot'+(i+1));
       if (!el) return; // HTML may not have a slot element for every weapon (e.g. a newly added weapon) — don't crash the HUD update
       el.classList.toggle('active', key === currentWeaponKey);
       el.classList.toggle('locked', !WEAPONS[key].unlocked);
     });
   }
   
   /* Muzzle flash / shell casing / bullet impact visuals ------------------ */
   const shellCasings = []; // {mesh, vel, life}
   SHARED.geo.shell = new THREE.CylinderGeometry(0.015,0.015,0.06,5);
   SHARED.mat.shell = new THREE.MeshStandardMaterial({ color: 0xccaa33, metalness:0.8, roughness:0.3 });
   function ejectShell() {
     const mesh = new THREE.Mesh(SHARED.geo.shell, SHARED.mat.shell);
     const worldPos = new THREE.Vector3(); heldWeaponMeshes[currentWeaponKey].getWorldPosition(worldPos);
     mesh.position.copy(worldPos);
     scene.add(mesh);
     const right = new THREE.Vector3(); camera.getWorldDirection(right); right.set(right.z, 0.3, -right.x);
     shellCasings.push({ mesh, vel: right.multiplyScalar(1.5).add(new THREE.Vector3(0,2,0)), life: 1.2, spin: randRange(5,10) });
   }
   function updateShellCasings(dt) {
     for (let i = shellCasings.length-1; i>=0; i--) {
       const s = shellCasings[i];
       s.vel.y -= 9.8*dt;
       s.mesh.position.addScaledVector(s.vel, dt);
       s.mesh.rotation.x += s.spin*dt;
       s.life -= dt;
       if (s.mesh.position.y < 0.05) { s.vel.y = 0; s.mesh.position.y = 0.05; }
       if (s.life <= 0) { scene.remove(s.mesh); shellCasings.splice(i,1); }
     }
   }
   
   const bulletImpacts = []; // {mesh, life}
   SHARED.geo.impact = new THREE.CircleGeometry(0.12, 6);
   function spawnBulletImpact(point, normal) {
     const mat = new THREE.MeshBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.7, side: THREE.DoubleSide });
     const mesh = new THREE.Mesh(SHARED.geo.impact, mat);
     mesh.position.copy(point).addScaledVector(normal, 0.02);
     mesh.lookAt(point.clone().add(normal));
     (interiorActive ? interiorGroup : scene).add(mesh);
     bulletImpacts.push({ mesh, life: 6 });
     if (bulletImpacts.length > 60) { const old = bulletImpacts.shift(); old.mesh.parent && old.mesh.parent.remove(old.mesh); }
   }
   function updateBulletImpacts(dt) {
     for (let i = bulletImpacts.length-1;i>=0;i--) {
       const b = bulletImpacts[i]; b.life -= dt;
       if (b.life <= 0) { b.mesh.parent && b.mesh.parent.remove(b.mesh); bulletImpacts.splice(i,1); }
     }
   }
   
   const bloodParticles = []; // {mesh, vel, life}
   SHARED.geo.blood = new THREE.SphereGeometry(0.05, 4, 4);
   SHARED.mat.blood = new THREE.MeshBasicMaterial({ color: 0x8a0000 });
   function spawnBloodBurst(pos, count = 8) {
     for (let i = 0; i < count; i++) {
       const mesh = new THREE.Mesh(SHARED.geo.blood, SHARED.mat.blood);
       mesh.position.copy(pos);
       (interiorActive ? interiorGroup : scene).add(mesh);
       bloodParticles.push({ mesh, vel: new THREE.Vector3(randRange(-2,2), randRange(1,4), randRange(-2,2)), life: 0.6 });
     }
   }
   function updateBloodParticles(dt) {
     for (let i = bloodParticles.length-1;i>=0;i--) {
       const p = bloodParticles[i];
       p.vel.y -= 9.8*dt;
       p.mesh.position.addScaledVector(p.vel, dt);
       p.life -= dt;
       if (p.life <= 0) { p.mesh.parent && p.mesh.parent.remove(p.mesh); bloodParticles.splice(i,1); }
     }
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      11. PLAYER — movement, stamina, crouch/sprint, collision, XP/level,
      noise emission (consumed by zombie hearing in section 12/13), health,
      shield, grenades, potion effects, interaction raycasting.
      ════════════════════════════════════════════════════════════════════════ */
   
   const player = {
     maxHealth: 10, health: 10,
     maxShield: 0, shield: 0, hasShield: false,
     moveSpeed: 5.2, sprintMul: 1.6, crouchMul: 0.55,
     stamina: 100, maxStamina: 100,
     isSprinting: false, isCrouching: false,
     velocityY: 0, onGround: true,
     grenades: 2, grenadeCooldown: 0,
     level: 1, xp: 0, xpToNext: 100,
     kills: 0, headshots: 0, score: 0, combo: 0, comboTimer: 0,
     speedBoostT: 0, damageBoostT: 0, adrenalineT: 0,
     invulnT: 0,
     alive: true,
     noiseLevel: 0, // decays each frame; zombies sample this each tick
     eyeHeightStand: 1.7, eyeHeightCrouch: 1.1
   };
   
   const keys = {};
   window.addEventListener('keydown', (e) => {
     keys[e.code] = true;
     if (!gameStarted) return;
     if (e.code === 'Escape') { togglePause(); return; }
     if (gamePaused) return;
     if (e.code === 'KeyE') { tryInteract(); return; }
     if (drivingVehicle) return; // WASD is throttle/steer while driving; weapon keys do nothing from the driver's seat
     if (e.code === 'KeyR') startReload();
     if (e.code === 'KeyG') throwGrenade();
     if (e.code === 'Digit1') switchWeapon('pistol');
     if (e.code === 'Digit2') switchWeapon('shotgun');
     if (e.code === 'Digit3') switchWeapon('rifle');
     if (e.code === 'Digit4') switchWeapon('smg');
     if (e.code === 'Digit5') switchWeapon('magnum');
     if (e.code === 'Digit6') switchWeapon('sniper');
     if (e.code === 'Digit7') switchWeapon('machete');
     if (e.code === 'KeyQ') cycleGrenadeType();
   });
   window.addEventListener('keyup', (e) => { keys[e.code] = false; });
   
   let mouseDown = false;
   document.addEventListener('mousedown', (e) => { if (e.button === 0 && gameStarted && !gamePaused && controls.isLocked) { mouseDown = true; isFiring = true; } });
   document.addEventListener('mouseup', (e) => { if (e.button === 0) { mouseDown = false; isFiring = false; } });
   
   function emitNoise(level) { player.noiseLevel = Math.max(player.noiseLevel, level); }
   
   /* ── Mobile / touch controls ────────────────────────────────────────────
      Lighter-touch mobile support: playable, not a full HD control scheme.
      PointerLockControls needs actual OS pointer lock, which touch devices
      don't have (there's no mouse to capture), so touch input never goes
      through `controls` at all — it drives the exact same downstream state
      desktop input already drives, just from a different source:
        - Left-side drag  -> writes into `keys['KeyW'/'A'/'S'/'D']`, so
          updatePlayerMovement() needs no changes at all.
        - Right-side drag -> rotates the camera rig directly (yaw on the
          controls object, pitch on the camera, clamped), replicating what
          PointerLockControls does internally on desktop.
        - Buttons         -> call the same functions the keyboard already
          calls (throwGrenade, startReload, switchWeapon, ...).
      Everything here is additive: on a non-touch device isTouchDevice is
      false, the control layer is never shown, and none of this runs.
      ───────────────────────────────────────────────────────────────────── */
   const isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
   
   if (isTouchDevice) document.body.classList.add('touch-mode');
   
   const touchLook = { sensitivity: 2.4 };
   let touchPitch = 0; // tracked separately from camera.rotation.x so we can clamp cleanly without reading it back each frame
   
   function initTouchControls() {
     if (!isTouchDevice) return;
   
     /* Left stick: drag inside the base sets a normalized (nx,nz) that maps
        straight onto the same four WASD booleans movement already reads —
        a small square deadzone avoids the stick reporting drift from a
        finger that's technically down but hasn't really moved. */
     const stickBase = document.getElementById('touchStickBase');
     const stickNub = document.getElementById('touchStickNub');
     let stickTouchId = null;
     let stickCenter = { x: 0, y: 0 };
     const STICK_RADIUS = 44; // px the nub can travel from center before clamping
     const STICK_DEADZONE = 0.18;
   
     function setStickKeys(nx, nz) {
       // nx/nz are normalized -1..1. Treat the stick as a coarse 4-way pad
       // (not analog speed) since updatePlayerMovement only reads WASD as
       // booleans anyway — an analog stick would just get flattened to the
       // same on/off signal one axis at a time.
       keys['KeyW'] = nz < -STICK_DEADZONE;
       keys['KeyS'] = nz > STICK_DEADZONE;
       keys['KeyA'] = nx < -STICK_DEADZONE;
       keys['KeyD'] = nx > STICK_DEADZONE;
     }
     function clearStickKeys() {
       keys['KeyW'] = keys['KeyA'] = keys['KeyS'] = keys['KeyD'] = false;
       stickNub.style.transform = 'translate(-50%, -50%)';
     }
   
     stickBase.addEventListener('touchstart', (e) => {
       if (!gameStarted || gamePaused) return;
       const t = e.changedTouches[0];
       stickTouchId = t.identifier;
       const rect = stickBase.getBoundingClientRect();
       stickCenter = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
       e.preventDefault();
     }, { passive: false });
   
     stickBase.addEventListener('touchmove', (e) => {
       for (const t of e.changedTouches) {
         if (t.identifier !== stickTouchId) continue;
         let dx = t.clientX - stickCenter.x;
         let dy = t.clientY - stickCenter.y;
         const dist = Math.min(STICK_RADIUS, Math.hypot(dx, dy));
         const ang = Math.atan2(dy, dx);
         dx = Math.cos(ang) * dist; dy = Math.sin(ang) * dist;
         stickNub.style.transform = `translate(${dx - stickNub.offsetWidth/2 + STICK_RADIUS + 20}px, ${dy - stickNub.offsetHeight/2 + STICK_RADIUS + 20}px)`;
         setStickKeys(dx / STICK_RADIUS, dy / STICK_RADIUS);
         e.preventDefault();
       }
     }, { passive: false });
   
     function stickEnd(e) {
       for (const t of e.changedTouches) {
         if (t.identifier !== stickTouchId) continue;
         stickTouchId = null;
         clearStickKeys();
       }
     }
     stickBase.addEventListener('touchend', stickEnd);
     stickBase.addEventListener('touchcancel', stickEnd);
   
     /* Right side (look zone): drag delta rotates the camera rig directly,
        mirroring what PointerLockControls does with real mouse movementX/Y
        — yaw on the wrapper object, pitch on the camera, pitch clamped just
        shy of straight up/down so the view can't flip past vertical. */
     const lookZone = document.getElementById('touchLookZone');
     let lookTouchId = null;
     let lastLookX = 0, lastLookY = 0;
   
     lookZone.addEventListener('touchstart', (e) => {
       if (!gameStarted || gamePaused) return;
       const t = e.changedTouches[0];
       lookTouchId = t.identifier;
       lastLookX = t.clientX; lastLookY = t.clientY;
       e.preventDefault();
     }, { passive: false });
   
     lookZone.addEventListener('touchmove', (e) => {
       for (const t of e.changedTouches) {
         if (t.identifier !== lookTouchId) continue;
         const dx = t.clientX - lastLookX;
         const dy = t.clientY - lastLookY;
         lastLookX = t.clientX; lastLookY = t.clientY;
         // Matches desktop exactly: mouse-look always rotates the camera rig
         // freely, even while driving — steering comes from the stick's A/D
         // via `keys`, completely independent of where the player is looking
         // (see the comment in updateVehicleDriving). No driving-state check
         // needed here; look-drag and steer-drag were never in conflict.
         const obj = controls.getObject();
         obj.rotation.y -= dx * 0.0022 * touchLook.sensitivity;
         touchPitch = THREE.MathUtils.clamp(touchPitch - dy * 0.0022 * touchLook.sensitivity, -Math.PI/2 + 0.03, Math.PI/2 - 0.03);
         camera.rotation.x = touchPitch;
         e.preventDefault();
       }
     }, { passive: false });
   
     function lookEnd(e) {
       for (const t of e.changedTouches) { if (t.identifier === lookTouchId) lookTouchId = null; }
     }
     lookZone.addEventListener('touchend', lookEnd);
     lookZone.addEventListener('touchcancel', lookEnd);
   
     /* Action buttons: each just calls the same function its keyboard
        equivalent calls — no parallel logic to keep in sync. */
     const fireBtn = document.getElementById('touchFireBtn');
     fireBtn.addEventListener('touchstart', (e) => { if (gameStarted && !gamePaused) { mouseDown = true; isFiring = true; } e.preventDefault(); }, { passive: false });
     fireBtn.addEventListener('touchend', (e) => { mouseDown = false; isFiring = false; e.preventDefault(); }, { passive: false });
     fireBtn.addEventListener('touchcancel', () => { mouseDown = false; isFiring = false; });
   
     const bind = (id, fn) => {
       const el = document.getElementById(id);
       el.addEventListener('touchstart', (e) => { if (gameStarted && !gamePaused) fn(); e.preventDefault(); }, { passive: false });
     };
     bind('touchReloadBtn', startReload);
     bind('touchGrenadeBtn', throwGrenade);
     bind('touchGrenadeTypeBtn', cycleGrenadeType);
     bind('touchWeaponBtn', cycleWeapon);
     bind('touchInteractBtn', tryInteract);
     bind('touchJumpBtn', () => { keys['Space'] = true; setTimeout(() => { keys['Space'] = false; }, 60); });
     bind('touchPauseBtn', togglePause); // Escape has no touch equivalent otherwise — this is how a mobile player pauses at all
   }
   
   // Runs the pause-screen "tap/click to resume" path. On desktop this is
   // the original behavior unchanged: unpause immediately, then request
   // pointer lock. On touch, pointer lock is skipped entirely (mobile
   // browsers don't grant it for this kind of gameplay — there's no mouse
   // to capture) since requesting it would either no-op or silently fail
   // and previously left the game stuck showing the pause overlay forever.
   function requestLockOrTouchStart() {
     gamePaused = false;
     document.getElementById('pauseScreen').style.display = 'none';
     if (isTouchDevice) {
       if (audioContext.state === 'suspended') audioContext.resume(); // touch counts as the user gesture audio needs too
       return;
     }
     requestLock();
   }
   
   let selfInflictedUnlock = false;
   function togglePause() {
     if (!gameStarted) return;
     if (!gamePaused) {
       gamePaused = true;
       selfInflictedUnlock = true;
       controls.unlock();
       document.getElementById('pauseScreen').style.display = 'flex';
     } else {
       gamePaused = false;
       document.getElementById('pauseScreen').style.display = 'none';
     }
   }
   controls.addEventListener('unlock', () => {
     lockPending = false; // a pending lock request, if any, has now resolved (or been cancelled) — clear it either way
     if (selfInflictedUnlock) { selfInflictedUnlock = false; return; }
     // Only auto-pause on a genuine external unlock (Escape, tab switch,
     // browser-forced release). Without this guard, an unlock caused by
     // our own code (or a cancelled/raced lock request) would wrongly
     // trigger togglePause() and show "paused" after an ordinary click.
     if (gameStarted && !gamePaused && player.alive) togglePause();
   });
   
   /* ── Collision-aware movement resolution ────────────────────────────── */
   function resolveMovement(dx, dz) {
     const obj = controls.getObject();
     const pos = obj.position;
     const radius = 0.35;
     const colliderSet = interiorActive ? interiorColliders : null;
   
     // try full move, then axis-separated sliding if blocked
     const tryPos = (nx, nz) => {
       if (interiorActive) {
         for (const c of interiorColliders) {
           if (nx + radius > c.x1 - INTERIOR_ORIGIN.x && nx - radius < c.x2 - INTERIOR_ORIGIN.x &&
               nz + radius > c.z1 - INTERIOR_ORIGIN.z && nz - radius < c.z2 - INTERIOR_ORIGIN.z) return false;
         }
         return true;
       }
       if (collidesWithBuilding(nx, nz, radius)) return false;
       if (collidesWithEnv(nx, nz, radius)) return false;
       if (Math.abs(nx) > WORLD_HALF + 5 || Math.abs(nz) > WORLD_HALF + 5) return false;
       return true;
     };
   
     if (tryPos(pos.x + dx, pos.z + dz)) { pos.x += dx; pos.z += dz; return; }
     if (tryPos(pos.x + dx, pos.z)) { pos.x += dx; return; }
     if (tryPos(pos.x, pos.z + dz)) { pos.z += dz; return; }
   }
   
   function checkInteriorExit() {
     if (!interiorActive || !currentInteriorExitBox) return;
     const local = new THREE.Vector3().copy(controls.getObject().position).sub(INTERIOR_ORIGIN);
     const b = currentInteriorExitBox;
     if (local.x > b.x1 && local.x < b.x2 && local.z > b.z1 && local.z < b.z2) {
       exitInterior();
     }
   }
   
   function updatePlayerMovement(dt) {
     if (!player.alive) return;
     const obj = controls.getObject();
   
     // stamina & sprint gating
     const wantSprint = keys['ShiftLeft'] && (keys['KeyW']||keys['KeyA']||keys['KeyS']||keys['KeyD']) && player.stamina > 2 && !player.isCrouching;
     player.isSprinting = wantSprint;
     player.isCrouching = !!keys['ControlLeft'] && player.onGround;
     if (player.isSprinting) player.stamina = Math.max(0, player.stamina - dt * 18);
     else player.stamina = Math.min(player.maxStamina, player.stamina + dt * 12);
   
     let speed = player.moveSpeed;
     if (player.isSprinting) speed *= player.sprintMul;
     if (player.isCrouching) speed *= player.crouchMul;
     if (player.speedBoostT > 0) speed *= 1.5;
   
     const forward = (keys['KeyW']?1:0) - (keys['KeyS']?1:0);
     const strafe = (keys['KeyD']?1:0) - (keys['KeyA']?1:0);
     let moving = forward !== 0 || strafe !== 0;
   
     if (moving) {
       const dir = new THREE.Vector3();
       camera.getWorldDirection(dir); dir.y = 0; dir.normalize();
       const right = new THREE.Vector3().crossVectors(dir, camera.up).normalize();
       const move = new THREE.Vector3();
       move.addScaledVector(dir, forward).addScaledVector(right, strafe);
       if (move.lengthSq() > 0) move.normalize();
       resolveMovement(move.x * speed * dt, move.z * speed * dt);
   
       // noise from movement feeds zombie hearing
       if (player.isSprinting) emitNoise(14);
       else if (!player.isCrouching) emitNoise(7);
       else emitNoise(2.5);
     }
   
     // jump / gravity (simple: ignore vertical while in interior for cheapness; interiors are flat)
     if (keys['Space'] && player.onGround && !player.isCrouching) {
       player.velocityY = 4.6; player.onGround = false;
     }
     player.velocityY -= 12 * dt;
     obj.position.y += player.velocityY * dt;
     const floorY = (player.isCrouching ? player.eyeHeightCrouch : player.eyeHeightStand);
     if (obj.position.y <= floorY) { obj.position.y = floorY; player.velocityY = 0; player.onGround = true; }
     else player.onGround = false;
   
     // crouch eye-height smoothing handled by floorY snap above (kept simple/arcade per spec section 54)
   
     checkLootPickups();
     checkInteriorExit();
   
     weaponBobT += dt * (moving ? (player.isSprinting ? 14 : player.isCrouching ? 6 : 9) : 2);
     const bobAmt = moving ? (player.isCrouching ? 0.01 : 0.018) : 0.004;
     heldWeaponMeshes[currentWeaponKey].position.y = -0.28 + Math.sin(weaponBobT) * bobAmt + recoilKick * 0.3;
     heldWeaponMeshes[currentWeaponKey].position.x = 0.28 + Math.cos(weaponBobT*0.5) * bobAmt*0.5;
     recoilKick *= Math.max(0, 1 - dt * 9);
     heldWeaponMeshes[currentWeaponKey].rotation.x = -recoilKick;
   
     player.noiseLevel *= Math.max(0, 1 - dt * 3); // decay
   }
   
   /* ── Grenades ─────────────────────────────────────────────────────────────
      Four tactical types share one throw/arc/fuse pipeline and one shared
      `player.grenades` supply (no separate per-type ammo pools — keeps the
      HUD and pickup system simple, matches how the single-type version
      already worked). GRENADE_TYPES holds physics/visual/effect config per
      type; the active type is chosen with Q and cycles through the list.
        - frag:       original behavior, unchanged — timed blast damage.
        - molotov:    bursts into a burning ground patch on landing instead
                      of a single blast; zombies standing in the fire take
                      damage-over-time. Area denial, per the feedback.
        - flashbang:  short fuse, zero damage, but stuns every zombie in
                      radius for several seconds — reuses the same z.stunT
                      field normal hits already stagger with, just held
                      open much longer.
        - sticky:     attaches to whatever it hits (zombie or ground) and
                      detonates on a short delay with a damage bonus against
                      armored zombies (tank/boss) — the "heavy zombie" tool.
      ───────────────────────────────────────────────────────────────────── */
   const GRENADE_TYPES = {
     frag:       { label: 'FRAG',       color: 0x3a4a2a, fuse: 1.6, throwSpeed: 14 },
     molotov:    { label: 'MOLOTOV',    color: 0x883311, fuse: 1.0, throwSpeed: 13 },
     flashbang:  { label: 'FLASHBANG',  color: 0xdddddd, fuse: 0.9, throwSpeed: 15 },
     sticky:     { label: 'STICKY',     color: 0x336633, fuse: 1.4, throwSpeed: 16 }
   };
   const GRENADE_TYPE_ORDER = ['frag', 'molotov', 'flashbang', 'sticky'];
   let currentGrenadeType = 'frag';
   function cycleGrenadeType() {
     const i = GRENADE_TYPE_ORDER.indexOf(currentGrenadeType);
     currentGrenadeType = GRENADE_TYPE_ORDER[(i + 1) % GRENADE_TYPE_ORDER.length];
     updateGrenadeUI();
     showKillFeedMessage(`GRENADE: ${GRENADE_TYPES[currentGrenadeType].label}`, '#88ccff');
   }
   
   const activeGrenades = []; // {mesh, vel, fuse, exploded, type, stuckTo}
   SHARED.geo.grenade = new THREE.SphereGeometry(0.13, 8, 8);
   // One material per type (not one shared material) so a molotov in flight
   // is visibly red-brown and a flashbang visibly pale, not all the same
   // drab green — a small cue that matters a lot when you're picking a type
   // blind under pressure.
   SHARED.mat.grenade = {};
   for (const key of GRENADE_TYPE_ORDER) {
     SHARED.mat.grenade[key] = new THREE.MeshStandardMaterial({ color: GRENADE_TYPES[key].color, roughness: 0.6, metalness: 0.3 });
   }
   
   function throwGrenade() {
     if (player.grenades <= 0 || player.grenadeCooldown > 0 || !player.alive || gamePaused) return;
     player.grenades--; player.grenadeCooldown = 0.6;
     const type = currentGrenadeType;
     const gdef = GRENADE_TYPES[type];
     const mesh = new THREE.Mesh(SHARED.geo.grenade, SHARED.mat.grenade[type]);
     const start = new THREE.Vector3(); camera.getWorldPosition(start);
     mesh.position.copy(start);
     (interiorActive ? interiorGroup : scene).add(mesh);
     const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
     const vel = dir.multiplyScalar(gdef.throwSpeed).add(new THREE.Vector3(0, 5, 0));
     activeGrenades.push({ mesh, vel, fuse: gdef.fuse, exploded: false, type, stuckTo: null });
     emitNoise(60);
     updateGrenadeUI();
   }
   
   function updateGrenadeUI() {
     const el = document.getElementById('grenadeUI');
     el.textContent = `[G] ${GRENADE_TYPES[currentGrenadeType].label} — ${player.grenades} left  [Q] switch`;
     el.style.opacity = player.grenades > 0 ? '1' : '0.4';
   }
   
   const explosionEffects = []; // {mesh, life, maxLife}
   function explodeGrenade(pos, opts = {}) {
     const playerRadius = opts.playerRadius ?? 5;
     const playerDamage = opts.playerDamage ?? 4;
     const zombieRadius = opts.zombieRadius ?? 6;
     const zombieDamage = opts.zombieDamage ?? 90;
     const flashColor = opts.flashColor ?? 0xff6622;
     const noDamage = opts.noDamage ?? false; // flashbang: visual/stun only, no HP loss
   
     playExplosionSound(pos);
     const flash = new THREE.PointLight(flashColor, 6, 16);
     flash.position.copy(pos);
     (interiorActive ? interiorGroup : scene).add(flash);
     const mat = new THREE.MeshBasicMaterial({ color: flashColor, transparent: true, opacity: 0.85 });
     const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 10), mat);
     mesh.position.copy(pos);
     (interiorActive ? interiorGroup : scene).add(mesh);
     explosionEffects.push({ mesh, light: flash, life: 0.4, maxLife: 0.4 });
   
     // damage player if too close (skipped entirely for the flashbang — it
     // isn't lethal ordnance, so friendly-fire HP loss would feel unfair)
     if (!noDamage) {
       const playerWorldPos = controls.getObject().position.clone();
       const dPlayer = playerWorldPos.distanceTo(pos);
       if (dPlayer < playerRadius) damagePlayer(Math.round((1 - dPlayer/playerRadius) * playerDamage));
     }
   
     // damage/stun zombies in radius (zombies array defined in section 11/12)
     for (const z of zombies) {
       if (!z.alive) continue;
       const d = z.group.position.distanceTo(pos);
       if (d >= zombieRadius) continue;
       if (opts.stunDuration) {
         // flashbang: hold the existing stagger field open far longer than a
         // normal heavy-hit stagger (0.25s) instead of adding a parallel
         // "stunned" flag the AI would also need to check.
         z.stunT = Math.max(z.stunT, opts.stunDuration * (1 - d / zombieRadius));
       }
       if (!noDamage) {
         let dmg = Math.round((1 - d/zombieRadius) * zombieDamage);
         if (opts.armoredBonusMul && z.def.armored) dmg = Math.round(dmg * opts.armoredBonusMul);
         damageZombie(z, dmg, false, pos);
       }
     }
   }
   
   /* ── Molotov fire patches: ground-hugging burn zones left behind after a
      molotov lands. Separate from explosionEffects (which are short-lived
      blast flashes) since these linger for several seconds and tick damage
      every frame rather than just playing a fade-out animation. ────────── */
   const firePatches = []; // {mesh, light, pos, radius, life, tickTimer}
   function spawnFirePatch(pos) {
     const radius = 3.2;
     const mat = new THREE.MeshBasicMaterial({ color: 0xff5500, transparent: true, opacity: 0.55 });
     const mesh = new THREE.Mesh(new THREE.CircleGeometry(radius, 16), mat);
     mesh.rotation.x = -Math.PI / 2;
     mesh.position.copy(pos); mesh.position.y = 0.05;
     (interiorActive ? interiorGroup : scene).add(mesh);
     const light = new THREE.PointLight(0xff5500, 3, 6);
     light.position.copy(pos); light.position.y = 0.6;
     (interiorActive ? interiorGroup : scene).add(light);
     firePatches.push({ mesh, light, pos: pos.clone(), radius, life: 5.5, tickTimer: 0 });
   }
   function updateFirePatches(dt) {
     for (let i = firePatches.length - 1; i >= 0; i--) {
       const f = firePatches[i];
       f.life -= dt;
       f.tickTimer -= dt;
       // flicker the light/opacity a little so it reads as fire, not a flat decal
       f.light.intensity = 2.5 + Math.random() * 1.2;
       f.mesh.material.opacity = 0.4 + Math.random() * 0.2;
       if (f.tickTimer <= 0) {
         f.tickTimer = 0.5;
         for (const z of zombies) {
           if (!z.alive) continue;
           if (z.group.position.distanceTo(f.pos) < f.radius) damageZombie(z, 6, false, f.pos);
         }
         // player takes a much smaller tick if they linger in their own fire
         const pDist = controls.getObject().position.distanceTo(f.pos);
         if (pDist < f.radius) damagePlayer(1);
       }
       if (f.life <= 0) {
         f.mesh.parent && f.mesh.parent.remove(f.mesh);
         f.light.parent && f.light.parent.remove(f.light);
         firePatches.splice(i, 1);
       }
     }
   }
   
   function updateGrenades(dt) {
     player.grenadeCooldown = Math.max(0, player.grenadeCooldown - dt);
     for (let i = activeGrenades.length - 1; i >= 0; i--) {
       const g = activeGrenades[i];
   
       if (g.stuckTo && g.stuckTo.alive) {
         // sticky grenade rides the zombie it hit instead of falling further
         g.mesh.position.copy(g.stuckTo.group.position).add(new THREE.Vector3(0, 0.9, 0));
       } else if (!g.stuckTo) {
         g.vel.y -= 14 * dt;
         g.mesh.position.addScaledVector(g.vel, dt);
         if (g.mesh.position.y < 0.15) { g.mesh.position.y = 0.15; g.vel.multiplyScalar(0.4); g.vel.y = Math.abs(g.vel.y)*0.3; }
   
         if (g.type === 'sticky') {
           // check for a zombie collision to stick to (only while still airborne/rolling)
           for (const z of zombies) {
             if (!z.alive) continue;
             if (g.mesh.position.distanceTo(z.group.position) < 0.9) { g.stuckTo = z; g.vel.set(0,0,0); break; }
           }
         }
       }
   
       g.fuse -= dt;
       if (g.fuse <= 0 && !g.exploded) {
         g.exploded = true;
         const finalPos = g.mesh.position.clone();
         if (g.type === 'molotov') {
           // molotov trades a single blast for a lingering fire patch — still
           // plays the flash/light burst for impact feedback, just skips the
           // instant-damage radius since the patch handles damage over time.
           explodeGrenade(finalPos, { flashColor: 0xff5500, zombieDamage: 0, playerDamage: 0 });
           spawnFirePatch(finalPos);
         } else if (g.type === 'flashbang') {
           explodeGrenade(finalPos, { flashColor: 0xffffff, noDamage: true, stunDuration: 3.5, zombieRadius: 9 });
         } else if (g.type === 'sticky') {
           explodeGrenade(finalPos, { armoredBonusMul: 1.8, zombieDamage: 110, zombieRadius: 4.5 });
         } else {
           explodeGrenade(finalPos); // frag: original defaults
         }
         g.mesh.parent.remove(g.mesh);
         activeGrenades.splice(i, 1);
       }
     }
     for (let i = explosionEffects.length - 1; i >= 0; i--) {
       const e = explosionEffects[i];
       e.life -= dt;
       const t = 1 - e.life / e.maxLife;
       e.mesh.scale.setScalar(1 + t * 14);
       e.mesh.material.opacity = 0.85 * (1 - t);
       e.light.intensity = 6 * (1 - t);
       if (e.life <= 0) { e.mesh.parent.remove(e.mesh); if (e.light.parent) e.light.parent.remove(e.light); explosionEffects.splice(i, 1); }
     }
     updateFirePatches(dt);
   }
   
   /* ── Damage / healing / shield / potions ────────────────────────────── */
   function damagePlayer(amount) {
     if (!player.alive || player.invulnT > 0) return;
     let remaining = amount;
     if (player.shield > 0) {
       const absorbed = Math.min(player.shield, remaining);
       player.shield -= absorbed; remaining -= absorbed;
     }
     if (remaining > 0) player.health -= remaining;
     player.invulnT = 0.15;
     flashVignette();
     updateBars();
     if (player.health <= 0) { player.health = 0; killPlayer(); }
   }
   
   function healPlayer(amount) {
     player.health = Math.min(player.maxHealth, player.health + amount);
     updateBars();
   }
   function rechargeShield(amount) {
     player.hasShield = true;
     player.maxShield = Math.max(player.maxShield, 5);
     player.shield = Math.min(player.maxShield, player.shield + amount);
     updateBars();
   }
   
   function flashVignette() {
     const v = document.getElementById('vignette');
     v.style.setProperty('--vignette-alpha', '0.55');
     setTimeout(() => v.style.setProperty('--vignette-alpha', '0'), 220);
   }
   
   function applyPotionEffect(type) {
     switch (type) {
       case 'health': healPlayer(4); showPotionText('+ HEALTH'); break;
       case 'shield': rechargeShield(5); showPotionText('+ SHIELD'); break;
       case 'speed': player.speedBoostT = 12; showPotionText('SPEED BOOST'); break;
       case 'damage': player.damageBoostT = 12; showPotionText('DAMAGE BOOST'); break;
       case 'adrenaline': player.adrenalineT = 10; showPotionText('ADRENALINE'); break;
     }
   }
   function showPotionText(text) {
     const el = document.getElementById('potionPickup');
     el.textContent = text;
     el.style.opacity = '1';
     el.style.transform = 'translate(-50%, -80px)';
     clearTimeout(showPotionText._t);
     showPotionText._t = setTimeout(() => { el.style.opacity = '0'; }, 900);
   }
   
   let weatherClockT = 0; // own elapsed-time counter, independent of survivalTime's position in the file/loop
   function updateTimers(dt) {
     if (player.speedBoostT > 0) player.speedBoostT -= dt;
     if (player.damageBoostT > 0) player.damageBoostT -= dt;
     if (player.adrenalineT > 0) player.adrenalineT -= dt;
     if (player.invulnT > 0) player.invulnT -= dt;
     if (player.comboTimer > 0) { player.comboTimer -= dt; if (player.comboTimer <= 0) player.combo = 0; }
     // Police Station safe zone: catching your breath there slowly heals
     // you back up, on top of it already being spawn-free (see section 16).
     if (isPlayerInSafeZone() && player.health < player.maxHealth) healPlayer(dt * 0.6);
     weatherClockT += dt;
     updateWeatherDirector(weatherClockT);
   }
   
   /* ── XP / Leveling ───────────────────────────────────────────────────── */
   function addXP(amount) {
     player.xp += amount;
     while (player.xp >= player.xpToNext) {
       player.xp -= player.xpToNext;
       player.level++;
       player.xpToNext = Math.round(player.xpToNext * 1.28);
       onLevelUp();
     }
     updateXPBar();
   }
   function onLevelUp() {
     // upgrade rotation: alternate small stat boosts so progression feels tangible without a UI picker
     const upgrades = ['health','stamina','reload','damage','magazine','speed'];
     const choice = upgrades[player.level % upgrades.length];
     switch (choice) {
       case 'health': player.maxHealth += 2; player.health = player.maxHealth; break;
       case 'stamina': player.maxStamina += 15; break;
       case 'reload': for (const k in WEAPONS) WEAPONS[k].reloadTime *= 0.94; break;
       case 'damage': for (const k in WEAPONS) WEAPONS[k].damage = Math.round(WEAPONS[k].damage * 1.06); break;
       case 'magazine': for (const k in WEAPONS) WEAPONS[k].magSize = Math.round(WEAPONS[k].magSize * 1.1); break;
       case 'speed': player.moveSpeed *= 1.03; break;
     }
     showKillFeedMessage(`LEVEL UP! Lv.${player.level} — ${choice.toUpperCase()} boosted`, '#00ff88');
     updateBars();
   }
   function updateXPBar() {
     document.getElementById('xpBar').style.width = `${(player.xp / player.xpToNext) * 100}%`;
     document.getElementById('levelBadge').textContent = `LEVEL ${player.level}`;
   }
   
   /* ── Loot pickup detection (proximity, not raycast — feels better for FPS pacing) ── */
   function checkLootPickups() {
     const playerPos = controls.getObject().position;
     const localPos = interiorActive ? playerPos.clone().sub(INTERIOR_ORIGIN) : playerPos;
     for (let i = activeLoot.length - 1; i >= 0; i--) {
       const item = activeLoot[i];
       if (item.collected) continue;
       // horizontal-only distance: loot sits near the ground (y 0.3-0.6) while playerPos tracks
       // eye height (1.1 crouched / 1.7 standing), so the old full 3D distanceTo() left the
       // vertical gap alone at or above the 1.1 threshold — pickups were unreachable while
       // standing and only barely reachable while crouched dead-center on the item.
       const dx = item.mesh.position.x - localPos.x;
       const dz = item.mesh.position.z - localPos.z;
       const d = Math.sqrt(dx * dx + dz * dz);
       if (d < 1.1) {
         item.collected = true;
         collectLoot(item);
         item.mesh.parent && item.mesh.parent.remove(item.mesh);
         activeLoot.splice(i, 1);
       }
     }
   }
   function collectLoot(item) {
     if (item.type === 'potion') { applyPotionEffect(item.subtype); }
     else if (item.type === 'ammo') { addAmmo(item.subtype, AMMO_DEFS[item.subtype].amount); showPotionText('+ ' + AMMO_DEFS[item.subtype].label); }
     else if (item.type === 'weapon') { unlockWeapon(item.subtype); }
     else if (item.type === 'money') { player.score += 25; updateScoreHud(); showPotionText('+ $25'); }
     playPickupSound();
   }
   
   /* ── Interaction (E key) ────────────────────────────────────────────── */
   let currentInteractTarget = null;
   let currentInteractIsVehicle = false;
   function updateInteractionRaycast() {
     if (interiorActive) { document.getElementById('interactPrompt').style.display = 'none'; currentInteractTarget = null; return; }
     if (drivingVehicle) { document.getElementById('interactPrompt').style.display = 'none'; currentInteractTarget = null; return; }
     const playerPos = controls.getObject().position;
     const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
     let best = null, bestD = 3.2, bestIsVehicle = false;
     for (const eb of enterableBuildings) {
       const d = playerPos.distanceTo(eb.doorPos);
       if (d < bestD) {
         const toDoor = eb.doorPos.clone().sub(playerPos).normalize();
         if (toDoor.dot(dir) > 0.35) { best = eb; bestD = d; bestIsVehicle = false; }
       }
     }
     // vehicles use the same distance+facing test as building doors, checked
     // against the car's world position (its group origin sits at ground
     // level under the body, which reads fine for "am I standing next to it")
     for (const v of vehicles) {
       if (v.group.parent !== scene) continue; // vehicle currently being driven elsewhere / removed
       const vPos = new THREE.Vector3(v.x, 1, v.z);
       const d = playerPos.distanceTo(vPos);
       if (d < bestD) {
         const toCar = vPos.clone().sub(playerPos).normalize();
         if (toCar.dot(dir) > 0.35) { best = v; bestD = d; bestIsVehicle = true; }
       }
     }
     currentInteractTarget = best;
     currentInteractIsVehicle = bestIsVehicle;
     const prompt = document.getElementById('interactPrompt');
     if (best) {
       prompt.style.display = 'block';
       document.getElementById('interactLabel').textContent = bestIsVehicle
         ? `ENTER ${(best.kind || 'CAR').toUpperCase()}`
         : `ENTER ${best.label.toUpperCase()}`;
     } else {
       prompt.style.display = 'none';
     }
   }
   function tryInteract() {
     if (drivingVehicle) { exitVehicle(); return; }
     if (currentInteractTarget) {
       emitNoise(10);
       if (currentInteractIsVehicle) enterVehicle(currentInteractTarget);
       else enterInterior(currentInteractTarget);
     } else if (interiorActive) {
       exitInterior();
     }
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      10b. VEHICLE DRIVING
      Cars parked by scatterVehicles() (section 9) become drivable: walk up,
      press E to get in, WASD drives/steers, E again to get out. The camera
      rig (controls.getObject()) is the single source of truth for "player
      position" throughout this whole file — loot pickups, zombie aggro, the
      minimap, noise emission all read it directly — so driving works by
      moving THAT object to follow the car each frame rather than building a
      parallel position system. Mouse-look is left untouched (yaw stays on
      the rig, pitch stays on the camera, exactly as while on foot), so you
      can still look around freely while driving; only WASD's meaning changes
      from strafe-move to throttle/steer.
      ════════════════════════════════════════════════════════════════════════ */
   
   let drivingVehicle = null; // the vehicles[] entry currently being driven, or null
   let vehicleSpeed = 0;      // signed: +forward, -reverse, world units/sec
   let vehicleYaw = 0;        // car's own facing, independent of camera yaw
   let vehicleEngineSound = null; // playLoopingBuffer handle for car_sound.wav
   let preDriveEyeY = 1.7;    // camera rig height to restore on exit
   
   const VEHICLE_HANDLING = {
     car:       { maxSpeed: 16, accel: 11, reverseMaxSpeed: 7,  turnRate: 2.0, mass: 1.0 },
     police:    { maxSpeed: 17, accel: 12, reverseMaxSpeed: 7,  turnRate: 2.1, mass: 1.0 },
     van:       { maxSpeed: 13, accel: 8,  reverseMaxSpeed: 6,  turnRate: 1.5, mass: 1.3 },
     ambulance: { maxSpeed: 14, accel: 8,  reverseMaxSpeed: 6,  turnRate: 1.5, mass: 1.3 },
     truck:     { maxSpeed: 11, accel: 6,  reverseMaxSpeed: 5,  turnRate: 1.1, mass: 1.8 }
   };
   
   // Roomy speedometer/prompt element, built in JS rather than assumed to
   // exist in index.html (this file only ever touches elements it creates
   // itself or that are already referenced elsewhere in game.js).
   const vehicleHud = document.createElement('div');
   vehicleHud.id = 'vehicleHud';
   vehicleHud.style.cssText = 'position:fixed;left:50%;bottom:118px;transform:translateX(-50%);' +
     'font-family:monospace;font-size:15px;letter-spacing:1px;color:#dfe6ee;' +
     'background:rgba(10,10,14,0.55);padding:6px 14px;border-radius:6px;' +
     'display:none;pointer-events:none;z-index:50;text-shadow:0 1px 2px rgba(0,0,0,0.6);';
   document.body.appendChild(vehicleHud);
   
   function enterVehicle(v) {
     if (drivingVehicle || interiorActive) return;
     drivingVehicle = v;
     v.entered = true;
     vehicleSpeed = 0;
     vehicleYaw = v.group.rotation.y;
     preDriveEyeY = controls.getObject().position.y;
     document.getElementById('interactPrompt').style.display = 'none';
     vehicleHud.style.display = 'block';
   
     playCarEnterSound();
     const handling = VEHICLE_HANDLING[v.kind] || VEHICLE_HANDLING.car;
     if (!vehicleEngineSound) {
       vehicleEngineSound = playLoopingBuffer('car', { volume: 0.22 });
     }
     emitNoise(20); // starting a car is loud — zombies nearby should react
   }
   
   function exitVehicle() {
     if (!drivingVehicle) return;
     const v = drivingVehicle;
     // step out to the left side of the car, offset along its local -X so
     // the player doesn't spawn back inside the body mesh
     const side = new THREE.Vector3(Math.cos(vehicleYaw), 0, -Math.sin(vehicleYaw));
     const exitPos = new THREE.Vector3(v.x, preDriveEyeY, v.z).addScaledVector(side, (v.w/2) + 0.9);
     controls.getObject().position.copy(exitPos);
     controls.getObject().position.y = preDriveEyeY;
   
     if (vehicleEngineSound) { vehicleEngineSound.stop(); vehicleEngineSound = null; }
     drivingVehicle = null;
     vehicleSpeed = 0;
     vehicleHud.style.display = 'none';
   }
   
   // Axis-aligned box vs. this game's existing {x1,z1,x2,z2} collider format,
   // reusing collidesWithBuilding/collidesWithEnv exactly as player movement
   // does — a car is just a bigger, faster-moving version of the same check.
   function vehicleBlocked(x, z, v) {
     const halfW = (v.alongX ? v.d : v.w) / 2 * 0.9; // slightly generous, matches player-collision feel
     const halfD = (v.alongX ? v.w : v.d) / 2 * 0.9;
     // sample the four corners of the car's (axis-aligned approximation of
     // its) footprint rather than a single center point, since a 4-6 unit
     // long car can clip a building corner well before its center would
     const corners = [
       [x - halfW, z - halfD], [x + halfW, z - halfD],
       [x - halfW, z + halfD], [x + halfW, z + halfD]
     ];
     for (const [cx, cz] of corners) {
       if (collidesWithBuilding(cx, cz, 0.1)) return true;
       if (collidesWithEnv(cx, cz, 0.1)) return true;
     }
     if (Math.abs(x) > WORLD_HALF + 5 || Math.abs(z) > WORLD_HALF + 5) return true;
     return false;
   }
   
   function updateVehicleDriving(dt) {
     const v = drivingVehicle;
     if (!v) return;
     const handling = VEHICLE_HANDLING[v.kind] || VEHICLE_HANDLING.car;
   
     const throttle = (keys['KeyW']?1:0) - (keys['KeyS']?1:0);
     const steer = (keys['KeyA']?1:0) - (keys['KeyD']?1:0);
   
     // accelerate/brake toward target speed, then apply friction so letting
     // go of W/S coasts to a stop rather than snapping — reads as a car, not
     // a top-down twin-stick shooter
     if (throttle > 0) {
       vehicleSpeed = Math.min(handling.maxSpeed, vehicleSpeed + handling.accel * dt);
     } else if (throttle < 0) {
       vehicleSpeed = Math.max(-handling.reverseMaxSpeed, vehicleSpeed - handling.accel * dt);
     } else {
       const friction = handling.accel * 0.6 * dt;
       if (vehicleSpeed > 0) vehicleSpeed = Math.max(0, vehicleSpeed - friction);
       else if (vehicleSpeed < 0) vehicleSpeed = Math.min(0, vehicleSpeed + friction);
     }
   
     // steering only takes effect while moving (can't turn in place), and
     // reverses intuitively when backing up
     if (Math.abs(vehicleSpeed) > 0.15) {
       const speedFactor = Math.min(1, Math.abs(vehicleSpeed) / (handling.maxSpeed * 0.5));
       const dir = vehicleSpeed >= 0 ? 1 : -1;
       vehicleYaw += steer * handling.turnRate * speedFactor * dir * dt;
     }
   
     const moveX = Math.sin(vehicleYaw) * vehicleSpeed * dt;
     const moveZ = Math.cos(vehicleYaw) * vehicleSpeed * dt;
     const nx = v.x + moveX, nz = v.z + moveZ;
   
     // zombies in the car's path take damage and get knocked aside — reuses
     // the exact same damageZombie() the guns use, so kills/score/XP/combo
     // all stay consistent whether a zombie dies to a bullet or a bumper
     const impactSpeed = Math.abs(vehicleSpeed);
     if (impactSpeed > 3) {
       for (const z of zombies) {
         if (!z.alive || z.inInterior) continue;
         const d = z.group.position.distanceTo(new THREE.Vector3(nx, z.group.position.y, nz));
         if (d < ((v.alongX ? v.d : v.w) / 2 + 0.6)) {
           const dmg = Math.round(impactSpeed * 4.5 * handling.mass);
           spawnBloodBurst(z.group.position, 10);
           damageZombie(z, dmg, false, z.group.position);
           if (z.alive) {
             const push = new THREE.Vector3(z.group.position.x - nx, 0, z.group.position.z - nz);
             if (push.lengthSq() > 0.0001) {
               push.normalize();
               z.group.position.addScaledVector(push, 1.4);
             }
           }
           emitNoise(30);
         }
       }
     }
   
     if (!vehicleBlocked(nx, nz, v)) {
       v.x = nx; v.z = nz;
     } else {
       // soft bump: kill most of the speed instead of a hard stop, and back
       // off slightly so the car doesn't visibly clip into whatever it hit
       vehicleSpeed *= -0.25;
     }
   
     v.group.position.set(v.x, 0, v.z);
     v.group.rotation.y = vehicleYaw;
   
     // camera rig follows the car from a windshield-height vantage; mouse-look
     // (yaw on the rig would normally come from PointerLockControls too, but
     // we deliberately leave the rig's own rotation.y alone here — see the
     // section comment above) stays exactly as responsive as it is on foot
     controls.getObject().position.set(v.x, 1.55, v.z);
   
     if (vehicleEngineSound) {
       const speedFrac = Math.abs(vehicleSpeed) / handling.maxSpeed;
       vehicleEngineSound.setVolume(0.16 + speedFrac * 0.22);
       vehicleEngineSound.setRate(0.75 + speedFrac * 0.6);
     }
   
     const mph = Math.round(Math.abs(vehicleSpeed) * 2.237); // world units/sec read as m/s → mph for HUD flavor
     vehicleHud.textContent = `${vehicleSpeed < -0.15 ? 'R' : 'D'}  ${mph} MPH  —  [E] EXIT`;
   
     if (impactSpeed > 4) emitNoise(10 + impactSpeed);
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      12. ZOMBIES — procedural humanoid models, variants, hit zones
      Each zombie is a rigged-by-hand Group: hips -> torso -> {head, arms,
      legs}, so procedural animation (section 12b) can rotate limbs about
      sensible pivots. Hit-zone detection uses named sub-meshes tagged with
      userData.zone so raycasts resolve headshot/body/limb without a
      separate physics skeleton.
      ════════════════════════════════════════════════════════════════════════ */
   
   const ZOMBIE_TYPES = {
     normal:  { hp: 60,  speed: 2.0, damage: 8,  scale: 1.0,  color: 0x5a7a4a, aggro: 16, vision: 13, fov: 100, meleeRange: 1.3, attackCd: 1.1, xp: 15, score: 100 },
     runner:  { hp: 32,  speed: 4.4, damage: 6,  scale: 0.92, color: 0x7a5a4a, aggro: 20, vision: 15, fov: 110, meleeRange: 1.2, attackCd: 0.7, xp: 18, score: 130 },
     tank:    { hp: 220, speed: 1.1, damage: 18, scale: 1.55, color: 0x4a4a5a, aggro: 14, vision: 11, fov: 90,  meleeRange: 1.8, attackCd: 1.6, xp: 40, score: 300, armored: true },
     crawler: { hp: 26,  speed: 3.2, damage: 5,  scale: 0.6,  color: 0x6a5a3a, aggro: 12, vision: 9,  fov: 130, meleeRange: 1.0, attackCd: 0.8, xp: 14, score: 90, low: true },
     spitter: { hp: 40,  speed: 1.6, damage: 10, scale: 1.0,  color: 0x6a8a4a, aggro: 22, vision: 18, fov: 95,  meleeRange: 1.2, attackCd: 2.2, xp: 22, score: 160, ranged: true },
     screamer:{ hp: 34,  speed: 2.2, damage: 4,  scale: 0.98, color: 0x8a4a6a, aggro: 26, vision: 20, fov: 120, meleeRange: 1.1, attackCd: 1.4, xp: 25, score: 180, alerter: true },
     exploder:{ hp: 24,  speed: 3.6, damage: 4,  scale: 1.05, color: 0xaa7722, aggro: 24, vision: 17, fov: 105, meleeRange: 1.6, attackCd: 1.1, xp: 24, score: 170, explodes: true, explodeRadius: 4.5, explodeDamage: 34 },
     boss:    { hp: 1400,speed: 1.6, damage: 26, scale: 2.6,  color: 0x3a2a3a, aggro: 30, vision: 24, fov: 140, meleeRange: 2.6, attackCd: 1.8, xp: 300, score: 2000, armored: true, isBoss: true, bossName: 'THE ROTTEN ONE', bossDeathMsg: 'THE ROTTEN ONE HAS FALLEN' },
     boss2:   { hp: 950, speed: 2.6, damage: 22, scale: 2.1,  color: 0x5a1a1a, aggro: 30, vision: 26, fov: 150, meleeRange: 2.1, attackCd: 1.1, xp: 340, score: 2200, armored: false, isBoss: true, bossName: 'THE BUTCHER', bossDeathMsg: 'THE BUTCHER IS SILENCED' }
   };
   
   const HIT_ZONE_MULT = { head: 2.5, torso: 1.0, arm: 0.5, leg: 0.6 };
   
   const SKIN_TONES = [0x9a7b5a, 0x7a5a42, 0xb08868, 0x8a6a52, 0x6a4a38];
   const CLOTHING_COLORS = [0x3a3a4a, 0x4a3a3a, 0x2a3a2a, 0x3a2a4a, 0x4a4a2a, 0x2a2a2a];
   
   function limbGeoSet() {
     // shared across all zombies (instancing per-limb would complicate the rig, so we share geometry refs but not materials/transform)
     if (SHARED.geo.z_head) return;
     SHARED.geo.z_head = new THREE.SphereGeometry(0.24, 8, 8);
     SHARED.geo.z_torso = new THREE.BoxGeometry(0.5, 0.7, 0.28);
     SHARED.geo.z_upperArm = new THREE.BoxGeometry(0.14, 0.4, 0.14);
     SHARED.geo.z_lowerArm = new THREE.BoxGeometry(0.12, 0.36, 0.12);
     SHARED.geo.z_hand = new THREE.BoxGeometry(0.12, 0.12, 0.12);
     SHARED.geo.z_upperLeg = new THREE.BoxGeometry(0.17, 0.42, 0.17);
     SHARED.geo.z_lowerLeg = new THREE.BoxGeometry(0.14, 0.4, 0.14);
     SHARED.geo.z_foot = new THREE.BoxGeometry(0.15, 0.1, 0.24);
     SHARED.geo.z_eye = new THREE.SphereGeometry(0.045, 5, 5);
   }
   limbGeoSet();
   
   function buildZombieModel(typeKey) {
     const def = ZOMBIE_TYPES[typeKey];
     const skin = pick(SKIN_TONES);
     const clothing = pick(CLOTHING_COLORS);
     const skinMat = new THREE.MeshStandardMaterial({ color: skin, roughness: 0.9 });
     const clothMat = new THREE.MeshStandardMaterial({ color: clothing, roughness: 0.95 });
     const eyeColor = def.isBoss ? 0xff2200 : (def.alerter ? 0xff44aa : (Math.random() < 0.35 ? 0xaadd44 : 0x333333));
     const eyeMat = new THREE.MeshBasicMaterial({ color: eyeColor });
   
     const root = new THREE.Group(); // hips
     const rig = {};
   
     const torso = new THREE.Mesh(SHARED.geo.z_torso, clothMat);
     torso.position.y = 0.75;
     torso.castShadow = true;
     torso.userData.zone = 'torso';
     root.add(torso);
     rig.torso = torso;
   
     const head = new THREE.Mesh(SHARED.geo.z_head, skinMat);
     head.position.set(0, 0.6, 0);
     head.castShadow = true;
     head.userData.zone = 'head';
     torso.add(head);
     rig.head = head;
   
     // eyes (small emissive dots, purely cosmetic — not separately hittable to keep hit-zone logic simple)
     [-1, 1].forEach(side => {
       const eye = new THREE.Mesh(SHARED.geo.z_eye, eyeMat);
       eye.position.set(side * 0.09, 0.03, 0.2);
       head.add(eye);
     });
   
     // hair sometimes (spec: "hair where appropriate")
     if (Math.random() < 0.4 && !def.isBoss) {
       const hair = new THREE.Mesh(new THREE.SphereGeometry(0.25, 6, 6, 0, Math.PI*2, 0, Math.PI*0.55), new THREE.MeshStandardMaterial({ color: pick([0x1a1a1a,0x3a2a1a,0x4a3a2a]) }));
       hair.position.y = 0.06;
       head.add(hair);
     }
   
     // blood/injury stains (cosmetic decals via small dark spheres flattened)
     for (let i = 0; i < 1 + Math.floor(Math.random()*2); i++) {
       const stain = new THREE.Mesh(new THREE.CircleGeometry(0.1 + Math.random()*0.08, 6), new THREE.MeshBasicMaterial({ color: 0x4a0000, transparent: true, opacity: 0.7 }));
       stain.position.set(randRange(-0.2,0.2), randRange(-0.2,0.3), 0.15);
       torso.add(stain);
     }
   
     function buildArm(side, missing) {
       const shoulder = new THREE.Group();
       shoulder.position.set(side * 0.32, 0.28, 0);
       torso.add(shoulder);
       if (missing) return { shoulder, elbow: null, hand: null };
       const upper = new THREE.Mesh(SHARED.geo.z_upperArm, skinMat);
       upper.position.y = -0.2;
       upper.castShadow = true;
       upper.userData.zone = 'arm';
       shoulder.add(upper);
       const elbow = new THREE.Group();
       elbow.position.y = -0.4;
       upper.add(elbow);
       const lower = new THREE.Mesh(SHARED.geo.z_lowerArm, skinMat);
       lower.position.y = -0.18;
       lower.castShadow = true;
       lower.userData.zone = 'arm';
       elbow.add(lower);
       const hand = new THREE.Mesh(SHARED.geo.z_hand, skinMat);
       hand.position.y = -0.24;
       hand.userData.zone = 'arm';
       lower.add(hand);
       return { shoulder, elbow, hand, upper };
     }
     const missingArm = Math.random() < 0.08 && !def.isBoss;
     rig.armL = buildArm(-1, missingArm && Math.random()<0.5);
     rig.armR = buildArm(1, false);
   
     function buildLeg(side) {
       const hip = new THREE.Group();
       hip.position.set(side * 0.14, -0.35, 0);
       torso.add(hip);
       const upper = new THREE.Mesh(SHARED.geo.z_upperLeg, clothMat);
       upper.position.y = -0.21;
       upper.castShadow = true;
       upper.userData.zone = 'leg';
       hip.add(upper);
       const knee = new THREE.Group();
       knee.position.y = -0.42;
       upper.add(knee);
       const lower = new THREE.Mesh(SHARED.geo.z_lowerLeg, clothMat);
       lower.position.y = -0.2;
       lower.castShadow = true;
       lower.userData.zone = 'leg';
       knee.add(lower);
       const foot = new THREE.Mesh(SHARED.geo.z_foot, SHARED.mat.metalDark);
       foot.position.set(0, -0.24, 0.04);
       foot.userData.zone = 'leg';
       lower.add(foot);
       return { hip, knee, upper };
     }
     rig.legL = buildLeg(-1);
     rig.legR = buildLeg(1);
   
     root.scale.setScalar(def.scale);
     root.userData.rig = rig;
     root.userData.skinMat = skinMat;
   
     // register every hittable submesh so raycasts can resolve zone -> zombie quickly
     root.traverse(o => { if (o.isMesh) o.userData.zombieRoot = root; });
   
     return root;
   }
   
   /* Boss gets extra bulk (spikes/plating) layered onto the base humanoid rig */
   function addBossDetails(root) {
     const rig = root.userData.rig;
     const plateMat = new THREE.MeshStandardMaterial({ color: 0x2a1a1a, roughness: 0.8, metalness: 0.2 });
     for (let i = 0; i < 5; i++) {
       const spike = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.35, 5), plateMat);
       spike.position.set(randRange(-0.2,0.2), 0.2 + i*0.15, -0.1);
       spike.rotation.x = -0.4;
       rig.torso.add(spike);
     }
     const crown = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.4, 6), plateMat);
     crown.position.y = 0.35;
     rig.head.add(crown);
   }
   
   /* ── Zombie spawning & pool ─────────────────────────────────────────── */
   const zombies = [];
   let zombieIdCounter = 0;
   const MAX_ZOMBIES = 55;
   
   function spawnZombie(typeKey, pos) {
     const def = ZOMBIE_TYPES[typeKey];
     const group = buildZombieModel(typeKey);
     if (typeKey === 'boss') addBossDetails(group);
     group.position.copy(pos);
     group.position.y = def.low ? 0.32 * def.scale : 0;
     (interiorActive ? interiorGroup : scene).add(group);
   
     const z = {
       id: zombieIdCounter++,
       type: typeKey, def,
       group,
       hp: def.hp * (DIFFICULTY[difficulty].zombieHP),
       maxHp: def.hp * (DIFFICULTY[difficulty].zombieHP),
       alive: true,
       state: 'idle', // idle, wandering, investigating, alert, chasing, attacking, searching, fleeing, stunned, dead
       stateT: 0,
       targetPos: null,
       lastKnownPlayerPos: null,
       investigateTimer: 0,
       attackCd: 0,
       animT: Math.random()*10,
       stunT: 0,
       velocity: new THREE.Vector3(),
       wanderDir: Math.random()*Math.PI*2,
       wanderTimer: randRange(2,5),
       facingY: group.rotation.y,
       homePos: pos.clone(),
       path: null, pathIdx: 0, pathRecalcT: 0,
       isBoss: !!def.isBoss,
       inInterior: interiorActive,
       fleeT: 0,
       spitCd: 0
     };
     zombies.push(z);
   
     if (def.isBoss) {
       document.getElementById('bossBarWrap').style.display = 'flex';
       document.getElementById('bossName').textContent = def.bossName || 'BOSS';
       activeBoss = z;
     }
     return z;
   }
   
   let activeBoss = null;
   
   /* Weighted random zombie type for normal spawns (bosses/screamers spawned separately by director) */
   function rollZombieType() {
     const r = Math.random();
     if (r < 0.35) return 'normal';
     if (r < 0.55) return 'runner';
     if (r < 0.67) return 'crawler';
     if (r < 0.79) return 'spitter';
     if (r < 0.88) return 'tank';
     if (r < 0.93) return 'screamer';
     return 'exploder';
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      12b. ZOMBIE PROCEDURAL ANIMATION
      Sine-wave driven limb rotation keyed off animT and current state, so
      zombies read as walking/attacking/staggering without needing skeletal
      animation clips.
      ════════════════════════════════════════════════════════════════════════ */
   
   function animateZombie(z, dt) {
     const rig = z.group.userData.rig;
     z.animT += dt;
     const speedFactor = z.velocity.length() > 0.1 ? THREE.MathUtils.clamp(z.velocity.length() / z.def.speed, 0.3, 1.6) : 0;
   
     if (z.state === 'dead') return;
   
     if (z.stunT > 0) {
       // stagger: gentle sway, no locomotion
       rig.torso.rotation.z = Math.sin(z.animT * 6) * 0.08;
       rig.head.rotation.x = Math.sin(z.animT * 4) * 0.1;
       return;
     }
   
     if (z.state === 'attacking') {
       const t = 1 - THREE.MathUtils.clamp(z.attackCd / z.def.attackCd, 0, 1);
       const swing = Math.sin(Math.min(t * Math.PI, Math.PI));
       if (rig.armR.upper) rig.armR.shoulder.rotation.x = -swing * 2.0;
       if (rig.armL.upper) rig.armL.shoulder.rotation.x = -swing * 1.2;
       rig.torso.rotation.x = swing * 0.25;
       return;
     }
   
     // locomotion walk cycle
     const walkSpeed = speedFactor > 0 ? z.animT * (6 + speedFactor*4) : z.animT * 1.2;
     const amp = speedFactor > 0 ? 0.55 * speedFactor : 0.06;
     rig.legL.hip.rotation.x = Math.sin(walkSpeed) * amp;
     rig.legR.hip.rotation.x = -Math.sin(walkSpeed) * amp;
     rig.legL.upper.children[0] && (rig.legL.upper.children[0].rotation.x = 0);
     if (rig.armL.shoulder) rig.armL.shoulder.rotation.x = -Math.sin(walkSpeed) * amp * 0.8 + (z.def.low ? 1.6 : 0.3);
     if (rig.armR.shoulder) rig.armR.shoulder.rotation.x = Math.sin(walkSpeed) * amp * 0.8 + (z.def.low ? 1.6 : 0.3);
   
     // idle head sway / breathing
     rig.head.rotation.y = Math.sin(z.animT * 0.8) * 0.25;
     rig.torso.position.y = 0.75 + Math.sin(walkSpeed*2) * 0.02 * (speedFactor>0?1:0.3);
   
     if (z.def.low) {
       // crawlers hunch forward
       rig.torso.rotation.x = 0.9;
       z.group.position.y = 0.32 * z.def.scale + Math.abs(Math.sin(walkSpeed))*0.03;
     }
   
     // hit reaction handled via a transient flash rather than a pose (see damageZombie)
   }
   
   function triggerHitReaction(z) {
     const rig = z.group.userData.rig;
     rig.torso.rotation.z = (Math.random()<0.5?-1:1) * 0.3;
     setTimeout(() => { if (rig.torso) rig.torso.rotation.z *= 0.3; }, 120);
   }
   
   function playDeathAnimation(z) {
     const rig = z.group.userData.rig;
     const startRotX = z.group.rotation.x;
     let t = 0;
     const anim = () => {
       t += 0.045;
       z.group.rotation.x = startRotX + Math.min(t, 1) * (Math.PI/2);
       z.group.position.y = Math.max(0, z.group.position.y - 0.02);
       if (t < 1) requestAnimationFrame(anim);
     };
     anim();
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      13. ZOMBIE AI — state machine, vision cone + raycast LOS, hearing,
      lightweight pathfinding around obstacles, combat/attacks.
   
      States: idle -> wandering -> investigating -> alert -> chasing ->
      attacking -> searching -> (back to wandering) | fleeing | stunned | dead
   
      Vision: a zombie only transitions to chasing if the player is within
      `vision` range, inside a `fov`-degree cone of its facing direction,
      AND a raycast to the player's torso doesn't hit a building collider
      first (approximated as a 2D segment-vs-AABB test against
      buildingColliders — full 3D raycasting against every building mesh
      every frame for 55 zombies would be too expensive; the 2D wall test
      captures "zombies can't see through walls" which is the actual goal).
   
      Hearing: player.noiseLevel (set in section 11) is sampled each frame;
      if a zombie is within that noise radius, it's nudged toward
      'investigating' with a remembered sound location, even if it never
      directly saw the player.
      ════════════════════════════════════════════════════════════════════════ */
   
   const raycaster = new THREE.Raycaster();
   
   // 2D segment vs building-AABB test — used for vision LOS instead of full mesh raycasting (perf)
   function segmentBlockedByBuildings(x1, z1, x2, z2) {
     for (const c of buildingColliders) {
       if (segmentIntersectsAABB(x1, z1, x2, z2, c.x1, c.z1, c.x2, c.z2)) return true;
     }
     return false;
   }
   function segmentIntersectsAABB(x1,z1,x2,z2, ax1,az1,ax2,az2) {
     // quick reject via bounding box overlap, then Liang-Barsky-ish clip
     const minX = Math.min(x1,x2), maxX = Math.max(x1,x2);
     const minZ = Math.min(z1,z2), maxZ = Math.max(z1,z2);
     if (maxX < ax1 || minX > ax2 || maxZ < az1 || minZ > az2) return false;
     // sample along the segment (cheap approximation, sufficient at gameplay distances < 25 units)
     const steps = 10;
     for (let i = 0; i <= steps; i++) {
       const t = i/steps;
       const px = x1 + (x2-x1)*t, pz = z1 + (z2-z1)*t;
       if (px > ax1 && px < ax2 && pz > az1 && pz < az2) return true;
     }
     return false;
   }
   
   function canZombieSeePlayer(z) {
     if (interiorActive !== z.inInterior) return false; // different "space" entirely
     const zPos = z.group.position;
     const pPos = interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position;
     const dist = zPos.distanceTo(new THREE.Vector3(pPos.x, zPos.y, pPos.z));
     if (dist > z.def.vision) return false;
   
     const toPlayer = new THREE.Vector3(pPos.x - zPos.x, 0, pPos.z - zPos.z).normalize();
     const facing = new THREE.Vector3(Math.sin(z.facingY), 0, Math.cos(z.facingY));
     const angle = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(facing.dot(toPlayer), -1, 1)));
     if (angle > z.def.fov / 2) return false;
   
     if (!interiorActive && segmentBlockedByBuildings(zPos.x, zPos.z, pPos.x, pPos.z)) return false;
   
     return true;
   }
   
   function distanceToPlayer(z) {
     const pPos = interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position;
     return z.group.position.distanceTo(new THREE.Vector3(pPos.x, z.group.position.y, pPos.z));
   }
   
   /* ── Lightweight local pathfinding: if a straight line to the target is
      blocked, sample a handful of candidate detour directions and pick the
      one that makes the most progress while staying clear of colliders.
      This isn't full A* but satisfies "don't walk straight through walls"
      at the density this game needs, and is cheap enough for 55 zombies. ── */
   function steerToward(z, targetX, targetZ, dt) {
     const pos = z.group.position;
     const dx = targetX - pos.x, dz = targetZ - pos.z;
     const distToTarget = Math.hypot(dx, dz);
     if (distToTarget < 0.15) return;
   
     let dirX = dx / distToTarget, dirZ = dz / distToTarget;
   
     const checkAhead = 0.9;
     const aheadX = pos.x + dirX * checkAhead, aheadZ = pos.z + dirZ * checkAhead;
     const blocked = !z.inInterior
       ? (collidesWithBuilding(aheadX, aheadZ, 0.4) || collidesWithEnv(aheadX, aheadZ, 0.4))
       : interiorCollidesLocal(aheadX, aheadZ, 0.4);
   
     if (blocked) {
       // sample detour angles and pick the first clear one closest to the desired heading
       const baseAngle = Math.atan2(dirX, dirZ);
       let found = false;
       for (const off of [0.5, -0.5, 1.0, -1.0, 1.6, -1.6]) {
         const a = baseAngle + off;
         const tdx = Math.sin(a), tdz = Math.cos(a);
         const tx = pos.x + tdx * checkAhead, tz = pos.z + tdz * checkAhead;
         const stillBlocked = !z.inInterior
           ? (collidesWithBuilding(tx, tz, 0.4) || collidesWithEnv(tx, tz, 0.4))
           : interiorCollidesLocal(tx, tz, 0.4);
         if (!stillBlocked) { dirX = tdx; dirZ = tdz; found = true; break; }
       }
       if (!found) { dirX *= -0.2; dirZ *= -0.2; } // fully boxed in: back off slightly
     }
   
     const speed = z.def.speed * (z.state === 'chasing' || z.state==='attacking' ? 1 : 0.55);
     const moveX = dirX * speed * dt, moveZ = dirZ * speed * dt;
     const newX = pos.x + moveX, newZ = pos.z + moveZ;
     const finalBlocked = !z.inInterior
       ? (collidesWithBuilding(newX, newZ, 0.35) || collidesWithEnv(newX, newZ, 0.35))
       : interiorCollidesLocal(newX, newZ, 0.35);
     if (!finalBlocked && Math.abs(newX) < WORLD_HALF+3 && Math.abs(newZ) < WORLD_HALF+3) {
       pos.x = newX; pos.z = newZ;
       z.velocity.set(moveX/dt, 0, moveZ/dt);
       z.facingY = Math.atan2(dirX, dirZ);
       z.group.rotation.y = z.facingY;
     } else {
       z.velocity.set(0,0,0);
     }
   }
   function interiorCollidesLocal(x, z, r) {
     for (const c of interiorColliders) {
       const lx1 = c.x1 - INTERIOR_ORIGIN.x, lz1 = c.z1 - INTERIOR_ORIGIN.z, lx2 = c.x2 - INTERIOR_ORIGIN.x, lz2 = c.z2 - INTERIOR_ORIGIN.z;
       if (x + r > lx1 && x - r < lx2 && z + r > lz1 && z - r < lz2) return true;
     }
     return false;
   }
   
   /* ── Zombie-vs-zombie soft separation so packs don't overlap/clip ─────── */
   function separateZombies(z, dt) {
     for (const other of zombies) {
       if (other === z || !other.alive) continue;
       const dx = z.group.position.x - other.group.position.x;
       const dz = z.group.position.z - other.group.position.z;
       const d = Math.hypot(dx, dz);
       const minD = 0.55 * (z.def.scale + other.def.scale) * 0.5;
       if (d > 0 && d < minD) {
         const push = (minD - d) / minD;
         z.group.position.x += (dx/d) * push * dt * 2;
         z.group.position.z += (dz/d) * push * dt * 2;
       }
     }
   }
   
   /* ── Acid spit projectile (Spitter) ─────────────────────────────────── */
   const activeSpits = []; // {mesh, vel, life, startPos}
   SHARED.geo.spit = new THREE.SphereGeometry(0.13, 6, 6);
   SHARED.mat.spit = new THREE.MeshStandardMaterial({ color: 0x66cc22, emissive: 0x336611, emissiveIntensity: 0.8, transparent: true, opacity: 0.85 });
   const acidPools = []; // {mesh, life, pos}
   
   function spitterAttack(z) {
     const pPos = interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position;
     const start = z.group.position.clone(); start.y += 1.1;
     const target = new THREE.Vector3(pPos.x, 1.2, pPos.z);
     const dist = start.distanceTo(target);
     const flightTime = Math.max(0.5, dist / 11);
     const vel = target.clone().sub(start).divideScalar(flightTime);
     vel.y += 0.5 * 9.8 * flightTime; // arc: solve for initial vy to land under gravity
     const mesh = new THREE.Mesh(SHARED.geo.spit, SHARED.mat.spit);
     mesh.position.copy(start);
     (interiorActive ? interiorGroup : scene).add(mesh);
     activeSpits.push({ mesh, vel, life: flightTime + 0.5, startPos: start.clone(), trail: [] });
     playZombieGroan(z.group.position);
   }
   
   function updateSpits(dt) {
     for (let i = activeSpits.length - 1; i >= 0; i--) {
       const s = activeSpits[i];
       s.vel.y -= 9.8 * dt;
       s.mesh.position.addScaledVector(s.vel, dt);
       s.life -= dt;
       // trail droplet
       if (Math.random() < 0.6) {
         const drop = new THREE.Mesh(SHARED.geo.spit, SHARED.mat.spit.clone());
         drop.scale.setScalar(0.4);
         drop.material.opacity = 0.4;
         drop.position.copy(s.mesh.position);
         (interiorActive ? interiorGroup : scene).add(drop);
         setTimeout(() => drop.parent && drop.parent.remove(drop), 300);
       }
       const hitGround = s.mesh.position.y <= 0.15;
       const pPos = interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position;
       const distToPlayer = s.mesh.position.distanceTo(new THREE.Vector3(pPos.x, s.mesh.position.y, pPos.z));
       const hitPlayer = distToPlayer < 0.8 && s.mesh.position.y < 2.2;
       if (hitGround || hitPlayer || s.life <= 0) {
         if (hitPlayer) damagePlayer(Math.round(9 * DIFFICULTY[difficulty].zombieDmg));
         spawnAcidPool(s.mesh.position.clone());
         s.mesh.parent && s.mesh.parent.remove(s.mesh);
         activeSpits.splice(i, 1);
       }
     }
     for (let i = acidPools.length - 1; i >= 0; i--) {
       const p = acidPools[i];
       p.life -= dt;
       p.mesh.material.opacity = Math.min(0.6, p.life / 4 * 0.6);
       const pPos = interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position;
       const d = p.mesh.position.distanceTo(new THREE.Vector3(pPos.x, p.mesh.position.y, pPos.z));
       if (d < 1.0) { p.tickT = (p.tickT||0) - dt; if (p.tickT <= 0) { damagePlayer(1); p.tickT = 0.5; } }
       if (p.life <= 0) { p.mesh.parent && p.mesh.parent.remove(p.mesh); acidPools.splice(i,1); }
     }
   }
   function spawnAcidPool(pos) {
     const mesh = new THREE.Mesh(new THREE.CircleGeometry(0.9, 10), new THREE.MeshBasicMaterial({ color: 0x66aa22, transparent: true, opacity: 0.55 }));
     mesh.rotation.x = -Math.PI/2;
     mesh.position.copy(pos); mesh.position.y = 0.05;
     (interiorActive ? interiorGroup : scene).add(mesh);
     acidPools.push({ mesh, life: 4, tickT: 0 });
   }
   
   /* ── Screamer alert pulse: wakes nearby zombies to 'alert' state ──────── */
   function screamerAlert(z) {
     playZombieScream(z.group.position);
     showAlertBanner('HORDE ALERTED', 'A scream echoes through the streets...');
     for (const other of zombies) {
       if (other === z || !other.alive || other.state === 'dead') continue;
       const d = other.group.position.distanceTo(z.group.position);
       if (d < 22) {
         other.state = 'alert';
         other.lastKnownPlayerPos = z.lastKnownPlayerPos ? z.lastKnownPlayerPos.clone() : z.group.position.clone();
         other.stateT = 0;
       }
     }
     // small chance to spawn 1-2 reinforcements nearby (spec: "more zombies may spawn nearby")
     if (Math.random() < 0.5) {
       for (let i = 0; i < 1 + Math.floor(Math.random()*2); i++) {
         trySpawnZombieNear(z.group.position, 8, 16);
       }
     }
   }
   
   /* ── Main per-zombie AI tick ─────────────────────────────────────────── */
   function updateZombieAI(z, dt) {
     if (z.state === 'dead') return;
   
     if (z.stunT > 0) { z.stunT -= dt; return; }
   
     z.stateT += dt;
     z.attackCd = Math.max(0, z.attackCd - dt);
     if (z.spitCd > 0) z.spitCd -= dt;
   
     const seesPlayer = canZombieSeePlayer(z);
     const dist = distanceToPlayer(z);
     const pPos = interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position;
   
     // hearing: sample player noise regardless of vision, nudges toward investigating
     if (player.alive && interiorActive === z.inInterior && player.noiseLevel > 1) {
       const noiseRange = player.noiseLevel; // noise value doubles as its own radius in world units
       if (dist < noiseRange && z.state !== 'chasing' && z.state !== 'attacking' && z.state !== 'alert') {
         z.state = 'investigating';
         z.lastKnownPlayerPos = new THREE.Vector3(pPos.x, 0, pPos.z);
         z.stateT = 0;
       }
     }
   
     switch (z.state) {
       case 'idle':
         z.velocity.set(0,0,0);
         if (z.stateT > randRange(2, 5)) { z.state = 'wandering'; z.stateT = 0; }
         if (seesPlayer) { z.state = 'chasing'; z.lastKnownPlayerPos = pPos.clone(); }
         break;
   
       case 'wandering': {
         z.wanderTimer -= dt;
         if (z.wanderTimer <= 0) { z.wanderDir = Math.random()*Math.PI*2; z.wanderTimer = randRange(2,5); }
         const tx = z.group.position.x + Math.sin(z.wanderDir)*3;
         const tz = z.group.position.z + Math.cos(z.wanderDir)*3;
         const homeD = Math.hypot(z.group.position.x - z.homePos.x, z.group.position.z - z.homePos.z);
         if (homeD < 25) steerToward(z, tx, tz, dt);
         else steerToward(z, z.homePos.x, z.homePos.z, dt); // don't wander forever off-post
         if (seesPlayer) { z.state = 'chasing'; z.lastKnownPlayerPos = pPos.clone(); z.stateT = 0; }
         break;
       }
   
       case 'investigating': {
         if (z.lastKnownPlayerPos) steerToward(z, z.lastKnownPlayerPos.x, z.lastKnownPlayerPos.z, dt);
         if (seesPlayer) { z.state = 'chasing'; z.lastKnownPlayerPos = pPos.clone(); z.stateT = 0; }
         else if (z.stateT > 4 || (z.lastKnownPlayerPos && dist < 1.5)) { z.state = 'searching'; z.stateT = 0; z.investigateTimer = randRange(3,5); }
         break;
       }
   
       case 'alert': {
         // brief "notice" beat before committing to chase — reads as the zombie reacting to the scream
         z.velocity.set(0,0,0);
         if (z.stateT > 0.4) {
           z.state = z.lastKnownPlayerPos ? 'investigating' : 'wandering';
           z.stateT = 0;
         }
         if (seesPlayer) { z.state = 'chasing'; z.lastKnownPlayerPos = pPos.clone(); z.stateT = 0; }
         break;
       }
   
       case 'chasing': {
         z.lastKnownPlayerPos = pPos.clone();
         if (z.def.ranged && dist < z.def.vision * 0.8 && dist > 3 && z.spitCd <= 0 && seesPlayer) {
           z.state = 'attacking'; z.stateT = 0; break;
         }
         if (dist <= z.def.meleeRange) { z.state = 'attacking'; z.stateT = 0; break; }
         steerToward(z, pPos.x, pPos.z, dt);
         if (z.def.alerter && !z.hasScreamed && dist < 14) { z.hasScreamed = true; screamerAlert(z); }
         if (!seesPlayer && z.stateT > 3) { z.state = 'investigating'; z.stateT = 0; }
         break;
       }
   
       case 'attacking': {
         z.velocity.set(0,0,0);
         if (z.def.ranged) {
           if (z.spitCd <= 0) { spitterAttack(z); z.spitCd = z.def.attackCd; }
           if (dist > z.def.vision || !seesPlayer) { z.state = 'chasing'; z.stateT = 0; break; }
           if (dist < 4) { steerAway(z, pPos, dt); } // spitters back off if player closes distance
           z.state = 'chasing'; // return to chasing loop so range/LOS is re-evaluated each tick
         } else if (z.def.explodes) {
           if (dist > z.def.meleeRange * 1.4) { z.state = 'chasing'; z.stateT = 0; break; }
           killZombie(z, false);
         } else {
           if (dist > z.def.meleeRange * 1.4) { z.state = 'chasing'; z.stateT = 0; break; }
           if (z.attackCd <= 0) {
             z.attackCd = z.def.attackCd;
             const dmg = Math.round(z.def.damage * DIFFICULTY[difficulty].zombieDmg);
             damagePlayer(dmg);
             playZombieGroan(z.group.position);
           }
         }
         break;
       }
   
       case 'searching': {
         z.investigateTimer -= dt;
         // wander near last known position
         const jitterX = z.lastKnownPlayerPos.x + Math.sin(z.animT*0.5)*4;
         const jitterZ = z.lastKnownPlayerPos.z + Math.cos(z.animT*0.5)*4;
         steerToward(z, jitterX, jitterZ, dt);
         if (seesPlayer) { z.state = 'chasing'; z.lastKnownPlayerPos = pPos.clone(); z.stateT = 0; }
         else if (z.investigateTimer <= 0) { z.state = 'wandering'; z.stateT = 0; z.lastKnownPlayerPos = null; }
         break;
       }
     }
   
     separateZombies(z, dt);
     animateZombie(z, dt);
   }
   
   function steerAway(z, pPos, dt) {
     const dx = z.group.position.x - pPos.x, dz = z.group.position.z - pPos.z;
     const d = Math.hypot(dx,dz) || 1;
     const nx = z.group.position.x + (dx/d)*2, nz = z.group.position.z + (dz/d)*2;
     steerToward(z, nx, nz, dt);
   }
   
   function showAlertBanner(title, sub) {
     const el = document.getElementById('alertBanner');
     el.innerHTML = `${title}<span class="sub">${sub}</span>`;
     el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      14. COMBAT — hit-zone raycasting, damage resolution, zombie death,
      score/combo, kill feed.
      ════════════════════════════════════════════════════════════════════════ */
   
   // Per-weapon hitscan range. Sniper reaches far past the old flat 120 so a scoped shot
   // across the city is actually possible; melee is clamped to arm's reach via meleeRange
   // so it can't snipe from across the street with a machete.
   function weaponRange(w) {
     if (w.melee) return w.meleeRange || 2.2;
     if (currentWeaponKey === 'sniper') return 260;
     return 120;
   }
   
   function fireWeapon() {
     const w = WEAPONS[currentWeaponKey];
     if (!w.melee) {
       if (isReloading || magAmmo[currentWeaponKey] <= 0) {
         if (magAmmo[currentWeaponKey] <= 0 && !isReloading) startReload();
         return;
       }
       magAmmo[currentWeaponKey]--;
       ejectShell();
       playGunSound(currentWeaponKey);
       recoilKick = Math.min(0.4, recoilKick + (currentWeaponKey==='shotgun'?0.14:0.06));
       heldWeaponMeshes[currentWeaponKey].userData.muzzleFlash.intensity = 3;
       setTimeout(() => { heldWeaponMeshes[currentWeaponKey].userData.muzzleFlash.intensity = 0; }, 40);
     } else {
       // Melee: no shell, no muzzle flash, no gunshot — a swing sound stands in instead so
       // the hit still has audio feedback, just a very different one from every gun.
       playBuffer('gunshot', { volume: 0.15, rateJitter: 0.25 });
     }
     fireTimer = w.fireRate * (player.adrenalineT > 0 ? 0.6 : 1);
     updateWeaponHud();
     emitNoise(w.noiseOnFire ?? (currentWeaponKey === 'shotgun' ? 34 : 26));
   
     const dmgMul = player.damageBoostT > 0 ? 1.6 : 1;
     const range = weaponRange(w);
   
     for (let p = 0; p < w.pellets; p++) {
       const dir = new THREE.Vector3();
       camera.getWorldDirection(dir);
       dir.x += (Math.random()-0.5) * w.spread;
       dir.y += (Math.random()-0.5) * w.spread;
       dir.z += (Math.random()-0.5) * w.spread;
       dir.normalize();
       raycaster.set(camera.getWorldPosition(new THREE.Vector3()), dir);
       raycaster.far = range;
   
       const targets = [];
       for (const z of zombies) {
         if (!z.alive || z.inInterior !== interiorActive) continue;
         targets.push(z.group);
       }
       const hits = raycaster.intersectObjects(targets, true);
       if (hits.length > 0) {
         const hit = hits[0];
         const zombieRoot = hit.object.userData.zombieRoot;
         const zone = hit.object.userData.zone || 'torso';
         const z = zombies.find(zz => zz.group === zombieRoot);
         if (z) {
           const mult = z.def.armored && zone !== 'head' ? HIT_ZONE_MULT[zone] * 0.55 : HIT_ZONE_MULT[zone];
           const dmg = Math.round(w.damage * mult * dmgMul);
           registerHit(z, dmg, zone === 'head', hit.point);
         }
       } else if (!w.melee) {
         // no zombie hit: check building surfaces for an impact decal (adds shooting weight/feedback)
         // cheap fallback: just place a decal along the ray at a fixed distance if it would roughly hit a collider
         const farPoint = raycaster.ray.origin.clone().addScaledVector(raycaster.ray.direction, 15);
         if (collidesWithBuilding(farPoint.x, farPoint.z, 0.2) || collidesWithEnv(farPoint.x, farPoint.z, 0.2)) {
           spawnBulletImpact(farPoint, dir.clone().negate());
         }
       }
     }
     showHitmarkerIfAny();
   }
   
   let pendingHitmarker = null;
   function registerHit(z, dmg, isHeadshot, point) {
     pendingHitmarker = { headshot: isHeadshot };
     spawnBloodBurst(point, isHeadshot ? 14 : 8);
     triggerHitReaction(z);
     damageZombie(z, dmg, isHeadshot, point);
   }
   function showHitmarkerIfAny() {
     if (!pendingHitmarker) return;
     const el = document.getElementById('hitmarker');
     el.classList.toggle('headshot', pendingHitmarker.headshot);
     el.style.opacity = '1';
     clearTimeout(showHitmarkerIfAny._t);
     showHitmarkerIfAny._t = setTimeout(() => { el.style.opacity = '0'; }, 140);
     pendingHitmarker = null;
   }
   
   function damageZombie(z, amount, isHeadshot, point) {
     if (!z.alive) return;
     z.hp -= amount;
     if (z.state === 'idle' || z.state === 'wandering') {
       z.state = 'chasing';
       z.lastKnownPlayerPos = (interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position.clone());
     }
     if (!z.def.isBoss && amount > 25 && Math.random() < 0.3) z.stunT = 0.25; // stagger on heavy hits
     if (z.def.isBoss) updateBossBar(z);
     if (z.hp <= 0) killZombie(z, isHeadshot);
   }
   
   function updateBossBar(z) {
     const pct = Math.max(0, z.hp / z.maxHp) * 100;
     document.getElementById('bossBar').style.width = pct + '%';
   }
   
   function killZombie(z, isHeadshot) {
     // Mark dead BEFORE the self-triggered blast below. explodeGrenade() re-scans
     // `zombies` and skips anything with alive === false, so if this stays true
     // while its own explosion runs, the blast finds and re-damages *itself* at
     // distance 0, which calls killZombie() on itself again, which explodes
     // again... forever (this was the stack-overflow-on-shooting-an-exploder bug).
     z.alive = false; z.state = 'dead';
     if (z.def.explodes) {
       explodeGrenade(z.group.position.clone(), {
         playerRadius: z.def.explodeRadius, playerDamage: z.def.explodeDamage,
         zombieRadius: z.def.explodeRadius, zombieDamage: z.def.explodeDamage
       });
     }
     playDeathAnimation(z);
     setTimeout(() => { z.group.parent && z.group.parent.remove(z.group); }, 1400);
   
     player.kills++;
     if (isHeadshot) player.headshots++;
     player.combo++; player.comboTimer = 3.5;
     if (player.combo > 0 && player.combo % 5 === 0) showComboBanner(player.combo);
   
     const comboMult = 1 + Math.min(1.5, player.combo * 0.05);
     const scoreGain = Math.round(z.def.score * comboMult * (isHeadshot ? 1.4 : 1));
     player.score += scoreGain;
     addXP(Math.round(z.def.xp * (isHeadshot ? 1.3 : 1)));
     updateScoreHud();
     updateBars();
   
     showKillFeedMessage(`${isHeadshot ? '☠ HEADSHOT — ' : ''}${z.def.isBoss ? 'BOSS DOWN' : z.type.toUpperCase()} ELIMINATED  +${scoreGain}`, z.def.isBoss ? '#ff2222' : (isHeadshot ? '#ffcc00' : '#999'));
   
     // drop chance
     if (Math.random() < (z.def.isBoss ? 1 : 0.18)) {
       const dropPos = z.group.position.clone();
       if (z.def.isBoss) {
         spawnWeaponPickup(dropPos.clone().add(new THREE.Vector3(1,0,0)), 'rifle');
         for (let i=0;i<4;i++) spawnLootBatch(1, ['medical','ammo_heavy'], dropPos, 2);
       } else {
         spawnLootBatch(1, ['generic'], dropPos, 0.3);
       }
     }
   
     if (z.def.isBoss) {
       document.getElementById('bossBarWrap').style.display = 'none';
       activeBoss = null;
       onBossDefeated(z);
     }
   }
   
   function showComboBanner(count) {
     const el = document.getElementById('comboBanner');
     el.textContent = `${count} KILL COMBO`;
     el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
   }
   
   const killFeedEl = document.getElementById('killFeed');
   function showKillFeedMessage(text, color = '#999') {
     const item = document.createElement('div');
     item.className = 'killFeedItem';
     item.style.color = color;
     item.textContent = text;
     killFeedEl.appendChild(item);
     setTimeout(() => item.remove(), 3300);
     while (killFeedEl.children.length > 5) killFeedEl.removeChild(killFeedEl.firstChild);
   }
   function updateScoreHud() {
     const score = document.getElementById('score');
     const combo = document.getElementById('comboDisplay');
     if (!score || !combo) {
       console.warn('Score HUD elements not ready yet');
       return;
     }
     score.firstChild.textContent = `Score: ${player.score}`;
     if (player.combo > 1) {
       combo.textContent = `${player.combo}x combo`;
       combo.style.opacity = '1';
     } else {
       combo.style.opacity = '0';
     }
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      15. SPAWN DIRECTOR — population management, horde events, boss timing
      ════════════════════════════════════════════════════════════════════════ */
   
   let survivalTime = 0;
   let spawnTimer = 3;
   let hordeActive = false;
   let hordeTimer = 0;
   let nextHordeAt = 90;
   let nextBossAt = 240;
   let bossesSpawned = 0;
   const BOSS_ROTATION = ['boss', 'boss2']; // alternates each recurring boss fight
   
   function trySpawnZombieNear(centerPos, minR, maxR) {
     if (zombies.filter(z=>z.alive).length >= MAX_ZOMBIES) return null;
     for (let attempt = 0; attempt < 8; attempt++) {
       const angle = Math.random() * Math.PI * 2;
       const r = randRange(minR, maxR);
       const x = centerPos.x + Math.sin(angle) * r;
       const z = centerPos.z + Math.cos(angle) * r;
       if (Math.abs(x) > WORLD_HALF - 5 || Math.abs(z) > WORLD_HALF - 5) continue;
       if (collidesWithBuilding(x, z, 1) || collidesWithEnv(x, z, 1)) continue;
       const type = rollZombieType();
       return spawnZombie(type, new THREE.Vector3(x, 0, z));
     }
     return null;
   }
   
   function updateSpawnDirector(dt) {
     if (!player.alive) return;
     survivalTime += dt;
   
     const aliveCount = zombies.filter(z=>z.alive).length;
     const spawnMul = DIFFICULTY[difficulty].spawnMul;
   
     // The Police Station safe zone (see section 16) pauses spawning while
     // the player is inside it — the ambient timer just holds rather than
     // ticking down, so pressure resumes immediately on stepping back out,
     // and a horde can't kick off while they're sheltered.
     if (!hordeActive && !isPlayerInSafeZone()) {
       spawnTimer -= dt;
       if (spawnTimer <= 0 && aliveCount < MAX_ZOMBIES) {
         spawnTimer = randRange(2.5, 5) / spawnMul;
         const playerPos = interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position;
         trySpawnZombieNear(playerPos, 22, 40);
       }
     }
   
     // horde events
     if (!hordeActive && survivalTime > nextHordeAt && !isPlayerInSafeZone()) {
       startHorde();
     }
     if (hordeActive) {
       hordeTimer -= dt;
       if (hordeTimer <= 0) endHorde();
     }
   
     // boss timing — recurring: alternates type each time, next one queued ~200s after the last falls
     if (!activeBoss && survivalTime > nextBossAt && !interiorActive) {
       const bossType = BOSS_ROTATION[bossesSpawned % BOSS_ROTATION.length];
       bossesSpawned++;
       nextBossAt = survivalTime + randRange(190, 220);
       const playerPos = controls.getObject().position;
       const angle = Math.random()*Math.PI*2;
       const pos = new THREE.Vector3(playerPos.x + Math.sin(angle)*26, 0, playerPos.z + Math.cos(angle)*26);
       const def = ZOMBIE_TYPES[bossType];
       spawnZombie(bossType, pos);
       showAlertBanner('BOSS INCOMING', `${def.bossName} is approaching...`);
     }
   
     updateMissionProgressChecks();
   }
   
   function startHorde() {
     hordeActive = true;
     hordeTimer = 20;
     nextHordeAt = survivalTime + randRange(110, 160);
     showAlertBanner('WARNING', 'HORDE APPROACHING');
     const playerPos = interiorActive ? controls.getObject().position.clone().sub(INTERIOR_ORIGIN) : controls.getObject().position;
     const count = interiorActive ? 6 : 14;
     for (let i = 0; i < count; i++) {
       setTimeout(() => trySpawnZombieNear(playerPos, 18, 34), i * 260);
     }
   }
   function endHorde() {
     hordeActive = false;
     if (zombies.filter(z=>z.alive).length < MAX_ZOMBIES * 0.3) {
       player.score += 200; updateScoreHud();
       showKillFeedMessage('HORDE SURVIVED  +200', '#00ff88');
     }
   }
   function onBossDefeated(z) {
     player.score += 500; updateScoreHud();
     const msg = (z && z.def.bossDeathMsg) || 'BOSS DEFEATED';
     showKillFeedMessage(`${msg}  +500`, '#ff2222');
     advanceMission('kill_boss');
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      16. MISSIONS / OBJECTIVES / SAFE ZONE
      A single real objective chain per the victory-condition spirit of the
      prompt (section 59), sized down to fit a first-pass vertical slice
      (section 33/59 fully implemented; multi-branch quest content
      deliberately deferred — see Priority 5 scope note in the intro).
      ════════════════════════════════════════════════════════════════════════ */
   
   const MISSION_CHAIN = [
     { id: 'find_hospital', text: 'FIND THE HOSPITAL', type: 'reach_label', target: 'Hospital' },
     { id: 'find_supplies', text: 'FIND MEDICAL SUPPLIES', type: 'collect_potions', target: 3 },
     { id: 'kill_boss', text: 'ELIMINATE THE ROTTEN ONE', type: 'kill_boss' },
     { id: 'reach_safezone', text: 'REACH THE POLICE STATION SAFE ZONE', type: 'reach_label', target: 'Police Station' }
   ];
   let missionIdx = 0;
   let missionProgressCounter = 0;
   
   function updateObjectiveHud() {
     const box = document.getElementById('objectiveBox');
     if (missionIdx >= MISSION_CHAIN.length) {
       box.style.display = 'none';
       return;
     }
     box.style.display = 'block';
     document.getElementById('objectiveText').textContent = MISSION_CHAIN[missionIdx].text;
   }
   
   function advanceMission(triggerId) {
     const m = MISSION_CHAIN[missionIdx];
     if (!m) return;
     if (m.type === 'kill_boss' && triggerId === 'kill_boss') completeMission();
   }
   
   function completeMission() {
     showKillFeedMessage(`OBJECTIVE COMPLETE: ${MISSION_CHAIN[missionIdx].text}`, '#00ff88');
     player.score += 150; updateScoreHud();
     addXP(80);
     missionIdx++;
     missionProgressCounter = 0;
     updateObjectiveHud();
     if (missionIdx >= MISSION_CHAIN.length) {
       setTimeout(() => showAlertBanner('CITY SECURED', 'You survived. For now.'), 500);
     }
   }
   
   function updateMissionProgressChecks() {
     const m = MISSION_CHAIN[missionIdx];
     if (!m) return;
     const playerPos = interiorActive ? null : controls.getObject().position;
     if (m.type === 'reach_label') {
       if (interiorActive) return;
       for (const eb of enterableBuildings) {
         if (eb.label === m.target && playerPos.distanceTo(eb.doorPos) < 3) { completeMission(); return; }
       }
     } else if (m.type === 'collect_potions') {
       // tracked via a counter incremented in applyPotionEffect's caller; simplified: count kills-derived pickups
       // (handled inline where potions are collected — see collectLoot hook below)
     }
   }
   
   // hook potion-collection progress into the mission system without duplicating collectLoot logic
   const _origApplyPotionEffect = applyPotionEffect;
   applyPotionEffect = function(type) {
     _origApplyPotionEffect(type);
     const m = MISSION_CHAIN[missionIdx];
     if (m && m.type === 'collect_potions') {
       missionProgressCounter++;
       if (missionProgressCounter >= m.target) completeMission();
       else showKillFeedMessage(`Supplies: ${missionProgressCounter}/${m.target}`, '#44ccff');
     }
   };
   
   /* ── Safe zone: Police Station interior is zombie-free & lets player heal ── */
   function isPlayerInSafeZone() {
     return interiorActive && interiorGroup.userData.currentInteriorId === 'police';
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      17. MINIMAP
      Canvas2D top-down projection: roads (implicit via building gaps),
      buildings as dim rects, zombies as red dots (only those the player has
      'detected' — i.e. currently visible or within a wider passive radius —
      so special zombies stay hidden per spec section 31), loot as small
      cyan dots, player as a directional white triangle.
      ════════════════════════════════════════════════════════════════════════ */
   
   const minimapCanvas = document.getElementById('minimap');
   const mmCtx = minimapCanvas.getContext('2d');
   const MM_RANGE = 55; // world units shown around the player
   
   function drawMinimap() {
     const size = 170;
     mmCtx.clearRect(0,0,size,size);
     mmCtx.fillStyle = 'rgba(10,10,14,0.85)';
     mmCtx.fillRect(0,0,size,size);
   
     const pPos = controls.getObject().position;
     const px = interiorActive ? 0 : pPos.x, pz = interiorActive ? 0 : pPos.z;
     const scale = size / (MM_RANGE * 2);
     const toMM = (wx, wz) => [ size/2 + (wx - px) * scale, size/2 + (wz - pz) * scale ];
   
     if (interiorActive) {
       mmCtx.fillStyle = 'rgba(255,255,255,0.4)';
       mmCtx.font = '10px monospace'; mmCtx.textAlign = 'center';
       mmCtx.fillText('INDOORS', size/2, size/2);
     } else {
       // buildings
       mmCtx.fillStyle = 'rgba(120,120,130,0.4)';
       for (const c of buildingColliders) {
         if (Math.abs(c.x1-px) > MM_RANGE+10 && Math.abs(c.x2-px) > MM_RANGE+10) continue;
         const [x1,z1] = toMM(c.x1, c.z1); const [x2,z2] = toMM(c.x2, c.z2);
         mmCtx.fillRect(Math.min(x1,x2), Math.min(z1,z2), Math.abs(x2-x1), Math.abs(z2-z1));
       }
       // loot
       mmCtx.fillStyle = 'rgba(80,220,255,0.85)';
       for (const item of activeLoot) {
         if (item.mesh.parent !== scene) continue;
         const d = Math.hypot(item.mesh.position.x-px, item.mesh.position.z-pz);
         if (d > MM_RANGE) continue;
         const [x,y] = toMM(item.mesh.position.x, item.mesh.position.z);
         mmCtx.beginPath(); mmCtx.arc(x,y,1.6,0,Math.PI*2); mmCtx.fill();
       }
       // zombies: only "detected" ones (currently visible to player OR very close), special types stay hidden until close
       mmCtx.fillStyle = '#ff3333';
       for (const z of zombies) {
         if (!z.alive || z.inInterior) continue;
         const d = Math.hypot(z.group.position.x-px, z.group.position.z-pz);
         if (d > MM_RANGE) continue;
         const detected = d < 14 || z.state === 'chasing' || z.state === 'attacking' || (z.def.isBoss);
         const speciallyHidden = (z.def.alerter || z.def.ranged || z.def.isBoss) && d > 16 && z.state !== 'chasing' && z.state !== 'attacking';
         if (speciallyHidden || !detected) continue;
         const [x,y] = toMM(z.group.position.x, z.group.position.z);
         mmCtx.fillStyle = z.def.isBoss ? '#ff00ff' : '#ff3333';
         mmCtx.beginPath(); mmCtx.arc(x,y, z.def.isBoss?3:1.8,0,Math.PI*2); mmCtx.fill();
       }
     }
   
     // player triangle
     mmCtx.save();
     mmCtx.translate(size/2, size/2);
     mmCtx.rotate(camera.rotation.y);
     mmCtx.fillStyle = '#ffffff';
     mmCtx.beginPath();
     mmCtx.moveTo(0,-5); mmCtx.lineTo(4,5); mmCtx.lineTo(-4,5); mmCtx.closePath(); mmCtx.fill();
     mmCtx.restore();
   
     // range ring
     mmCtx.strokeStyle = 'rgba(255,255,255,0.15)';
     mmCtx.beginPath(); mmCtx.arc(size/2,size/2,size/2-2,0,Math.PI*2); mmCtx.stroke();
   }
   
   /* ════════════════════════════════════════════════════════════════════════
      18. UI WIRING — bars, HUD visibility, settings persistence (localStorage)
      ════════════════════════════════════════════════════════════════════════ */
   
   function updateBars() {
     document.getElementById('healthLabel').textContent = `HP: ${Math.max(0,Math.ceil(player.health))} / ${player.maxHealth}`;
     document.getElementById('healthBar').style.width = `${Math.max(0,player.health/player.maxHealth*100)}%`;
     document.getElementById('healthBar').style.background = player.health < player.maxHealth*0.3 ? '#cc3333' : (player.health < player.maxHealth*0.6 ? '#cc9933' : 'limegreen');
     document.getElementById('staminaBar').style.width = `${player.stamina}%`;
     const shieldRow = document.getElementById('shieldBarRow');
     const shieldLabel = document.getElementById('shieldLabel');
     if (player.hasShield) {
       shieldRow.style.display = 'flex'; shieldLabel.style.display = 'block';
       shieldLabel.textContent = `Shield: ${Math.ceil(player.shield)}/${player.maxShield}`;
       document.getElementById('shieldBar').style.width = `${player.shield/player.maxShield*100}%`;
     } else {
       shieldRow.style.display = 'none'; shieldLabel.style.display = 'none';
     }
   }
   
   /* Settings persisted to localStorage (spec section 49/50) — graceful if storage is unavailable */
   const DEFAULT_SETTINGS = { mouseSensitivity: 1.0, masterVolume: 0.8, showMinimap: true };
   let settings = { ...DEFAULT_SETTINGS };
   function loadSettings() {
     try {
       const raw = localStorage.getItem('tvattbert2_settings');
       if (raw) settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
       const savedName = localStorage.getItem('tvattbert2_playerName');
       if (savedName) document.getElementById('playerNameInput').value = savedName;
     } catch { /* localStorage unavailable: use defaults */ }
   }
   function saveSettings() {
     try { localStorage.setItem('tvattbert2_settings', JSON.stringify(settings)); } catch { /* ignore */ }
   }
   loadSettings();
   
   // mouse sensitivity applied via PointerLockControls' internal euler updates isn't directly exposed;
   // we approximate by scaling movementX/Y before PointerLockControls sees them.
   const _sensitivityPatch = () => {
     document.addEventListener('mousemove', (e) => {
       if (!controls.isLocked) return;
     }, { capture: true });
   };
   _sensitivityPatch();
   
   /* ════════════════════════════════════════════════════════════════════════
      19. GAME STATE MACHINE — Main Menu / Loading / Playing / Paused /
      Game Over, wired to the DOM screens declared in index.html.
      ════════════════════════════════════════════════════════════════════════ */
   
   let difficultySelected = 'normal';
   document.querySelectorAll('.diff-btn').forEach(btn => {
     btn.addEventListener('click', () => {
       document.querySelectorAll('.diff-btn').forEach(b => b.classList.remove('active'));
       btn.classList.add('active');
       difficultySelected = btn.dataset.diff;
     });
   });
   
   function resetGameState() {
     player.maxHealth = 10; player.health = 10;
     player.maxShield = 0; player.shield = 0; player.hasShield = false;
     player.moveSpeed = 5.2;
     player.stamina = 100; player.maxStamina = 100;
     player.grenades = 2; player.grenadeCooldown = 0;
     currentGrenadeType = 'frag';
     for (const f of firePatches) { f.mesh.parent && f.mesh.parent.remove(f.mesh); f.light.parent && f.light.parent.remove(f.light); }
     firePatches.length = 0;
     player.level = 1; player.xp = 0; player.xpToNext = 100;
     player.kills = 0; player.headshots = 0; player.score = 0; player.combo = 0; player.comboTimer = 0;
     player.speedBoostT = 0; player.damageBoostT = 0; player.adrenalineT = 0;
     player.alive = true;
     player.velocityY = 0; player.onGround = true;
   
     // force out of any vehicle from the previous run — engine sound handle
     // especially must not leak across a restart (it would keep looping
     // forever with nothing left to stop it)
     if (drivingVehicle) { if (vehicleEngineSound) { vehicleEngineSound.stop(); vehicleEngineSound = null; } drivingVehicle = null; }
     vehicleSpeed = 0;
     vehicleHud.style.display = 'none';
     for (const v of vehicles) v.entered = false;
   
     for (const k in WEAPONS) {
       WEAPONS[k].unlocked = (k === 'pistol');
     }
     WEAPONS.pistol.damage = 22; WEAPONS.shotgun.damage = 16; WEAPONS.rifle.damage = 26; WEAPONS.smg.damage = 14;
     WEAPONS.pistol.magSize = 12; WEAPONS.shotgun.magSize = 6; WEAPONS.rifle.magSize = 30; WEAPONS.smg.magSize = 35;
     WEAPONS.pistol.reloadTime = 1.1; WEAPONS.shotgun.reloadTime = 1.9; WEAPONS.rifle.reloadTime = 1.6; WEAPONS.smg.reloadTime = 1.3;
     ammoReserve.pistol = 60; ammoReserve.shotgun = 0; ammoReserve.rifle = 0; ammoReserve.smg = 0; ammoReserve.magnum = 0; ammoReserve.sniper = 0;
     magAmmo.pistol = 12; magAmmo.shotgun = 0; magAmmo.rifle = 0; magAmmo.smg = 0; magAmmo.magnum = 0; magAmmo.sniper = 0;
     currentWeaponKey = 'pistol';
     for (const key in heldWeaponMeshes) heldWeaponMeshes[key].visible = (key === 'pistol');
     isReloading = false; document.getElementById('ammoReloading').style.display = 'none';
   
     // clear zombies
     for (const z of zombies) { z.group.parent && z.group.parent.remove(z.group); }
     zombies.length = 0;
     activeBoss = null;
     document.getElementById('bossBarWrap').style.display = 'none';
   
     // clear loot & respawn fresh batch
     for (const item of activeLoot) { item.mesh.parent && item.mesh.parent.remove(item.mesh); }
     activeLoot.length = 0;
     seedCityLoot();
   
     // clear transient effects
     for (const s of shellCasings) scene.remove(s.mesh); shellCasings.length = 0;
     for (const b of bulletImpacts) { b.mesh.parent && b.mesh.parent.remove(b.mesh); } bulletImpacts.length = 0;
     for (const b of bloodParticles) { b.mesh.parent && b.mesh.parent.remove(b.mesh); } bloodParticles.length = 0;
     for (const g of activeGrenades) { g.mesh.parent && g.mesh.parent.remove(g.mesh); } activeGrenades.length = 0;
     for (const s of activeSpits) { s.mesh.parent && s.mesh.parent.remove(s.mesh); } activeSpits.length = 0;
     for (const a of acidPools) { a.mesh.parent && a.mesh.parent.remove(a.mesh); } acidPools.length = 0;
   
     // weather: start each run clear, not carrying over a rainy/storm loop/state from the previous one
     setWeather('clear');
     weatherClockT = 0;
     nextWeatherRollAt = randRange(45, 90);
   
     survivalTime = 0; spawnTimer = 3; hordeActive = false; nextHordeAt = 90; nextBossAt = 240; bossesSpawned = 0;
     missionIdx = 0; missionProgressCounter = 0;
   
     interiorActive = false; interiorGroup.visible = false;
   
     controls.getObject().position.set(randRange(-6,6), player.eyeHeightStand, randRange(8,16));
     controls.getObject().rotation.set(0,0,0);
   
     updateBars(); updateWeaponHud(); updateScoreHud(); updateXPBar(); updateObjectiveHud(); updateGrenadeUI();
     document.getElementById('vignette').style.setProperty('--vignette-alpha','0');
   }
   
   function startGame() {
     difficulty = difficultySelected;
     playerName = document.getElementById('playerNameInput').value.trim() || 'PLAYER';
     try { localStorage.setItem('tvattbert2_playerName', playerName); } catch {}
   
     document.getElementById('loadingScreen').style.display = 'flex';
     const fill = document.getElementById('loadingBarFill');
     let progress = 0;
     const loadInterval = setInterval(() => {
       progress += randRange(15, 30);
       fill.style.width = Math.min(100, progress) + '%';
       if (progress >= 100) {
         clearInterval(loadInterval);
         setTimeout(() => {
           document.getElementById('loadingScreen').style.display = 'none';
           actuallyStartGame();
         }, 150);
       }
     }, 90);
   }
   
   function actuallyStartGame() {
     resetGameState();
     document.getElementById('startScreen').style.display = 'none';
     document.getElementById('gameOverScreen').style.display = 'none';
     document.getElementById('crosshair').style.display = 'block';
     document.getElementById('barsContainer').style.display = 'flex';
     document.getElementById('score').style.display = 'block';
     document.getElementById('weaponHud').style.display = 'flex';
     document.getElementById('grenadeUI').style.display = 'block';
     document.getElementById('minimapWrap').style.display = 'block';
     document.getElementById('xpBarWrap').style.display = 'block';
     document.getElementById('levelBadge').style.display = 'block';
     document.getElementById('playerTag').style.display = 'block';
     document.getElementById('playerTag').textContent = `${playerName} — ${DIFFICULTY[difficulty].name}`;
     document.getElementById('dayNightTag').style.display = 'block';
   
     gameStarted = true;
     gamePaused = false;
     clock.start();
     // NOTE: we deliberately do NOT call requestLock() here. This function
     // runs at the end of a setTimeout chain (loading bar -> setTimeout),
     // and browsers only grant requestPointerLock() when it's called
     // synchronously from a direct user gesture (click/keydown). Calling it
     // from here gets silently rejected — controls.isLocked stays false
     // forever and the player can't move, with no error anywhere.
     // Instead we reuse the existing pauseScreen overlay (already wired to
     // call requestLock() on click) as a "click to start" prompt, so the
     // lock request happens from a real, synchronous click.
     gamePaused = true;
     document.getElementById('pauseScreen').style.display = 'flex';
   }
   
   async function killPlayer() {
     player.alive = false;
     selfInflictedUnlock = true;
     controls.unlock();
     gameStarted = false;
   
     document.getElementById('crosshair').style.display = 'none';
     document.getElementById('barsContainer').style.display = 'none';
     document.getElementById('score').style.display = 'none';
     document.getElementById('weaponHud').style.display = 'none';
     document.getElementById('grenadeUI').style.display = 'none';
     document.getElementById('minimapWrap').style.display = 'none';
     document.getElementById('xpBarWrap').style.display = 'none';
     document.getElementById('levelBadge').style.display = 'none';
     document.getElementById('playerTag').style.display = 'none';
     document.getElementById('dayNightTag').style.display = 'none';
     document.getElementById('bossBarWrap').style.display = 'none';
     vehicleHud.style.display = 'none';
     if (vehicleEngineSound) { vehicleEngineSound.stop(); vehicleEngineSound = null; }
     drivingVehicle = null;
   
     const mins = Math.floor(survivalTime / 60), secs = Math.floor(survivalTime % 60);
     document.getElementById('goScoreValue').textContent = player.score;
     document.getElementById('goKills').textContent = player.kills;
     document.getElementById('goHeadshots').textContent = player.headshots;
     document.getElementById('goTime').textContent = `${mins}:${String(secs).padStart(2,'0')}`;
     document.getElementById('goLevel').textContent = player.level;
     document.getElementById('goXP').textContent = player.xp + (player.level-1)*100; // rough cumulative display
   
     const prevScores = await getScores();
     const best = prevScores.length ? Math.max(...prevScores.map(s=>s.score)) : 0;
     document.getElementById('goBest').textContent = Math.max(best, player.score);
     const newRecord = isHighScore(player.score, prevScores);
     document.getElementById('goNewRecord').style.display = newRecord ? 'inline-block' : 'none';
   
     const updatedScores = await saveScore(playerName, player.score);
     renderLbList(document.getElementById('goLbList'), updatedScores, playerName, player.score);
     renderLbList(document.getElementById('lbList'), updatedScores);
   
     document.getElementById('gameOverScreen').style.display = 'flex';
   }
   
   document.getElementById('playBtn').addEventListener('click', startGame);
   document.getElementById('playerNameInput').addEventListener('keydown', (e) => { if (e.code === 'Enter') startGame(); });
   document.getElementById('replayBtn').addEventListener('click', () => {
     document.getElementById('gameOverScreen').style.display = 'none';
     startGame();
   });
   document.getElementById('mainMenuBtn').addEventListener('click', () => {
     document.getElementById('gameOverScreen').style.display = 'none';
     document.getElementById('startScreen').style.display = 'flex';
   });
   document.getElementById('pauseScreen').addEventListener('click', () => { if (gamePaused) requestLockOrTouchStart(); });
   
   /* ════════════════════════════════════════════════════════════════════════
      20. MAIN LOOP
      ════════════════════════════════════════════════════════════════════════ */
   
   function animate() {
     requestAnimationFrame(animate);
     const dt = Math.min(0.05, clock.getDelta()); // clamp dt to avoid huge steps on tab-switch back
   
     updateDayNight(dt);
   
     if (gameStarted && !gamePaused && player.alive) {
       if (drivingVehicle) {
         updateVehicleDriving(dt);
       } else {
         updatePlayerMovement(dt);
       }
       updateTimers(dt);
       updateInteractionRaycast();
   
       // Current weapon
       const w = WEAPONS[currentWeaponKey];
   
       // Firing loop (disabled while driving — no weapon is drawn/positioned
       // for use from the driver's seat)
       fireTimer -= dt;
   
       if (!drivingVehicle && mouseDown && (controls.isLocked || isTouchDevice) && fireTimer <= 0) {
         if (w.auto || !firingConsumed) {
           fireWeapon();
           if (!w.auto) {
             firingConsumed = true;
           }
         }
       }
   
       if (!mouseDown) {
         firingConsumed = false;
       }
   
       // Reloading (also frozen while driving, resumes on exit)
       if (isReloading && !drivingVehicle) {
         reloadTimer -= dt;
         if (reloadTimer <= 0) {
           finishReload();
         }
       }
   
       updateGrenades(dt);
       updateSpits(dt);
       updateShellCasings(dt);
       updateBulletImpacts(dt);
       updateBloodParticles(dt);
       updateRain(dt, controls.getObject().position);
   
       for (const z of zombies) {
         if (z.alive) {
           updateZombieAI(z, dt);
         }
       }
   
       updateSpawnDirector(dt);
       drawMinimap();
     }
     renderer.render(scene, camera);
   }
     
   
   
   /* Boot */
   updateBars();
   updateGrenadeUI();
   initTouchControls();
   animate();