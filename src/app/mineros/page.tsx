"use client";
// Brigada Minera: Fiebre del Oro — juego 3D con Three.js.
//
// JUGABILIDAD REWORKED:
// - Desliza el dedo izquierda/derecha para mover el escuadrón por 3 carriles.
// - El escuadrón dispara AUTOMÁTICAMENTE hacia adelante (no hay que tocar para disparar).
// - Golems enemigos avanzan en horda: si los tocas sin matarlos, pierdes mineros.
// - Esquiva los BARRILES ROJOS explosivos (no se destruyen a tiros, hay que esquivarlos).
// - Dispara y destruye CRISTALES VERDES para multiplicar mineros (+2, +3).
// - Dispara y destruye BARRILES DORADOS para puntos bonus + power-up de disparo triple.
// - Cada 20s sube el nivel: más enemigos, más rápido, más caótico.
// - Al nivel 5 aparece el COLOSO DE LAVA (jefe final) con barra de vida gigante.
// - Vibración en: impacto de bala, minero perdido, power-up, jefe derrotado.
import { useEffect, useRef, useState, useCallback } from "react";
import { apiFetch, useApp } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { ArrowLeft, Gift, Pickaxe, Zap } from "lucide-react";
import * as THREE from "three";

const LANES = [-1.45, 0, 1.45]; // 3 carriles centrados dentro del puente
const SQUAD_Z = 2.2; // Posición Z adelantada para visibilidad garantizada en móvil y PC
const MAX_VISUAL_MINERS = 18; // Límite visual para mantener 60 FPS en celular

interface Enemy {
  mesh: THREE.Group;
  hp: number;
  lane: number;
  type: "golem" | "barrel_red";
}
interface Crystal {
  mesh: THREE.Mesh;
  value: number;
  lane: number;
  type: "multiply" | "gold" | "triple";
}
interface Bullet {
  mesh: THREE.Mesh;
}
interface Particle {
  mesh: THREE.Mesh;
  vy: number;
  vx: number;
  life: number;
  maxLife: number;
}

