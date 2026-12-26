'use strict';

/**
 * Draws the moving portal into `box` and returns a function that pauses it.
 * Everything here is Proxal's own: no texture and no shader code from the game.
 *
 * It stays still while the system asks for reduced motion.
 */
function startPortal(box) {
  const PIXEL = 4;
  const FRAME_MS = 40;
  const FOG = ['#050912', '#06101b', '#081a28', '#0a2836', '#0e3a48', '#143a66'];
  // Ordered dither, so the fog's steps break up into blocks.
  const GRAIN = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((n) => n / 16);
  // Back to front. `area` is how many pixels share one star.
  const SHEETS = [
    { color: '#1f6f78', size: 3, area: 420 },
    { color: '#2f8f8b', size: 2, area: 260 },
    { color: '#3f5fb8', size: 2, area: 300 },
    { color: '#6a4fc0', size: 2, area: 340 },
    { color: '#63d9c4', size: 1, area: 150 },
    { color: '#d8fff4', size: 1, area: 620 },
  ];

  const canvas = box.appendChild(document.createElement('canvas'));
  const ctx = canvas.getContext('2d');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  let stars = [];
  let time = 40;
  let paused = false;
  let frame = 0;

  function resize() {
    canvas.width = Math.max(1, Math.ceil(box.clientWidth / PIXEL));
    canvas.height = Math.max(1, Math.ceil(box.clientHeight / PIXEL));
    const { width, height } = canvas;
    stars = SHEETS.map(({ area }) => Array.from({ length: Math.round(width * height / area) }, () => ({
      x: Math.random() * width, y: Math.random() * height, phase: Math.random() * 6.3, rate: 0.4 + Math.random(),
    })));
    paint();
  }

  function paint() {
    const { width, height } = canvas;
    for (let y = 0; y < height; y += 4) {
      for (let x = 0; x < width; x += 4) {
        const depth = Math.sin(x * 0.026 + time * 0.12) + Math.sin(y * 0.041 - time * 0.09) + Math.sin((x + y) * 0.019 + time * 0.07);
        const step = Math.floor((depth + 2) * 1.2 + GRAIN[(x / 4) % 4 + 4 * ((y / 4) % 4)]);
        ctx.fillStyle = FOG[Math.max(0, Math.min(FOG.length - 1, step))];
        ctx.fillRect(x, y, 4, 4);
      }
    }
    SHEETS.forEach(({ color, size }, i) => {
      const angle = i * 2.4 + 0.5;
      const dx = Math.cos(angle) * (1.4 + i * 0.7) * time;
      const dy = Math.sin(angle) * (1.4 + i * 0.7) * time;
      ctx.fillStyle = color;
      for (const star of stars[i]) {
        ctx.globalAlpha = 0.55 + 0.45 * Math.sin(time * star.rate + star.phase);
        ctx.fillRect(Math.floor(wrap(star.x + dx, width)), Math.floor(wrap(star.y + dy, height)), size, size);
      }
    });
    ctx.globalAlpha = 1;
  }

  function wrap(value, limit) {
    return ((value % limit) + limit) % limit;
  }

  function play() {
    cancelAnimationFrame(frame);
    if (paused || still.matches) return;
    let last = performance.now();
    const tick = (now) => {
      if (now - last >= FRAME_MS) {
        // Capped, so a tab that was in the background does not jump.
        time += Math.min(now - last, 100) / 1000;
        last = now;
        paint();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  new ResizeObserver(resize).observe(box);
  still.addEventListener('change', play);
  resize();
  play();

  return (value) => { paused = value; play(); };
}
