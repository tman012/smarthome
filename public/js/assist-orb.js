// Lightweight 3D volumetric Jarvis orb renderer (Canvas 2D, zero dependencies).
// Draws a true depth-sorted 3D sphere: back/front Z-occluded orbital light rings,
// a 3D rotating Fibonacci particle & filament lattice, volumetric plasma core reacting
// to live voice amplitude, Fresnel rim lighting, and curved glass specular highlights.
// Color shifts cleanly from warm Jarvis gold/yellow (listening) to vibrant emerald green (thinking/acting).

const NODE_COUNT = 64;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

// Precompute unit-sphere Fibonacci nodes and their nearest neighbor pairs once.
const NODES = [];
for (let i = 0; i < NODE_COUNT; i++) {
  const y = 1 - (i / (NODE_COUNT - 1)) * 2;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = GOLDEN * i;
  NODES.push({ x: Math.cos(theta) * r, y, z: Math.sin(theta) * r, phase: (i * 0.73) % (Math.PI * 2) });
}
const EDGES = [];
for (let i = 0; i < NODE_COUNT; i++) {
  for (let j = i + 1; j < NODE_COUNT; j++) {
    const dx = NODES[i].x - NODES[j].x;
    const dy = NODES[i].y - NODES[j].y;
    const dz = NODES[i].z - NODES[j].z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < 0.34) EDGES.push([i, j]);
  }
}

// Color palettes: default 'gold' (tablet Jarvis gold -> emerald) and 'purple' (mobile Luma purple -> electric cyan-blue)
const PALETTES = {
  gold: {
    rings: [
      { rx: 0.42, rz: 0.32, radius: 1.24, speed: 0.55, width: 2.1, listen: [253, 224, 71], think: [74, 222, 128] },
      { rx: -0.58, rz: -0.45, radius: 1.34, speed: -0.42, width: 1.6, listen: [251, 146, 60], think: [52, 211, 153] },
      { rx: 1.05, rz: 0.18, radius: 1.16, speed: 0.78, width: 1.3, listen: [254, 240, 138], think: [167, 243, 208] },
    ],
    sparkCore: [[255, 251, 235], [240, 255, 246]],
    latticeCol: [[253, 212, 92], [74, 222, 128]],
    latticeHi: [[255, 250, 230], [236, 253, 245]],
    glowInner: [[245, 158, 11], [34, 197, 94]],
    glowMid: [[194, 65, 12], [21, 128, 61]],
    body: [
      [[218, 134, 24], [34, 188, 96]],
      [[134, 62, 10], [16, 112, 58]],
      [[54, 22, 5], [6, 48, 26]],
      [[20, 8, 2], [2, 18, 10]],
    ],
    clouds: [
      [[253, 224, 71], [74, 222, 128]],
      [[251, 146, 60], [16, 185, 129]],
      [[254, 240, 138], [167, 243, 208]],
    ],
    core: [
      [[255, 253, 240], [240, 255, 246]],
      [[254, 240, 138], [167, 243, 208]],
      [[245, 158, 11], [34, 197, 94]],
      [[217, 119, 6], [21, 128, 61]],
    ],
    rimMid: [[245, 158, 11], [34, 197, 94]],
    rimHi: [[253, 212, 92], [74, 222, 128]],
    rimEdge: [[254, 249, 195], [209, 250, 229]],
    bounce: [[253, 186, 116], [110, 231, 183]],
    stroke: [[254, 240, 138], [167, 243, 208]],
  },
  purple: {
    rings: [
      { rx: 0.42, rz: 0.32, radius: 1.24, speed: 0.55, width: 2.1, listen: [192, 132, 252], think: [56, 189, 248] },
      { rx: -0.58, rz: -0.45, radius: 1.34, speed: -0.42, width: 1.6, listen: [232, 121, 249], think: [96, 165, 250] },
      { rx: 1.05, rz: 0.18, radius: 1.16, speed: 0.78, width: 1.3, listen: [216, 180, 254], think: [165, 243, 252] },
    ],
    sparkCore: [[250, 245, 255], [240, 249, 255]],
    latticeCol: [[216, 180, 254], [96, 165, 250]],
    latticeHi: [[250, 245, 255], [224, 242, 254]],
    glowInner: [[168, 85, 247], [56, 189, 248]],
    glowMid: [[107, 33, 168], [37, 99, 235]],
    body: [
      [[178, 92, 252], [56, 162, 248]],
      [[102, 34, 178], [29, 78, 216]],
      [[42, 14, 84], [15, 32, 92]],
      [[16, 6, 36], [7, 14, 42]],
    ],
    clouds: [
      [[192, 132, 252], [56, 189, 248]],
      [[232, 121, 249], [99, 102, 241]],
      [[216, 180, 254], [165, 243, 252]],
    ],
    core: [
      [[252, 246, 255], [240, 249, 255]],
      [[233, 213, 255], [186, 230, 253]],
      [[168, 85, 247], [56, 189, 248]],
      [[126, 34, 206], [37, 99, 235]],
    ],
    rimMid: [[168, 85, 247], [56, 189, 248]],
    rimHi: [[216, 180, 254], [125, 211, 252]],
    rimEdge: [[243, 232, 255], [224, 242, 254]],
    bounce: [[232, 121, 249], [129, 140, 248]],
    stroke: [[233, 213, 255], [186, 230, 253]],
  },
};

