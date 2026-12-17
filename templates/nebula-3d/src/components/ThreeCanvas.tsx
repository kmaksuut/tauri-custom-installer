import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

interface ThreeCanvasProps {
  stage: string;
  percent: number;
  pulseCount?: number;
  onPulseTriggered?: () => void;
}

const PLASMA_VERTEX = `
  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalPos;
  uniform float uTime;
  uniform float uTurbulence;

  void main() {
    vLocalPos = position;
    float wave = sin(position.x * 4.5 + uTime * 2.1)
               * cos(position.y * 4.5 - uTime * 1.7)
               * sin(position.z * 4.5 + uTime * 1.3);
    vec3 displaced = position + normal * (wave * 0.055 * uTurbulence);
    vec4 worldPosition = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = worldPosition.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const PLASMA_FRAGMENT = `
  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalPos;
  uniform float uTime;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform float uEnergy;

  void main() {
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float fresnel = pow(1.0 - max(dot(normalize(vNormal), viewDir), 0.0), 2.4);
    float bands = 0.5 + 0.5 * sin(vLocalPos.y * 8.0 + uTime * 2.8 + sin(vLocalPos.x * 5.0 - uTime));
    vec3 base = mix(uColorA, uColorB, bands * 0.72 + fresnel * 0.28);
    vec3 finalColor = base * (0.75 + uEnergy * 0.45) + uColorB * fresnel * (1.25 + uEnergy * 0.6);
    gl_FragColor = vec4(finalColor, 0.92);
  }
