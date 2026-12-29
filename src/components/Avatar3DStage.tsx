import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { liveSpeechPlayer } from '../utils/liveSpeech';

export type CameraPreset = 'half' | 'closeup' | 'full';

export interface AvatarOutfitVisibility {
  outfit_top: boolean;
  outfit_bottom: boolean;
  shoes: boolean;
  hair: boolean;
}

export interface Avatar3DDiagnostics {
  loaded: boolean;
  loading: boolean;
  progress: number;
  meshNames: string[];
  boneCount: number;
  blendshapeNames: string[];
  triangleCount: number;
  heightMeters: number;
  error: string | null;
}

export interface Avatar3DStageProps {
  glbUrl: string;
  isSpeaking: boolean;
  isAnswering?: boolean;
  cameraPreset: CameraPreset;
  outfitVisibility: AvatarOutfitVisibility;
  topTintHex?: string | null;
  testExpression?: 'neutral' | 'smile' | 'blink' | 'talk';
  onDiagnostics?: (diag: Avatar3DDiagnostics) => void;
}

interface RigBoneCache {
  bone: THREE.Bone;
  restLocalQuat: THREE.Quaternion;
  parentRestWorldQuat: THREE.Quaternion;
  parentRestWorldQuatInv: THREE.Quaternion;
}

interface MorphMeshEntry {
  mesh: THREE.Mesh;
  dict: Record<string, number>;
  influences: number[];
}

function findBone(bones: THREE.Bone[], candidates: string[]): THREE.Bone | null {
  const lowerMap = new Map<string, THREE.Bone>();
  for (const b of bones) {
    lowerMap.set(b.name.toLowerCase(), b);
    // Also index stripped mixamorig: / mixamorig prefix
    const stripped = b.name.toLowerCase().replace(/^mixamorig:?/, '');
    if (!lowerMap.has(stripped)) lowerMap.set(stripped, b);
  }
  for (const c of candidates) {
    const found = lowerMap.get(c.toLowerCase());
    if (found) return found;
  }
  return null;
}

function cacheBone(bone: THREE.Bone | null): RigBoneCache | null {
  if (!bone) return null;
  const parentWorld = new THREE.Quaternion();
  if (bone.parent) {
    bone.parent.getWorldQuaternion(parentWorld);
  }
  return {
    bone,
    restLocalQuat: bone.quaternion.clone(),
    parentRestWorldQuat: parentWorld.clone(),
    parentRestWorldQuatInv: parentWorld.clone().invert()
  };
}

const _tmpWorldDelta = new THREE.Quaternion();
const _tmpEuler = new THREE.Euler();
const _tmpLocalDelta = new THREE.Quaternion();

/**
 * Apply a world-space Euler delta rotation (XYZ) on top of a bone's rest pose,
 * invariant to the bone's local roll axes (works across MakeHuman, Mixamo, RPM, VRM, CC4).
 */
function applyWorldDelta(entry: RigBoneCache | null, rx: number, ry: number, rz: number) {
  if (!entry) return;
  _tmpEuler.set(rx, ry, rz, 'YXZ');
  _tmpWorldDelta.setFromEuler(_tmpEuler);
  // localQuat = parentWorld^-1 * worldDelta * parentWorld * restLocalQuat
  _tmpLocalDelta
    .copy(entry.parentRestWorldQuatInv)
    .multiply(_tmpWorldDelta)
    .multiply(entry.parentRestWorldQuat)
    .multiply(entry.restLocalQuat);
  entry.bone.quaternion.copy(_tmpLocalDelta);
}

function setMorph(entries: MorphMeshEntry[], aliases: string[], value: number, lerpFactor = 1.0) {
  const clamped = Math.max(0, Math.min(1, value));
  for (const entry of entries) {
    for (const alias of aliases) {
      const idx = entry.dict[alias];
      if (idx !== undefined) {
        const cur = entry.influences[idx] ?? 0;
        entry.influences[idx] = cur + (clamped - cur) * lerpFactor;
      }
    }
  }
}