export default function MinerosPage() {
  const { user, setView, refreshPoints } = useApp();
  const mountRef = useRef<HTMLDivElement>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [gameState, setGameState] = useState<"menu" | "playing" | "paused" | "dead" | "won">("menu");
  const [hud, setHud] = useState({ miners: 3, points: 0, level: 1, bossHp: -1 });
  const [points, setPoints] = useState(user?.points ?? 0);

  const gameRef = useRef({
    miners: 3,
    points: 0,
    level: 1,
    currentLane: 1,
    squadX: 0,
    targetX: 0,
    alive: true,
    paused: false,
    started: 0,
    pauseStarted: 0,
    fireRate: 400,
    lastShot: 0,
    tripleShot: false,
    tripleUntil: 0,
    enemies: [] as Enemy[],
    crystals: [] as Crystal[],
    bullets: [] as Bullet[],
    particles: [] as Particle[],
    boss: null as null | { mesh: THREE.Group; hp: number; maxHp: number; phase: number; hitFlash: number },
    lastSpawn: 0,
    spawnInterval: 1500,
    speed: 0.04,
    gameTime: 0,
    audioCtx: null as AudioContext | null,
    scene: null as null | THREE.Scene,
    camera: null as null | THREE.PerspectiveCamera,
    renderer: null as null | THREE.WebGLRenderer,
    squad: [] as THREE.Group[],
    squadGroup: null as null | THREE.Group,
    animId: 0,
  });

  // Sincronizar estado de pausa con el loop de animación
  useEffect(() => {
    const g = gameRef.current;
    if (gameState === "paused" && !g.paused) {
      g.paused = true;
      g.pauseStarted = Date.now();
    } else if (gameState === "playing" && g.paused) {
      g.paused = false;
      const pausedDuration = Date.now() - g.pauseStarted;
      g.started += pausedDuration;
      g.lastSpawn += pausedDuration;
      g.lastShot += pausedDuration;
      if (g.tripleShot) g.tripleUntil += pausedDuration;
    }
  }, [gameState]);

  // ── Audio ──────────────────────────────────────────────────────────────
  const initAudio = () => {
    const g = gameRef.current;
    if (!g.audioCtx && typeof window !== "undefined" && "AudioContext" in window) {
      g.audioCtx = new AudioContext();
    }
    if (g.audioCtx && g.audioCtx.state === "suspended") {
      g.audioCtx.resume().catch(() => {});
    }
  };

  const sfx = (type: "shot" | "hit" | "coin" | "explode" | "powerup" | "boss" | "win" | "lose") => {
    const ctx = gameRef.current.audioCtx;
    if (!ctx) return;
    const play = (freq: number, dur: number, vol: number, wave: OscillatorType = "sine", slide?: number) => {
      const o = ctx.createOscillator();
      const gn = ctx.createGain();
      o.connect(gn);
      gn.connect(ctx.destination);
      o.type = wave;
      o.frequency.setValueAtTime(freq, ctx.currentTime);
      if (slide) o.frequency.exponentialRampToValueAtTime(slide, ctx.currentTime + dur);
      gn.gain.setValueAtTime(vol, ctx.currentTime);
      gn.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
      o.start();
      o.stop(ctx.currentTime + dur);
    };
    switch (type) {
      case "shot":
        play(900, 0.06, 0.05, "square", 1200);
        break;
      case "hit":
        play(400, 0.1, 0.08, "sawtooth", 100);
        break;
      case "coin":
        play(1200, 0.08, 0.1, "sine");
        setTimeout(() => play(1600, 0.12, 0.1, "sine"), 60);
        break;
      case "explode":
        play(200, 0.4, 0.15, "sawtooth", 20);
        break;
      case "powerup":
        [600, 800, 1000, 1200].forEach((f, i) => setTimeout(() => play(f, 0.1, 0.1, "sine"), i * 50));
        break;
      case "boss":
        play(80, 0.8, 0.2, "sawtooth", 40);
        break;
      case "win":
        [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => play(f, 0.2, 0.12, "sine"), i * 100));
        break;
      case "lose":
        play(300, 0.6, 0.15, "sawtooth", 50);
        break;
    }
  };

  const vibrate = (p: number | number[]) => {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      try {
        navigator.vibrate(p);
      } catch {}
    }
  };

  // ── Organizar formación centrada del escuadrón ─────────────────────────
  const layoutSquad = (squad: THREE.Group[]) => {
    const cols = 5;
    const spacingX = 0.28;
    const spacingZ = 0.34;
    squad.forEach((m, idx) => {
      const row = Math.floor(idx / cols);
      const col = idx % cols;
      const itemsInRow = Math.min(cols, squad.length - row * cols);
      const offsetX = (col - (itemsInRow - 1) / 2) * spacingX;
      const offsetZ = SQUAD_Z + row * spacingZ;
      m.position.set(offsetX, 0, offsetZ);
    });
  };

  // ── Crear minero chibi 3D ──────────────────────────────────────────────
  const makeMiner = () => {
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.24, 0.38, 4, 8),
      new THREE.MeshStandardMaterial({ color: 0x2563eb, emissive: 0x1d4ed8, emissiveIntensity: 0.25, roughness: 0.3, metalness: 0.2 })
    );
    body.position.y = 0.38;
    g.add(body);

    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 12, 12),
      new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.4 })
    );
    head.position.y = 0.78;
    g.add(head);

    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, emissive: 0xca8a04, emissiveIntensity: 0.25, roughness: 0.2, metalness: 0.6 })
    );
    helmet.position.y = 0.8;
    g.add(helmet);

    const lamp = new THREE.Mesh(
      new THREE.SphereGeometry(0.045, 6, 6),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffff00, emissiveIntensity: 3 })
    );
    lamp.position.set(0, 0.84, -0.18);
    g.add(lamp);

    const gun = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.07, 0.35, 8),
      new THREE.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x0891b2, emissiveIntensity: 0.5, metalness: 0.5 })
    );
    gun.rotation.x = Math.PI / 2;
    gun.position.set(0, 0.48, -0.25);
    g.add(gun);

    g.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
      }
    });
    return g;
  };

  // ── Crear golem enemigo ─────────────────────────────────────────────────
  const makeGolem = (scene: THREE.Scene) => {
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.35),
      new THREE.MeshStandardMaterial({ color: 0x44403c, roughness: 0.9, flatShading: true })
    );
    body.position.y = 0.35;
    g.add(body);
    const crystal = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.12),
      new THREE.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x7c3aed, emissiveIntensity: 0.8, transparent: true, opacity: 0.85 })
    );
    crystal.position.y = 0.65;
    g.add(crystal);
    const eyeL = new THREE.Mesh(
      new THREE.SphereGeometry(0.04, 4, 4),
      new THREE.MeshStandardMaterial({ color: 0xff0000, emissive: 0xff0000, emissiveIntensity: 2 })
    );
    eyeL.position.set(-0.1, 0.4, 0.3);
    g.add(eyeL);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.1;
    g.add(eyeR);
    g.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = true;
    });
    scene.add(g);
    return g;
  };

  // ── Crear barril rojo (obstáculo, NO se puede destruir) ─────────────────
  const makeRedBarrel = (scene: THREE.Scene) => {
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.25, 0.25, 0.6, 8),
      new THREE.MeshStandardMaterial({ color: 0xdc2626, emissive: 0x991b1b, emissiveIntensity: 0.3, roughness: 0.4 })
    );
    mesh.position.y = 0.3;
    mesh.castShadow = true;
    scene.add(mesh);
    return mesh;
  };

  // ── Crear cristal verde (multiplicador) ─────────────────────────────────
  const makeGreenCrystal = (scene: THREE.Scene, value: number) => {
    const mesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.3),
      new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x16a34a, emissiveIntensity: 0.6, transparent: true, opacity: 0.85, roughness: 0.1 })
    );
    mesh.castShadow = true;
    scene.add(mesh);
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 64;
    const cx = canvas.getContext("2d")!;
    cx.fillStyle = "#22c55e";
    cx.font = "bold 40px Arial";
    cx.textAlign = "center";
    cx.fillText(`+${value}`, 64, 44);
    const tex = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sprite.position.y = 0.8;
    sprite.scale.set(0.8, 0.4, 1);
    mesh.add(sprite);
    return mesh;
  };

  // ── Crear barril dorado (puntos + power-up) ─────────────────────────────
  const makeGoldBarrel = (scene: THREE.Scene, value: number) => {
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.25, 0.25, 0.6, 8),
      new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.8, roughness: 0.15, emissive: 0xf59e0b, emissiveIntensity: 0.4 })
    );
    mesh.position.y = 0.3;
    mesh.castShadow = true;
    scene.add(mesh);
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 64;
    const cx = canvas.getContext("2d")!;
    cx.fillStyle = "#fbbf24";
    cx.font = "bold 36px Arial";
    cx.textAlign = "center";
    cx.fillText(`+${value}`, 64, 44);
    const tex = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sprite.position.y = 0.8;
    sprite.scale.set(0.8, 0.4, 1);
    mesh.add(sprite);
    return mesh;
  };

  // ── Crear Coloso (jefe) ─────────────────────────────────────────────────
  const makeColossus = (scene: THREE.Scene) => {
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.SphereGeometry(1.5, 16, 16),
      new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xb91c1c, emissiveIntensity: 0.5, roughness: 0.25 })
    );
    body.position.y = 1.5;
    g.add(body);
    for (let i = 0; i < 8; i++) {
      const c = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.3),
        new THREE.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x7c3aed, emissiveIntensity: 0.8 })
      );
      const angle = (i / 8) * Math.PI * 2;
      c.position.set(Math.cos(angle) * 1.3, 1.5 + Math.sin(angle * 2) * 0.8, Math.sin(angle) * 1.3);
      g.add(c);
    }
    [-0.4, 0.4].forEach((x) => {
      const eye = new THREE.Mesh(
        new THREE.SphereGeometry(0.15, 8, 8),
        new THREE.MeshStandardMaterial({ color: 0xffff00, emissive: 0xffff00, emissiveIntensity: 3 })
      );
      eye.position.set(x, 1.8, 1.3);
      g.add(eye);
    });
    [-1, 1].forEach((side) => {
      const arm = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.25, 1, 4, 8),
        new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.4 })
      );
      arm.position.set(side * 1.5, 1.2, 0);
      arm.rotation.z = side * 0.4;
      g.add(arm);
    });
    g.position.z = -10;
    g.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = true;
    });
    scene.add(g);
    return g;
  };

  // ── Partículas de explosión ─────────────────────────────────────────────
  const spawnExplosion = (scene: THREE.Scene, x: number, y: number, z: number, color: number, count: number = 8) => {
    const g = gameRef.current;
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.08, 0.08),
        new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.8 })
      );
      mesh.position.set(x, y, z);
      scene.add(mesh);
      g.particles.push({
        mesh,
        vy: 0.02 + Math.random() * 0.04,
        vx: (Math.random() - 0.5) * 0.06,
        life: 0,
        maxLife: 30 + Math.random() * 20,
      });
    }
  };

  // ── Ajustar cámara adaptativa (móvil vertical vs PC horizontal) ─────────
  const updateCameraFraming = (camera: THREE.PerspectiveCamera, w: number, h: number) => {
    const aspect = w / Math.max(1, h);
    camera.aspect = aspect;
    if (aspect < 1) {
      // Celular vertical: mayor FOV y cámara más alta/atrás para encuadrar todo el ancho del puente y el escuadrón
      camera.fov = 68;
      camera.position.set(0, 7.2, 9.8);
      camera.lookAt(0, 0.4, -2.5);
    } else {
      // PC horizontal
      camera.fov = 58;
      camera.position.set(0, 6.0, 8.6);
      camera.lookAt(0, 0.5, -2.5);
    }
    camera.updateProjectionMatrix();
  };

  // ── Game loop ───────────────────────────────────────────────────────────
  const startGame = useCallback(() => {
    const g = gameRef.current;
    const mount = mountRef.current;
    if (!mount) return;

    // Limpiar sesión anterior si existía
    if (cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
    }

    initAudio();
    const W = mount.clientWidth || window.innerWidth || 390;
    const H = mount.clientHeight || window.innerHeight || 700;

    // Escena
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0c1322);
    scene.fog = new THREE.Fog(0x0c1322, 14, 38);
    g.scene = scene;

    // Cámara adaptativa
    const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 100);
    updateCameraFraming(camera, W, H);
    g.camera = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setSize(W, H);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.35;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.touchAction = "none";
    mount.appendChild(renderer.domElement);
    g.renderer = renderer;

    // Luces
    scene.add(new THREE.AmbientLight(0x7788aa, 0.85));
    const dir = new THREE.DirectionalLight(0xfff0d0, 1.5);
    dir.position.set(3, 10, 5);
    dir.castShadow = true;
    const shadowRes = W < 768 ? 1024 : 2048;
    dir.shadow.mapSize.set(shadowRes, shadowRes);
    dir.shadow.camera.left = -5;
    dir.shadow.camera.right = 5;
    dir.shadow.camera.top = 10;
    dir.shadow.camera.bottom = -5;
    scene.add(dir);

    const cyan = new THREE.PointLight(0x06b6d4, 2.2, 14);
    cyan.position.set(0, 3, 2.5);
    scene.add(cyan);

    const gold = new THREE.PointLight(0xfbbf24, 1.2, 10);
    gold.position.set(0, 2, -3);
    scene.add(gold);

    // Puente (camino)
    const bridge = new THREE.Mesh(
      new THREE.PlaneGeometry(4.8, 45),
      new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.85 })
    );
    bridge.rotation.x = -Math.PI / 2;
    bridge.position.z = -17;
    bridge.receiveShadow = true;
    scene.add(bridge);

    // Líneas de carril
    [-0.72, 0.72].forEach((x) => {
      const line = new THREE.Mesh(
        new THREE.PlaneGeometry(0.05, 45),
        new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xf59e0b, emissiveIntensity: 0.35 })
      );
      line.rotation.x = -Math.PI / 2;
      line.position.set(x, 0.01, -17);
      scene.add(line);
    });

    // Barandas
    [-2.4, 2.4].forEach((x) => {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.4, 45),
        new THREE.MeshStandardMaterial({ color: 0x4a5568, metalness: 0.7, roughness: 0.3 })
      );
      rail.position.set(x, 0.2, -17);
      scene.add(rail);
    });

    // Estrellas fondo
    for (let i = 0; i < 50; i++) {
      const s = new THREE.Mesh(
        new THREE.SphereGeometry(0.04, 4, 4),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 + Math.random() * 0.5 })
      );
      s.position.set((Math.random() - 0.5) * 30, Math.random() * 10 + 3, -Math.random() * 25 - 5);
      scene.add(s);
    }

    // Reset game state
    g.miners = 3;
    g.points = 0;
    g.level = 1;
    g.currentLane = 1;
    g.squadX = 0;
    g.targetX = 0;
    g.alive = true;
    g.paused = false;
    g.started = Date.now();
    g.fireRate = 400;
    g.lastShot = 0;
    g.tripleShot = false;
    g.tripleUntil = 0;
    g.enemies = [];
    g.crystals = [];
    g.bullets = [];
    g.particles = [];
    g.boss = null;
    g.lastSpawn = 0;
    g.spawnInterval = 1500;
    g.speed = 0.04;
    g.gameTime = 0;

    // Escuadrón inicial de 3 mineros centrados en z = SQUAD_Z
    g.squad = [];
    g.squadGroup = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const m = makeMiner();
      g.squad.push(m);
      g.squadGroup.add(m);
    }
    layoutSquad(g.squad);
    scene.add(g.squadGroup);

    setGameState("playing");
    setHud({ miners: 3, points: 0, level: 1, bossHp: -1 });

    // Input — PC (mousemove/click) + Móvil (touchstart/touchmove)
    const onMove = (clientX: number) => {
      if (g.paused || !g.alive) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0) return;
      const normalized = (clientX - rect.left) / rect.width;
      const lane = normalized < 0.34 ? 0 : normalized > 0.66 ? 2 : 1;
      g.currentLane = lane;
      g.targetX = LANES[lane];
    };

    const onMouseMove = (e: MouseEvent) => onMove(e.clientX);
    const onMouseClick = (e: MouseEvent) => onMove(e.clientX);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches[0]) onMove(e.touches[0].clientX);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches[0]) {
        onMove(e.touches[0].clientX);
        e.preventDefault();
      }
    };

    renderer.domElement.addEventListener("mousemove", onMouseMove);
    renderer.domElement.addEventListener("mousedown", onMouseClick);
    renderer.domElement.addEventListener("touchstart", onTouchStart, { passive: false });
    renderer.domElement.addEventListener("touchmove", onTouchMove, { passive: false });

    const onResize = () => {
      if (!mount) return;
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      if (w < 10 || h < 10) return;
      updateCameraFraming(camera, w, h);
      renderer.setSize(w, h);
    };

    window.addEventListener("resize", onResize);
    const resizeObserver = new ResizeObserver(() => onResize());
    resizeObserver.observe(mount);
    requestAnimationFrame(onResize);

    // ── Spawn ──────────────────────────────────────────────────────────────
    const spawn = () => {
      if (g.boss) return;
      const lane = Math.floor(Math.random() * 3);
      const z = -12;
      const r = Math.random();
      if (r < 0.45) {
        const mesh = makeGolem(scene);
        mesh.position.set(LANES[lane], 0, z);
        g.enemies.push({ mesh, hp: 1 + Math.floor(g.level / 2), lane, type: "golem" });
      } else if (r < 0.65) {
        const mesh = makeRedBarrel(scene);
        mesh.position.set(LANES[lane], 0, z);
        g.enemies.push({ mesh: mesh as unknown as THREE.Group, hp: 999, lane, type: "barrel_red" });
      } else if (r < 0.85) {
        const val = Math.random() > 0.5 ? 2 : 3;
        const mesh = makeGreenCrystal(scene, val);
        mesh.position.set(LANES[lane], 0.3, z);
        g.crystals.push({ mesh, value: val, lane, type: "multiply" });
      } else {
        const val = [50, 100, 200][Math.floor(Math.random() * 3)];
        const mesh = makeGoldBarrel(scene, val);
        mesh.position.set(LANES[lane], 0, z);
        g.crystals.push({ mesh, value: val, lane, type: "gold" });
      }
    };

    // ── Disparar (usando posición mundial real de cada minero) ────────────
    const worldPos = new THREE.Vector3();
    const shoot = (now: number) => {
      if (now - g.lastShot < g.fireRate) return;
      g.lastShot = now;
      sfx("shot");
      g.squad.forEach((m) => {
        m.getWorldPosition(worldPos);
        const makeBullet = (offsetX: number) => {
          const b = new THREE.Mesh(
            new THREE.SphereGeometry(0.07, 8, 8),
            new THREE.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x22d3ee, emissiveIntensity: 2 })
          );
          b.position.set(worldPos.x + offsetX, 0.55, worldPos.z - 0.3);
          scene.add(b);
          g.bullets.push({ mesh: b });
        };
        makeBullet(0);
        if (g.tripleShot && now < g.tripleUntil) {
          makeBullet(-0.2);
          makeBullet(0.2);
        }
      });
    };

    // ── Boss ───────────────────────────────────────────────────────────────
    const startBoss = () => {
      if (g.boss) return;
      sfx("boss");
      vibrate([100, 50, 100, 50, 200]);
      const mesh = makeColossus(scene);
      g.boss = { mesh, hp: 80 + g.level * 20, maxHp: 80 + g.level * 20, phase: 0, hitFlash: 0 };
    };

    // ── Game over ──────────────────────────────────────────────────────────
    const endGame = (won: boolean) => {
      g.alive = false;
      setGameState(won ? "won" : "dead");
      if (won) {
        sfx("win");
        vibrate([80, 40, 80, 40, 80, 40, 200]);
      } else {
        sfx("lose");
        vibrate(400);
      }
      apiFetch("/api/mineros/complete", {
        method: "POST",
        body: JSON.stringify({ level: g.level, squadSurvived: g.miners, bossDefeated: won }),
      })
        .then((d: { points: number; awarded: number }) => {
          setPoints(d.points);
          refreshPoints(d.points);
          toast.success(`¡+${d.awarded} puntos! Total: ${d.points}`);
        })
        .catch(() => {});
    };

    // ── Animation loop ─────────────────────────────────────────────────────
    const tick = () => {
      if (!g.alive) return;
      if (g.paused) {
        g.animId = requestAnimationFrame(tick);
        return;
      }

      const now = Date.now();
      g.gameTime = (now - g.started) / 1000;

      // Mover escuadrón suavemente al carril objetivo
      g.squadX += (g.targetX - g.squadX) * 0.2;
      if (g.squadGroup) g.squadGroup.position.x = g.squadX;

      // Animar mineros (rebote y balanceo)
      g.squad.forEach((m, i) => {
        m.position.y = Math.abs(Math.sin(now * 0.006 + i * 0.5)) * 0.08;
        m.rotation.y = Math.sin(now * 0.004 + i) * 0.15;
      });

      // Disparar
      shoot(now);

      // Mover balas
      g.bullets = g.bullets.filter((b) => {
        b.mesh.position.z -= 0.5;
        if (b.mesh.position.z < -15) {
          scene.remove(b.mesh);
          return false;
        }
        // Impacto contra golem
        for (let i = 0; i < g.enemies.length; i++) {
          const e = g.enemies[i];
          if (e.type === "barrel_red") continue;
          if (Math.abs(b.mesh.position.z - e.mesh.position.z) < 0.45 && Math.abs(b.mesh.position.x - e.mesh.position.x) < 0.45) {
            e.hp--;
            scene.remove(b.mesh);
            sfx("hit");
            vibrate(15);
            spawnExplosion(scene, b.mesh.position.x, b.mesh.position.y, b.mesh.position.z, 0x06b6d4, 3);
            if (e.hp <= 0) {
              scene.remove(e.mesh);
              g.enemies.splice(i, 1);
              sfx("explode");
              vibrate(30);
              spawnExplosion(scene, e.mesh.position.x, 0.4, e.mesh.position.z, 0xa855f7, 10);
              g.points += 10;
            }
            return false;
          }
        }
        // Impacto contra cristales / barriles dorados
        for (let i = 0; i < g.crystals.length; i++) {
          const c = g.crystals[i];
          if (Math.abs(b.mesh.position.z - c.mesh.position.z) < 0.45 && Math.abs(b.mesh.position.x - c.mesh.position.x) < 0.45) {
            scene.remove(c.mesh);
            g.crystals.splice(i, 1);
            sfx("powerup");
            vibrate([30, 20, 50]);
            spawnExplosion(scene, c.mesh.position.x, 0.4, c.mesh.position.z, 0x22c55e, 8);
            if (c.type === "multiply") {
              const add = Math.min(10, c.value);
              g.miners += add;
              const visualToAdd = Math.max(0, Math.min(MAX_VISUAL_MINERS, g.miners) - g.squad.length);
              for (let j = 0; j < visualToAdd; j++) {
                const m = makeMiner();
                g.squad.push(m);
                g.squadGroup?.add(m);
              }
              layoutSquad(g.squad);
            } else if (c.type === "gold") {
              g.points += c.value;
              g.tripleShot = true;
              g.tripleUntil = now + 5000;
              g.fireRate = Math.max(150, g.fireRate - 30);
            }
            return false;
          }
        }
        // Impacto contra boss
        if (g.boss && Math.abs(b.mesh.position.z - g.boss.mesh.position.z) < 2 && Math.abs(b.mesh.position.x - g.boss.mesh.position.x) < 2) {
          g.boss.hp--;
          g.boss.hitFlash = 5;
          scene.remove(b.mesh);
          sfx("hit");
          vibrate(10);
          spawnExplosion(scene, b.mesh.position.x, b.mesh.position.y, b.mesh.position.z, 0xff4444, 4);
          if (g.boss.hp <= 0) {
            scene.remove(g.boss.mesh);
            spawnExplosion(scene, 0, 1.5, -10, 0xff0000, 30);
            spawnExplosion(scene, 0, 1.5, -10, 0xa855f7, 20);
            g.boss = null;
            endGame(true);
          }
          return false;
        }
        return true;
      });

      // Mover enemigos hacia el escuadrón (ubicado en SQUAD_Z = 2.2)
      g.enemies = g.enemies.filter((e) => {
        e.mesh.position.z += g.speed;
        if (e.type === "golem") e.mesh.rotation.y += 0.04;
        if (e.type === "barrel_red") e.mesh.rotation.x += 0.03;

        if (e.mesh.position.z > SQUAD_Z - 0.45 && e.mesh.position.z < SQUAD_Z + 0.8) {
          const dist = Math.abs(e.mesh.position.x - g.squadX);
          if (dist < 0.7) {
            if (e.type === "golem") {
              g.miners = Math.max(0, g.miners - 1);
              if (g.squad.length > g.miners && g.squad.length > 0) {
                const last = g.squad.pop()!;
                g.squadGroup?.remove(last);
                layoutSquad(g.squad);
              }
              sfx("explode");
              vibrate([50, 30, 50]);
              spawnExplosion(scene, e.mesh.position.x, 0.4, e.mesh.position.z, 0xff4444, 6);
            } else {
              g.miners = Math.max(0, g.miners - 2);
              while (g.squad.length > g.miners && g.squad.length > 0) {
                const last = g.squad.pop()!;
                g.squadGroup?.remove(last);
              }
              layoutSquad(g.squad);
              sfx("explode");
              vibrate(200);
              spawnExplosion(scene, e.mesh.position.x, 0.4, e.mesh.position.z, 0xff0000, 12);
            }
            scene.remove(e.mesh);
            if (g.miners <= 0) endGame(false);
            return false;
          }
        }
        if (e.mesh.position.z > SQUAD_Z + 2.2) {
          scene.remove(e.mesh);
          return false;
        }
        return true;
      });

      // Mover cristales
      g.crystals = g.crystals.filter((c) => {
        c.mesh.position.z += g.speed;
        c.mesh.rotation.y += 0.05;
        if (c.mesh.position.z > SQUAD_Z + 2.2) {
          scene.remove(c.mesh);
          return false;
        }
        return true;
      });

      // Mover partículas
      g.particles = g.particles.filter((p) => {
        p.mesh.position.y += p.vy;
        p.mesh.position.x += p.vx;
        p.mesh.rotation.x += 0.1;
        p.mesh.rotation.z += 0.1;
        p.life++;
        if (p.life > p.maxLife) {
          scene.remove(p.mesh);
          return false;
        }
        (p.mesh.material as THREE.MeshStandardMaterial).opacity = 1 - p.life / p.maxLife;
        (p.mesh.material as THREE.MeshStandardMaterial).transparent = true;
        return true;
      });

      // Spawn
      if (!g.boss && now - g.lastSpawn > g.spawnInterval) {
        g.lastSpawn = now;
        spawn();
      }

      // Subir nivel cada 20s
      const newLevel = Math.min(10, 1 + Math.floor(g.gameTime / 20));
      if (newLevel !== g.level) {
        g.level = newLevel;
        g.speed = 0.04 + g.level * 0.008;
        g.spawnInterval = Math.max(600, 1500 - g.level * 80);
        if (g.level === 5 && !g.boss) startBoss();
      }

      // Animación del Boss
      if (g.boss) {
        g.boss.mesh.position.z += 0.003;
        g.boss.mesh.rotation.y += 0.008;
        const armSwing = Math.sin(now * 0.003);
        g.boss.mesh.children.forEach((child, i) => {
          if (i > 10) child.rotation.z = armSwing * 0.3 * (i % 2 === 0 ? 1 : -1);
        });
        const bossBody = g.boss.mesh.children[0] as THREE.Mesh;
        const bossMat = bossBody.material as THREE.MeshStandardMaterial;
        if (g.boss.hitFlash > 0) {
          g.boss.hitFlash--;
          bossMat.emissiveIntensity = 1.0;
        } else {
          bossMat.emissiveIntensity = 0.5;
        }
        if (g.boss.mesh.position.z > SQUAD_Z - 1.2) {
          g.miners = 0;
          g.squad.forEach((m) => g.squadGroup?.remove(m));
          g.squad = [];
          endGame(false);
        }
      }

      if (g.tripleShot && now > g.tripleUntil) g.tripleShot = false;

      if (now % 200 < 16) {
        setHud({ miners: g.miners, points: g.points, level: g.level, bossHp: g.boss ? g.boss.hp : -1 });
      }

      renderer.render(scene, camera);
      g.animId = requestAnimationFrame(tick);
    };
    tick();

    cleanupRef.current = () => {
      g.alive = false;
      cancelAnimationFrame(g.animId);
      resizeObserver.disconnect();
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("mousemove", onMouseMove);
      renderer.domElement.removeEventListener("mousedown", onMouseClick);
      renderer.domElement.removeEventListener("touchstart", onTouchStart);
      renderer.domElement.removeEventListener("touchmove", onTouchMove);
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement);
      renderer.dispose();
    };
  }, [refreshPoints]);

  useEffect(() => {
    return () => {
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
      }
    };
  }, []);

  const handleDaily = async () => {
    try {
      const d = await apiFetch<{ points: number; awarded: number }>("/api/tombola/daily-bonus", { method: "POST" });
      setPoints(d.points);
      refreshPoints(d.points);
      toast.success(`¡+${d.awarded} puntos gratis!`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error");
    }
  };

  return (
    <div className="fixed inset-0 bg-[#0c1322] flex flex-col overflow-hidden select-none">
      {/* HUD */}
      {gameState !== "menu" && (
        <div className="flex items-center justify-between px-3 py-2 bg-black/60 z-10 shrink-0">
          <button
            onClick={() => setGameState(gameState === "paused" ? "playing" : "paused")}
            className="text-white/80 text-lg px-2 py-0.5"
          >
            {gameState === "paused" ? "▶" : "⏸"}
          </button>
          <div className="flex-1 mx-3 flex flex-col items-center">
            <Badge variant="outline" className="text-cyan-400 border-cyan-500/40 text-xs">
              Nivel {hud.level}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Badge className="bg-cyan-600 text-white gap-1 text-xs">
              <Pickaxe className="h-3 w-3" />
              {hud.miners}
            </Badge>
            <Badge className="bg-gold text-[#3a1d05] gap-1 text-xs">
              <Zap className="h-3 w-3" />
              {hud.points}
            </Badge>
          </div>
        </div>
      )}

      {/* Barra de vida del boss */}
      {hud.bossHp >= 0 && (
        <div className="px-4 py-1 bg-black/50 z-10 shrink-0">
          <div className="text-center text-xs font-bold text-red-500 mb-0.5">COLOSO DE LAVA</div>
          <div className="h-3 rounded-full bg-black/40 overflow-hidden border border-red-600/40">
            <div
              className="h-full bg-gradient-to-r from-red-600 to-orange-500 transition-all"
              style={{ width: `${Math.max(0, (hud.bossHp / (80 + hud.level * 20)) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Canvas — ocupa exactamente el espacio disponible en móvil y PC sin desbordar */}
      <div ref={mountRef} className="relative flex-1 w-full overflow-hidden" style={{ touchAction: "none" }} />

      {/* Menu */}
      {gameState === "menu" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-[#0c1322]/95 z-20 px-4">
          <div className="text-center">
            <div className="text-5xl mb-2">⛏️</div>
            <h1 className="text-2xl font-black text-amber-400">Brigada Minera</h1>
            <p className="text-sm text-white/50 mt-1">Fiebre del Oro 3D</p>
          </div>
          <div className="space-y-1.5 text-center text-xs text-white/60 max-w-xs">
            <div>📱 Desliza ← → para moverte entre 3 carriles</div>
            <div>🔫 Disparo automático — mata golems de roca</div>
            <div>🟢 Cristales verdes = +mineros (multiplica)</div>
            <div>🟡 Barriles dorados = puntos + disparo triple</div>
            <div>🔴 ¡Esquiva los barriles rojos! (-2 mineros)</div>
            <div>👹 Nivel 5: aparece el Coloso de Lava</div>
          </div>
          <Button onClick={startGame} className="h-14 px-10 text-lg font-black bg-amber-500 hover:bg-amber-600 text-black">
            ⛏️ ¡JUGAR!
          </Button>
          <div className="flex items-center gap-2">
            <Badge className="bg-gold text-[#3a1d05] gap-1">
              <Zap className="h-3 w-3" />
              {points} pts
            </Badge>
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

      {/* Pausa */}
      {gameState === "paused" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/60 z-20">
          <div className="text-2xl font-bold text-white">Pausa</div>
          <Button onClick={() => setGameState("playing")} className="bg-amber-500 text-black">
            ▶ Continuar
          </Button>
        </div>
      )}

      {/* Derrota */}
      {gameState === "dead" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/80 z-20 px-4">
          <div className="text-5xl">💀</div>
          <div className="text-xl font-bold text-red-500">¡Escuadrón derrotado!</div>
          <div className="text-sm text-white/60 text-center">
            Nivel {hud.level} · {hud.miners} mineros · {hud.points} pts
          </div>
          <Button onClick={startGame} className="bg-amber-500 text-black">
            🔄 Reintentar
          </Button>
          <button onClick={() => setView("juegos")} className="text-white/40 text-sm">
            ← Juegos
          </button>
        </div>
      )}

      {/* Victoria */}
      {gameState === "won" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/80 z-20 px-4">
          <div className="text-5xl">🏆</div>
          <div className="text-xl font-bold text-gold">¡COLOSO DERROTADO!</div>
          <div className="text-sm text-white/60 text-center">
            Nivel {hud.level} · {hud.miners} mineros vivos · {hud.points} pts
          </div>
          <Button onClick={startGame} className="bg-amber-500 text-black">
            🔄 Jugar de nuevo
          </Button>
          <button onClick={() => setView("juegos")} className="text-white/40 text-sm">
            ← Juegos
          </button>
        </div>
      )}
    </div>
  );
}