`;

const PARTICLE_VERTEX = `
  attribute float aSize;
  attribute float aSeed;
  varying float vSeed;
  uniform float uPixelRatio;

  void main() {
    vSeed = aSeed;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * uPixelRatio * (18.0 / max(-mvPosition.z, 1.2)), 1.5, 22.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const PARTICLE_FRAGMENT = `
  varying float vSeed;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float dist = length(uv);
    if (dist > 0.5) discard;
    float alpha = pow(1.0 - dist * 2.0, 1.85) * 0.85;
    vec3 col = mix(uPrimary, uSecondary, vSeed);
    gl_FragColor = vec4(col, alpha);
  }
`;

interface StagePalette {
  primary: THREE.Color;
  secondary: THREE.Color;
  accent: THREE.Color;
  speed: number;
  turbulence: number;
  camZ: number;
}

function getStagePalette(stage: string, percent: number): StagePalette {
  const s = stage.toLowerCase();
  if (s === 'completed') {
    return {
      primary: new THREE.Color('#10b981'),
      secondary: new THREE.Color('#34d399'),
      accent: new THREE.Color('#fde047'),
      speed: 0.9,
      turbulence: 0.8,
      camZ: 4.95,
    };
  }
  if (s === 'running_warning') {
    return {
      primary: new THREE.Color('#f59e0b'),
      secondary: new THREE.Color('#fb923c'),
      accent: new THREE.Color('#fef08a'),
      speed: 1.6,
      turbulence: 1.5,
      camZ: 5.0,
    };
  }
  if (s === 'error' || s === 'cancelled' || s === 'uninstall' || s === 'deleting_files' || s === 'confirm') {
    return {
      primary: new THREE.Color('#f43f5e'),
      secondary: new THREE.Color('#fb7185'),
      accent: new THREE.Color('#fda4af'),
      speed: 0.7,
      turbulence: 1.35,
      camZ: 5.15,
    };
  }
  if (s === 'installing' || s === 'extracting' || s === 'verifying' || s === 'creating_shortcuts' || s === 'registering') {
    const t = Math.min(1, Math.max(0, percent / 100));
    const p = new THREE.Color('#06b6d4').lerp(new THREE.Color('#10b981'), t);
    const sec = new THREE.Color('#818cf8').lerp(new THREE.Color('#2dd4bf'), t);
    return {
      primary: p,
      secondary: sec,
      accent: new THREE.Color('#38bdf8'),
      speed: 2.3 + t * 1.4,
      turbulence: 1.9,
      camZ: 4.75,
    };
  }
  if (s === 'options') {
    return {
      primary: new THREE.Color('#06b6d4'),
      secondary: new THREE.Color('#38bdf8'),
      accent: new THREE.Color('#a78bfa'),
      speed: 1.15,
      turbulence: 1.0,
      camZ: 5.05,
    };
  }
  return {
    primary: new THREE.Color('#22d3ee'),
    secondary: new THREE.Color('#8b5cf6'),
    accent: new THREE.Color('#38bdf8'),
    speed: 1.0,
    turbulence: 1.1,
    camZ: 5.2,
  };
}

export const ThreeCanvas: React.FC<ThreeCanvasProps> = ({
  stage,
  percent,
  pulseCount = 0,
  onPulseTriggered,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef(stage);
  const percentRef = useRef(percent);
  const pulseRef = useRef(0);
  const onPulseRef = useRef(onPulseTriggered);
  const [webglFailed, setWebglFailed] = useState(false);

  stageRef.current = stage;
  percentRef.current = percent;
  onPulseRef.current = onPulseTriggered;

  useEffect(() => {
    if (pulseCount > 0) {
      pulseRef.current = 1.0;
    }
  }, [pulseCount]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 680;
    const height = Math.max(container.clientHeight || 450, 1);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      setWebglFailed(true);
      return;
    }

    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x040711, 0.045);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100);
    camera.position.set(0, 0.15, 5.2);

    // Dynamic Multi-Point Lighting
    const ambientLight = new THREE.AmbientLight(0x94a3b8, 0.65);
    scene.add(ambientLight);

    const keyLight = new THREE.PointLight(0x22d3ee, 6.5, 16);
    keyLight.position.set(3.2, 2.4, 3.6);
    scene.add(keyLight);

    const rimLight = new THREE.PointLight(0x8b5cf6, 5.5, 16);
    rimLight.position.set(-1.5, -2.2, 2.8);
    scene.add(rimLight);

    const topLight = new THREE.DirectionalLight(0xe0f2fe, 1.3);
    topLight.position.set(0, 4, 2);
    scene.add(topLight);

    // Central Spatial Artifact positioned in the right showcase stage (x = 1.38)
    const coreGroup = new THREE.Group();
    coreGroup.position.set(1.38, 0.04, 0);
    scene.add(coreGroup);

    // 1. Volumetric GLSL Plasma Core
    const plasmaGeo = new THREE.SphereGeometry(0.46, 48, 48);
    const plasmaUniforms = {
      uTime: { value: 0 },
      uTurbulence: { value: 1.1 },
      uEnergy: { value: 0.4 },
      uColorA: { value: new THREE.Color('#22d3ee') },
      uColorB: { value: new THREE.Color('#8b5cf6') },
    };
    const plasmaMat = new THREE.ShaderMaterial({
      vertexShader: PLASMA_VERTEX,
      fragmentShader: PLASMA_FRAGMENT,
      uniforms: plasmaUniforms,
      transparent: true,
    });
    const plasmaCore = new THREE.Mesh(plasmaGeo, plasmaMat);
    coreGroup.add(plasmaCore);

    // 2. Sculpted Refractive Crystal Shell + Crisp Facet Wireframe
    const shellGeo = new THREE.IcosahedronGeometry(0.84, 1);
    const shellMat = new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8,
      emissive: 0x0e7490,
      emissiveIntensity: 0.3,
      metalness: 0.15,
      roughness: 0.1,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      iridescence: 0.9,
      iridescenceIOR: 1.4,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
    });
    const crystalShell = new THREE.Mesh(shellGeo, shellMat);
    coreGroup.add(crystalShell);

    const edgesGeo = new THREE.EdgesGeometry(shellGeo);
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.72,
    });
    const edgeWireframe = new THREE.LineSegments(edgesGeo, edgesMat);
    crystalShell.add(edgeWireframe);

    // 3. Precision Gyroscopic Rings + Orbiting Telemetry Nodes
    const ring1Geo = new THREE.TorusGeometry(1.16, 0.013, 12, 96);
    const ring1Mat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0891b2,
      emissiveIntensity: 0.7,
      metalness: 0.85,
      roughness: 0.2,
      transparent: true,
      opacity: 0.8,
    });
    const ring1 = new THREE.Mesh(ring1Geo, ring1Mat);
    ring1.rotation.x = Math.PI / 2.5;
    coreGroup.add(ring1);

    const ring2Geo = new THREE.TorusGeometry(1.42, 0.011, 12, 96);
    const ring2Mat = new THREE.MeshStandardMaterial({
      color: 0xa78bfa,
      emissive: 0x6d28d9,
      emissiveIntensity: 0.65,
      metalness: 0.85,
      roughness: 0.25,
      transparent: true,
      opacity: 0.68,
    });
    const ring2 = new THREE.Mesh(ring2Geo, ring2Mat);
    ring2.rotation.y = Math.PI / 3.2;
    ring2.rotation.x = -Math.PI / 5;
    coreGroup.add(ring2);

    // Satellite micro-nodes attached to ring1 & ring2
    const nodeGeo = new THREE.OctahedronGeometry(0.055, 0);
    const nodeMat1 = new THREE.MeshBasicMaterial({ color: 0x67e8f9 });
    const nodeMat2 = new THREE.MeshBasicMaterial({ color: 0xc4b5fd });
    const sat1 = new THREE.Mesh(nodeGeo, nodeMat1);
    sat1.position.set(1.16, 0, 0);
    ring1.add(sat1);
    const sat2 = new THREE.Mesh(nodeGeo, nodeMat1);
    sat2.position.set(-1.16, 0, 0);
    ring1.add(sat2);
    const sat3 = new THREE.Mesh(nodeGeo, nodeMat2);
    sat3.position.set(0, 1.42, 0);
    ring2.add(sat3);

    // 4. 3D Installation Progress Arc Halo
    const arcRadius = 1.66;
    const arcTrackGeo = new THREE.TorusGeometry(arcRadius, 0.008, 8, 96);
    const arcTrackMat = new THREE.MeshBasicMaterial({
      color: 0x334155,
      transparent: true,
      opacity: 0.35,
    });
    const arcTrack = new THREE.Mesh(arcTrackGeo, arcTrackMat);
    arcTrack.rotation.z = Math.PI / 2;
    coreGroup.add(arcTrack);

    let activeArcGeo = new THREE.TorusGeometry(arcRadius, 0.02, 10, 96, 0.08);
    const activeArcMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.9,
    });
    const progressArc = new THREE.Mesh(activeArcGeo, activeArcMat);
    progressArc.rotation.z = Math.PI / 2;
    coreGroup.add(progressArc);
    let lastArcBucket = -1;

    // 5. Kinetic Shockwave Ring (expands on crystal click or stage completion)
    const shockGeo = new THREE.RingGeometry(0.95, 1.03, 64);
    const shockMat = new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
    });
    const shockwave = new THREE.Mesh(shockGeo, shockMat);
    coreGroup.add(shockwave);
    let shockAge = 1.0;

    // 6. 1,200 Custom Circular-Shader Spiral Nebula Particles
    const particleCount = 1200;
    const pPositions = new Float32Array(particleCount * 3);
    const pBasePos = new Float32Array(particleCount * 3);
    const pSizes = new Float32Array(particleCount);
    const pSeeds = new Float32Array(particleCount);

    for (let i = 0; i < particleCount; i++) {
      const i3 = i * 3;
      const radius = 0.9 + Math.pow(Math.random(), 1.35) * 6.5;
      const angle = radius * 1.45 + (i % 3) * ((Math.PI * 2) / 3) + (Math.random() - 0.5) * 0.65;
      const ySpread = (Math.random() - 0.5) * (1.8 + radius * 0.25);
      const zSpread = (Math.random() - 0.5) * 7.0 - 1.2;

      const x = Math.cos(angle) * radius + 1.1;
      const y = ySpread;
      const z = Math.sin(angle) * radius * 0.55 + zSpread;

      pPositions[i3] = x;
      pPositions[i3 + 1] = y;
      pPositions[i3 + 2] = z;
      pBasePos[i3] = x;
      pBasePos[i3 + 1] = y;
      pBasePos[i3 + 2] = z;

      pSizes[i] = 0.8 + Math.random() * 2.2;
      pSeeds[i] = Math.random();
    }

    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
    particleGeo.setAttribute('aSize', new THREE.BufferAttribute(pSizes, 1));
    particleGeo.setAttribute('aSeed', new THREE.BufferAttribute(pSeeds, 1));

    const particleUniforms = {
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uPrimary: { value: new THREE.Color('#22d3ee') },
      uSecondary: { value: new THREE.Color('#a78bfa') },
    };
    const particleMat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      uniforms: particleUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const nebulaPoints = new THREE.Points(particleGeo, particleMat);
    scene.add(nebulaPoints);

    // 7. Interactive Mouse Parallax, Drag Orbit & Click Pulse
    let mouseX = 0;
    let mouseY = 0;
    let dragRotX = 0;
    let dragRotY = 0;
    let velRotX = 0;
    let velRotY = 0;
    let isDragging = false;
    let downX = 0;
    let downY = 0;
    let prevX = 0;
    let prevY = 0;

    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / Math.max(rect.width, 1) - 0.5;
      const ny = (e.clientY - rect.top) / Math.max(rect.height, 1) - 0.5;
      if (isDragging) {
        const dx = e.clientX - prevX;
        const dy = e.clientY - prevY;
        velRotY = dx * 0.011;
        velRotX = dy * 0.011;
        dragRotY += velRotY;
        dragRotX += velRotX;
        prevX = e.clientX;
        prevY = e.clientY;
      } else {
        mouseX = nx;
        mouseY = ny;
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (e.clientX - rect.left > rect.width * 0.56) {
        isDragging = true;
        downX = e.clientX;
        downY = e.clientY;
        prevX = e.clientX;
        prevY = e.clientY;
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (isDragging) {
        const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (moved < 6) {
          pulseRef.current = 1.0;
          onPulseRef.current?.();
        }
      }
      isDragging = false;
    };

    const onResize = () => {
      const w = container.clientWidth || 680;
      const h = Math.max(container.clientHeight || 450, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('resize', onResize);

    // 8. 60fps Shader & Physics Render Loop
    let animationFrameId = 0;
    const clock = new THREE.Clock();
    const curPrimary = new THREE.Color('#22d3ee');
    const curSecondary = new THREE.Color('#8b5cf6');
    const curAccent = new THREE.Color('#38bdf8');
    let elapsed = 0;

    const animate = () => {
      animationFrameId = requestAnimationFrame(animate);
      const delta = Math.min(clock.getDelta(), 0.05);
      elapsed += delta;

      const s = stageRef.current;
      const pct = percentRef.current;
      const pal = getStagePalette(s, pct);

      // Smooth color transitions
      curPrimary.lerp(pal.primary, 0.06);
      curSecondary.lerp(pal.secondary, 0.06);
      curAccent.lerp(pal.accent, 0.06);

      plasmaUniforms.uTime.value = elapsed;
      plasmaUniforms.uColorA.value.copy(curPrimary);
      plasmaUniforms.uColorB.value.copy(curSecondary);
      plasmaUniforms.uTurbulence.value += (pal.turbulence - plasmaUniforms.uTurbulence.value) * 0.05;

      if (pulseRef.current > 0.01) {
        shockAge = 0;
        velRotY += 0.08;
        pulseRef.current = 0;
      }

      if (shockAge < 1.0) {
        shockAge = Math.min(1.0, shockAge + delta * 1.45);
        const scale = 0.8 + shockAge * 2.1;
        shockwave.scale.setScalar(scale);
        shockMat.opacity = (1.0 - shockAge) * 0.75;
        shockMat.color.copy(curAccent);
        plasmaUniforms.uEnergy.value = 0.5 + (1.0 - shockAge) * 1.3;
      } else {
        shockMat.opacity = 0;
        plasmaUniforms.uEnergy.value += (0.45 - plasmaUniforms.uEnergy.value) * 0.08;
      }

      shellMat.color.copy(curPrimary);
      shellMat.emissive.copy(curSecondary);
      edgesMat.color.copy(curAccent);
      ring1Mat.color.copy(curPrimary);
      ring1Mat.emissive.copy(curPrimary);
      ring2Mat.color.copy(curSecondary);
      ring2Mat.emissive.copy(curSecondary);
      activeArcMat.color.copy(curAccent);
      keyLight.color.copy(curPrimary);
      rimLight.color.copy(curSecondary);
      particleUniforms.uPrimary.value.copy(curPrimary);
      particleUniforms.uSecondary.value.copy(curSecondary);

      // Update 3D Progress Arc when stage is deploying or completed
      const showPct =
        s === 'completed'
          ? 100
          : s === 'installing' ||
              s === 'extracting' ||
              s === 'verifying' ||
              s === 'creating_shortcuts' ||
              s === 'registering'
            ? Math.max(4, pct)
            : 18 + Math.sin(elapsed * 1.4) * 6;
      const bucket = Math.round(showPct);
      if (bucket !== lastArcBucket) {
        lastArcBucket = bucket;
        const arcAngle = Math.max(0.06, (showPct / 100) * Math.PI * 2);
        const nextGeo = new THREE.TorusGeometry(arcRadius, 0.02, 10, 96, arcAngle);
        progressArc.geometry.dispose();
        progressArc.geometry = nextGeo;
        activeArcGeo = nextGeo;
      }

      // Rotations + momentum damping
      const spin = pal.speed;
      if (!isDragging) {
        dragRotX += velRotX;
        dragRotY += velRotY;
        velRotX *= 0.92;
        velRotY *= 0.92;
      }

      crystalShell.rotation.x += delta * 0.28 * spin;
      crystalShell.rotation.y += delta * 0.44 * spin;
      plasmaCore.rotation.y -= delta * 0.35 * spin;

      ring1.rotation.z += delta * 0.65 * spin;
      ring1.rotation.y += delta * 0.18 * spin;
      ring2.rotation.z -= delta * 0.52 * spin;
      ring2.rotation.x += delta * 0.16 * spin;

      // Subtle breathing + parallax
      const breath = 1.0 + Math.sin(elapsed * 2.0) * 0.025 + (1.0 - shockAge) * 0.08;
      coreGroup.scale.setScalar(breath);
      coreGroup.rotation.x += (mouseY * 0.32 + dragRotX - coreGroup.rotation.x) * 0.08;
      coreGroup.rotation.y += (mouseX * 0.42 + dragRotY - coreGroup.rotation.y) * 0.08;

      // Smooth camera zoom
      camera.position.z += (pal.camZ - camera.position.z) * 0.05;
      camera.position.x += (mouseX * 0.18 - camera.position.x) * 0.04;
      camera.position.y += (-mouseY * 0.14 + 0.15 - camera.position.y) * 0.04;

      // Warp / Spiral particles
      const isWarp =
        s === 'installing' || s === 'extracting' || s === 'creating_shortcuts' || s === 'registering';
      const posArr = particleGeo.attributes.position.array as Float32Array;
      for (let i = 0; i < particleCount; i++) {
        const i3 = i * 3;
        if (isWarp) {
          posArr[i3 + 2] += delta * (4.5 + (pct / 100) * 4.5);
          if (posArr[i3 + 2] > 4.5) {
            posArr[i3 + 2] = -7.5;
          }
        } else {
          // Gentle orbital drift back toward spiral base
          posArr[i3 + 2] += (pBasePos[i3 + 2] - posArr[i3 + 2]) * 0.04;
        }
      }
      particleGeo.attributes.position.needsUpdate = true;
      nebulaPoints.rotation.y = elapsed * (isWarp ? 0.18 : 0.045);

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('resize', onResize);

      plasmaGeo.dispose();
      plasmaMat.dispose();
      shellGeo.dispose();
      shellMat.dispose();
      edgesGeo.dispose();
      edgesMat.dispose();
      ring1Geo.dispose();
      ring1Mat.dispose();
      ring2Geo.dispose();
      ring2Mat.dispose();
      nodeGeo.dispose();
      nodeMat1.dispose();
      nodeMat2.dispose();
      arcTrackGeo.dispose();
      arcTrackMat.dispose();
      activeArcGeo.dispose();
      activeArcMat.dispose();
      shockGeo.dispose();
      shockMat.dispose();
      particleGeo.dispose();
      particleMat.dispose();
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div ref={mountRef} className="absolute inset-0 pointer-events-none z-0 overflow-hidden">
      {webglFailed && (
        <div className="absolute inset-0 flex items-center justify-end pr-16 bg-gradient-to-br from-slate-950 via-[#081226] to-slate-950">
          <div className="nebula-fallback-orb w-44 h-44 rounded-full bg-gradient-to-tr from-cyan-500/30 via-violet-500/25 to-emerald-400/25 blur-xl border border-cyan-400/30" />
        </div>
      )}
    </div>
  );
};
