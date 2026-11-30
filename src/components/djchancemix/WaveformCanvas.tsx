'use client';

import React, { useEffect, useRef, useState } from 'react';
import { TrackAudioAnalysis } from '@/types/djchancemix';
import { isMobileOrConstrainedDevice } from '@/lib/djchancemix/scratch/scratchAudioEngine';

interface WaveformCanvasProps {
  analysis: TrackAudioAnalysis | null;
  currentTime: number;
  duration: number;
  accentColor: string;
  secondaryColor: string;
  mixOutSec?: number | null;
  cueInSec?: number | null;
  transitionDurationSec?: number;
  isActiveDeck?: boolean;
  onSeek?: (seconds: number) => void;
}

const SECTION_FILL: Record<string, string> = {
  intro: 'rgba(56, 189, 248, 0.09)',
  verse: 'rgba(168, 85, 247, 0.06)',
  chorus: 'rgba(245, 195, 68, 0.10)',
  breakdown: 'rgba(124, 58, 237, 0.12)',
  bridge: 'rgba(236, 72, 153, 0.08)',
  outro: 'rgba(251, 146, 60, 0.11)',
};

/**
 * Interactive HiDPI Canvas Waveform with Beat Grid, Downbeat Bars,
 * Musical Sections, and Cue-In / Mix-Out Transition Markers.
 *
 * Mobile & Rotation Stability Guarantees:
 * - Skips GPU canvas allocation & drawing when hidden (`clientWidth < 8`)
 * - Debounces canvas backing-store resize during portrait <-> landscape rotation (160ms)
 *   so iOS Safari / Android Chrome never thrash GPU memory mid-rotation
 * - Caps mobile DPR at 1.5x to keep GPU texture footprint tiny
 */