export const Avatar3DStage: React.FC<Avatar3DStageProps> = ({
  glbUrl,
  isSpeaking,
  isAnswering = false,
  cameraPreset,
  outfitVisibility,
  topTintHex = null,
  testExpression = 'neutral',
  onDiagnostics
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loadingProgress, setLoadingProgress] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Live reactive refs read inside 60fps requestAnimationFrame loop without reloading the GLB
  const propsRef = useRef({
    isSpeaking,
    isAnswering,
    cameraPreset,
    outfitVisibility,
    topTintHex,
    testExpression
  });
  propsRef.current = {
    isSpeaking,
    isAnswering,
    cameraPreset,
    outfitVisibility,
    topTintHex,
    testExpression
  };

  // Horizontal orbit offset from user drag (double-click resets to 0)
  const userYawRef = useRef<number>(0);
  const draggingRef = useRef<{ active: boolean; lastX: number }>({ active: false, lastX: 0 });

  const avatarMeshesRef = useRef<Map<string, THREE.Object3D[]>>(new Map());
  const topOriginalColorRef = useRef<Map<THREE.MeshStandardMaterial, THREE.Color>>(new Map());

  // Apply outfit visibility & top blouse tint live without reloading GLB
  useEffect(() => {
    const map = avatarMeshesRef.current;
    const applyVis = (key: keyof AvatarOutfitVisibility, visible: boolean) => {
      const list = map.get(key);
      if (list) list.forEach(o => { o.visible = visible; });
    };
    applyVis('outfit_top', outfitVisibility.outfit_top);
    applyVis('outfit_bottom', outfitVisibility.outfit_bottom);
    applyVis('shoes', outfitVisibility.shoes);
    applyVis('hair', outfitVisibility.hair);

    // Optional blouse tint for quick product color preview
    topOriginalColorRef.current.forEach((origColor, mat) => {
      if (topTintHex) {
        mat.color.set(topTintHex);
      } else {
        mat.color.copy(origColor);
      }
      mat.needsUpdate = true;
    });
  }, [outfitVisibility, topTintHex]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let rafId = 0;

    setIsLoading(true);
    setLoadingProgress(0);
    setLoadError(null);
    onDiagnostics?.({
      loaded: false,
      loading: true,
      progress: 0,
      meshNames: [],
      boneCount: 0,
      blendshapeNames: [],
      triangleCount: 0,
      heightMeters: 0,
      error: null
    });

    // 1. Renderer setup (crisp mobile + desktop WebGL PBR)
    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 300);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance'
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = false;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';

    // 2. Scene + Studio IBL reflections + Soft 3-Point Studio Lighting
    const scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    const hemiLight = new THREE.HemisphereLight(0xf5f8ff, 0x262938, 0.75);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff7ee, 1.55);
    keyLight.position.set(1.6, 2.3, 2.8);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xdcebff, 0.75);
    fillLight.position.set(-2.0, 1.6, 2.0);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xfff2e6, 0.95);
    rimLight.position.set(0.2, 2.2, -2.2);
    scene.add(rimLight);

    // 3. Camera
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 25);
    const currentCamPos = new THREE.Vector3(0, 1.38, 1.48);
    const currentLookAt = new THREE.Vector3(0, 1.34, 0);
    const targetCamPos = new THREE.Vector3();
    const targetLookAt = new THREE.Vector3();
    camera.position.copy(currentCamPos);
    camera.lookAt(currentLookAt);

    // 4. Avatar pivot group + state
    const avatarRoot = new THREE.Group();
    scene.add(avatarRoot);

    let loadedModel: THREE.Object3D | null = null;
    let modelHeight = 1.65;
    let morphMeshes: MorphMeshEntry[] = [];
    let bonesCache: {
      hips: RigBoneCache | null;
      spine: RigBoneCache | null;
      chest: RigBoneCache | null;
      neck: RigBoneCache | null;
      head: RigBoneCache | null;
      leftShoulder: RigBoneCache | null;
      leftArm: RigBoneCache | null;
      leftForeArm: RigBoneCache | null;
      rightShoulder: RigBoneCache | null;
      rightArm: RigBoneCache | null;
      rightForeArm: RigBoneCache | null;
    } = {
      hips: null,
      spine: null,
      chest: null,
      neck: null,
      head: null,
      leftShoulder: null,
      leftArm: null,
      leftForeArm: null,
      rightShoulder: null,
      rightArm: null,
      rightForeArm: null
    };

    // ResizeObserver for seamless 9:16 <-> 16:9 and mobile responsiveness
    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(container.clientWidth, 100);
      const h = Math.max(container.clientHeight, 100);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    // 5. Load GLB via GLTFLoader
    const loader = new GLTFLoader();
    loader.load(
      glbUrl,
      (gltf) => {
        if (cancelled) return;

        const root = gltf.scene;
        loadedModel = root;
        avatarRoot.add(root);

        // Normalize arbitrary user GLB scale & grounding to ~1.65m floor origin
        root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        if (size.y > 0.01 && (size.y < 0.8 || size.y > 2.4)) {
          const normScale = 1.65 / size.y;
          root.scale.multiplyScalar(normScale);
          root.updateMatrixWorld(true);
          box.setFromObject(root);
          box.getSize(size);
          box.getCenter(center);
        }

        // Ground on floor Y = 0 and center X = 0
        root.position.x -= center.x;
        root.position.y -= box.min.y;
        root.position.z -= center.z;
        root.updateMatrixWorld(true);
        modelHeight = size.y > 0.1 ? size.y : 1.65;

        // Index meshes, materials, morph targets, and bones
        const meshNames: string[] = [];
        const allBones: THREE.Bone[] = [];
        const blendshapeSet = new Set<string>();
        let triCount = 0;

        const partMap = new Map<string, THREE.Object3D[]>();
        const topColorMap = new Map<THREE.MeshStandardMaterial, THREE.Color>();
        const collectedMorphs: MorphMeshEntry[] = [];

        root.traverse((obj) => {
          if ((obj as THREE.Bone).isBone) {
            allBones.push(obj as THREE.Bone);
          }
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            mesh.frustumCulled = false;
            meshNames.push(mesh.name || 'mesh');

            const geom = mesh.geometry;
            if (geom) {
              if (geom.index) triCount += Math.floor(geom.index.count / 3);
              else if (geom.attributes.position) triCount += Math.floor(geom.attributes.position.count / 3);
            }

            if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
              collectedMorphs.push({
                mesh,
                dict: mesh.morphTargetDictionary,
                influences: mesh.morphTargetInfluences
              });
              Object.keys(mesh.morphTargetDictionary).forEach(k => blendshapeSet.add(k));
            }

            const lname = (mesh.name || '').toLowerCase();
            for (const slot of ['outfit_top', 'outfit_bottom', 'shoes', 'hair'] as const) {
              if (lname === slot || lname.startsWith(slot)) {
                const arr = partMap.get(slot) || [];
                arr.push(mesh);
                partMap.set(slot, arr);
                if (slot === 'outfit_top') {
                  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                  mats.forEach((m) => {
                    const std = m as THREE.MeshStandardMaterial;
                    if (std && std.color) {
                      topColorMap.set(std, std.color.clone());
                    }
                  });
                }
              }
            }
          }
        });

        avatarMeshesRef.current = partMap;
        topOriginalColorRef.current = topColorMap;
        morphMeshes = collectedMorphs;

        // Apply initial visibility & tint
        const { outfitVisibility: vis, topTintHex: tint } = propsRef.current;
        (['outfit_top', 'outfit_bottom', 'shoes', 'hair'] as const).forEach((k) => {
          const list = partMap.get(k);
          if (list) list.forEach(o => { o.visible = vis[k]; });
        });
        if (tint) {
          topColorMap.forEach((_, mat) => {
            mat.color.set(tint);
            mat.needsUpdate = true;
          });
        }

        // Cache rig rest quaternions in world space for bone-roll-invariant animation
        root.updateMatrixWorld(true);
        bonesCache = {
          hips: cacheBone(findBone(allBones, ['hips', 'pelvis'])),
          spine: cacheBone(findBone(allBones, ['spine', 'spine0'])),
          chest: cacheBone(findBone(allBones, ['chest', 'spine2', 'upperchest', 'spine1'])),
          neck: cacheBone(findBone(allBones, ['neck'])),
          head: cacheBone(findBone(allBones, ['head'])),
          leftShoulder: cacheBone(findBone(allBones, ['leftshoulder', 'shoulder_l', 'l_shoulder'])),
          leftArm: cacheBone(findBone(allBones, ['leftarm', 'leftupperarm', 'upperarm_l', 'l_upperarm'])),
          leftForeArm: cacheBone(findBone(allBones, ['leftforearm', 'leftlowerarm', 'lowerarm_l', 'l_forearm'])),
          rightShoulder: cacheBone(findBone(allBones, ['rightshoulder', 'shoulder_r', 'r_shoulder'])),
          rightArm: cacheBone(findBone(allBones, ['rightarm', 'rightupperarm', 'upperarm_r', 'r_upperarm'])),
          rightForeArm: cacheBone(findBone(allBones, ['rightforearm', 'rightlowerarm', 'lowerarm_r', 'r_forearm']))
        };

        setIsLoading(false);
        setLoadingProgress(100);
        onDiagnostics?.({
          loaded: true,
          loading: false,
          progress: 100,
          meshNames,
          boneCount: allBones.length,
          blendshapeNames: Array.from(blendshapeSet),
          triangleCount: triCount,
          heightMeters: Number(modelHeight.toFixed(2)),
          error: null
        });
      },
      (evt) => {
        if (cancelled) return;
        if (evt.total > 0) {
          const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
          setLoadingProgress(pct);
        }
      },
      (err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Gagal memuat file 3D (.glb)';
        setIsLoading(false);
        setLoadError(msg);
        onDiagnostics?.({
          loaded: false,
          loading: false,
          progress: 0,
          meshNames: [],
          boneCount: 0,
          blendshapeNames: [],
          triangleCount: 0,
          heightMeters: 0,
          error: msg
        });
      }
    );

    // 6. 60fps Live Host Procedural Animation + Real-Time Lip-Sync Loop
    const clock = new THREE.Clock();
    let nextBlinkAt = 2.2;
    let blinkProgress = -1;
    let smoothEnergy = 0;

    const animate = () => {
      if (cancelled) return;
      rafId = requestAnimationFrame(animate);

      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;
      const { isSpeaking: speakingProp, isAnswering: answeringProp, cameraPreset: preset, testExpression: expr } = propsRef.current;

      // Smooth camera framing transitions
      const h = modelHeight;
      if (preset === 'closeup') {
        targetCamPos.set(0, h * 0.90, 0.72);
        targetLookAt.set(0, h * 0.89, 0);
      } else if (preset === 'full') {
        targetCamPos.set(0, h * 0.54, 2.95);
        targetLookAt.set(0, h * 0.50, 0);
      } else {
        // 'half' — ideal live commerce waist-to-head framing (fits subtitle + product bar cleanly)
        targetCamPos.set(0, h * 0.79, 1.48);
        targetLookAt.set(0, h * 0.73, 0);
      }
      currentCamPos.lerp(targetCamPos, Math.min(1, dt * 6));
      currentLookAt.lerp(targetLookAt, Math.min(1, dt * 6));
      camera.position.copy(currentCamPos);
      camera.lookAt(currentLookAt);

      if (loadedModel) {
        // Subtle user drag orbit yaw
        avatarRoot.rotation.y += (userYawRef.current - avatarRoot.rotation.y) * Math.min(1, dt * 8);

        // Read real-time speech audio telemetry
        const tel = liveSpeechPlayer.getSpeechTelemetry();
        const activeTalking = speakingProp || tel.speaking || expr === 'talk';
        const rawEnergy = expr === 'talk'
          ? 0.45 + 0.35 * Math.abs(Math.sin(t * 9.5))
          : (tel.speaking ? tel.energy : (speakingProp ? 0.35 + 0.25 * Math.abs(Math.sin(t * 10.5)) : 0));
        smoothEnergy += (rawEnergy - smoothEnergy) * Math.min(1, dt * 18);

        // --- Body & Arm Natural Host Posture (Relaxed from A-pose) ---
        const breath = Math.sin(t * 1.9);
        const talkBoost = activeTalking ? 1.0 : 0.25;

        applyWorldDelta(bonesCache.spine, breath * 0.014, Math.sin(t * 0.45) * 0.025, Math.sin(t * 0.35) * 0.012);
        applyWorldDelta(bonesCache.chest, breath * 0.018, Math.sin(t * 0.65) * 0.03 * talkBoost, 0);

        // Natural head contact & nodding when talking
        const headNod = activeTalking
          ? Math.sin(t * 3.1) * 0.055 + smoothEnergy * 0.04
          : Math.sin(t * 0.8) * 0.02;
        const headYaw = Math.sin(t * 0.75) * (activeTalking ? 0.085 : 0.04);
        const headTilt = Math.sin(t * 0.55) * (activeTalking ? 0.045 : 0.02);
        applyWorldDelta(bonesCache.neck, headNod * 0.35, headYaw * 0.35, headTilt * 0.35);
        applyWorldDelta(bonesCache.head, headNod * 0.65, headYaw * 0.65, headTilt * 0.65);

        // Relax A-pose arms comfortably downward + natural speaking hand gestures
        const gestureL = activeTalking ? Math.sin(t * 2.4) * 0.11 : Math.sin(t * 0.9) * 0.02;
        const gestureR = activeTalking ? Math.cos(t * 2.1) * 0.12 : Math.cos(t * 0.85) * 0.02;

        // Left arm (+X side): negative Z lowers arm toward body; Right arm (-X side): positive Z lowers arm
        applyWorldDelta(bonesCache.leftArm, 0.06 + gestureL * 0.5, 0.04, -0.58 + gestureL * 0.45);
        applyWorldDelta(bonesCache.rightArm, 0.06 + gestureR * 0.5, -0.04, 0.58 - gestureR * 0.45);

        // Slight natural elbow bend forward so hands feel relaxed & alive
        applyWorldDelta(bonesCache.leftForeArm, -0.22 - Math.max(0, gestureL) * 0.9, 0.18, -0.10);
        applyWorldDelta(bonesCache.rightForeArm, -0.22 - Math.max(0, gestureR) * 0.9, -0.18, 0.10);

        // --- Natural Random Auto-Blink (every 2.6 - 5.2s) ---
        let blinkVal = 0;
        if (expr === 'blink') {
          blinkVal = 1.0;
        } else {
          if (t >= nextBlinkAt && blinkProgress < 0) {
            blinkProgress = 0;
            nextBlinkAt = t + 2.6 + Math.random() * 2.8;
          }
          if (blinkProgress >= 0) {
            blinkProgress += dt * 7.5; // ~0.26s full natural blink
            if (blinkProgress >= 2.0) {
              blinkProgress = -1;
              blinkVal = 0;
            } else {
              blinkVal = blinkProgress <= 1.0 ? blinkProgress : 2.0 - blinkProgress;
            }
          }
        }

        // --- Facial Expressions + Real-Time Lip-Sync Morph Targets ---
        const smileTarget = expr === 'smile'
          ? 0.92
          : (answeringProp ? 0.48 : (activeTalking ? 0.36 : 0.24 + 0.06 * Math.sin(t * 0.6)));
        const browTarget = answeringProp || expr === 'smile'
          ? 0.28 + smoothEnergy * 0.22
          : smoothEnergy * 0.18;

        const jawVal = activeTalking ? Math.min(0.78, smoothEnergy * 0.85) : 0;
        const aaVal = activeTalking ? Math.min(0.75, (tel.speaking ? tel.midBand : smoothEnergy) * 0.8) : 0;
        const eeVal = activeTalking ? Math.min(0.65, (tel.speaking ? tel.highBand : smoothEnergy * 0.55) * 0.75) : 0;
        const ooVal = activeTalking ? Math.min(0.65, (tel.speaking ? tel.lowBand : smoothEnergy * 0.45) * 0.7) : 0;

        const lerpFast = Math.min(1, dt * 20);
        const lerpMed = Math.min(1, dt * 10);

        setMorph(morphMeshes, ['eyeBlinkLeft', 'eyesClosed'], blinkVal, 0.85);
        setMorph(morphMeshes, ['eyeBlinkRight', 'eyesClosed'], blinkVal, 0.85);
        setMorph(morphMeshes, ['mouthSmile', 'mouthSmileLeft', 'mouthSmileRight'], smileTarget, lerpMed);
        setMorph(morphMeshes, ['browInnerUp'], browTarget, lerpMed);
        setMorph(morphMeshes, ['jawOpen', 'mouthOpen'], jawVal, lerpFast);
        setMorph(morphMeshes, ['viseme_aa'], aaVal, lerpFast);
        setMorph(morphMeshes, ['viseme_ee', 'viseme_E', 'viseme_I'], eeVal, lerpFast);
        setMorph(morphMeshes, ['viseme_oo', 'viseme_O', 'viseme_U'], ooVal, lerpFast);
      }

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry?.dispose();
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          mats.forEach((mat) => {
            if (!mat) return;
            Object.values(mat).forEach((val) => {
              if (val && typeof val === 'object' && 'isTexture' in val) {
                (val as THREE.Texture).dispose();
              }
            });
            mat.dispose();
          });
        }
      });
      envTex.dispose();
      pmrem.dispose();
      renderer.dispose();
    };
  }, [glbUrl]);

  return (
    <div
      className="absolute inset-0 w-full h-full select-none"
      style={{
        background: 'radial-gradient(circle at 50% 28%, #2a3347 0%, #141926 58%, #090c14 100%)'
      }}
      onPointerDown={(e) => {
        draggingRef.current = { active: true, lastX: e.clientX };
      }}
      onPointerMove={(e) => {
        if (!draggingRef.current.active) return;
        const dx = e.clientX - draggingRef.current.lastX;
        draggingRef.current.lastX = e.clientX;
        userYawRef.current = Math.max(-1.2, Math.min(1.2, userYawRef.current + dx * 0.01));
      }}
      onPointerUp={() => {
        draggingRef.current.active = false;
      }}
      onPointerLeave={() => {
        draggingRef.current.active = false;
      }}
      onDoubleClick={() => {
        userYawRef.current = 0;
      }}
    >
      <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {isLoading && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/75 backdrop-blur-sm gap-2 px-6 text-center">
          <div className="w-10 h-10 rounded-full border-2 border-cyan-400 border-t-transparent animate-spin" />
          <div className="text-xs font-semibold text-cyan-200">
            Memuat Avatar 3D (.glb)... {loadingProgress}%
          </div>
          <div className="w-40 h-1.5 bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-cyan-400 transition-all duration-150"
              style={{ width: `${Math.max(8, loadingProgress)}%` }}
            />
          </div>
        </div>
      )}

      {loadError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-rose-950/85 backdrop-blur-sm p-5 text-center gap-2">
          <div className="text-xs font-bold text-rose-200">Gagal memuat file 3D (.glb)</div>
          <div className="text-[11px] text-rose-300/90 max-w-xs break-words">{loadError}</div>
        </div>
      )}
    </div>
  );
};
