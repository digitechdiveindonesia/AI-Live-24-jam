import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { AvatarAction, outfitForEtalase } from '../utils/avatarActions';
import { HumanAvatar } from './HumanAvatar';

/**
 * Avatar host manusia 3D real-time dari model GLB (public/avatar-sari.glb,
 * dibuat Google Antigravity, rig humanoid 52 joints + morph wajah).
 * Gerakan prosedural dari rig + morph, digerakkan aksi pipeline komentar
 * yang sama dengan avatar canvas lama. Bila GLB/WebGL gagal, fallback
 * ke HumanAvatar canvas.
 *
 * Catatan jujur: try-on per etalase saat ini baru tint warna material
 * outfit_top; ganti mesh pakaian per produk butuh aset pakaian per SKU.
 */
interface Props {
  action: AvatarAction;
  actionNonce: number;
  etalaseNo: number;
  speaking: boolean;
}

type BoneName =
  | 'hips' | 'spine' | 'spine1' | 'chest' | 'neck' | 'head'
  | 'leftShoulder' | 'leftArm' | 'leftForeArm' | 'leftHand'
  | 'rightShoulder' | 'rightArm' | 'rightForeArm' | 'rightHand';

const MORPHS = ['jawOpen', 'mouthSmile', 'eyeBlinkLeft', 'eyeBlinkRight', 'browInnerUp', 'viseme_aa', 'viseme_ee', 'viseme_oo'] as const;

