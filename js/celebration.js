// Tactile micro-celebrations: subtle confetti burst + optional Web Audio chime

let audioCtx = null;

function getAudioContext() {
  if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playCheckSound(isMilestone = false) {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const notes = isMilestone ? [523.25, 659.25, 783.99, 1046.5] : [587.33, 880.0];

  notes.forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + idx * 0.065);

    gain.gain.setValueAtTime(0.0001, now + idx * 0.065);
    gain.gain.exponentialRampToValueAtTime(isMilestone ? 0.09 : 0.075, now + idx * 0.065 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.065 + (isMilestone ? 0.35 : 0.2));

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + idx * 0.065);
    osc.stop(now + idx * 0.065 + (isMilestone ? 0.38 : 0.22));
  });
}

export function spawnConfetti(originX, originY, count = 22) {
  const canvas = document.getElementById('confetti-canvas');
  if (!canvas) return;

  const dpr = window.devicePixelRatio || 1;
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const colors = ['#10b981', '#34d399', '#f59e0b', '#3b82f6', '#a78bfa', '#fb7185'];
  const particles = [];

  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
    const speed = 2.4 + Math.random() * 4.4;
    particles.push({
      x: originX,
      y: originY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2.2,
      size: 4 + Math.random() * 4,
      color: colors[i % colors.length],
      alpha: 1,
      rotation: Math.random() * Math.PI * 2,
      vRot: (Math.random() - 0.5) * 0.25,
      shape: i % 3 === 0 ? 'circle' : 'rect'
    });
  }

  let frame = 0;
  function tick() {
    frame++;
    ctx.clearRect(0, 0, width, height);
    let alive = false;

    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.16; // gentle gravity
      p.vx *= 0.98;
      p.rotation += p.vRot;
      p.alpha -= 0.022;

      if (p.alpha > 0) {
        alive = true;
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.alpha);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;
        if (p.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.65);
        }
        ctx.restore();
      }
    }

    if (alive && frame < 90) {
      requestAnimationFrame(tick);
    } else {
      ctx.clearRect(0, 0, width, height);
    }
  }

  requestAnimationFrame(tick);
}

export function spawnFloatingPoints(originX, originY, points) {
  const el = document.createElement('div');
  el.className = 'floating-pts';
  el.textContent = `+${points} pts`;
  el.style.left = `${originX}px`;
  el.style.top = `${originY}px`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 900);
}
