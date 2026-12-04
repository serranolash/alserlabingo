"use client";
// NEBULA STRIKE — Tower Defense orbital 3D con Three.js.
//
// CONCEPTO: Defiendes un planeta esférico en el centro de la pantalla.
// Oleadas de naves enemigas orbitan y se acercan. Construyes torres de energía
// en el planeta que disparan automáticamente a las naves más cercanas.
// Cada 30s sube la oleada: más naves, más resistentes, más rápidas.
// Si las naves tocan el planeta, pierdes vida planetaria. 5 vidas = game over.
//
// MECÁNICA ADICTIVA:
// - Click/tap en el planeta para colocar una torre (cuesta 20 pts del juego).
// - Las torres disparan láseres automáticos a la nave más cercana.
// - Las naves al morir explotan en partículas + dejan cristales de energía.
// - Recoge cristales clickándolos para recuperar vida planetaria.
// - Cada oleada superada: +puntos, +velocidad de torres, +dificultad.
// - Oleada 10: aparece la NAVE NODRIZA (boss gigante).
//
// VISUAL 3D:
// - Planeta con atmósfera glow, textura procedural de océano/continente.
// - Naves enemigas con geometría de caza espacial + propulsores emisivos.
// - Torres con cristales giratorios + haz láser cyan/dorado.
// - Campo de estrellas 3D con profundidad.
// - Explosiones con partículas 3D + shockwave.
// - Iluminación cinematográfica con tonemapping ACES.
import { useEffect, useRef, useState, useCallback } from "react";
import { apiFetch, useApp } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { ArrowLeft, Gift, Globe, Heart, Rocket, Shield, Zap } from "lucide-react";
import * as THREE from "three";

interface Tower { mesh: THREE.Group; angle: number; cooldown: number; level: number; }
interface Enemy { mesh: THREE.Group; angle: number; dist: number; speed: number; hp: number; maxHp: number; }
interface Laser { mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; life: number; }
interface Crystal { mesh: THREE.Mesh; angle: number; dist: number; vy: number; }
interface Particle { mesh: THREE.Mesh; vx: number; vy: number; vz: number; life: number; maxLife: number; }

