"use client";
// Brigada Minera: Fiebre del Oro — juego 3D con Three.js.
// Runner/shooter vertical: mineros chibi disparan, golems atacan, portales
// multiplican, cajas dan oro, jefe final Coloso de Lava. Un solo dedo.
import { useEffect, useRef, useState, useCallback } from "react";
import { apiFetch, useApp } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { ArrowLeft, Gift, Pickaxe, Zap } from "lucide-react";
import * as THREE from "three";

export default function MinerosPage() {
  const { user, setView, refreshPoints } = useApp();
  const mountRef = useRef<HTMLDivElement>(null);
  const [gameState, setGameState] = useState<"menu" | "playing" | "paused" | "dead" | "boss" | "won">("menu");
  const [hud, setHud] = useState({ miners: 5, points: 0, progress: 0, level: 1 });
  const [points, setPoints] = useState(user?.points ?? 0);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const animRef = useRef<number>(0);
  const gameDataRef = useRef({
    miners: 5,
    points: 0,
    progress: 0,
    level: 1,
    squadX: 0,
    enemies: [] as Enemy[],
    bullets: [] as Bullet[],
    portals: [] as Portal[],
    crates: [] as Crate[],
    boss: null as Boss | null,
    bossPhase: false,
    lastSpawn: 0,
    lastShot: 0,
    fireRate: 300,
    speed: 0.015,
    alive: true,
    started: 0,
    audioCtx: null as AudioContext | null,
  });

  // Types
  interface Enemy { mesh: THREE.Group; hp: number; speed: number; }
  interface Bullet { mesh: THREE.Mesh; vy: number; }
  interface Portal { mesh: THREE.Mesh; value: number; isPositive: boolean; lane: number; }
  interface Crate { mesh: THREE.Mesh; value: number; }
  interface Boss { mesh: THREE.Group; hp: number; maxHp: number; phase: number; }

  // Audio helpers
  const playShot = useCallback(() => {
    const ctx = gameDataRef.current.audioCtx;
    if (!ctx) return;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.frequency.value = 800; o.type = "square";
    g.gain.setValueAtTime(0.08, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
    o.start(); o.stop(ctx.currentTime + 0.08);
  }, []);

  const playCoin = useCallback(() => {
    const ctx = gameDataRef.current.audioCtx;
    if (!ctx) return;
    [1000, 1400].forEach((f, i) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.value = f;
      g.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.05);
      g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + i * 0.05 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.05 + 0.15);
      o.start(ctx.currentTime + i * 0.05); o.stop(ctx.currentTime + i * 0.05 + 0.15);
    });
  }, []);

  const playExplosion = useCallback(() => {
    const ctx = gameDataRef.current.audioCtx;
    if (!ctx) return;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.type = "sawtooth"; o.frequency.setValueAtTime(300, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(30, ctx.currentTime + 0.3);
    g.gain.setValueAtTime(0.15, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    o.start(); o.stop(ctx.currentTime + 0.3);
  }, []);

  const playFanfare = useCallback(() => {
    const ctx = gameDataRef.current.audioCtx;
    if (!ctx) return;
    [523, 659, 784, 1047].forEach((f, i) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.value = f;
      g.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.12);
      g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + i * 0.12 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.12 + 0.3);
      o.start(ctx.currentTime + i * 0.12); o.stop(ctx.currentTime + i * 0.12 + 0.3);
    });
  }, []);

  const vibrate = (p: number | number[]) => {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) { try { navigator.vibrate(p); } catch {} }
  };

  // Crear minero chibi 3D
  const createMiner = (scene: THREE.Scene) => {
    const group = new THREE.Group();
    // Cuerpo (traje azul eléctrico)
    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.3, 0.5, 4, 8),
      new THREE.MeshStandardMaterial({ color: 0x1e40af, roughness: 0.3, metalness: 0.2 }),
    );
    body.position.y = 0.5;
    group.add(body);
    // Cabeza
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 8, 8),
      new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.4 }),
    );
    head.position.y = 1.05;
    group.add(head);
    // Casco amarillo
    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.25, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.2, metalness: 0.5 }),
    );
    helmet.position.y = 1.1;
    group.add(helmet);
    // Linterna frontal
    const light = new THREE.Mesh(
      new THREE.SphereGeometry(0.05, 4, 4),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffff00, emissiveIntensity: 2 }),
    );
    light.position.set(0, 1.1, 0.22);
    group.add(light);
    // Cañón de plasma
    const gun = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.08, 0.4, 6),
      new THREE.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x0891b2, emissiveIntensity: 0.3 }),
    );
    gun.rotation.x = Math.PI / 2;
    gun.position.set(0, 0.6, 0.3);
    group.add(gun);
    group.castShadow = true;
    scene.add(group);
    return group;
  };

  // Crear golem enemigo
  const createGolem = (scene: THREE.Scene) => {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.4),
      new THREE.MeshStandardMaterial({ color: 0x44403c, roughness: 0.8, flatShading: true }),
    );
    body.position.y = 0.4;
    group.add(body);
    // Cristal morado
    const crystal = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.15),
      new THREE.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x7c3aed, emissiveIntensity: 0.5, transparent: true, opacity: 0.8 }),
    );
    crystal.position.y = 0.7;
    group.add(crystal);
    group.castShadow = true;
    scene.add(group);
    return group;
  };

  // Crear Coloso (jefe)
  const createColossus = (scene: THREE.Scene) => {
    const group = new THREE.Group();
    // Cuerpo gigante de lava
    const body = new THREE.Mesh(
      new THREE.SphereGeometry(2, 12, 12),
      new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xb91c1c, emissiveIntensity: 0.4, roughness: 0.3 }),
    );
    body.position.y = 2;
    group.add(body);
    // Cristales
    for (let i = 0; i < 6; i++) {
      const c = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.4),
        new THREE.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x7c3aed, emissiveIntensity: 0.6 }),
      );
      const angle = (i / 6) * Math.PI * 2;
      c.position.set(Math.cos(angle) * 1.8, 2 + Math.sin(angle) * 1.5, Math.sin(angle) * 1.8);
      group.add(c);
    }
    // Brazos
    [-1, 1].forEach((side) => {
      const arm = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.3, 1.2, 4, 8),
        new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.4 }),
      );
      arm.position.set(side * 1.8, 1.5, 0);
      arm.rotation.z = side * 0.3;
      group.add(arm);
    });
    group.position.z = -12;
    group.position.y = 0;
    group.scale.set(1, 1, 1);
    scene.add(group);
    return group;
  };

  // Escena principal Three.js
  const initScene = useCallback(() => {
    if (!mountRef.current) return;
    const mount = mountRef.current;
    const width = mount.clientWidth;
    const height = mount.clientHeight;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a0e1a);
    scene.fog = new THREE.Fog(0x0a0e1a, 8, 25);

    const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 100);
    camera.position.set(0, 4, 6);
    camera.lookAt(0, 1, -2);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    mount.appendChild(renderer.domElement);

    // Luces
    const ambient = new THREE.AmbientLight(0x4a5a7a, 0.5);
    scene.add(ambient);
    const dirLight = new THREE.DirectionalLight(0xfff0d0, 1.2);
    dirLight.position.set(5, 10, 5);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    scene.add(dirLight);
    const pointLight = new THREE.PointLight(0x06b6d4, 1, 15);
    pointLight.position.set(0, 3, 0);
    scene.add(pointLight);

    // Puente (plano alargado)
    const bridgeGeo = new THREE.PlaneGeometry(4, 30, 4, 30);
    const bridgeMat = new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.8 });
    const bridge = new THREE.Mesh(bridgeGeo, bridgeMat);
    bridge.rotation.x = -Math.PI / 2;
    bridge.position.z = -10;
    bridge.receiveShadow = true;
    scene.add(bridge);
    // Barandas
    [-2, 2].forEach((x) => {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(0.1, 0.3, 30),
        new THREE.MeshStandardMaterial({ color: 0x52525b, metalness: 0.6, roughness: 0.3 }),
      );
      rail.position.set(x, 0.15, -10);
      scene.add(rail);
    });

    // Estrellas en el fondo (cañón)
    for (let i = 0; i < 40; i++) {
      const star = new THREE.Mesh(
        new THREE.SphereGeometry(0.05, 4, 4),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
      );
      star.position.set((Math.random() - 0.5) * 20, Math.random() * 8 + 2, -Math.random() * 20 - 5);
      scene.add(star);
    }

    sceneRef.current = scene;
    rendererRef.current = renderer;

    // Resize handler
    const onResize = () => {
      const w = mount.clientWidth; const h = mount.clientHeight;
      camera.aspect = w / h; camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", onResize);

    return { scene, camera, renderer, onResize };
  }, []);

  // Game loop
  const startGame = useCallback(() => {
    const ctx = initScene();
    if (!ctx) return;
    const { scene, camera, renderer, onResize } = ctx;
    const gd = gameDataRef.current;
    gd.miners = 5; gd.points = 0; gd.progress = 0; gd.level = 1;
    gd.squadX = 0; gd.enemies = []; gd.bullets = []; gd.portals = [];
    gd.crates = []; gd.boss = null; gd.bossPhase = false;
    gd.lastSpawn = 0; gd.lastShot = 0; gd.fireRate = 300;
    gd.speed = 0.015; gd.alive = true; gd.started = Date.now();
    gd.audioCtx = typeof window !== "undefined" && "AudioContext" in window ? new AudioContext() : null;

    setGameState("playing");
    setHud({ miners: 5, points: 0, progress: 0, level: 1 });

    // Escuadrón inicial (5 mineros)
    const squad: THREE.Group[] = [];
    for (let i = 0; i < 5; i++) {
      const m = createMiner(scene);
      m.position.set((i - 2) * 0.4, 0, 3);
      squad.push(m);
    }
    const squadGroup = new THREE.Group();
    squad.forEach((m) => squadGroup.add(m));
    scene.add(squadGroup);

    // Input: mouse/touch horizontal
    let targetX = 0;
    const onMove = (clientX: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      targetX = ((clientX - rect.left) / rect.width - 0.5) * 3.5;
    };
    const onMouseMove = (e: MouseEvent) => onMove(e.clientX);
    const onTouchMove = (e: TouchEvent) => { if (e.touches[0]) onMove(e.touches[0].clientX); };
    renderer.domElement.addEventListener("mousemove", onMouseMove);
    renderer.domElement.addEventListener("touchmove", onTouchMove, { passive: true });

    // Spawn de enemigos/portales/cajas
    const spawnEntity = (z: number) => {
      if (gd.bossPhase) return;
      const r = Math.random();
      const lane = (Math.random() - 0.5) * 3;
      if (r < 0.5) {
        // Golem
        const mesh = createGolem(scene);
        mesh.position.set(lane, 0, z);
        gd.enemies.push({ mesh, hp: 1 + Math.floor(gd.level / 3), speed: gd.speed + Math.random() * 0.005 });
      } else if (r < 0.75) {
        // Portal multiplicador
        const isPositive = Math.random() > 0.4;
        const values = isPositive ? [5, 10, 2, 3] : [-10, -25, 2];
        const val = values[Math.floor(Math.random() * values.length)];
        const color = isPositive ? (val >= 10 ? 0x22c55e : 0x06b6d4) : 0xef4444;
        const geo = new THREE.PlaneGeometry(1, 1.2);
        const mat = new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.6, emissive: color, emissiveIntensity: 0.5, side: THREE.DoubleSide });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(lane, 1, z);
        scene.add(mesh);
        gd.portals.push({ mesh, value: val, isPositive, lane });
      } else {
        // Caja de oro
        const val = [50, 150, 300][Math.floor(Math.random() * 3)];
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.5, 0.5, 0.5),
          new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.7, roughness: 0.2, emissive: 0xf59e0b, emissiveIntensity: 0.3 }),
        );
        mesh.position.set(lane, 0.25, z);
        mesh.castShadow = true;
        scene.add(mesh);
        gd.crates.push({ mesh, value: val });
      }
    };

    // Disparar
    const shoot = () => {
      const now = Date.now();
      if (now - gd.lastShot < gd.fireRate) return;
      gd.lastShot = now;
      playShot();
      squad.forEach((m) => {
        const bullet = new THREE.Mesh(
          new THREE.SphereGeometry(0.08, 6, 6),
          new THREE.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x0891b2, emissiveIntensity: 1 }),
        );
        bullet.position.copy(m.position);
        bullet.position.y = 0.8;
        bullet.position.z = m.position.z - 0.3;
        scene.add(bullet);
        gd.bullets.push({ mesh: bullet, vy: -0.3 });
      });
    };

    // Boss phase
    const startBoss = () => {
      gd.bossPhase = true;
      setGameState("boss");
      const bossMesh = createColossus(scene);
      gd.boss = { mesh: bossMesh, hp: 50 + gd.level * 10, maxHp: 50 + gd.level * 10, phase: 0 };
    };

    // Game over
    const gameOver = (won: boolean) => {
      gd.alive = false;
      setGameState(won ? "won" : "dead");
      if (won) { playFanfare(); vibrate([100, 50, 100, 50, 200]); }
      else { playExplosion(); vibrate(300); }
      // Enviar resultado al servidor
      apiFetch("/api/mineros/complete", {
        method: "POST",
        body: JSON.stringify({
          level: gd.level,
          squadSurvived: gd.miners,
          bossDefeated: won,
        }),
      }).then((d: { points: number; awarded: number }) => {
        setPoints(d.points);
        refreshPoints(d.points);
        toast.success(`¡+${d.awarded} puntos! Total: ${d.points}`);
      }).catch(() => {});
    };

    // Animation loop
    const animate = () => {
      if (!gd.alive) { animRef.current = requestAnimationFrame(animate); return; }
      const now = Date.now();

      // Mover escuadrón suavemente
      gd.squadX += (targetX - gd.squadX) * 0.15;
      squadGroup.position.x = gd.squadX;

      // Rotar mineros (animación idle)
      squad.forEach((m, i) => {
        m.rotation.y = Math.sin(now * 0.003 + i) * 0.3;
        m.position.y = Math.abs(Math.sin(now * 0.005 + i)) * 0.1;
      });

      // Disparar automático
      shoot();

      // Mover balas
      gd.bullets = gd.bullets.filter((b) => {
        b.mesh.position.z += b.vy;
        if (b.mesh.position.z < -15) { scene.remove(b.mesh); return false; }
        // Colisión con enemigos
        for (let i = 0; i < gd.enemies.length; i++) {
          const e = gd.enemies[i];
          if (Math.abs(b.mesh.position.z - e.mesh.position.z) < 0.5 && Math.abs(b.mesh.position.x - e.mesh.position.x) < 0.5) {
            e.hp--;
            scene.remove(b.mesh);
            if (e.hp <= 0) {
              scene.remove(e.mesh);
              gd.enemies.splice(i, 1);
              playExplosion();
              vibrate(20);
              gd.points += 5;
            }
            return false;
          }
        }
        // Colisión con cajas
        for (let i = 0; i < gd.crates.length; i++) {
          const c = gd.crates[i];
          if (Math.abs(b.mesh.position.z - c.mesh.position.z) < 0.5 && Math.abs(b.mesh.position.x - c.mesh.position.x) < 0.5) {
            scene.remove(c.mesh);
            gd.crates.splice(i, 1);
            playCoin();
            vibrate(30);
            gd.points += c.value;
            gd.fireRate = Math.max(120, gd.fireRate - 20); // más rápido
            return false;
          }
        }
        // Colisión con boss
        if (gd.boss && Math.abs(b.mesh.position.z - gd.boss.mesh.position.z) < 2 && Math.abs(b.mesh.position.x - gd.boss.mesh.position.x) < 2) {
          gd.boss.hp--;
          scene.remove(b.mesh);
          if (gd.boss.hp <= 0) {
            scene.remove(gd.boss.mesh);
            gameOver(true);
            gd.boss = null;
          }
          return false;
        }
        return true;
      });

      // Mover enemigos hacia el escuadrón
      gd.enemies = gd.enemies.filter((e) => {
        e.mesh.position.z += e.speed;
        e.mesh.rotation.y += 0.05;
        if (e.mesh.position.z > 3.5) {
          // Enemigo llegó al escuadrón
          scene.remove(e.mesh);
          gd.miners = Math.max(0, gd.miners - 1);
          playExplosion();
          vibrate(50);
          // Quitar un minero visual
          if (squad.length > 0) {
            const last = squad.pop()!;
            scene.remove(last);
          }
          if (gd.miners <= 0) { gameOver(false); }
          return false;
        }
        return true;
      });

      // Mover portales hacia el escuadrón
      gd.portals = gd.portals.filter((p) => {
        p.mesh.position.z += gd.speed * 1.5;
        p.mesh.rotation.z += 0.02;
        if (p.mesh.position.z > 3.5) {
          // Cruzó el portal
          if (p.isPositive) {
            if (p.value === 2 || p.value === 3) {
              gd.miners = Math.min(20, gd.miners * p.value);
              // Añadir mineros visuales
              while (squad.length < gd.miners) {
                const m = createMiner(scene);
                m.position.set((squad.length - 2) * 0.4, 0, 3);
                squad.push(m);
                squadGroup.add(m);
              }
              playCoin(); vibrate(40);
            } else {
              gd.points += p.value * 10;
              playCoin(); vibrate(20);
            }
          } else {
            if (p.value === -25) { gd.miners = Math.max(1, Math.floor(gd.miners / 2)); }
            else if (p.value === -10) { gd.miners = Math.max(1, gd.miners - 1); }
            else if (p.value === 2 && !p.isPositive) { gd.miners = Math.max(1, Math.floor(gd.miners / 2)); }
            // Quitar mineros visuales
            while (squad.length > gd.miners) {
              const last = squad.pop()!;
              scene.remove(last);
            }
            vibrate(60);
          }
          scene.remove(p.mesh);
          return false;
        }
        return true;
      });

      // Mover cajas
      gd.crates = gd.crates.filter((c) => {
        c.mesh.position.z += gd.speed;
        c.mesh.rotation.y += 0.03;
        if (c.mesh.position.z > 4) { scene.remove(c.mesh); return false; }
        return true;
      });

      // Spawn de entidades
      if (!gd.bossPhase && now - gd.lastSpawn > 1200 - gd.level * 50) {
        gd.lastSpawn = now;
        spawnEntity(-12);
      }

      // Progreso
      gd.progress = Math.min(100, ((now - gd.started) / 1000) * 5);
      if (gd.progress >= 100 && !gd.bossPhase) {
        startBoss();
      }

      // Boss animation
      if (gd.boss) {
        gd.boss.mesh.position.z += 0.005;
        gd.boss.mesh.rotation.y += 0.01;
        // Brazos golpeando
        const armPhase = Math.sin(now * 0.002);
        gd.boss.mesh.children.forEach((child, i) => {
          if (i > 6) { // brazos
            child.rotation.z = armPhase * 0.3 * (i % 2 === 0 ? 1 : -1);
          }
        });
        // Boss llegó al escuadrón
        if (gd.boss.mesh.position.z > 2) {
          gd.miners = 0;
          squad.forEach((m) => scene.remove(m));
          squad.length = 0;
          gameOver(false);
        }
      }

      // Actualizar HUD
      if (now % 200 < 16) {
        setHud({ miners: gd.miners, points: gd.points, progress: Math.floor(gd.progress), level: gd.level });
      }

      // Avanzar nivel
      if (gd.progress > gd.level * 10 && gd.level < 10) {
        gd.level++;
        gd.speed += 0.001;
      }

      renderer.render(scene, camera);
      animRef.current = requestAnimationFrame(animate);
    };
    animate();

    // Cleanup
    return () => {
      cancelAnimationFrame(animRef.current);
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("mousemove", onMouseMove);
      renderer.domElement.removeEventListener("touchmove", onTouchMove);
      if (mountRef.current?.contains(renderer.domElement)) {
        mountRef.current.removeChild(renderer.domElement);
      }
      renderer.dispose();
    };
  }, [initScene, playShot, playCoin, playExplosion, playFanfare, refreshPoints]);

  // Cleanup al desmontar
  useEffect(() => {
    return () => {
      cancelAnimationFrame(animRef.current);
      if (rendererRef.current) {
        rendererRef.current.dispose();
        if (mountRef.current?.contains(rendererRef.current.domElement)) {
          mountRef.current?.removeChild(rendererRef.current.domElement);
        }
      }
    };
  }, []);

  const handleDaily = async () => {
    try {
      const d = await apiFetch<{ points: number; awarded: number }>("/api/tombola/daily-bonus", { method: "POST" });
      setPoints(d.points);
      refreshPoints(d.points);
      toast.success(`¡+${d.awarded} puntos gratis!`);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Error"); }
  };

  return (
    <div className="min-h-[100dvh] bg-[#0a0e1a] flex flex-col">
      {/* HUD superior */}
      {gameState !== "menu" && (
        <div className="flex items-center justify-between px-3 py-2 bg-black/60 z-10">
          <button onClick={() => setGameState(gameState === "paused" ? "playing" : "paused")} className="text-white/60 text-sm">
            {gameState === "paused" ? "▶" : "⏸"}
          </button>
          <div className="flex-1 mx-3">
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all" style={{ width: `${hud.progress}%` }} />
            </div>
            <div className="text-[0.6rem] text-white/40 text-center mt-0.5">{hud.progress}% · Nivel {hud.level}</div>
          </div>
          <div className="flex items-center gap-2">
            <Badge className="bg-cyan-600 text-white gap-1"><Pickaxe className="h-3 w-3" /> {hud.miners}</Badge>
            <Badge className="bg-gold text-[#3a1d05] gap-1"><Zap className="h-3 w-3" /> {hud.points}</Badge>
          </div>
        </div>
      )}

      {/* Canvas 3D */}
      <div ref={mountRef} className="flex-1 relative" style={{ minHeight: "400px" }} />

      {/* Overlay: Menú */}
      {gameState === "menu" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/70 z-20">
          <div className="text-center">
            <h1 className="text-3xl font-black text-cyan-400 flex items-center gap-2">
              <Pickaxe className="h-8 w-8" /> Brigada Minera
            </h1>
            <p className="text-sm text-white/60 mt-1">Fiebre del Oro 3D · Multiplica tu escuadrón · Derrota al Coloso</p>
          </div>
          <Button onClick={startGame} className="h-14 px-8 text-lg font-bold bg-cyan-600 hover:bg-cyan-700">
            ⛏️ ¡JUGAR!
          </Button>
          <div className="text-xs text-white/40 text-center max-w-xs">
            Desliza el dedo para mover el escuadrón · Disparo automático · Cruza portales verdes para multiplicar · Evita los rojos
          </div>
          <div className="flex items-center gap-2">
            <Badge className="bg-gold text-[#3a1d05] gap-1"><Zap className="h-3 w-3" /> {points} pts</Badge>
            {points === 0 && (
              <Button size="sm" onClick={handleDaily} className="bg-emerald-600 text-white gap-1">
                <Gift className="h-3.5 w-3.5" /> +300
              </Button>
            )}
          </div>
          <button onClick={() => setView("juegos")} className="text-white/40 text-sm flex items-center gap-1 mt-2">
            <ArrowLeft className="h-4 w-4" /> Volver a Juegos
          </button>
        </div>
      )}

      {/* Overlay: Pausa */}
      {gameState === "paused" && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/50 z-20">
          <div className="text-center">
            <div className="text-2xl font-bold text-white mb-3">Pausa</div>
            <Button onClick={() => setGameState("playing")} className="bg-cyan-600">Continuar</Button>
          </div>
        </div>
      )}

      {/* Overlay: Derrota */}
      {gameState === "dead" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/70 z-20">
          <div className="text-5xl">💀</div>
          <div className="text-2xl font-bold text-red-500">¡Escuadrón derrotado!</div>
          <div className="text-sm text-white/60">Llegaste al nivel {hud.level} · {hud.points} puntos</div>
          <Button onClick={startGame} className="bg-cyan-600">🔄 Reintentar</Button>
          <button onClick={() => setView("juegos")} className="text-white/40 text-sm">Volver a Juegos</button>
        </div>
      )}

      {/* Overlay: Victoria */}
      {gameState === "won" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/70 z-20">
          <div className="text-5xl">🏆</div>
          <div className="text-2xl font-bold text-gold">¡COLOSO DERROTADO!</div>
          <div className="text-sm text-white/60">Nivel {hud.level} · {hud.miners} mineros vivos · {hud.points} puntos</div>
          <Button onClick={startGame} className="bg-cyan-600">🔄 Jugar de nuevo</Button>
          <button onClick={() => setView("juegos")} className="text-white/40 text-sm">Volver a Juegos</button>
        </div>
      )}

      {/* Overlay: Boss */}
      {gameState === "boss" && (
        <div className="absolute top-12 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
          <div className="text-center">
            <div className="text-xl font-black text-red-500 animate-pulse">⚠️ JEFE FINAL: COLOSO DE LAVA ⚠️</div>
          </div>
        </div>
      )}
    </div>
  );
}