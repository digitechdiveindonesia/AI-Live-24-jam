import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { AvatarAction, outfitForEtalase } from '../utils/avatarActions';
import { liveSpeechPlayer } from '../utils/liveSpeech';
import { HumanAvatar } from './HumanAvatar';

/**
 * Avatar host manusia 3D real-time dari model GLB (default: /avatar-sari.glb,
 * mendukung ganti file .glb baru secara instan via upload / Cloud URL).
 * Gerakan prosedural dari rig + morph + lip-sync real-time Web Audio,
 * digerakkan aksi pipeline komentar. Bila GLB/WebGL gagal, fallback ke
 * HumanAvatar canvas.
 */
export interface GlbDiagnostics {
  boneCount: number;
  blendshapeCount: number;
  triangleCount: number;
  meshCount: number;
  hasOutfitTop: boolean;
}

interface Props {
  action: AvatarAction;
  actionNonce: number;
  etalaseNo: number;
  speaking: boolean;
  glbUrl?: string;
  onDiagnostics?: (diag: GlbDiagnostics) => void;
}

type BoneName =
  | 'hips' | 'spine' | 'spine1' | 'chest' | 'neck' | 'head'
  | 'leftShoulder' | 'leftArm' | 'leftForeArm' | 'leftHand'
  | 'rightShoulder' | 'rightArm' | 'rightForeArm' | 'rightHand';

const BONE_ALIASES: Record<BoneName, string[]> = {
  hips: ['hips', 'pelvis'],
  spine: ['spine', 'spine0'],
  spine1: ['spine1'],
  chest: ['chest', 'spine2', 'upperchest'],
  neck: ['neck'],
  head: ['head'],
  leftShoulder: ['leftshoulder', 'shoulder_l', 'l_shoulder'],
  leftArm: ['leftarm', 'leftupperarm', 'upperarm_l', 'l_upperarm'],
  leftForeArm: ['leftforearm', 'leftlowerarm', 'lowerarm_l', 'l_forearm'],
  leftHand: ['lefthand', 'hand_l', 'l_hand'],
  rightShoulder: ['rightshoulder', 'shoulder_r', 'r_shoulder'],
  rightArm: ['rightarm', 'rightupperarm', 'upperarm_r', 'r_upperarm'],
  rightForeArm: ['rightforearm', 'rightlowerarm', 'lowerarm_r', 'r_forearm'],
  rightHand: ['righthand', 'hand_r', 'r_hand']
};

const MORPH_ALIASES: Record<string, string[]> = {
  jawOpen: ['jawOpen', 'mouthOpen'],
  mouthSmile: ['mouthSmile', 'mouthSmileLeft', 'mouthSmileRight'],
  eyeBlinkLeft: ['eyeBlinkLeft', 'eyesClosed'],
  eyeBlinkRight: ['eyeBlinkRight', 'eyesClosed'],
  browInnerUp: ['browInnerUp'],
  viseme_aa: ['viseme_aa'],
  viseme_ee: ['viseme_ee', 'viseme_E', 'viseme_I'],
  viseme_oo: ['viseme_oo', 'viseme_O', 'viseme_U']
};

const MORPHS = ['jawOpen', 'mouthSmile', 'eyeBlinkLeft', 'eyeBlinkRight', 'browInnerUp', 'viseme_aa', 'viseme_ee', 'viseme_oo'] as const;