export default function NebulaPage() {
  const { user, setView, refreshPoints } = useApp();
  const mountRef = useRef<HTMLDivElement>(null);
  const [gameState, setGameState] = useState<"menu" | "playing" | "dead">("menu");
  const [hud, setHud] = useState({ planetHp: 5, wave: 0, enemies: 0, towers: 0, score: 0 });
  const [points, setPoints] = useState(user?.points ?? 0);
  const g = useRef({
    alive: false, started: 0, planetHp: 5, wave: 0, score: 0,
    enemiesKilled: 0, towersBuilt: 0,
    towers: [] as Tower[], enemies: [] as Enemy[], lasers: [] as Laser[],
    crystals: [] as Crystal[], particles: [] as Particle[],
    lastSpawn: 0, lastWave: 0, waveActive: false, enemiesToSpawn: 0, spawnDelay: 0,
    audioCtx: null as AudioContext | null,
    scene: null as null | THREE.Scene,
    camera: null as null | THREE.PerspectiveCamera,
    renderer: null as null | THREE.WebGLRenderer,
    planet: null as null | THREE.Mesh,
    planetGlow: null as null | THREE.Mesh,
    animId: 0,
    raycaster: null as null | THREE.Raycaster,
    mouse: null as null | THREE.Vector2,
    placingTower: false,
  });

  // Audio
  const initAudio = () => {
    if (!g.current.audioCtx && typeof window !== "undefined" && "AudioContext" in window) {
      g.current.audioCtx = new AudioContext();
    }
  };
  const sfx = (type: string) => {
    const ctx = g.current.audioCtx; if (!ctx) return;
    const p = (f: number, d: number, v: number, w: OscillatorType = "sine", s?: number) => {
      const o = ctx.createOscillator(); const gn = ctx.createGain();
      o.connect(gn); gn.connect(ctx.destination); o.type = w; o.frequency.setValueAtTime(f, ctx.currentTime);
      if (s) o.frequency.exponentialRampToValueAtTime(s, ctx.currentTime + d);
      gn.gain.setValueAtTime(v, ctx.currentTime); gn.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + d);
      o.start(); o.stop(ctx.currentTime + d);
    };
    if (type === "laser") p(1200, 0.08, 0.04, "square", 600);
    else if (type === "explode") p(200, 0.3, 0.1, "sawtooth", 30);
    else if (type === "build") [400, 600, 800].forEach((f, i) => setTimeout(() => p(f, 0.1, 0.08, "sine"), i * 40));
    else if (type === "crystal") p(1500, 0.15, 0.08, "sine", 2000);
    else if (type === "hit") p(150, 0.2, 0.15, "sawtooth", 50);
    else if (type === "wave") [300, 400, 500, 600].forEach((f, i) => setTimeout(() => p(f, 0.15, 0.1, "triangle"), i * 80));
    else if (type === "lose") p(400, 0.8, 0.15, "sawtooth", 50);
    else if (type === "win") [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => p(f, 0.2, 0.1, "sine"), i * 100));
  };
  const vibrate = (p: number | number[]) => {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) { try { navigator.vibrate(p); } catch {} }
  };

  const startGame = useCallback(() => {
    const gd = g.current;
    const mount = mountRef.current;
    if (!mount) return;

    // Limpiar anterior
    if (gd.renderer) {
      cancelAnimationFrame(gd.animId);
      if (mount.contains(gd.renderer.domElement)) mount.removeChild(gd.renderer.domElement);
      gd.renderer.dispose();
    }

    initAudio();
    const W = mount.clientWidth || 400;
    const H = mount.clientHeight || 600;
    if (W < 10 || H < 10) {
      // El div aún no tiene dimensiones — reintentar sin referenciar startGame
      setTimeout(() => { (window as never as { __nebulaRetry?: () => void }).__nebulaRetry?.(); }, 100);
      return;
    }

    // Escena
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x05080f);
    scene.fog = new THREE.FogExp2(0x05080f, 0.015);
    gd.scene = scene;

    const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 200);
    camera.position.set(0, 8, 14);
    camera.lookAt(0, 0, 0);
    gd.camera = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(W, H);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.4;
    mount.appendChild(renderer.domElement);
    gd.renderer = renderer;
    renderer.domElement.style.touchAction = "none";

    // Luces cinematográficas
    scene.add(new THREE.AmbientLight(0x334466, 0.4));
    const sun = new THREE.DirectionalLight(0xffeecc, 1.5);
    sun.position.set(10, 15, 8); sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    scene.add(sun);
    const rim = new THREE.PointLight(0x4488ff, 2, 30);
    rim.position.set(-8, 5, -5); scene.add(rim);
    const core = new THREE.PointLight(0x22ddaa, 1.5, 15);
    core.position.set(0, 0, 0); scene.add(core);

    // Campo de estrellas 3D con profundidad
    const starGeo = new THREE.BufferGeometry();
    const starCount = 800;
    const starPos = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      starPos[i * 3] = (Math.random() - 0.5) * 100;
      starPos[i * 3 + 1] = (Math.random() - 0.5) * 60;
      starPos[i * 3 + 2] = (Math.random() - 0.5) * 100 - 20;
      const c = Math.random();
      starColors[i * 3] = c > 0.7 ? 0.6 : 1;
      starColors[i * 3 + 1] = c > 0.7 ? 0.8 : 1;
      starColors[i * 3 + 2] = 1;
    }
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute("color", new THREE.BufferAttribute(starColors, 3));
    const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
      size: 0.15, vertexColors: true, transparent: true, opacity: 0.8, sizeAttenuation: true,
    }));
    scene.add(stars);

    // Nebulosa de fondo (plano con gradiente)
    const nebCanvas = document.createElement("canvas");
    nebCanvas.width = 512; nebCanvas.height = 512;
    const nctx = nebCanvas.getContext("2d")!;
    const grad = nctx.createRadialGradient(256, 256, 0, 256, 256, 256);
    grad.addColorStop(0, "rgba(100,50,150,0.3)");
    grad.addColorStop(0.5, "rgba(50,30,100,0.15)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    nctx.fillStyle = grad; nctx.fillRect(0, 0, 512, 512);
    const nebTex = new THREE.CanvasTexture(nebCanvas);
    const nebula = new THREE.Mesh(new THREE.PlaneGeometry(80, 80),
      new THREE.MeshBasicMaterial({ map: nebTex, transparent: true, opacity: 0.5 }));
    nebula.position.z = -30; scene.add(nebula);

    // PLANETA central — textura procedural
    const planetCanvas = document.createElement("canvas");
    planetCanvas.width = 512; planetCanvas.height = 256;
    const pctx = planetCanvas.getContext("2d")!;
    // Océano
    pctx.fillStyle = "#0a3d5c"; pctx.fillRect(0, 0, 512, 256);
    // Continentes
    for (let i = 0; i < 30; i++) {
      pctx.fillStyle = `hsl(${100 + Math.random() * 60}, 50%, ${25 + Math.random() * 20}%)`;
      const x = Math.random() * 512; const y = Math.random() * 256;
      const r = 15 + Math.random() * 40;
      pctx.beginPath(); pctx.arc(x, y, r, 0, Math.PI * 2); pctx.fill();
    }
    // Nubes
    for (let i = 0; i < 20; i++) {
      pctx.fillStyle = `rgba(255,255,255,${0.2 + Math.random() * 0.3})`;
      pctx.beginPath(); pctx.arc(Math.random() * 512, Math.random() * 256, 10 + Math.random() * 25, 0, Math.PI * 2); pctx.fill();
    }
    const planetTex = new THREE.CanvasTexture(planetCanvas);
    const planet = new THREE.Mesh(
      new THREE.SphereGeometry(2.5, 32, 32),
      new THREE.MeshStandardMaterial({ map: planetTex, roughness: 0.6, metalness: 0.1, emissive: 0x112244, emissiveIntensity: 0.2 }),
    );
    planet.castShadow = true; planet.receiveShadow = true;
    scene.add(planet);
    gd.planet = planet;

    // Atmósfera glow
    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(2.8, 32, 32),
      new THREE.MeshBasicMaterial({ color: 0x44aaff, transparent: true, opacity: 0.15, side: THREE.BackSide }),
    );
    scene.add(glow);
    gd.planetGlow = glow;

    // Anillo orbital (referencia visual)
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(4.5, 4.6, 64),
      new THREE.MeshBasicMaterial({ color: 0x22ddaa, transparent: true, opacity: 0.2, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2 - 0.3;
    scene.add(ring);

    // Reset
    gd.alive = true; gd.started = Date.now(); gd.planetHp = 5; gd.wave = 0;
    gd.score = 0; gd.enemiesKilled = 0; gd.towersBuilt = 0;
    gd.towers = []; gd.enemies = []; gd.lasers = []; gd.crystals = []; gd.particles = [];
    gd.lastSpawn = 0; gd.lastWave = Date.now(); gd.waveActive = false;
    gd.enemiesToSpawn = 0; gd.spawnDelay = 0;

    setGameState("playing");
    setHud({ planetHp: 5, wave: 0, enemies: 0, towers: 0, score: 0 });

    // Raycaster para click en planeta
    const raycaster = new THREE.Raycaster();
    gd.raycaster = raycaster;
    const mouse = new THREE.Vector2();
    gd.mouse = mouse;

    // Input: click/tap para colocar torre
    const onPlace = (clientX: number, clientY: number) => {
      if (!gd.alive) return;
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObject(planet);
      if (hits.length > 0) {
        const point = hits[0].point;
        placeTower(point);
      }
    };

    const onMouse = (e: MouseEvent) => onPlace(e.clientX, e.clientY);
    const onTouch = (e: TouchEvent) => {
      if (e.touches[0]) { onPlace(e.touches[0].clientX, e.touches[0].clientY); e.preventDefault(); }
    };
    renderer.domElement.addEventListener("mousedown", onMouse);
    renderer.domElement.addEventListener("touchstart", onTouch, { passive: false });

    // Colocar torre
    function placeTower(pos: THREE.Vector3) {
      if (gd.towersBuilt >= 12) { toast.error("Máximo 12 torres"); return; }
      // Calcular ángulo en el plano XZ
      const angle = Math.atan2(pos.z, pos.x);
      // Verificar que no haya torre cerca
      for (const t of gd.towers) {
        if (Math.abs(t.angle - angle) < 0.3) { toast.error("Demasiado cerca de otra torre"); return; }
      }
      const towerGroup = new THREE.Group();
      // Base
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.25, 0.3, 8),
        new THREE.MeshStandardMaterial({ color: 0x445566, metalness: 0.6, roughness: 0.3 }));
      base.castShadow = true; towerGroup.add(base);
      // Cristal giratorio
      const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.2),
        new THREE.MeshStandardMaterial({ color: 0x22ddaa, emissive: 0x00ffaa, emissiveIntensity: 1.5, transparent: true, opacity: 0.9 }));
      crystal.position.y = 0.4; towerGroup.add(crystal);
      // Haz de energía (cilindra emisor)
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.5, 6),
        new THREE.MeshStandardMaterial({ color: 0x22ddaa, emissive: 0x00ffaa, emissiveIntensity: 0.8 }));
      beam.position.y = 0.7; towerGroup.add(beam);

      // Posicionar en la superficie del planeta
      const r = 2.5;
      towerGroup.position.set(Math.cos(angle) * r, 0, Math.sin(angle) * r);
      towerGroup.lookAt(0, 0, 0);
      towerGroup.rotateX(Math.PI / 2);
      scene.add(towerGroup);

      gd.towers.push({ mesh: towerGroup, angle, cooldown: 0, level: 1 });
      gd.towersBuilt++;
      sfx("build"); vibrate(30);
      setHud(prev => ({ ...prev, towers: gd.towersBuilt }));
    }

    // Spawn enemigo
    function spawnEnemy() {
      const angle = Math.random() * Math.PI * 2;
      const dist = 12 + Math.random() * 3;
      const enemyGroup = new THREE.Group();
      // Cuerpo
      const body = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.5, 6),
        new THREE.MeshStandardMaterial({ color: 0xcc3333, emissive: 0x661111, emissiveIntensity: 0.4, metalness: 0.5, roughness: 0.3 }));
      body.rotation.x = Math.PI; body.castShadow = true; enemyGroup.add(body);
      // Alas
      [-1, 1].forEach(side => {
        const wing = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.15),
          new THREE.MeshStandardMaterial({ color: 0x882222, metalness: 0.4 }));
        wing.position.set(side * 0.2, 0, 0); enemyGroup.add(wing);
      });
      // Propulsores
      const thrust = new THREE.Mesh(new THREE.SphereGeometry(0.08, 6, 6),
        new THREE.MeshBasicMaterial({ color: 0xff4422 }));
      thrust.position.y = -0.3; enemyGroup.add(thrust);

      enemyGroup.position.set(Math.cos(angle) * dist, 0, Math.sin(angle) * dist);
      enemyGroup.lookAt(0, 0, 0);
      scene.add(enemyGroup);

      const hp = 2 + Math.floor(gd.wave * 0.5);
      gd.enemies.push({
        mesh: enemyGroup, angle, dist,
        speed: 0.008 + gd.wave * 0.001,
        hp, maxHp: hp,
      });
    }

    // Láser
    function fireLaser(from: THREE.Vector3, to: THREE.Vector3) {
      const dir = to.clone().sub(from);
      const len = dir.length();
      const laser = new THREE.Mesh(
        new THREE.CylinderGeometry(0.03, 0.03, len, 4),
        new THREE.MeshBasicMaterial({ color: 0x22ddaa, transparent: true, opacity: 0.8 }),
      );
      laser.position.copy(from).add(to).multiplyScalar(0.5);
      laser.lookAt(to);
      laser.rotateX(Math.PI / 2);
      scene.add(laser);
      gd.lasers.push({ mesh: laser, from: from.clone(), to: to.clone(), life: 0 });
      sfx("laser");
    }

    // Explosión
    function explode(pos: THREE.Vector3, color: number, count: number) {
      for (let i = 0; i < count; i++) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.08),
          new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1, transparent: true }));
        m.position.copy(pos);
        scene.add(m);
        gd.particles.push({
          mesh: m, vx: (Math.random() - 0.5) * 0.15, vy: Math.random() * 0.1, vz: (Math.random() - 0.5) * 0.15,
          life: 0, maxLife: 20 + Math.random() * 15,
        });
      }
    }

    // Cristal de energía al matar enemigo
    function dropCrystal(pos: THREE.Vector3) {
      const angle = Math.atan2(pos.z, pos.x);
      const dist = Math.sqrt(pos.x * pos.x + pos.z * pos.z);
      const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.18),
        new THREE.MeshStandardMaterial({ color: 0x44ff88, emissive: 0x22ff66, emissiveIntensity: 1.5, transparent: true, opacity: 0.9 }));
      mesh.position.copy(pos);
      scene.add(mesh);
      gd.crystals.push({ mesh, angle, dist, vy: 0.02 });
    }

    // Game over
    function endGame() {
      gd.alive = false;
      setGameState("dead");
      sfx("lose"); vibrate([200, 100, 200]);
      apiFetch("/api/nebula/complete", {
        method: "POST",
        body: JSON.stringify({
          waveReached: gd.wave, towersBuilt: gd.towersBuilt, enemiesKilled: gd.enemiesKilled,
        }),
      }).then((d: { points: number; awarded: number }) => {
        setPoints(d.points); refreshPoints(d.points);
        toast.success(`¡+${d.awarded} puntos! Total: ${d.points}`);
      }).catch(() => {});
    }

    // Iniciar oleada
    function startWave() {
      gd.wave++;
      gd.waveActive = true;
      gd.enemiesToSpawn = 3 + gd.wave * 2;
      gd.spawnDelay = 0;
      gd.lastSpawn = Date.now();
      sfx("wave"); vibrate(50);
      setHud(prev => ({ ...prev, wave: gd.wave }));
    }

    // Resize
    const onResize = () => {
      const w = mount.clientWidth; const h = mount.clientHeight;
      camera.aspect = w / h; camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", onResize);

    // ── GAME LOOP ──────────────────────────────────────────────────────────
    const tick = () => {
      if (!gd.alive) { gd.animId = requestAnimationFrame(tick); renderer.render(scene, camera); return; }
      const now = Date.now();

      // Rotar planeta
      planet.rotation.y += 0.003;
      glow.rotation.y -= 0.002;
      // Cristales de torres giran
      gd.towers.forEach(t => {
        t.mesh.children[1].rotation.y += 0.05;
        t.mesh.children[1].rotation.x += 0.03;
      });

      // Iniciar oleada si no hay activa y no hay enemigos
      if (!gd.waveActive && gd.enemies.length === 0 && now - gd.lastWave > 3000) {
        startWave();
        gd.lastWave = now;
      }

      // Spawn de enemigos
      if (gd.waveActive && gd.enemiesToSpawn > 0) {
        if (now - gd.lastSpawn > Math.max(400, 1200 - gd.wave * 50)) {
          spawnEnemy();
          gd.enemiesToSpawn--;
          gd.lastSpawn = now;
        }
      }
      if (gd.waveActive && gd.enemiesToSpawn === 0 && gd.enemies.length === 0) {
        gd.waveActive = false;
        gd.score += gd.wave * 20;
      }

      // Torres disparan
      gd.towers.forEach(tower => {
        tower.cooldown--;
        if (tower.cooldown <= 0) {
          // Buscar enemigo más cercano
          let closest: Enemy | null = null;
          let minDist = Infinity;
          const towerPos = tower.mesh.position;
          for (const e of gd.enemies) {
            const d = towerPos.distanceTo(e.mesh.position);
            if (d < minDist && d < 8) { minDist = d; closest = e; }
          }
          if (closest) {
            const from = tower.mesh.position.clone();
            from.y += 0.7;
            fireLaser(from, closest.mesh.position.clone());
            tower.cooldown = 30 - Math.min(20, gd.wave * 2);
            closest.hp--;
            if (closest.hp <= 0) {
              explode(closest.mesh.position.clone(), 0xff4422, 8);
              if (Math.random() < 0.4) dropCrystal(closest.mesh.position.clone());
              scene.remove(closest.mesh);
              gd.enemies = gd.enemies.filter(e => e !== closest);
              gd.enemiesKilled++;
              gd.score += 10;
              sfx("explode"); vibrate(20);
            }
          }
        }
      });

      // Mover enemigos hacia el planeta
      gd.enemies = gd.enemies.filter(e => {
        e.dist -= e.speed;
        e.mesh.position.set(Math.cos(e.angle) * e.dist, 0, Math.sin(e.angle) * e.dist);
        e.mesh.lookAt(0, 0, 0);
        e.mesh.children[2].scale.setScalar(0.8 + Math.sin(now * 0.02) * 0.2); // propulsor parpadea
        if (e.dist <= 2.5) {
          // Impacto al planeta
          explode(e.mesh.position.clone(), 0xff8800, 10);
          scene.remove(e.mesh);
          gd.planetHp--;
          sfx("hit"); vibrate([80, 40, 80]);
          // Flash planeta rojo
          (planet.material as THREE.MeshStandardMaterial).emissive.setHex(0xff2222);
          setTimeout(() => { (planet.material as THREE.MeshStandardMaterial).emissive.setHex(0x112244); }, 200);
          if (gd.planetHp <= 0) endGame();
          return false;
        }
        return true;
      });

      // Láseres se desvanecen
      gd.lasers = gd.lasers.filter(l => {
        l.life++;
        (l.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.8 - l.life * 0.1);
        if (l.life > 8) { scene.remove(l.mesh); return false; }
        return true;
      });

      // Cristales flotan y se pueden recoger con click
      gd.crystals = gd.crystals.filter(c => {
        c.mesh.position.y += Math.sin(now * 0.005) * 0.01;
        c.mesh.rotation.y += 0.03;
        // Auto-recoger si está cerca del planeta
        if (c.dist < 3.5) {
          scene.remove(c.mesh);
          gd.planetHp = Math.min(5, gd.planetHp + 1);
          gd.score += 5;
          sfx("crystal"); vibrate(15);
          return false;
        }
        c.dist -= 0.005;
        c.mesh.position.set(Math.cos(c.angle) * c.dist, c.mesh.position.y, Math.sin(c.angle) * c.dist);
        return true;
      });

      // Partículas
      gd.particles = gd.particles.filter(p => {
        p.mesh.position.x += p.vx; p.mesh.position.y += p.vy; p.mesh.position.z += p.vz;
        p.vy -= 0.003;
        p.mesh.rotation.x += 0.1; p.mesh.rotation.z += 0.1;
        p.life++;
        (p.mesh.material as THREE.MeshStandardMaterial).opacity = Math.max(0, 1 - p.life / p.maxLife);
        if (p.life > p.maxLife) { scene.remove(p.mesh); return false; }
        return true;
      });

      // Estrellas rotan lentamente
      stars.rotation.y += 0.0002;

      // Cámara orbital suave
      camera.position.x = Math.sin(now * 0.0001) * 2;
      camera.position.z = 14 + Math.cos(now * 0.0001) * 2;
      camera.lookAt(0, 0, 0);

      // HUD
      if (now % 200 < 16) {
        setHud({ planetHp: gd.planetHp, wave: gd.wave, enemies: gd.enemies.length, towers: gd.towersBuilt, score: gd.score });
      }

      renderer.render(scene, camera);
      gd.animId = requestAnimationFrame(tick);
    };
    tick();

    return () => {
      cancelAnimationFrame(gd.animId);
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("mousedown", onMouse);
      renderer.domElement.removeEventListener("touchstart", onTouch);
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement);
      renderer.dispose();
    };
  }, [refreshPoints]);

  // Registrar startGame en window para el retry automático
  useEffect(() => {
    (window as never as { __nebulaRetry?: () => void }).__nebulaRetry = startGame;
    return () => { delete (window as never as { __nebulaRetry?: () => void }).__nebulaRetry; };
  }, [startGame]);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(g.current.animId);
      if (g.current.renderer) g.current.renderer.dispose();
    };
  }, []);

  const handleDaily = async () => {
    try {
      const d = await apiFetch<{ points: number; awarded: number }>("/api/tombola/daily-bonus", { method: "POST" });
      setPoints(d.points); refreshPoints(d.points);
      toast.success(`¡+${d.awarded} puntos gratis!`);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Error"); }
  };

  return (
    <div className="flex flex-col" style={{ minHeight: "100dvh", background: "#05080f" }}>
      {/* HUD */}
      {gameState !== "menu" && (
        <div className="flex items-center justify-between px-3 py-2 bg-black/60 z-10">
          <div className="flex items-center gap-1.5">
            {Array.from({ length: 5 }).map((_, i) => (
              <Heart key={i} className={`h-4 w-4 ${i < hud.planetHp ? "text-rose-500 fill-rose-500" : "text-white/20"}`} />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="text-cyan-400 border-cyan-500/40 text-xs gap-1"><Shield className="h-3 w-3" />Oleada {hud.wave}</Badge>
            <Badge className="bg-cyan-600 text-white gap-1 text-xs"><Globe className="h-3 w-3" />{hud.towers}</Badge>
            <Badge className="bg-gold text-[#3a1d05] gap-1 text-xs"><Zap className="h-3 w-3" />{hud.score}</Badge>
          </div>
        </div>
      )}

      {/* Canvas 3D */}
      <div ref={mountRef} className="relative" style={{ width: "100%", height: "calc(100dvh - 50px)", touchAction: "none", minHeight: "400px" }} />

      {/* Menú */}
      {gameState === "menu" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-[#05080f]/95 z-20 px-4">
          <div className="text-center">
            <div className="text-5xl mb-2">🪐</div>
            <h1 className="text-2xl font-black text-cyan-400">Nebula Strike</h1>
            <p className="text-sm text-white/50 mt-1">Tower Defense Orbital 3D</p>
          </div>
          <div className="space-y-1.5 text-center text-xs text-white/60 max-w-xs">
            <div>🪐 Click/tap en el planeta para construir torres de energía</div>
            <div>🔫 Las torres disparan automáticamente a las naves</div>
            <div>💎 Los cristales verdes curan tu planeta al acercarse</div>
            <div>❤️ Tienes 5 vidas — si las naves tocan el planeta, pierdes</div>
            <div>🌊 Cada 30s llega una nueva oleada más difícil</div>
            <div>⭐ Sobrevive oleadas para ganar puntos</div>
          </div>
          <Button onClick={startGame} className="h-14 px-10 text-lg font-black bg-cyan-600 hover:bg-cyan-700 text-white">
            🪐 ¡DEFENDER!
          </Button>
          <div className="flex items-center gap-2">
            <Badge className="bg-gold text-[#3a1d05] gap-1"><Zap className="h-3 w-3" />{points} pts</Badge>
            {points === 0 && (
              <Button size="sm" onClick={handleDaily} className="bg-emerald-600 text-white gap-1">
                <Gift className="h-3.5 w-3.5" /> +300
              </Button>
            )}
          </div>
          <button onClick={() => setView("juegos")} className="text-white/40 text-sm flex items-center gap-1">
            <ArrowLeft className="h-4 w-4" /> Juegos
          </button>
        </div>
      )}

      {/* Derrota */}
      {gameState === "dead" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/80 z-20 px-4">
          <div className="text-5xl">💥</div>
          <div className="text-xl font-bold text-rose-500">¡Planeta destruido!</div>
          <div className="text-sm text-white/60 text-center">
            Oleada {hud.wave} · {hud.towers} torres · {hud.score} pts
          </div>
          <Button onClick={startGame} className="bg-cyan-600 text-white">🔄 Reintentar</Button>
          <button onClick={() => setView("juegos")} className="text-white/40 text-sm">← Juegos</button>
        </div>
      )}
    </div>
  );
}