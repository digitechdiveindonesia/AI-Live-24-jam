# Sari — Avatar 3D Host Live Commerce (GLB)

Model avatar 3D manusia realistis siap pakai untuk browser (Three.js / Babylon.js / WebGL) untuk kebutuhan host live commerce.

- **File utama**: [`sari_host_avatar.glb`](./sari_host_avatar.glb)
- **Karakter**: Perempuan Indonesia usia ±27 tahun, wajah ramah natural (karakter orisinal, bukan selebriti atau orang nyata tertentu), rambut hitam panjang sebahu, proporsi tubuh realistis.
- **Pakaian awal**: Blouse merah satin lengan panjang (`outfit_top`) + celana panjang hitam (`outfit_bottom`) + sepatu flat hitam (`shoes`).

---

## 1. Spesifikasi Teknis (Terverifikasi glTF 2.0)

| Parameter | Nilai |
| --- | --- |
| Format | glTF 2.0 Binary (`.glb`) |
| Ukuran file | **10,72 MB** (`< 30 MB`) |
| Total triangle | **56.962 tris** (`< 150.000 tris`) |
| Skala & Tinggi | Meter — tepat **1,650 m** (`Y: 0.0000 → 1.6500`) |
| Origin | Di lantai tepat di antara kedua kaki `(0, 0, 0)` |
| Orientasi | Menghadap **`+Z`** (konvensi glTF Y-up) |
| Pose awal | **A-pose** natural (siap retargeting animasi eksternal) |
| Animasi | **Tidak ada** (`animations: 0`, animasi dibuat terpisah) |
| Tekstur PBR | **20 tekstur ter-embed** dalam GLB (`Base Color`, `Normal`, `Roughness`) |

---

## 2. Daftar Mesh Terpisah (Siap Ganti Outfit per Produk)

Seluruh pakaian dan rambut dipisahkan dari mesh `body` dan tetap terikat (*skinned*) ke rig tulang yang sama. Mesh `body` tetap utuh di balik pakaian sehingga aman saat mengganti ke pakaian lain (termasuk model tanpa lengan/dress).

| Nama Node / Mesh | Triangle | Tekstur PBR Ter-embed | Keterangan |
| --- | ---: | --- | --- |
| `body` (`body_mesh`) | 26.756 | Base Color, Normal, Roughness | Badan & wajah utuh + 8 blendshape wajah |
| `hair` (`hair_mesh`) | 4.228 | Base Color (Alpha), Normal, Roughness | Rambut hitam panjang sebahu (terpisah) |
| `outfit_top` (`outfit_top_mesh`) | 3.464 | Base Color, Normal, Roughness | Blouse merah satin lengan panjang |
| `outfit_bottom` (`outfit_bottom_mesh`) | 2.674 | Base Color, Normal, Roughness | Celana panjang hitam tailored |
| `shoes` (`shoes_mesh`) | 8.960 | Base Color, Normal, Roughness | Sepatu ballet flats hitam |
| `eyes` (`eyes_mesh`) | 2.752 | Base Color (glossy roughness) | Bola mata cokelat tua natural |
| `eyebrows` (`eyebrows_mesh`) | 192 | Base Color (Alpha) | Alis natural + sinkron 8 blendshape |
| `eyelashes` (`eyelashes_mesh`) | 368 | Base Color (Alpha) | Bulu mata natural + sinkron 8 blendshape |
| `teeth` (`teeth_mesh`) | 7.120 | Base Color | Gigi atas & bawah (untuk `jawOpen`/bicara) |
| `tongue` (`tongue_mesh`) | 448 | Base Color | Lidah dalam mulut |

---

## 3. Daftar Nama Tulang (52 Bones — Humanoid Standard)

Hierarki rig standar humanoid (berbasis struktur Mixamo 52-bone, dibersihkan tanpa prefix agar mudah dipetakan di Three.js / VRM / Unity / Godot):

### Badan & Kepala (6 bones)
- `hips` *(root)*
  - `spine`
    - `spine1`
      - `chest`
        - `neck`
          - `head`

