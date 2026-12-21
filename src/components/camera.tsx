'use client';
import { useEffect, useRef, useState } from 'react';

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type DetectorClass = { new (o: { formats: string[] }): Detector; getSupportedFormats?(): Promise<string[]> };

/** The browser's own decoder where it exists (Android), otherwise jsQR in the page (iPhone Safari). */
async function reader(): Promise<(v: HTMLVideoElement) => Promise<string | null>> {
  const Native = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (Native && (await Native.getSupportedFormats?.().catch((): string[] => []))?.includes('qr_code')) {
    const d = new Native({ formats: ['qr_code'] });
    return async (v) => (await d.detect(v))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (v) => {
    const scale = Math.min(1, 720 / Math.min(v.videoWidth, v.videoHeight));
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data || null;
  };
}

/**
 * Mounted only after staff ask for the camera. Frames are read in the page and never sent anywhere.
 * It reports the first code, then the parent unmounts it, which stops the camera.
 */
export function Camera(p: {
  onCode: (text: string) => void;
  onUnavailable: () => void;
  onHidden: () => void;
  label: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const report = useRef(p);
  useEffect(() => {
    report.current = p;
  });
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    const hidden = () => {
      if (document.hidden && !stopped) {
        stop();
        report.current.onHidden();
      }
    };
    (async () => {
      try {
        const got = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        stream = got;
        if (stopped) return stop();
        const v = video.current!;
        v.srcObject = got;
        await v.play();
        setLive(true);
        const read = await reader();
        const look = async () => {
          if (stopped) return;
          const text = v.videoWidth ? await read(v).catch(() => null) : null;
          if (stopped) return;
          if (text) {
            stop();
            navigator.vibrate?.(60);
            return report.current.onCode(text);
          }
          timer = setTimeout(look, 120);
        };
        void look();
      } catch {
        if (!stopped) {
          stop();
          report.current.onUnavailable();
        }
      }
    })();
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      stop();
    };
  }, []);
  return (
    <div className="view" data-live={live || undefined}>
      <video ref={video} playsInline muted aria-label={p.label} />
      <span className="frame" aria-hidden="true" />
    </div>
  );
}
