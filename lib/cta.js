// Subscribe / Follow call-to-action: animated pop-ups + end screen, placed by analysing the video.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const ffmpegPath = require('ffmpeg-static');

const FPS = 30;
const POPUP_SECONDS = { youtube: 4.5, instagram: 4.0 };
const END_SECONDS = 4.5;
const FONT = '"Segoe UI", Arial, sans-serif';
const PAD = 90; // room around the card (design units) for the cursor to travel in

// ---------- easing ----------
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const seg = (t, a, b) => clamp01((t - a) / (b - a));
const easeOutBack = (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2; };
const easeInOut = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const lerp = (a, b, k) => a + (b - a) * k;

// ---------- drawing primitives ----------
function rr(ctx, x, y, w, h, r) {
  r = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}

function avatar(ctx, cx, cy, r, brand, img, ring) {
  if (ring) {
    const g = ctx.createLinearGradient(cx - r, cy + r, cx + r, cy - r);
    ['#feda75', '#fa7e1e', '#d62976', '#962fbf', '#4f5bd5'].forEach((c, i) => g.addColorStop(i / 4, c));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.9, 0, Math.PI * 2); ctx.fill();
    r *= 0.82;
  }
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  if (img) {
    const s = Math.max((2 * r) / img.width, (2 * r) / img.height);
    ctx.drawImage(img, cx - (img.width * s) / 2, cy - (img.height * s) / 2, img.width * s, img.height * s);
  } else {
    ctx.fillStyle = brand.color || '#2a78d6';
    ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${r * 1.05}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((brand.name || '?').trim()[0]?.toUpperCase() || '?', cx, cy + r * 0.06);
  }
  ctx.restore();
}

function bell(ctx, cx, cy, s, filled, angle, color) {
  ctx.save();
  ctx.translate(cx, cy - 10 * s);
  ctx.rotate(angle);
  ctx.translate(0, 10 * s);
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.moveTo(-8, 5); ctx.lineTo(-8, -2);
  ctx.bezierCurveTo(-8, -7.5, -4.5, -10.5, 0, -10.5);
  ctx.bezierCurveTo(4.5, -10.5, 8, -7.5, 8, -2);
  ctx.lineTo(8, 5); ctx.lineTo(10.5, 8); ctx.lineTo(-10.5, 8); ctx.closePath();
  ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.strokeStyle = color; ctx.fillStyle = color;
  filled ? ctx.fill() : ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 10.5, 2.6, 0, Math.PI); ctx.fill();
  ctx.beginPath(); ctx.arc(0, -11.5, 1.6, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function check(ctx, x, y, s, color) {
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = 2.4 * s; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(x - 6 * s, y); ctx.lineTo(x - 2 * s, y + 4 * s); ctx.lineTo(x + 6 * s, y - 5 * s); ctx.stroke();
  ctx.restore();
}

function heart(ctx, x, y, s, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y); ctx.scale(s, s);
  ctx.fillStyle = '#ff3040';
  ctx.beginPath();
  ctx.moveTo(0, 6);
  ctx.bezierCurveTo(-14, -3, -8, -14, 0, -6);
  ctx.bezierCurveTo(8, -14, 14, -3, 0, 6);
  ctx.fill();
  ctx.restore();
}

// Mouse pointer (YouTube) or touch dot (Instagram, a phone app).
function pointer(ctx, x, y, s, press, alpha, touch) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  if (touch) {
    const r = 15 * s * (1 - 0.25 * press);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 2 * s;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else {
    ctx.translate(x, y);
    ctx.scale(s * 1.35 * (1 - 0.15 * press), s * 1.35 * (1 - 0.15 * press));
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(0, 17); ctx.lineTo(4, 13); ctx.lineTo(7, 20);
    ctx.lineTo(10, 19); ctx.lineTo(7, 12); ctx.lineTo(12, 12); ctx.closePath();
    ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 1;
    ctx.fillStyle = '#fff'; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1.4; ctx.strokeStyle = '#000'; ctx.stroke();
  }
  ctx.restore();
}