### Lengan & Tangan Kiri (19 bones)
- `leftShoulder` → `leftArm` → `leftForeArm` → `leftHand`
  - Ibu jari: `leftHandThumb1`, `leftHandThumb2`, `leftHandThumb3`
  - Telunjuk: `leftHandIndex1`, `leftHandIndex2`, `leftHandIndex3`
  - Jari tengah: `leftHandMiddle1`, `leftHandMiddle2`, `leftHandMiddle3`
  - Jari manis: `leftHandRing1`, `leftHandRing2`, `leftHandRing3`
  - Kelingking: `leftHandPinky1`, `leftHandPinky2`, `leftHandPinky3`

### Lengan & Tangan Kanan (19 bones)
- `rightShoulder` → `rightArm` → `rightForeArm` → `rightHand`
  - Ibu jari: `rightHandThumb1`, `rightHandThumb2`, `rightHandThumb3`
  - Telunjuk: `rightHandIndex1`, `rightHandIndex2`, `rightHandIndex3`
  - Jari tengah: `rightHandMiddle1`, `rightHandMiddle2`, `rightHandMiddle3`
  - Jari manis: `rightHandRing1`, `rightHandRing2`, `rightHandRing3`
  - Kelingking: `rightHandPinky1`, `rightHandPinky2`, `rightHandPinky3`

### Kaki Kiri & Kanan (8 bones)
- Kiri: `leftUpLeg` → `leftLeg` → `leftFoot` → `leftToeBase`
- Kanan: `rightUpLeg` → `rightLeg` → `rightFoot` → `rightToeBase`

---

## 4. Daftar Blendshape / Morph Target Wajah (8 Target)

Tersedia dengan nama persis pada mesh `body` serta tersinkronisasi pada `eyebrows` dan `eyelashes`:

1. `jawOpen` — buka rahang/mulut untuk berbicara
2. `mouthSmile` — senyum ramah natural simetris kiri-kanan
3. `eyeBlinkLeft` — kedip mata kiri (kelopak + bulu mata kiri)
4. `eyeBlinkRight` — kedip mata kanan (kelopak + bulu mata kanan)
5. `browInnerUp` — mengangkat alis bagian dalam (ekspresi hangat/antusias)
6. `viseme_aa` — bentuk mulut vokal "A"
7. `viseme_ee` — bentuk mulut vokal "E / I"
8. `viseme_oo` — bentuk mulut vokal "O / U"

### Contoh Penggunaan Cepat di Three.js
```js
gltf.scene.traverse((obj) => {
  if (obj.isMesh && obj.morphTargetDictionary) {
    const idx = obj.morphTargetDictionary['mouthSmile'];
    if (idx !== undefined) obj.morphTargetInfluences[idx] = 0.7;
  }
  // Contoh menyembunyikan blouse untuk diganti produk lain:
  if (obj.name === 'outfit_top') {
    obj.visible = true; // ubah ke false saat mengganti atasan produk
  }
});
```

---

## 5. Lisensi Penggunaan Komersial

- **Lisensi Output (`sari_host_avatar.glb` & tekstur PBR di dalamnya)**: **CC0 1.0 Universal (Public Domain Dedication)**.
- **Hak Penggunaan Komersial**:
  - **Bebas digunakan untuk tujuan komersial** (live commerce, iklan, aplikasi web/mobile, SaaS, monetisasi video/streaming).
  - **Bebas dimodifikasi, di-retexture, diganti pakaian, dianimasikan, dan didistribusikan ulang** tanpa royalti dan tanpa kewajiban atribusi.
- **Sumber Aset**: Dibangun dari basis aset resmi **MakeHuman / MPFB2 CC0 Asset Packs** (`makehuman_system_assets_cc0`, `hair01_cc0`, `pants01_cc0`, `shoes01_cc0`, `faceunits01`, `visemes01` — seluruhnya dirilis resmi di bawah **CC0 1.0 Universal** oleh MakeHuman Community) dipadukan dengan kalibrasi proporsi wajah/tubuh orisinal dan tekstur PBR kustom yang juga didedikasikan sebagai **CC0 1.0**.
- **Catatan Etika**: Karakter ini adalah karakter sintetis orisinal (bukan replika selebriti atau individu nyata tertentu).