const mix = (a, b, t) => Math.round(a + (b - a) * t);
const mixRgb = (c0, c1, t) => [mix(c0[0], c1[0], t), mix(c0[1], c1[1], t), mix(c0[2], c1[2], t)];
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

function rot3(x, y, z, ax, ay, az) {
  const cy = Math.cos(ay); const sy = Math.sin(ay);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const cx = Math.cos(ax); const sx = Math.sin(ax);
  const y2 = y * cx - z1 * sx;
  const z2 = y * sx + z1 * cx;
  const cz = Math.cos(az); const sz = Math.sin(az);
  return [x1 * cz - y2 * sz, x1 * sz + y2 * cz, z2];
}

export function mountOrb(canvas, getState, opts = {}) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const pal = PALETTES[opts && opts.theme] || PALETTES.gold;
  const RINGS = pal.rings;
  let raf = 0;
  let stopped = false;
  let smoothLevel = 0;
  let thinkMix = 0;
  let spinY = 0;
  let spinX = 0.25;
  let lastNow = performance.now();
  let cssSize = 0;
  let dpr = 1;

  const proj = new Array(NODE_COUNT);

  function syncSize() {
    const rect = canvas.getBoundingClientRect();
    const s = Math.max(120, Math.round(rect.width || 300));
    const nextDpr = Math.min(1.5, window.devicePixelRatio || 1);
    if (s !== cssSize || nextDpr !== dpr) {
      cssSize = s;
      dpr = nextDpr;
      canvas.width = Math.round(s * dpr);
      canvas.height = Math.round(s * dpr);
    }
  }

  function drawRingHalf(cx, cy, R, ring, t, front, think, lvl) {
    const steps = 48;
    const rad = R * (ring.radius + lvl * 0.06);
    const rotPhase = t * ring.speed * (1 + think * 1.45);
    const col = mixRgb(ring.listen, ring.think, think);
    const sparkCore = mixRgb(pal.sparkCore[0], pal.sparkCore[1], think);

    ctx.lineCap = 'round';
    ctx.lineWidth = ring.width * (front ? 1.15 : 0.75) * (R / 92);
    let drawing = false;

    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2 + rotPhase;
      const [px, py, pz] = rot3(Math.cos(a), 0, Math.sin(a), ring.rx + Math.sin(t * 0.4) * 0.12, rotPhase * 0.35, ring.rz);
      const isFront = pz >= 0;
      const persp = 3.2 / (3.2 - pz * 0.65);
      const sx = cx + px * rad * persp;
      const sy = cy + py * rad * persp;

      if (isFront === front) {
        if (!drawing) {
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          drawing = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      } else if (drawing) {
        ctx.strokeStyle = rgba(col, front ? (0.62 + lvl * 0.24) : 0.2);
        ctx.stroke();
        drawing = false;
      }
    }
    if (drawing) {
      ctx.strokeStyle = rgba(col, front ? (0.62 + lvl * 0.24) : 0.2);
      ctx.stroke();
    }

    // Orbiting energy spark bead on this ring
    const ba = rotPhase * 1.9 + ring.rx * 3;
    const [bx, by, bz] = rot3(Math.cos(ba), 0, Math.sin(ba), ring.rx + Math.sin(t * 0.4) * 0.12, rotPhase * 0.35, ring.rz);
    if ((bz >= 0) === front) {
      const persp = 3.2 / (3.2 - bz * 0.65);
      const sx = cx + bx * rad * persp;
      const sy = cy + by * rad * persp;
      const br = (front ? 3.8 : 2.2) * (R / 92) * (1 + lvl * 0.35);
      const bg = ctx.createRadialGradient(sx, sy, 0, sx, sy, br * 3.2);
      bg.addColorStop(0, rgba(sparkCore, front ? 0.96 : 0.35));
      bg.addColorStop(0.4, rgba(col, front ? 0.58 : 0.16));
      bg.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(sx, sy, br * 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawLattice(cx, cy, R, front, think, lvl) {
    const col = mixRgb(pal.latticeCol[0], pal.latticeCol[1], think);
    const hi = mixRgb(pal.latticeHi[0], pal.latticeHi[1], think);

    ctx.lineWidth = (front ? 1.05 : 0.65) * (R / 92);
    for (let k = 0; k < EDGES.length; k++) {
      const a = proj[EDGES[k][0]];
      const b = proj[EDGES[k][1]];
      const avgZ = (a.z + b.z) * 0.5;
      if ((avgZ >= 0) !== front) continue;
      const alpha = front
        ? Math.min(0.7, (0.15 + avgZ * 0.44) * (1 + lvl * 0.45))
        : Math.max(0.03, (0.12 + avgZ * 0.08));
      ctx.strokeStyle = rgba(col, alpha);
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
    }

    for (let i = 0; i < NODE_COUNT; i++) {
      const p = proj[i];
      if ((p.z >= 0) !== front) continue;
      const depth = (p.z + 1) * 0.5;
      const nr = (0.9 + depth * 2.1 + lvl * 0.9) * (R / 92);
      const alpha = front ? (0.36 + depth * 0.62) : (0.08 + depth * 0.18);
      ctx.fillStyle = rgba(front && depth > 0.72 ? hi : col, alpha);
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, nr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function frame(now) {
    if (stopped) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    syncSize();

    const st = getState ? getState() : { thinking: false, level: 0 };
    const targetThink = st.thinking ? 1 : 0;
    thinkMix += (targetThink - thinkMix) * Math.min(1, dt * 6.5);
    const targetLvl = Math.max(0, Math.min(1, st.level || 0));
    smoothLevel += (targetLvl - smoothLevel) * Math.min(1, dt * (targetLvl > smoothLevel ? 14 : 6));

    const t = now * 0.001;
    spinY += dt * (0.55 + thinkMix * 1.25 + smoothLevel * 0.55);
    spinX = 0.28 + Math.sin(t * 0.55) * 0.18;

    const w = cssSize;
    const h = cssSize;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const breathe = 1 + Math.sin(t * (2.2 + thinkMix * 2.0)) * 0.024 + smoothLevel * 0.055;
    const R = w * 0.285 * breathe;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 1. Volumetric outer ambient glow illuminating the darkened screen
    const glowR = R * (1.88 + smoothLevel * 0.25);
    const glowInner = mixRgb(pal.glowInner[0], pal.glowInner[1], thinkMix);
    const glowMid = mixRgb(pal.glowMid[0], pal.glowMid[1], thinkMix);
    const outer = ctx.createRadialGradient(cx, cy, R * 0.35, cx, cy, glowR);
    outer.addColorStop(0, rgba(glowInner, 0.38 + smoothLevel * 0.18));
    outer.addColorStop(0.45, rgba(glowMid, 0.2 + smoothLevel * 0.08));
    outer.addColorStop(1, rgba(glowMid, 0));
    ctx.fillStyle = outer;
    ctx.beginPath();
    ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
    ctx.fill();

    // 2. Back halves of the 3D orbital rings (occluded behind the sphere)
    for (let i = 0; i < RINGS.length; i++) drawRingHalf(cx, cy, R, RINGS[i], t, false, thinkMix, smoothLevel);

    // Project 3D Fibonacci nodes for this frame
    const latR = R * 0.87;
    for (let i = 0; i < NODE_COUNT; i++) {
      const n = NODES[i];
      const wave = 1 + Math.sin(t * 3.1 + n.phase) * (0.025 + smoothLevel * 0.075);
      const [rx, ry, rz] = rot3(n.x * wave, n.y * wave, n.z * wave, spinX, spinY, 0.12);
      const persp = 3.4 / (3.4 - rz * 0.85);
      proj[i] = { sx: cx + rx * latR * persp, sy: cy + ry * latR * persp, z: rz };
    }

    // 3. Clipped 3D Sphere Interior
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    // Base translucent deep glass sphere shading (lit from upper-left)
    const body = ctx.createRadialGradient(cx - R * 0.28, cy - R * 0.3, R * 0.08, cx + R * 0.08, cy + R * 0.12, R * 1.15);
    body.addColorStop(0, rgb(mixRgb(pal.body[0][0], pal.body[0][1], thinkMix)));
    body.addColorStop(0.38, rgb(mixRgb(pal.body[1][0], pal.body[1][1], thinkMix)));
    body.addColorStop(0.75, rgb(mixRgb(pal.body[2][0], pal.body[2][1], thinkMix)));
    body.addColorStop(1, rgb(mixRgb(pal.body[3][0], pal.body[3][1], thinkMix)));
    ctx.fillStyle = body;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

    // Moving internal plasma clouds (volumetric depth inside the glass)
    const cloudCols = [
      mixRgb(pal.clouds[0][0], pal.clouds[0][1], thinkMix),
      mixRgb(pal.clouds[1][0], pal.clouds[1][1], thinkMix),
      mixRgb(pal.clouds[2][0], pal.clouds[2][1], thinkMix),
    ];
    for (let c = 0; c < 3; c++) {
      const ang = t * (0.85 + c * 0.35) * (1 + thinkMix * 0.95) + c * 2.1;
      const ox = cx + Math.cos(ang) * R * 0.34;
      const oy = cy + Math.sin(ang * 1.25) * R * 0.28;
      const pr = R * (0.58 + smoothLevel * 0.16);
      const pg = ctx.createRadialGradient(ox, oy, 0, ox, oy, pr);
      const alpha = c === 0 ? (0.34 + smoothLevel * 0.22) : c === 1 ? (0.32 + smoothLevel * 0.18) : (0.24 + thinkMix * 0.14);
      pg.addColorStop(0, rgba(cloudCols[c], alpha));
      pg.addColorStop(1, rgba(cloudCols[c], 0));
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(ox, oy, pr, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. Back hemisphere of 3D lattice (inside the sphere, dimmer)
    drawLattice(cx, cy, R, false, thinkMix, smoothLevel);

    // 5. Luminous pulsing plasma heart in the exact 3D center
    const coreR = R * (0.44 + smoothLevel * 0.18 + Math.sin(t * 3.4) * 0.03);
    const core = ctx.createRadialGradient(cx - R * 0.06, cy - R * 0.06, 0, cx, cy, coreR);
    core.addColorStop(0, rgb(mixRgb(pal.core[0][0], pal.core[0][1], thinkMix)));
    core.addColorStop(0.28, rgba(mixRgb(pal.core[1][0], pal.core[1][1], thinkMix), 0.82));
    core.addColorStop(0.62, rgba(mixRgb(pal.core[2][0], pal.core[2][1], thinkMix), 0.32));
    core.addColorStop(1, rgba(mixRgb(pal.core[3][0], pal.core[3][1], thinkMix), 0));
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();

    // 6. Front hemisphere of 3D lattice (crisp, bright, passing in front of the core)
    drawLattice(cx, cy, R, true, thinkMix, smoothLevel);

    // 7. 3D Fresnel rim lighting (bright luminous wrap around sphere silhouette)
    const rimMid = mixRgb(pal.rimMid[0], pal.rimMid[1], thinkMix);
    const rimHi = mixRgb(pal.rimHi[0], pal.rimHi[1], thinkMix);
    const rimEdge = mixRgb(pal.rimEdge[0], pal.rimEdge[1], thinkMix);
    const rim = ctx.createRadialGradient(cx, cy, R * 0.64, cx, cy, R);
    rim.addColorStop(0, rgba(rimHi, 0));
    rim.addColorStop(0.68, rgba(rimMid, 0.09));
    rim.addColorStop(0.9, rgba(rimHi, 0.48 + smoothLevel * 0.22));
    rim.addColorStop(1, rgba(rimEdge, 0.9));
    ctx.fillStyle = rim;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

    // Upper-left curved glass specular reflection
    ctx.save();
    ctx.translate(cx - R * 0.34, cy - R * 0.36);
    ctx.rotate(-0.55);
    const spec = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.42);
    spec.addColorStop(0, 'rgba(255,255,255,0.8)');
    spec.addColorStop(0.45, rgba(rimEdge, 0.24));
    spec.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.scale(1.25, 0.58);
    ctx.fillStyle = spec;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Lower-right subtle secondary caustic reflection
    ctx.save();
    ctx.translate(cx + R * 0.34, cy + R * 0.38);
    ctx.rotate(-0.55);
    const bounceCol = mixRgb(pal.bounce[0], pal.bounce[1], thinkMix);
    const bounce = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.34);
    bounce.addColorStop(0, rgba(bounceCol, 0.36));
    bounce.addColorStop(1, rgba(bounceCol, 0));
    ctx.scale(1.15, 0.5);
    ctx.fillStyle = bounce;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.34, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore(); // end sphere clip

    // Thin crisp outer refractive edge
    ctx.strokeStyle = rgba(mixRgb(pal.stroke[0], pal.stroke[1], thinkMix), 0.45 + smoothLevel * 0.25);
    ctx.lineWidth = 1.2 * (R / 92);
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();

    // 8. Front halves of the 3D orbital rings (curving cleanly IN FRONT of the sphere)
    for (let i = 0; i < RINGS.length; i++) drawRingHalf(cx, cy, R, RINGS[i], t, true, thinkMix, smoothLevel);

    ctx.restore();
    raf = requestAnimationFrame(frame);
  }

  raf = requestAnimationFrame(frame);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
}