export const GlbAvatar: React.FC<Props> = ({ action, actionNonce, etalaseNo, speaking }) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef({ action, startedAt: performance.now(), etalaseNo, speaking });
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    stateRef.current = { action, startedAt: performance.now(), etalaseNo, speaking };
  }, [action, actionNonce, etalaseNo, speaking]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    let disposed = false;
    let raf = 0;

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
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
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
      '/avatar-sari.glb',
      gltf => {
        if (disposed) return;
        const model = gltf.scene;
        model.traverse(obj => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.frustumCulled = false;
            if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) morphMeshes.push(mesh);
            // Material dibuat matte: blouse satin lembut (bukan kulit
            // mengkilap), kulit tidak plastis, rambut tidak slab glossy.
            // roughnessFactor >1 menaikkan roughness dari tekstur PBR.
            const mat = (mesh.material as THREE.MeshStandardMaterial).clone();
            mesh.material = mat;
            const tune: Record<string, [number, number]> = {
              Blouse_Red_Satin: [1.5, 0.22],
              Skin_Indonesian_Female: [1.35, 0.18],
              Hair_Black_ShoulderLength: [1.5, 0.18],
              Trousers_Black_Tailored: [1.4, 0.15],
              Shoes_Black_Flats: [1.2, 0.3]
            };
            const t = tune[mat.name];
            if (t) { mat.roughness = t[0]; mat.metalness = 0; mat.envMapIntensity = t[1]; }
            if (obj.name === 'outfit_top') outfitTopMat = mat;
          }
          if ((obj as THREE.Bone).isBone) {
            const name = obj.name as BoneName;
            bones.set(name, obj as THREE.Bone);
            restQuat.set(name, obj.quaternion.clone());
          }
        });
        root.add(model);

        // Framing full-body vertikal 9:16 berdasarkan bounding box model.
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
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

    // Pose prosedural: target rotasi delta (Euler XYZ, ruang induk tulang)
    // per tulang, di-lerp tiap frame supaya transisi halus.
    const current = new Map<BoneName, THREE.Euler>();
    const tmpQ = new THREE.Quaternion();
    const tmpE = new THREE.Euler();
    const targetColor = new THREE.Color();
    const morphCurrent: Record<string, number> = {};
    MORPHS.forEach(m => { morphCurrent[m] = 0; });

    const setMorph = (name: string, value: number) => {
      for (const mesh of morphMeshes) {
        const idx = mesh.morphTargetDictionary![name];
        if (idx !== undefined) mesh.morphTargetInfluences![idx] = value;
      }
    };

    const animate = (now: number) => {
      raf = requestAnimationFrame(animate);
      const t = now / 1000;
      const { action: act, startedAt, etalaseNo: etalase, speaking: talk } = stateRef.current;
      const elapsed = (now - startedAt) / 1000;

      if (modelReady) {
        // Target pose per aksi.
        const pose = new Map<BoneName, [number, number, number]>();
        const breathe = Math.sin(t * 1.6);
        pose.set('chest', [breathe * 0.02, 0, 0]);
        pose.set('spine1', [breathe * 0.012, Math.sin(t * 0.5) * 0.03, 0]);
        pose.set('head', [Math.sin(t * 0.7) * 0.03, Math.sin(t * 0.45) * 0.08, Math.sin(t * 0.6) * 0.02]);
        // Pose dasar host natural (bukan A-pose manekin bawaan GLB):
        // lengan turun rileks di sisi badan, siku sedikit menekuk,
        // tangan di samping/depan paha. Nilai dihitung dari sumbu
        // tulang GLB (rotasi dunia -+0,58 rad dikonversi ke ruang
        // induk tulang). Semua aksi di bawah adalah OFFSET dari
        // pose dasar ini.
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
        let spinY = 0;
        let glitterAmt = 0;
        let bobY = Math.sin(t * 1.6) * 0.004;

        if (act === 'WAVE' && elapsed < 2.2) {
          const k = Math.min(1, elapsed / 0.35) * Math.min(1, Math.max(0, (2.2 - elapsed) / 0.4));
          pose.set('rightArm', off(BASE.rightArm, 0, 0, -2.0 * k));
          pose.set('rightForeArm', off(BASE.rightForeArm, 0, 0, (-0.6 + Math.sin(elapsed * 11) * 0.5) * k));
          pose.set('head', [0, 0.12 * k, 0.08 * k]);
        } else if (act === 'SPIN_TRYON' && elapsed < 1.8) {
          const p = elapsed / 1.8;
          spinY = p * Math.PI * 2;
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
          pose.set('rightForeArm', off(BASE.rightForeArm, -1.5, 0, 0)); // jempol ke atas kira-kira
        } else if (act === 'SHAKE' && elapsed < 1.6) {
          pose.set('head', [0.05, Math.sin(elapsed * 10) * 0.32, 0]);
        } else if (act === 'TALK' || talk) {
          pose.set('leftArm', off(BASE.leftArm, -0.35 + Math.sin(t * 3.1) * 0.12, 0, -0.3));
          pose.set('rightArm', off(BASE.rightArm, -0.35 + Math.cos(t * 2.7) * 0.12, 0, 0.3));
          pose.set('leftForeArm', off(BASE.leftForeArm, -0.7 + Math.sin(t * 3.7) * 0.18, 0, 0));
          pose.set('rightForeArm', off(BASE.rightForeArm, -0.7 + Math.cos(t * 3.3) * 0.18, 0, 0));
        }

        // Lerp pose -> tulang.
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

        root.rotation.y += (spinY - root.rotation.y) * (act === 'SPIN_TRYON' && elapsed < 1.8 ? 0.35 : 0.08);
        if (act !== 'SPIN_TRYON' || elapsed >= 1.8) root.rotation.y *= 0.92;
        root.position.y = bobY;

        // Glitter.
        gMat.opacity += (glitterAmt * 0.95 - gMat.opacity) * 0.2;
        glitter.rotation.y = t * 1.8;
        glitter.visible = gMat.opacity > 0.02;

        // Morph wajah: kedip berkala, senyum ringan, bicara viseme bergantian.
        const blinkPhase = t % 3.4;
        const blink = blinkPhase < 0.16 ? Math.sin((blinkPhase / 0.16) * Math.PI) : 0;
        const talking = talk || act === 'TALK' || act === 'SPIN_TRYON' || act === 'POINT_BASKET';
        const talkAmt = talking ? 1 : 0;
        const visCycle = Math.floor(t * 7) % 3;
        const morphTarget: Record<string, number> = {
          eyeBlinkLeft: blink,
          eyeBlinkRight: blink,
          mouthSmile: 0.45,
          browInnerUp: act === 'WAVE' ? 0.5 : 0.12,
          jawOpen: talkAmt * (0.35 + Math.abs(Math.sin(t * 9)) * 0.4),
          viseme_aa: talkAmt * (visCycle === 0 ? 0.7 : 0.1),
          viseme_ee: talkAmt * (visCycle === 1 ? 0.6 : 0.05),
          viseme_oo: talkAmt * (visCycle === 2 ? 0.65 : 0.05)
        };
        for (const m of MORPHS) {
          morphCurrent[m] += ((morphTarget[m] || 0) - morphCurrent[m]) * 0.35;
          setMorph(m, morphCurrent[m]);
        }

        // Try-on interim: tint warna outfit_top mengikuti etalase aktif.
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
      pmrem.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
    };
  }, []);

  if (status === 'failed') {
    return <HumanAvatar action={action} actionNonce={actionNonce} etalaseNo={etalaseNo} speaking={speaking} />;
  }

  return (
    <div className="absolute inset-0">
      <div ref={mountRef} className="absolute inset-0" />
      {status === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <p className="text-xs font-semibold text-rose-700 bg-white/80 rounded-full px-3 py-1.5 animate-pulse">
            Memuat avatar 3D Sari…
          </p>
        </div>
      )}
    </div>
  );
};
