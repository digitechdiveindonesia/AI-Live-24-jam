import React, { useEffect, useRef } from 'react';
import { AvatarAction, outfitForEtalase } from '../utils/avatarActions';

/**
 * Avatar host "manusiawi" render real-time ringan (canvas 2.5D ber-shading).
 * Proporsi manusia, wajah berfitur (mata/alas/bibir/hidung), rambut panjang,
 * outfit mengikuti etalase, digerakkan state pipeline komentar.
 *
 * Jujur: render real-time di browser TIDAK photorealistic penuh — mode
 * Foto Realistis (pre-render per etalase) yang photorealistic. Avatar ini
 * unggul di fleksibilitas gerakan mengikuti komentar.
 */
interface Props {
  action: AvatarAction;
  actionNonce: number;
  etalaseNo: number;
  speaking: boolean;
}

export const HumanAvatar: React.FC<Props> = ({ action, actionNonce, etalaseNo, speaking }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({ action, startedAt: performance.now(), etalaseNo, speaking });

  useEffect(() => {
    stateRef.current = { action, startedAt: performance.now(), etalaseNo, speaking };
  }, [action, actionNonce, etalaseNo, speaking]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;

    const draw = (now: number) => {
      const { action: act, startedAt, etalaseNo: etalase, speaking: talk } = stateRef.current;
      const t = now / 1000;
      const elapsed = (now - startedAt) / 1000;
      const W = canvas.width, H = canvas.height;
      ctx.clearRect(0, 0, W, H);

      const outfit = outfitForEtalase(etalase);
      const breathe = Math.sin(t * 1.6) * 3;
      const blink = (t % 3.4) < 0.12 ? 0.1 : 1;
      let spinScale = 1;
      let glitter = 0;
      let headTilt = Math.sin(t * 0.7) * 0.04;
      let nodY = 0, shakeX = 0;
      let armL = 0.25 + Math.sin(t * 1.6) * 0.05;   // sudut lengan kiri
      let armR = -0.25 - Math.sin(t * 1.6) * 0.05; // sudut lengan kanan
      let mouthOpen = talk ? (Math.sin(t * 14) * 0.5 + 0.5) * 7 + 1 : 1.5;

      if (act === 'SPIN_TRYON' && elapsed < 1.6) {
        spinScale = Math.cos((elapsed / 1.6) * Math.PI * 2);
        glitter = 1 - elapsed / 1.6;
        armL = 1.9; armR = -1.9; // pose presentasi
      } else if (act === 'WAVE' && elapsed < 2) {
        armR = -2.4 + Math.sin(elapsed * 10) * 0.45;
      } else if (act === 'POINT_BASKET' && elapsed < 3) {
        armR = -1.35; // tunjuk keranjang kuning (kanan bawah panggung)
        headTilt = 0.12;
      } else if (act === 'NOD' && elapsed < 1.6) {
        nodY = Math.abs(Math.sin(elapsed * 7)) * 7;
      } else if (act === 'SHAKE' && elapsed < 1.6) {
        shakeX = Math.sin(elapsed * 11) * 6;
      } else if ((act === 'TALK' || talk) && elapsed < 4) {
        armL = 0.7 + Math.sin(t * 5) * 0.25;
        armR = -0.7 - Math.cos(t * 5) * 0.25;
      }

      const cx = W / 2 + shakeX;
      const groundY = H * 0.94;
      const hipY = H * 0.58 + breathe * 0.4;
      const shoulderY = H * 0.34 + breathe;
      const headR = W * 0.105;
      const headY = shoulderY - headR * 1.55 + nodY;

      // Bayangan lantai
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath(); ctx.ellipse(cx, groundY, W * 0.2, 12, 0, 0, Math.PI * 2); ctx.fill();

      ctx.save();
      ctx.translate(cx, 0);
      ctx.scale(Math.max(0.12, Math.abs(spinScale)) * Math.sign(spinScale || 1), 1);
      ctx.translate(-cx, 0);

      const skin = ctx.createLinearGradient(cx - headR, 0, cx + headR, 0);
      skin.addColorStop(0, '#c98a5e'); skin.addColorStop(0.5, '#e8b48c'); skin.addColorStop(1, '#c98a5e');
      const hair = '#2b1a12';

      // Rambut belakang panjang
      ctx.fillStyle = hair;
      ctx.beginPath();
      ctx.ellipse(cx, headY + headR * 1.5, headR * 1.25, headR * 2.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Kaki + sepatu (sneakers putih di etalase 6)
      ctx.fillStyle = skin;
      ctx.fillRect(cx - W * 0.055, hipY + H * 0.13, W * 0.038, H * 0.2);
      ctx.fillRect(cx + W * 0.017, hipY + H * 0.13, W * 0.038, H * 0.2);
      ctx.fillStyle = etalase === 6 ? '#f8fafc' : '#3f2a1d';
      ctx.beginPath(); ctx.ellipse(cx - W * 0.04, groundY - 4, W * 0.045, 9, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(cx + W * 0.04, groundY - 4, W * 0.045, 9, 0, 0, Math.PI * 2); ctx.fill();

      // Bawahan (rok/celana outfit)
      const bottomGrad = ctx.createLinearGradient(cx - W * 0.11, 0, cx + W * 0.11, 0);
      bottomGrad.addColorStop(0, outfit.bottom); bottomGrad.addColorStop(0.5, outfit.top); bottomGrad.addColorStop(1, outfit.bottom);
      ctx.fillStyle = bottomGrad;
      ctx.beginPath();
      ctx.moveTo(cx - W * 0.075, hipY - H * 0.02);
      ctx.lineTo(cx + W * 0.075, hipY - H * 0.02);
      ctx.lineTo(cx + W * 0.115, hipY + H * 0.15);
      ctx.lineTo(cx - W * 0.115, hipY + H * 0.15);
      ctx.closePath(); ctx.fill();

      // Torso outfit dengan shading
      const topGrad = ctx.createLinearGradient(cx - W * 0.1, 0, cx + W * 0.1, 0);
      topGrad.addColorStop(0, outfit.bottom); topGrad.addColorStop(0.45, outfit.top); topGrad.addColorStop(1, outfit.bottom);
      ctx.fillStyle = topGrad;
      ctx.beginPath();
      ctx.moveTo(cx - W * 0.095, shoulderY);
      ctx.quadraticCurveTo(cx, shoulderY - H * 0.03, cx + W * 0.095, shoulderY);
      ctx.lineTo(cx + W * 0.07, hipY);
      ctx.lineTo(cx - W * 0.07, hipY);
      ctx.closePath(); ctx.fill();
      // Aksen kerah
      ctx.fillStyle = outfit.accent;
      ctx.beginPath();
      ctx.moveTo(cx - W * 0.03, shoulderY - H * 0.008);
      ctx.lineTo(cx + W * 0.03, shoulderY - H * 0.008);
      ctx.lineTo(cx, shoulderY + H * 0.045);
      ctx.closePath(); ctx.fill();

      // Lengan
      const drawArm = (side: 1 | -1, angle: number) => {
        const sx = cx + side * W * 0.09, sy = shoulderY + 6;
        const len = H * 0.24;
        const ex = sx + Math.sin(angle) * side * len * 0.55;
        const ey = sy + Math.cos(angle) * len;
        ctx.strokeStyle = outfit.top; ctx.lineWidth = W * 0.042; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo((sx + ex) / 2, (sy + ey) / 2); ctx.stroke();
        ctx.strokeStyle = '#e0a878'; ctx.lineWidth = W * 0.032;
        ctx.beginPath(); ctx.moveTo((sx + ex) / 2, (sy + ey) / 2); ctx.lineTo(ex, ey); ctx.stroke();
        ctx.fillStyle = '#e8b48c';
        ctx.beginPath(); ctx.arc(ex, ey, W * 0.02, 0, Math.PI * 2); ctx.fill();
        return { ex, ey };
      };
      const handL = drawArm(-1, armL);
      drawArm(1, armR);

      // Tas krem etalase 4 di tangan kiri
      if (etalase === 4) {
        ctx.fillStyle = '#e8dcc8';
        ctx.strokeStyle = '#92400e'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(handL.ex, handL.ey + 16, 20, Math.PI, 0); ctx.stroke();
        ctx.fillRect(handL.ex - 26, handL.ey + 14, 52, 40);
        ctx.fillStyle = '#92400e'; ctx.fillRect(handL.ex - 6, handL.ey + 26, 12, 8);
      }

      // Leher + kepala
      ctx.fillStyle = '#d99e6f';
      ctx.fillRect(cx - headR * 0.32, headY + headR * 0.75, headR * 0.64, headR * 0.85);
      ctx.save();
      ctx.translate(cx, headY); ctx.rotate(headTilt); ctx.translate(-cx, -headY);
      ctx.fillStyle = skin;
      ctx.beginPath(); ctx.ellipse(cx, headY, headR * 0.82, headR, 0, 0, Math.PI * 2); ctx.fill();
      // Rambut atas + poni samping
      ctx.fillStyle = hair;
      ctx.beginPath(); ctx.ellipse(cx, headY - headR * 0.42, headR * 0.92, headR * 0.68, 0, Math.PI, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(cx - headR * 0.82, headY + headR * 0.25, headR * 0.22, headR * 0.85, 0.15, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(cx + headR * 0.82, headY + headR * 0.25, headR * 0.22, headR * 0.85, -0.15, 0, Math.PI * 2); ctx.fill();

      const eyeY = headY - headR * 0.05, eyeDX = headR * 0.34;
      if (etalase === 5) {
        // Kacamata hitam etalase 5
        ctx.fillStyle = '#0f172a';
        ctx.beginPath(); ctx.ellipse(cx - eyeDX, eyeY, headR * 0.3, headR * 0.22, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(cx + eyeDX, eyeY, headR * 0.3, headR * 0.22, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillRect(cx - eyeDX, eyeY - 3, eyeDX * 2, 5);
      } else {
        // Alis
        ctx.strokeStyle = '#3a2417'; ctx.lineWidth = 3.5; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(cx - eyeDX - 11, eyeY - 15); ctx.quadraticCurveTo(cx - eyeDX, eyeY - 20, cx - eyeDX + 11, eyeY - 15); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx + eyeDX - 11, eyeY - 15); ctx.quadraticCurveTo(cx + eyeDX, eyeY - 20, cx + eyeDX + 11, eyeY - 15); ctx.stroke();
        // Mata (kedip)
        for (const s of [-1, 1]) {
          ctx.fillStyle = '#ffffff';
          ctx.beginPath(); ctx.ellipse(cx + s * eyeDX, eyeY, 10, 6.5 * blink, 0, 0, Math.PI * 2); ctx.fill();
          if (blink > 0.5) {
            ctx.fillStyle = '#2b1a12';
            ctx.beginPath(); ctx.arc(cx + s * eyeDX, eyeY, 4.2, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath(); ctx.arc(cx + s * eyeDX + 1.5, eyeY - 1.5, 1.4, 0, Math.PI * 2); ctx.fill();
          }
        }
      }
      // Hidung
      ctx.strokeStyle = 'rgba(160,100,60,0.8)'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(cx + 2, headY + headR * 0.12); ctx.quadraticCurveTo(cx + 6, headY + headR * 0.3, cx, headY + headR * 0.36); ctx.stroke();
      // Pipi
      ctx.fillStyle = 'rgba(244,114,182,0.28)';
      ctx.beginPath(); ctx.ellipse(cx - headR * 0.5, headY + headR * 0.32, 11, 6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(cx + headR * 0.5, headY + headR * 0.32, 11, 6, 0, 0, Math.PI * 2); ctx.fill();
      // Bibir (rose mencolok etalase 7), terbuka saat bicara
      ctx.fillStyle = etalase === 7 ? '#e11d63' : '#c2554d';
      ctx.beginPath();
      ctx.ellipse(cx, headY + headR * 0.55, 13, Math.max(2.5, mouthOpen), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.restore();

      // Glitter try-on
      if (glitter > 0) {
        for (let i = 0; i < 70; i++) {
          const a = (i * 137.5 + t * 160) % 360 * Math.PI / 180;
          const r = (0.25 + ((i * 53) % 100) / 130) * W * 0.42;
          const x = cx + Math.cos(a) * r;
          const y = H * 0.45 + Math.sin(a) * r * 1.25;
          ctx.fillStyle = `rgba(246,196,83,${glitter * (0.4 + ((i * 29) % 60) / 100)})`;
          ctx.beginPath(); ctx.arc(x, y, 2 + (i % 3), 0, Math.PI * 2); ctx.fill();
        }
      }

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={canvasRef} width={420} height={640} className="w-full h-full" aria-label="Avatar host 3D bergerak" />;
};