export const WaveformCanvas: React.FC<WaveformCanvasProps> = React.memo(
  ({
    analysis,
    currentTime,
    duration,
    accentColor,
    secondaryColor,
    mixOutSec,
    cueInSec,
    transitionDurationSec = 0,
    isActiveDeck = false,
    onSeek,
  }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [layoutSize, setLayoutSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
    const rotatingRef = useRef<boolean>(false);

    // Debounced layout & orientation observer — only resizes canvas backing buffer AFTER rotation settles!
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas || typeof window === 'undefined') return;

      let timer: ReturnType<typeof setTimeout> | null = null;
      const measure = () => {
        const el = canvasRef.current;
        if (!el) return;
        const w = Math.round(el.clientWidth || 0);
        const h = Math.round(el.clientHeight || 0);
        rotatingRef.current = false;
        setLayoutSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      };

      const scheduleMeasure = (delayMs: number) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(measure, delayMs);
      };

      const onOrientation = () => {
        rotatingRef.current = true;
        scheduleMeasure(200);
      };

      // Initial measurement
      measure();

      let ro: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined') {
        try {
          ro = new ResizeObserver(() => {
            scheduleMeasure(150);
          });
          ro.observe(canvas);
        } catch {}
      }

      window.addEventListener('orientationchange', onOrientation);
      window.addEventListener('resize', onOrientation);

      return () => {
        if (timer) clearTimeout(timer);
        try {
          ro?.disconnect();
        } catch {}
        window.removeEventListener('orientationchange', onOrientation);
        window.removeEventListener('resize', onOrientation);
      };
    }, []);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas || rotatingRef.current) return;

      const width = layoutSize.w || Math.round(canvas.clientWidth || 0);
      const height = layoutSize.h || Math.round(canvas.clientHeight || 0);
      // Skip allocation/drawing completely when hidden (e.g. inactive deck on portrait phone)
      if (width < 8 || height < 8) return;

      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const mobile = isMobileOrConstrainedDevice();
        const maxDpr = mobile ? 1.5 : 2;
        const dpr = Math.min(maxDpr, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        const targetW = Math.min(2048, Math.max(16, Math.round(width * dpr)));
        const targetH = Math.min(512, Math.max(16, Math.round(height * dpr)));

        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }

        ctx.save();
        ctx.scale(targetW / width, targetH / height);
        ctx.clearRect(0, 0, width, height);

        const safeDur = Math.max(1, duration || analysis?.duration || 1);
        const safeTime = Number.isFinite(currentTime) ? currentTime : 0;
        const progress = Math.max(0, Math.min(1, safeTime / safeDur));

        // 1. Structural section backdrop shading
        if (analysis?.sections && analysis.sections.length > 0) {
          for (const sec of analysis.sections) {
            const x0 = (sec.startSec / safeDur) * width;
            const x1 = (sec.endSec / safeDur) * width;
            ctx.fillStyle = SECTION_FILL[sec.type] || 'rgba(255,255,255,0.03)';
            ctx.fillRect(x0, 0, Math.max(1, x1 - x0), height);
          }
        }

        // 2. Highlight Mix-Out / Cue-In transition pocket
        if (typeof mixOutSec === 'number' && transitionDurationSec > 0) {
          const mx0 = Math.max(0, (mixOutSec / safeDur) * width);
          const mx1 = Math.min(width, ((mixOutSec + transitionDurationSec) / safeDur) * width);
          ctx.fillStyle = 'rgba(245, 195, 68, 0.16)';
          ctx.fillRect(mx0, 0, Math.max(2, mx1 - mx0), height);
        }
        if (typeof cueInSec === 'number' && transitionDurationSec > 0) {
          const cx0 = Math.max(0, (cueInSec / safeDur) * width);
          const cx1 = Math.min(width, ((cueInSec + transitionDurationSec) / safeDur) * width);
          ctx.fillStyle = 'rgba(52, 211, 153, 0.14)';
          ctx.fillRect(cx0, 0, Math.max(2, cx1 - cx0), height);
        }

        // 3. Beat Grid Downbeats (subtle vertical grid lines)
        if (analysis?.downbeats && analysis.downbeats.length > 0) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
          ctx.lineWidth = 1;
          const step = Math.max(1, Math.floor(analysis.downbeats.length / 40));
          for (let i = 0; i < analysis.downbeats.length; i += step) {
            const x = (analysis.downbeats[i] / safeDur) * width;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
          }
        }

        // 4. Center zero-axis
        const midY = height / 2;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(width, midY);
        ctx.stroke();

        // 5. Waveform Peak Bars
        const peaks =
          analysis?.waveformPeaks && analysis.waveformPeaks.length > 0
            ? analysis.waveformPeaks
            : Array.from({ length: 96 }, (_, i) => 0.18 + Math.abs(Math.sin(i * 0.35)) * 0.25);

        const barCount = peaks.length;
        const barGap = 1;
        const barWidth = Math.max(1.2, width / barCount - barGap);
        const playheadX = progress * width;

        for (let i = 0; i < barCount; i++) {
          const x = (i / barCount) * width;
          const amp = Math.max(0.06, Math.min(1, peaks[i]));
          const barH = amp * (height * 0.82);
          const isPlayed = x <= playheadX;

          ctx.fillStyle = isPlayed
            ? accentColor
            : isActiveDeck
              ? secondaryColor
              : 'rgba(255, 255, 255, 0.22)';
          ctx.fillRect(x, midY - barH / 2, barWidth, barH);
        }

        // 6. Cue-In Pin (Emerald) & Mix-Out Pin (Gold)
        if (typeof cueInSec === 'number' && cueInSec >= 0) {
          const cx = (cueInSec / safeDur) * width;
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cx, 0);
          ctx.lineTo(cx, height);
          ctx.stroke();
        }
        if (typeof mixOutSec === 'number' && mixOutSec > 0 && mixOutSec < safeDur) {
          const mx = (mixOutSec / safeDur) * width;
          ctx.strokeStyle = '#f5c344';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(mx, 0);
          ctx.lineTo(mx, height);
          ctx.stroke();
        }

        // 7. Playhead Needle
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(playheadX, 0);
        ctx.lineTo(playheadX, height);
        ctx.stroke();

        ctx.restore();
      } catch {
        // Ignore transient mobile GPU context resets during rotation
      }
    }, [
      layoutSize,
      analysis,
      currentTime,
      duration,
      accentColor,
      secondaryColor,
      mixOutSec,
      cueInSec,
      transitionDurationSec,
      isActiveDeck,
    ]);

    const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (!onSeek) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width < 4) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const safeDur = duration || analysis?.duration || 0;
      if (safeDur > 0) {
        onSeek(ratio * safeDur);
      }
    };

    return (
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        className={`w-full h-[74px] sm:h-[84px] rounded-xl bg-black/55 border border-white/10 block ${
          onSeek ? 'cursor-pointer' : ''
        }`}
        aria-label="Audio waveform and beat grid"
      />
    );
  }
);

WaveformCanvas.displayName = 'WaveformCanvas';