function ripple(ctx, x, y, s, k) {
  if (k <= 0 || k >= 1) return;
  ctx.save();
  ctx.globalAlpha = 0.5 * (1 - k);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 3 * s;
  ctx.beginPath(); ctx.arc(x, y, (8 + 30 * k) * s, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

// ---------- the pop-up card ----------
function cardSize(platform) {
  return platform === 'youtube' ? { w: 486, h: 88 } : { w: 430, h: 88 };
}

function scaleFor(W, H) {
  // Vertical videos are watched on phones, so the card can take a little more of the width.
  return W < H ? (W / 720) * 0.82 : Math.min(W, H) / 720;
}

/**
 * Draw one frame of the pop-up into a canvas whose card sits at (PAD, PAD) design units.
 * dir = where the cursor comes from: { x: ±1, y: ±1 } (towards the centre of the video).
 */
function drawPopup(ctx, t, { platform, brand, img, u, dir }) {
  const { w, h } = cardSize(platform);
  const yt = platform === 'youtube';
  const T = POPUP_SECONDS[platform];
  ctx.save();
  ctx.scale(u, u);
  ctx.translate(PAD, PAD);

  const inK = easeOutBack(seg(t, 0, 0.45));
  const outK = seg(t, T - 0.4, T);
  const scale = lerp(0.6, 1, inK) * lerp(1, 0.85, outK);
  const alpha = clamp01(seg(t, 0, 0.25)) * (1 - outK);

  // geometry
  const btn = yt ? { x: w - 16 - 40 - 10 - 148, y: (h - 42) / 2, w: 148, h: 42 } : { x: w - 16 - 112, y: (h - 40) / 2, w: 112, h: 40 };
  const bellPt = { x: w - 16 - 20, y: h / 2 };
  const btnC = { x: btn.x + btn.w / 2, y: btn.y + btn.h / 2 };

  // timeline
  const clickA = yt ? 1.35 : 1.3;
  const clickB = 2.45;
  const done = t >= clickA;
  const bellOn = yt && t >= clickB;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(w / 2, h / 2); ctx.scale(scale, scale); ctx.translate(-w / 2, -h / 2);

  ctx.shadowColor = 'rgba(0,0,0,0.28)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4;
  ctx.fillStyle = '#ffffff';
  rr(ctx, 0, 0, w, h, yt ? h / 2 : 22);
  ctx.fill();
  ctx.shadowColor = 'transparent';

  avatar(ctx, 16 + 30, h / 2, 30, brand, img, !yt);

  const nameX = 16 + 60 + 14;
  const nameW = btn.x - nameX - 12;
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#0f0f0f';
  ctx.font = `700 21px ${FONT}`;
  ctx.fillText(fitText(ctx, yt ? brand.name || 'Your channel' : '@' + (brand.handle || 'yourhandle'), nameW), nameX, h / 2 - 3);
  ctx.fillStyle = yt ? '#606060' : '#737373';
  ctx.font = `400 15px ${FONT}`;
  ctx.fillText(fitText(ctx, yt ? 'Subscribe for more' : 'Follow for more', nameW), nameX, h / 2 + 18);

  // button press squish
  const press = Math.sin(Math.PI * seg(t, clickA - 0.05, clickA + 0.15));
  ctx.save();
  ctx.translate(btnC.x, btnC.y); ctx.scale(1 - 0.06 * press, 1 - 0.06 * press); ctx.translate(-btnC.x, -btnC.y);
  rr(ctx, btn.x, btn.y, btn.w, btn.h, yt ? btn.h / 2 : 10);
  ctx.fillStyle = done ? (yt ? '#f2f2f2' : '#efefef') : yt ? '#ff0033' : '#0095f6';
  ctx.fill();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `700 ${yt ? 15 : 16}px ${FONT}`;
  ctx.fillStyle = done ? (yt ? '#0f0f0f' : '#000') : '#fff';
  const label = yt ? (done ? 'SUBSCRIBED' : 'SUBSCRIBE') : done ? 'Following' : 'Follow';
  if (done && yt) {
    check(ctx, btn.x + 19, btnC.y, 1, '#0f0f0f');
    ctx.fillText(label, btnC.x + 9, btnC.y + 1);
  } else {
    ctx.fillText(label, btnC.x, btnC.y + 1);
  }
  ctx.restore();

  if (yt) {
    const wig = bellOn ? Math.sin((t - clickB) * 28) * 0.45 * Math.exp(-(t - clickB) * 3.2) : 0;
    bell(ctx, bellPt.x, bellPt.y, 1.15, bellOn, wig, '#0f0f0f');
  }
  ctx.restore();

  // floating heart after following on Instagram
  if (!yt && t > clickA) {
    const k = seg(t, clickA + 0.05, clickA + 1.1);
    if (k < 1) heart(ctx, btnC.x + 28, btn.y - 4 - 46 * easeInOut(k), 1.1 + 0.4 * k, (1 - k) * alpha);
  }

  // cursor path: off-card start → button → (bell) → away
  const start = { x: btnC.x + dir.x * 150, y: btnC.y + dir.y * (h / 2 + 62) };
  const away = { x: start.x, y: start.y };
  let c, p = 0, ca = 0;
  if (yt) {
    const tBell = { x: bellPt.x + 4, y: bellPt.y + 4 };
    const tBtn = { x: btnC.x + 6, y: btnC.y + 4 };
    if (t < 0.6) c = start;
    else if (t < 1.25) { const k = easeInOut(seg(t, 0.6, 1.25)); c = { x: lerp(start.x, tBtn.x, k), y: lerp(start.y, tBtn.y, k) }; }
    else if (t < 1.85) c = tBtn;
    else if (t < 2.35) { const k = easeInOut(seg(t, 1.85, 2.35)); c = { x: lerp(tBtn.x, tBell.x, k), y: lerp(tBtn.y, tBell.y, k) }; }
    else if (t < 3.05) c = tBell;
    else { const k = easeInOut(seg(t, 3.05, 3.6)); c = { x: lerp(tBell.x, away.x, k), y: lerp(tBell.y, away.y, k) }; }
    p = Math.max(Math.sin(Math.PI * seg(t, clickA - 0.05, clickA + 0.15)), Math.sin(Math.PI * seg(t, clickB - 0.05, clickB + 0.15)));
    ca = seg(t, 0.55, 0.75) * (1 - seg(t, 3.3, 3.6));
    ripple(ctx, tBtn.x, tBtn.y, 1, seg(t, clickA, clickA + 0.45));
    ripple(ctx, tBell.x, tBell.y, 1, seg(t, clickB, clickB + 0.45));
  } else {
    const tBtn = btnC;
    if (t < 0.65) c = start;
    else if (t < 1.25) { const k = easeInOut(seg(t, 0.65, 1.25)); c = { x: lerp(start.x, tBtn.x, k), y: lerp(start.y, tBtn.y, k) }; }
    else c = tBtn;
    p = Math.sin(Math.PI * seg(t, clickA - 0.05, clickA + 0.2));
    ca = seg(t, 0.6, 0.8) * (1 - seg(t, 1.55, 1.85));
    ripple(ctx, tBtn.x, tBtn.y, 1, seg(t, clickA, clickA + 0.45));
  }
  pointer(ctx, c.x, c.y, 1, p, ca, !yt);
  ctx.restore();
}

// ---------- end screen ----------
function drawEndCard(ctx, t, { platform, brand, img, W, H }) {
  const yt = platform === 'youtube';
  const u = Math.min(W, H) / 720;
  const cx = W / 2;
  const cy = W < H ? H * 0.44 : H * 0.47;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 12 * u;

  const fade = (a, b) => clamp01(seg(t, a, b));
  ctx.globalAlpha = fade(0, 0.5);
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.font = `600 ${26 * u}px ${FONT}`;
  ctx.fillText('Thanks for watching!', cx, cy - 150 * u + (1 - fade(0, 0.5)) * 12 * u);

  const ak = easeOutBack(seg(t, 0.2, 0.75));
  ctx.globalAlpha = fade(0.2, 0.45);
  ctx.save();
  ctx.translate(cx, cy - 60 * u); ctx.scale(ak, ak);
  ctx.shadowColor = 'transparent';
  avatar(ctx, 0, 0, 56 * u, brand, img, !yt);
  ctx.restore();

  ctx.globalAlpha = fade(0.4, 0.9);
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${36 * u}px ${FONT}`;
  ctx.fillText(fitText(ctx, yt ? brand.name || 'Your channel' : '@' + (brand.handle || 'yourhandle'), W * 0.86), cx, cy + 34 * u);
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.font = `400 ${19 * u}px ${FONT}`;
  ctx.fillText(yt ? 'Subscribe for more videos like this' : 'Follow for more videos like this', cx, cy + 66 * u);
  ctx.shadowColor = 'transparent';

  // button (+ bell on YouTube)
  const bw = (yt ? 230 : 200) * u, bh = 58 * u, gap = 12 * u;
  const total = yt ? bw + gap + bh : bw;
  const bx = cx - total / 2, by = cy + 96 * u;
  const bk = easeOutBack(seg(t, 0.6, 1.1));
  const click1 = 1.85, click2 = 2.75;
  const done = t >= click1;
  const press = Math.sin(Math.PI * seg(t, click1 - 0.05, click1 + 0.15));
  ctx.globalAlpha = fade(0.6, 0.8);
  ctx.save();
  ctx.translate(cx, by + bh / 2); ctx.scale(bk * (1 - 0.05 * press), bk * (1 - 0.05 * press)); ctx.translate(-cx, -(by + bh / 2));
  rr(ctx, bx, by, bw, bh, yt ? bh / 2 : 14 * u);
  ctx.fillStyle = done ? 'rgba(255,255,255,0.92)' : yt ? '#ff0033' : '#0095f6';
  ctx.fill();
  ctx.fillStyle = done ? '#0f0f0f' : '#fff';
  ctx.font = `700 ${21 * u}px ${FONT}`;
  ctx.textBaseline = 'middle';
  const label = yt ? (done ? 'SUBSCRIBED' : 'SUBSCRIBE') : done ? 'Following' : 'Follow';
  if (done && yt) { check(ctx, bx + 30 * u, by + bh / 2, 1.3 * u, '#0f0f0f'); ctx.fillText(label, bx + bw / 2 + 12 * u, by + bh / 2 + u); }
  else ctx.fillText(label, bx + bw / 2, by + bh / 2 + u);
  if (yt) {
    const ox = bx + bw + gap;
    rr(ctx, ox, by, bh, bh, bh / 2);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fill();
    const on = t >= click2;
    const wig = on ? Math.sin((t - click2) * 28) * 0.45 * Math.exp(-(t - click2) * 3.2) : 0;
    bell(ctx, ox + bh / 2, by + bh / 2, 1.35 * u, on, wig, '#0f0f0f');
  }
  ctx.restore();

  // cursor
  const tBtn = { x: bx + bw * 0.6, y: by + bh * 0.6 };
  const tBell = { x: bx + bw + gap + bh * 0.55, y: by + bh * 0.6 };
  const start = { x: cx + 220 * u, y: by + bh + 120 * u };
  let c;
  if (t < 1.15) c = start;
  else if (t < 1.75) { const k = easeInOut(seg(t, 1.15, 1.75)); c = { x: lerp(start.x, tBtn.x, k), y: lerp(start.y, tBtn.y, k) }; }
  else if (!yt || t < 2.25) c = tBtn;
  else if (t < 2.65) { const k = easeInOut(seg(t, 2.25, 2.65)); c = { x: lerp(tBtn.x, tBell.x, k), y: lerp(tBtn.y, tBell.y, k) }; }
  else c = tBell;
  const p = Math.max(Math.sin(Math.PI * seg(t, click1 - 0.05, click1 + 0.15)), yt ? Math.sin(Math.PI * seg(t, click2 - 0.05, click2 + 0.15)) : 0);
  ctx.globalAlpha = 1;
  ripple(ctx, tBtn.x, tBtn.y, u * 1.4, seg(t, click1, click1 + 0.45));
  if (yt) ripple(ctx, tBell.x, tBell.y, u * 1.4, seg(t, click2, click2 + 0.45));
  if (!yt && t > click1) {
    const k = seg(t, click1 + 0.05, click1 + 1.2);
    if (k < 1) heart(ctx, bx + bw - 10 * u, by - 10 * u - 70 * u * easeInOut(k), (1.6 + 0.6 * k) * u, 1 - k);
  }
  pointer(ctx, c.x, c.y, u * 1.3, p, seg(t, 1.1, 1.3) * (yt ? 1 - seg(t, 3.6, 3.9) : 1 - seg(t, 2.3, 2.6)), !yt);
  ctx.restore();
}

// ---------- frame sequences ----------
function writeFrames(dir, w, h, seconds, draw) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const canvas = createCanvas(Math.ceil(w), Math.ceil(h));
  const ctx = canvas.getContext('2d');
  const n = Math.round(seconds * FPS);
  for (let i = 0; i < n; i++) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    draw(ctx, i / FPS);
    fs.writeFileSync(path.join(dir, String(i).padStart(5, '0') + '.png'), canvas.toBuffer('image/png'));
  }
  return path.join(dir, '%05d.png');
}

async function brandImage(brand) {
  if (!brand.avatarFile || !fs.existsSync(brand.avatarFile)) return null;
  try { return await loadImage(fs.readFileSync(brand.avatarFile)); } catch { return null; }
}

// ---------- understanding the video: where is it calm enough to put a button? ----------
function grayFrames(file, start, dur, gw, gh) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-ss', String(Math.max(0, start)), '-t', String(dur), '-i', file,
      '-vf', `fps=4,scale=${gw}:${gh},format=gray`, '-f', 'rawvideo', 'pipe:1'];
    const p = spawn(ffmpegPath, args);
    const chunks = [];
    p.stdout.on('data', (d) => chunks.push(d));
    p.on('error', reject);
    p.on('close', () => {
      const buf = Buffer.concat(chunks);
      const size = gw * gh;
      const frames = [];
      for (let o = 0; o + size <= buf.length; o += size) frames.push(buf.subarray(o, o + size));
      resolve(frames);
    });
  });
}

function anchors(W, H, cw, ch) {
  const vertical = W < H;
  const m = Math.round(Math.min(W, H) * 0.045);
  if (vertical) {
    // Shorts/Reels draw their own buttons on the right and caption/title over the bottom ~25%.
    const top = Math.round(H * 0.1), bottom = Math.round(H * 0.72) - ch, right = Math.round(W * 0.84) - cw;
    const mid = Math.round((top + bottom) / 2);
    const cxl = Math.max(m, Math.round((right + m) / 2));
    return {
      tl: { x: m, y: top, label: 'top' },
      tc: { x: cxl, y: top, label: 'top centre' },
      ml: { x: m, y: mid, label: 'middle' },
      bl: { x: m, y: bottom, label: 'lower left (above captions)' },
      bc: { x: cxl, y: bottom, label: 'lower centre (above captions)' },
    };
  }
  return {
    tl: { x: m, y: m, label: 'top left' },
    tc: { x: Math.round((W - cw) / 2), y: m, label: 'top centre' },
    tr: { x: W - cw - m, y: m, label: 'top right' },
    bl: { x: m, y: H - ch - m, label: 'bottom left' },
    bc: { x: Math.round((W - cw) / 2), y: H - ch - m, label: 'bottom centre' },
    br: { x: W - cw - m, y: H - ch - m, label: 'bottom right' },
  };
}

async function analyse(file, W, H, start, dur, cw, ch) {
  const gw = 160, gh = Math.max(2, Math.round((160 * H) / W / 2) * 2);
  const frames = await grayFrames(file, start, dur, gw, gh);
  const cands = anchors(W, H, cw, ch);
  if (!frames.length) return { key: Object.keys(cands)[0], scores: {}, cands };
  const sx = gw / W, sy = gh / H;
  const scores = {};
  for (const [key, a] of Object.entries(cands)) {
    const x0 = Math.max(0, Math.floor(a.x * sx)), y0 = Math.max(0, Math.floor(a.y * sy));
    const x1 = Math.min(gw - 1, Math.ceil((a.x + cw) * sx)), y1 = Math.min(gh - 1, Math.ceil((a.y + ch) * sy));
    let detail = 0, motion = 0, n = 0, nm = 0;
    frames.forEach((f, fi) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = y * gw + x;
          detail += Math.abs(f[i] - f[i + 1]) + Math.abs(f[i] - f[i + gw]);
          n++;
          if (fi > 0) { motion += Math.abs(f[i] - frames[fi - 1][i]); nm++; }
        }
      }
    });
    detail /= n || 1;
    motion /= nm || 1;
    // Subjects tend to sit in the middle of the frame — nudge the button away from it.
    const dx = (a.x + cw / 2) / W - 0.5, dy = (a.y + ch / 2) / H - 0.5;
    const centre = 4 * (1 - Math.min(1, Math.hypot(dx, dy) / 0.5));
    scores[key] = { score: +(detail + 1.6 * motion + centre).toFixed(2), detail: +detail.toFixed(1), motion: +motion.toFixed(1) };
  }
  const key = Object.entries(scores).sort((a, b) => a[1].score - b[1].score)[0][0];
  return { key, scores, cands };
}

// ---------- timing ----------
function popupTimes(when, total, bounds, T, endCard) {
  const out = [];
  if (when === 'mid' || when === 'both') {
    const target = total * 0.4;
    const latest = total - T - (when === 'both' ? T + 1.5 : 1);
    const cuts = bounds.filter((b) => b > 1.5 && b + 0.4 <= latest);
    if (cuts.length) {
      const b = cuts.sort((a, c) => Math.abs(a - target) - Math.abs(c - target))[0];
      out.push({ when: 'mid', start: +(b + 0.4).toFixed(2), why: `just after the cut at ${b.toFixed(1)}s, so it doesn't interrupt a shot` });
    } else if (latest > 1.5) {
      const s = Math.min(latest, Math.max(1.5, target));
      out.push({ when: 'mid', start: +s.toFixed(2), why: `about ${Math.round((s / total) * 100)}% of the way in` });
    }
  }
  if (when === 'end' || when === 'both') {
    const s = Math.max(0, total - T - (endCard ? 0 : 0.3));
    out.push({ when: 'end', start: +s.toFixed(2), why: endCard ? 'over the last seconds, right before the end screen' : 'over the last seconds of the video' });
  }
  return out;
}

