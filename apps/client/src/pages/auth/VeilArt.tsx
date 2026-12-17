import { useEffect, useRef } from 'react';

// Draw the folds at the panel's native resolution, including on high-DPI displays.
export function VeilArt() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const observer = new ResizeObserver(() => {
      const scale = Math.min(window.devicePixelRatio, 2);
      canvas.width = Math.round(canvas.clientWidth * scale);
      canvas.height = Math.round(canvas.clientHeight * scale);
      const ctx = canvas.getContext('2d')!;
      ctx.scale(canvas.width / 680, canvas.height / 560);
      ctx.globalCompositeOperation = 'lighter';
      let seed = 12345;
      function random() {
        seed = seed * 16807 % 2147483647;
        return seed / 2147483647;
      }
      for (let i = 0; i < 1600; i++) {
        ctx.fillStyle = `rgba(165,255,235,${random() * 0.48})`;
        const radius = random() ** 4 * 1.25 + 0.35;
        ctx.fillRect(random() * 680, random() * 560, radius, radius);
      }
      function ribbon(count: number, offset: number, flipped: boolean) {
        const color = ctx.createLinearGradient(0, 380, 680, 210);
        color.addColorStop(0, '#41a7e6');
        color.addColorStop(.34, '#53f2db');
        color.addColorStop(.64, '#a0ffbd');
        color.addColorStop(1, '#32d6c3');
        ctx.strokeStyle = color;
        for (let i = 0; i < count; i++) {
          const t = i / count;
          const s = Math.sin(Math.PI * t);
          ctx.globalAlpha = (flipped ? .045 : .09) * (1.1 - .85 * s) * (i % 5 ? 1 : 2.8);
          ctx.lineWidth = i % 5 ? 1.35 : .82;
          ctx.beginPath();
          if (flipped) {
            ctx.moveTo(-10, 330 + 155 * t);
            ctx.bezierCurveTo(240, 100 - 35 * t, 270, 620 - 270 * t, 690, 175 + 178 * t);
          } else {
            ctx.moveTo(-10, 65 + 300 * t);
            ctx.bezierCurveTo(145, 96 + 225 * t, 163 + 120 * t, 636 - 215 * t, 340 + 22 * t, 323 - 114 * t + offset);
            ctx.bezierCurveTo(480 - 30 * t, 86 - 104 * t, 496 + 42 * t, 31 + 311 * t, 690, 205 + 170 * t);
          }
          ctx.stroke();
        }
      }
      ribbon(150, 0, true);
      ribbon(230, 0, false);
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  return <canvas className="veil-art" ref={ref} aria-hidden="true" />;
}