export const GlbAvatar: React.FC<Props> = ({
  action,
  actionNonce,
  etalaseNo,
  speaking,
  glbUrl = '/avatar-sari.glb',
  onDiagnostics
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef({ action, startedAt: performance.now(), etalaseNo, speaking });
  const userYawRef = useRef(0);
  const dragRef = useRef({ active: false, lastX: 0 });
  const onDiagRef = useRef(onDiagnostics);
  onDiagRef.current = onDiagnostics;

  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    stateRef.current = { action, startedAt: performance.now(), etalaseNo, speaking };
  }, [action, actionNonce, etalaseNo, speaking]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    let disposed = false;
    let raf = 0;
    setStatus('loading');

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setStatus('failed');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.35;

    const camera = new THREE.PerspectiveCamera(32, 9 / 16, 0.1, 50);

    // Lighting studio lembut: key + fill + rim.
    const key = new THREE.DirectionalLight(0xfff2e0, 1.5);
    key.position.set(1.6, 2.6, 2.4);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.radius = 8;
    key.shadow.bias = -0.0004;
    key.shadow.camera.left = -1.2; key.shadow.camera.right = 1.2;
    key.shadow.camera.top = 2.2; key.shadow.camera.bottom = -0.2;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffe8d6, 0.95);
    fill.position.set(-2, 1.4, 1.8);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffd9e8, 0.7);
    rim.position.set(-0.6, 2.2, -2.2);
    scene.add(rim);
    scene.add(new THREE.HemisphereLight(0xfff6ec, 0x8a6a5a, 0.65));

    // Lantai panggung + bayangan kontak sederhana.
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(1.1, 40),
      new THREE.ShadowMaterial({ opacity: 0.12 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.001;
    floor.receiveShadow = true;
    scene.add(floor);

    // Glitter try-on: titik emas beterbangan saat spin.
    const glitterCount = 260;
    const gPos = new Float32Array(glitterCount * 3);
    for (let i = 0; i < glitterCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.25 + Math.random() * 0.55;
      gPos[i * 3] = Math.cos(a) * r;
      gPos[i * 3 + 1] = Math.random() * 1.8;
      gPos[i * 3 + 2] = Math.sin(a) * r;
    }
    const gGeo = new THREE.BufferGeometry();
    gGeo.setAttribute('position', new THREE.BufferAttribute(gPos, 3));
    const gMat = new THREE.PointsMaterial({
      color: 0xf6c453, size: 0.02, transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending
    });
    const glitter = new THREE.Points(gGeo, gMat);
    scene.add(glitter);

    const root = new THREE.Group();
    scene.add(root);

    const bones = new Map<BoneName, THREE.Bone>();
    const restQuat = new Map<BoneName, THREE.Quaternion>();
    const morphMeshes: THREE.Mesh[] = [];
    let outfitTopMat: THREE.MeshStandardMaterial | null = null;
    let modelReady = false;
    let modelHeight = 1.65;

    const loader = new GLTFLoader();
    loader.load(
      glbUrl,
      gltf => {
        if (disposed) return;
        const model = gltf.scene;
        const rawBonesByKey = new Map<string, THREE.Bone>();
        const morphSet = new Set<string>();
        let totalBones = 0;
        let meshCount = 0;
        let triCount = 0;

        model.traverse(obj => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            meshCount++;
            mesh.castShadow = true;
            mesh.frustumCulled = false;
            if (mesh.geometry) {
              if (mesh.geometry.index) triCount += Math.floor(mesh.geometry.index.count / 3);
              else if (mesh.geometry.attributes.position) triCount += Math.floor(mesh.geometry.attributes.position.count / 3);
            }
            if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
              morphMeshes.push(mesh);
              Object.keys(mesh.morphTargetDictionary).forEach(k => morphSet.add(k));
            }
            // Material dibuat lembut natural: tidak plastis/over-glossy di WebGL.
            const origMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            const clonedMats = origMats.map(m => {
              const std = m as THREE.MeshStandardMaterial;
              if (!std || typeof std.clone !== 'function') return m;
              const mat = std.clone();
              const tune: Record<string, [number, number]> = {
                Blouse_Red_Satin: [1.5, 0.22],
                Skin_Indonesian_Female: [1.35, 0.18],
                Hair_Black_ShoulderLength: [1.5, 0.18],
                Trousers_Black_Tailored: [1.4, 0.15],
                Shoes_Black_Flats: [1.2, 0.3]
              };
              const t = tune[mat.name];
              if (t) { mat.roughness = t[0]; mat.metalness = 0; mat.envMapIntensity = t[1]; }
              return mat;
            });
            mesh.material = Array.isArray(mesh.material) ? clonedMats : clonedMats[0];
            if (obj.name.toLowerCase() === 'outfit_top' && clonedMats[0] && 'color' in clonedMats[0]) {
              outfitTopMat = clonedMats[0] as THREE.MeshStandardMaterial;
            }
          }
          if ((obj as THREE.Bone).isBone) {
            totalBones++;
            const b = obj as THREE.Bone;
            const low = b.name.toLowerCase();
            rawBonesByKey.set(low, b);
            const stripped = low.replace(/^mixamorig:?/, '');
            if (!rawBonesByKey.has(stripped)) rawBonesByKey.set(stripped, b);
          }
        });

        // Map canonical humanoid bones across MakeHuman, Mixamo, Ready Player Me, VRM, CC4
        (Object.keys(BONE_ALIASES) as BoneName[]).forEach(canonical => {
          for (const alias of BONE_ALIASES[canonical]) {
            const found = rawBonesByKey.get(alias);
            if (found) {
              bones.set(canonical, found);
              restQuat.set(canonical, found.quaternion.clone());
              break;
            }
          }
        });

        root.add(model);

        // Auto-normalize arbitrary replacement GLB scale & grounding to 9:16 stage
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        if (size.y > 0.01 && (size.y < 0.8 || size.y > 2.4)) {
          model.scale.multiplyScalar(1.65 / size.y);
          model.updateMatrixWorld(true);
          box.setFromObject(model);
          box.getSize(size);
          box.getCenter(center);
        }
        modelHeight = size.y || 1.65;
        model.position.x -= center.x;
        model.position.z -= center.z;
        model.position.y -= box.min.y;
        const fitH = modelHeight * 1.3;
        const dist = fitH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
        camera.position.set(0, modelHeight * 0.5, dist);
        camera.lookAt(0, modelHeight * 0.44, 0);

        modelReady = true;
        setStatus('ready');
        onDiagRef.current?.({
          boneCount: totalBones,
          blendshapeCount: morphSet.size,
          triangleCount: triCount,
          meshCount,
          hasOutfitTop: Boolean(outfitTopMat)
        });
      },
      undefined,
      () => { if (!disposed) setStatus('failed'); }
    );

    const resize = () => {
      const w = mount.clientWidth || 360;
      const h = mount.clientHeight || 640;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(mount);

    const current = new Map<BoneName, THREE.Euler>();
    const tmpQ = new THREE.Quaternion();
    const tmpE = new THREE.Euler();
    const targetColor = new THREE.Color();
    const morphCurrent: Record<string, number> = {};
    MORPHS.forEach(m => { morphCurrent[m] = 0; });

    const setMorph = (name: string, value: number) => {
      const aliases = MORPH_ALIASES[name] || [name];
      for (const mesh of morphMeshes) {
        const dict = mesh.morphTargetDictionary!;
        const infl = mesh.morphTargetInfluences!;
        for (const alias of aliases) {
          const idx = dict[alias];
          if (idx !== undefined) infl[idx] = value;
        }
      }
    };

    const animate = (now: number) => {
      raf = requestAnimationFrame(animate);
      const t = now / 1000;
      const { action: act, startedAt, etalaseNo: etalase, speaking: talk } = stateRef.current;
      const elapsed = (now - startedAt) / 1000;

      if (modelReady) {
        const pose = new Map<BoneName, [number, number, number]>();
        const breathe = Math.sin(t * 1.6);
        pose.set('chest', [breathe * 0.02, 0, 0]);
        pose.set('spine1', [breathe * 0.012, Math.sin(t * 0.5) * 0.03, 0]);
        pose.set('head', [Math.sin(t * 0.7) * 0.03, Math.sin(t * 0.45) * 0.08, Math.sin(t * 0.6) * 0.02]);

        const BASE = {
          leftArm: [0.18, 0, 0.55] as [number, number, number],
          rightArm: [0.2, 0, -0.55] as [number, number, number],
          leftForeArm: [0, 0.15, -0.2] as [number, number, number],
          rightForeArm: [0, -0.15, 0.2] as [number, number, number]
        };
        const off = (b: [number, number, number], x: number, y: number, z: number): [number, number, number] =>
          [b[0] + x, b[1] + y, b[2] + z];
        pose.set('leftArm', off(BASE.leftArm, 0, 0, breathe * 0.02));
        pose.set('rightArm', off(BASE.rightArm, 0, 0, -breathe * 0.02));
        pose.set('leftForeArm', BASE.leftForeArm);
        pose.set('rightForeArm', BASE.rightForeArm);

        let spinY = userYawRef.current;
        let glitterAmt = 0;
        let bobY = Math.sin(t * 1.6) * 0.004;

        if (act === 'WAVE' && elapsed < 2.2) {
          const k = Math.min(1, elapsed / 0.35) * Math.min(1, Math.max(0, (2.2 - elapsed) / 0.4));
          pose.set('rightArm', off(BASE.rightArm, 0, 0, -2.0 * k));
          pose.set('rightForeArm', off(BASE.rightForeArm, 0, 0, (-0.6 + Math.sin(elapsed * 11) * 0.5) * k));
          pose.set('head', [0, 0.12 * k, 0.08 * k]);
        } else if (act === 'SPIN_TRYON' && elapsed < 1.8) {
          const p = elapsed / 1.8;
          spinY = userYawRef.current + p * Math.PI * 2;
          glitterAmt = Math.sin(p * Math.PI);
          const k = Math.sin(Math.min(1, p * 1.4) * Math.PI * 0.5);
          pose.set('leftArm', off(BASE.leftArm, 0, 0, 0.6 * k));
          pose.set('rightArm', off(BASE.rightArm, 0, 0, -0.6 * k));
          pose.set('leftForeArm', off(BASE.leftForeArm, -0.3 * k, 0, 0));
          pose.set('rightForeArm', off(BASE.rightForeArm, -0.3 * k, 0, 0));
          bobY += Math.sin(p * Math.PI) * 0.03;
        } else if (act === 'POINT_BASKET' && elapsed < 3) {
          const k = Math.min(1, elapsed / 0.3) * Math.min(1, Math.max(0, (3 - elapsed) / 0.4));
          pose.set('rightArm', off(BASE.rightArm, -0.85 * k, 0, 0));
          pose.set('rightForeArm', off(BASE.rightForeArm, -0.1 * k, 0, 0));
          pose.set('head', [0.14 * k, -0.18 * k, 0]);
        } else if (act === 'NOD' && elapsed < 1.6) {
          pose.set('head', [Math.sin(elapsed * 9) * 0.16, 0, 0]);
          pose.set('rightArm', off(BASE.rightArm, -0.5, 0, 0.25));
          pose.set('rightForeArm', off(BASE.rightForeArm, -1.5, 0, 0));
        } else if (act === 'SHAKE' && elapsed < 1.6) {
          pose.set('head', [0.05, Math.sin(elapsed * 10) * 0.32, 0]);
        } else if (act === 'TALK' || talk) {
          pose.set('leftArm', off(BASE.leftArm, -0.35 + Math.sin(t * 3.1) * 0.12, 0, -0.3));
          pose.set('rightArm', off(BASE.rightArm, -0.35 + Math.cos(t * 2.7) * 0.12, 0, 0.3));
          pose.set('leftForeArm', off(BASE.leftForeArm, -0.7 + Math.sin(t * 3.7) * 0.18, 0, 0));
          pose.set('rightForeArm', off(BASE.rightForeArm, -0.7 + Math.cos(t * 3.3) * 0.18, 0, 0));
        }

        const allBones: BoneName[] = ['hips', 'spine', 'spine1', 'chest', 'neck', 'head',
          'leftShoulder', 'leftArm', 'leftForeArm', 'leftHand',
          'rightShoulder', 'rightArm', 'rightForeArm', 'rightHand'];
        for (const name of allBones) {
          const bone = bones.get(name);
          const rest = restQuat.get(name);
          if (!bone || !rest) continue;
          const target = pose.get(name) || [0, 0, 0];
          let cur = current.get(name);
          if (!cur) { cur = new THREE.Euler(); current.set(name, cur); }
          const s = 0.14;
          cur.x += (target[0] - cur.x) * s;
          cur.y += (target[1] - cur.y) * s;
          cur.z += (target[2] - cur.z) * s;
          tmpE.set(cur.x, cur.y, cur.z);
          tmpQ.setFromEuler(tmpE);
          bone.quaternion.copy(tmpQ).multiply(rest);
        }

        const isSpinning = act === 'SPIN_TRYON' && elapsed < 1.8;
        root.rotation.y += (spinY - root.rotation.y) * (isSpinning ? 0.35 : 0.12);
        root.position.y = bobY;

        gMat.opacity += (glitterAmt * 0.95 - gMat.opacity) * 0.2;
        glitter.rotation.y = t * 1.8;
        glitter.visible = gMat.opacity > 0.02;

        // Morph wajah: kedip berkala, senyum ramah, lip-sync Web Audio real-time (atau cadence fallback)
        const blinkPhase = t % 3.4;
        const blink = blinkPhase < 0.16 ? Math.sin((blinkPhase / 0.16) * Math.PI) : 0;
        const tel = liveSpeechPlayer.getSpeechTelemetry();
        const talking = tel.speaking || talk || act === 'TALK' || act === 'SPIN_TRYON' || act === 'POINT_BASKET';
        const visCycle = Math.floor(t * 7) % 3;

        const jaw = tel.speaking
          ? Math.min(0.78, tel.energy * 0.85)
          : (talking ? 0.35 + Math.abs(Math.sin(t * 9)) * 0.4 : 0);
        const aa = tel.speaking
          ? Math.min(0.75, tel.midBand * 0.8)
          : (talking ? (visCycle === 0 ? 0.7 : 0.1) : 0);
        const ee = tel.speaking
          ? Math.min(0.65, tel.highBand * 0.75)
          : (talking ? (visCycle === 1 ? 0.6 : 0.05) : 0);
        const oo = tel.speaking
          ? Math.min(0.65, tel.lowBand * 0.7)
          : (talking ? (visCycle === 2 ? 0.65 : 0.05) : 0);

        const morphTarget: Record<string, number> = {
          eyeBlinkLeft: blink,
          eyeBlinkRight: blink,
          mouthSmile: 0.42,
          browInnerUp: act === 'WAVE' ? 0.5 : (talking ? 0.2 : 0.1),
          jawOpen: jaw,
          viseme_aa: aa,
          viseme_ee: ee,
          viseme_oo: oo
        };
        for (const m of MORPHS) {
          morphCurrent[m] += ((morphTarget[m] || 0) - morphCurrent[m]) * 0.35;
          setMorph(m, morphCurrent[m]);
        }

        if (outfitTopMat) {
          targetColor.set(outfitForEtalase(etalase).top);
          outfitTopMat.color.lerp(targetColor, 0.08);
        }
      }

      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      scene.traverse(obj => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry?.dispose();
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          mats.forEach(mat => {
            if (!mat) return;
            Object.values(mat).forEach(val => {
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
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, [glbUrl]);

  if (status === 'failed') {
    return <HumanAvatar action={action} actionNonce={actionNonce} etalaseNo={etalaseNo} speaking={speaking} />;
  }

  return (
    <div
      className="absolute inset-0 select-none"
      onPointerDown={e => { dragRef.current = { active: true, lastX: e.clientX }; }}
      onPointerMove={e => {
        if (!dragRef.current.active) return;
        const dx = e.clientX - dragRef.current.lastX;
        dragRef.current.lastX = e.clientX;
        userYawRef.current = Math.max(-1.4, Math.min(1.4, userYawRef.current + dx * 0.01));
      }}
      onPointerUp={() => { dragRef.current.active = false; }}
      onPointerLeave={() => { dragRef.current.active = false; }}
      onDoubleClick={() => { userYawRef.current = 0; }}
    >
      <div ref={mountRef} className="absolute inset-0 cursor-grab active:cursor-grabbing" />
      {status === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <p className="text-xs font-semibold text-rose-700 bg-white/80 rounded-full px-3 py-1.5 animate-pulse">
            Memuat avatar 3D…
          </p>
        </div>
      )}
    </div>
  );
};