/**
 * Add the CTA for one platform.
 * @param base   { file, width, height, duration, bounds }
 * @param opts   { platform, brand, cta: { when, endCard, position }, workDir }
 */
async function compose(base, out, opts, onProgress = () => {}) {
  const { platform, brand, cta, workDir, captionsAss, dataDir } = opts;
  const W = base.width, H = base.height;
  const u = scaleFor(W, H);
  const { w: cwU, h: chU } = cardSize(platform);
  const cw = Math.round(cwU * u), ch = Math.round(chU * u);
  const T = POPUP_SECONDS[platform];
  const img = await brandImage(brand);
  const times = cta.when === 'off' ? [] : popupTimes(cta.when, base.duration, base.bounds || [], T, cta.endCard);

  // Decide where each pop-up goes by looking at that stretch of the video.
  const placements = [];
  for (const tm of times) {
    let key = cta.position, reason;
    const a = await analyse(base.file, W, H, tm.start, T, cw, ch);
    if (!key || key === 'auto' || !a.cands[key]) {
      key = a.key;
      reason = 'Auto-placed in the calmest part of the frame (least motion and detail)';
    } else reason = 'You picked this spot';
    const pos = a.cands[key];
    placements.push({ ...tm, key, label: pos.label, x: pos.x, y: pos.y, reason, scores: a.scores });
  }

  const args = ['-y', '-i', base.file];
  const filters = [];
  let idx = 1, last = '0:v';
  // Captions go under the pop-ups. Filter paths are relative to dataDir so Windows drive colons don't need escaping.
  if (captionsAss) {
    fs.mkdirSync(workDir, { recursive: true });
    const assFile = path.join(workDir, `${platform}-captions.ass`);
    fs.writeFileSync(assFile, captionsAss);
    const rel = (p) => path.relative(dataDir, p).split(path.sep).join('/');
    filters.push(`[0:v]ass=filename=${rel(assFile)}:fontsdir=fonts[cap]`);
    last = 'cap';
  }
  const padPx = PAD * u;
  const regionW = (cwU + 2 * PAD) * u, regionH = (chU + 2 * PAD) * u;
  placements.forEach((pl, i) => {
    const dir = { x: pl.x + cw / 2 < W / 2 ? 1 : -1, y: pl.y + ch / 2 < H / 2 ? 1 : -1 };
    const pattern = writeFrames(path.join(workDir, `${platform}-pop${i}`), regionW, regionH, T, (ctx, t) =>
      drawPopup(ctx, t, { platform, brand, img, u, dir })
    );
    args.push('-framerate', String(FPS), '-i', pattern);
    filters.push(`[${idx}:v]setpts=PTS-STARTPTS+${pl.start}/TB[p${i}]`);
    filters.push(`[${last}][p${i}]overlay=x=${Math.round(pl.x - padPx)}:y=${Math.round(pl.y - padPx)}:eof_action=pass:format=auto[v${i}]`);
    last = `v${i}`;
    idx++;
  });
  filters.push(`[${last}]format=yuv420p,setsar=1[main]`);

  let total = base.duration;
  if (cta.endCard) {
    const lastPng = path.join(workDir, 'last.png');
    await run(['-y', '-v', 'error', '-sseof', '-0.25', '-i', base.file, '-frames:v', '1', '-update', '1', lastPng]);
    const pattern = writeFrames(path.join(workDir, `${platform}-end`), W, H, END_SECONDS, (ctx, t) =>
      drawEndCard(ctx, t, { platform, brand, img, W, H })
    );
    args.push('-loop', '1', '-framerate', String(FPS), '-t', String(END_SECONDS), '-i', lastPng);
    args.push('-framerate', String(FPS), '-i', pattern);
    const bg = idx, fg = idx + 1;
    filters.push(`[${bg}:v]scale=${W}:${H},gblur=sigma=${Math.round(18 * u)},eq=brightness=-0.22:saturation=0.75,fps=${FPS},setsar=1[bg]`);
    filters.push(`[bg][${fg}:v]overlay=0:0:format=auto,trim=duration=${END_SECONDS},format=yuv420p,setsar=1[outro]`);
    filters.push(`[0:a]afade=t=out:st=${Math.max(0, base.duration - 0.35).toFixed(2)}:d=0.35[ma]`);
    filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${END_SECONDS}[oa]`);
    filters.push(`[main][ma][outro][oa]concat=n=2:v=1:a=1[v][a]`);
    total += END_SECONDS;
  } else {
    filters.push(`[main]null[v]`, `[0:a]anull[a]`);
  }

  args.push('-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'faster', '-crf', '18', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out);
  await run(args, total, onProgress, dataDir);
  return {
    placements: placements.map(({ scores, ...p }) => p),
    endCard: Boolean(cta.endCard),
    duration: total,
  };
}

function run(args, total = 0, onProgress = () => {}, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, cwd ? { cwd } : {});
    let tail = '';
    p.stderr.on('data', (b) => {
      const s = b.toString();
      tail = (tail + s).slice(-4000);
      const m = s.match(/time=(\d+):(\d+):(\d+\.\d+)/);
      if (m && total) onProgress(Math.min(99, Math.round(((+m[1] * 3600 + +m[2] * 60 + +m[3]) / total) * 100)));
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}\n${tail.split('\n').slice(-8).join('\n')}`))));
  });
}

// Static preview of the pop-up and end screen for the editor.
async function preview(kind, platform, W, H, brand) {
  const img = await brandImage(brand);
  if (kind === 'end') {
    const s = 640 / Math.max(W, H);
    const w = Math.round(W * s), h = Math.round(H * s);
    const c = createCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#2b2d33'; ctx.fillRect(0, 0, w, h);
    drawEndCard(ctx, 1.12, { platform, brand, img, W: w, H: h });
    return c.toBuffer('image/png');
  }
  const u = 1;
  const { w, h } = cardSize(platform);
  const c = createCanvas((w + 2 * PAD) * u, (h + 2 * PAD) * u);
  drawPopup(c.getContext('2d'), 0.95, { platform, brand, img, u, dir: { x: 1, y: 1 } });
  return c.toBuffer('image/png');
}

module.exports = { compose, preview, POPUP_SECONDS, END_SECONDS };
