// FFmpeg pipeline: probe every clip, scrub the watermark, normalize, concat — one pass.
const { spawn, execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

function probe(file) {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobePath,
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
      (err, out) => {
        if (err) return reject(new Error(`ffprobe failed on ${file}: ${err.message}`));
        const j = JSON.parse(out);
        const v = j.streams.find((s) => s.codec_type === 'video');
        if (!v) return reject(new Error(`No video stream in ${file}`));
        resolve({
          width: v.width,
          height: v.height,
          duration: parseFloat(j.format.duration) || parseFloat(v.duration) || 0,
          hasAudio: j.streams.some((s) => s.codec_type === 'audio'),
        });
      }
    );
  });
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// Watermark box is stored as % of the frame so it works for 16:9 and 9:16 alike.
function watermarkFilter(wm, w, h) {
  if (!wm || wm.method === 'none') return null;
  if (wm.method === 'crop') {
    // Trim the right + bottom edges by the box size, then scale back up.
    const cw = even(w * (1 - wm.w / 100));
    const ch = even(h * (1 - wm.h / 100));
    return `crop=${cw}:${ch}:0:0,scale=${w}:${h}`;
  }
  return delogo(wm, w, h);
}

// delogo interpolates the region from its surroundings. It needs the box strictly inside the frame.
// `enable` limits it to part of the clip (e.g. text Flow burned in for two seconds).
function delogo(wm, w, h, enable) {
  let x = Math.round((wm.x / 100) * w);
  let y = Math.round((wm.y / 100) * h);
  let bw = Math.round((wm.w / 100) * w);
  let bh = Math.round((wm.h / 100) * h);
  x = Math.min(Math.max(1, x), w - 4);
  y = Math.min(Math.max(1, y), h - 4);
  bw = Math.max(2, Math.min(bw, w - x - 2));
  bh = Math.max(2, Math.min(bh, h - y - 2));
  return `delogo=x=${x}:y=${y}:w=${bw}:h=${bh}` + (enable ? `:enable='${enable}'` : '');
}

/**
 * @param {Array<string|{file:string,start?:number,end?:number,hide?:object[]}>} clips  ordered clips, optionally trimmed
 *        (seconds) and with boxes of burned-in text to hide ({x,y,w,h} in %, start/end in clip seconds)
 * @param {string}   out     output mp4 path
 * @param {object}   wm      { method: 'delogo'|'crop'|'none', x, y, w, h } in %
 * @param {(pct:number)=>void} onProgress
 * @param {object}   [opts]  { canvas: 'landscape' } puts every clip on a 1920x1080 frame with a blurred
 *                           copy of itself behind it (for long-form compilations of vertical Shorts)
 */
async function render(clips, out, wm, onProgress = () => {}, opts = {}) {
  clips = clips.map((c) => (typeof c === 'string' ? { file: c } : c));
  const files = clips.map((c) => c.file);
  const infos = await Promise.all(files.map(probe));
  // Trimmed clips: keep only start → end. Seeking on the input re-encodes, so the cut is frame accurate.
  const cuts = infos.map((info, i) => {
    const start = Math.max(0, Math.min(+clips[i].start || 0, info.duration - 0.1));
    const full = info.duration;
    const end = clips[i].end > start ? Math.min(+clips[i].end, full) : full;
    info.duration = end - start;
    return { start, len: end - start, trimmed: start > 0 || end < full - 0.01 };
  });
  const wide = opts.canvas === 'landscape';
  const W = wide ? 1920 : even(infos[0].width);
  const H = wide ? 1080 : even(infos[0].height);
  const total = infos.reduce((s, i) => s + i.duration, 0);

  const args = ['-y'];
  files.forEach((f, i) => {
    if (cuts[i].trimmed) args.push('-ss', cuts[i].start.toFixed(3), '-t', cuts[i].len.toFixed(3));
    args.push('-i', f);
  });

  const chains = [];
  const pairs = [];
  infos.forEach((info, i) => {
    const vf = [];
    const wf = watermarkFilter(wm, info.width, info.height);
    if (wf) vf.push(wf);
    for (const b of clips[i].hide || []) {
      // After the input seek, t counts from the trimmed start.
      const a = Math.max(0, (+b.start || 0) - cuts[i].start);
      const z = b.end != null ? +b.end - cuts[i].start : cuts[i].len + 1;
      if (z > 0 && a < cuts[i].len) vf.push(delogo(b, info.width, info.height, `between(t,${a.toFixed(2)},${z.toFixed(2)})`));
    }
    if (wide) {
      // Blurred, dimmed fill behind the sharp clip, instead of black bars.
      const pre = vf.length ? vf.join(',') + ',' : '';
      chains.push(`[${i}:v]${pre}split[f${i}][b${i}]`);
      chains.push(`[b${i}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=30:2,eq=brightness=-0.12[bg${i}]`);
      chains.push(`[f${i}]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg${i}]`);
      chains.push(`[bg${i}][fg${i}]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p[v${i}]`);
    } else {
      vf.push(
        `scale=${W}:${H}:force_original_aspect_ratio=decrease`,
        `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`,
        'setsar=1',
        'fps=30',
        'format=yuv420p'
      );
      chains.push(`[${i}:v]${vf.join(',')}[v${i}]`);
    }
    if (info.hasAudio) {
      chains.push(`[${i}:a]aresample=48000,aformat=channel_layouts=stereo[a${i}]`);
    } else {
      // Silent track so concat always has a matching audio stream.
      chains.push(
        `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${info.duration.toFixed(3)}[a${i}]`
      );
    }
    pairs.push(`[v${i}][a${i}]`);
  });
  chains.push(`${pairs.join('')}concat=n=${files.length}:v=1:a=1[v][a]`);

  args.push(
    '-filter_complex', chains.join(';'),
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', // in-between file: re-encoded again in the final pass, so speed over size
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    out
  );

  await new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args);
    let tail = '';
    proc.stderr.on('data', (buf) => {
      const s = buf.toString();
      tail = (tail + s).slice(-4000);
      const m = s.match(/time=(\d+):(\d+):(\d+\.\d+)/);
      if (m && total > 0) {
        const t = +m[1] * 3600 + +m[2] * 60 + +m[3];
        onProgress(Math.min(99, Math.round((t / total) * 100)));
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}\n${tail.split('\n').slice(-8).join('\n')}`))
    );
  });

  onProgress(100);
  // Where one clip ends and the next begins — natural moments for a pop-up.
  const bounds = [];
  infos.slice(0, -1).reduce((t, i) => (bounds.push(+(t + i.duration).toFixed(2)), t + i.duration), 0);
  return { width: W, height: H, duration: total, bounds };
}

// One small JPG frame at time t (seconds).
function frame(file, t, out) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, ['-y', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', out],
      (err) => (err || !require('fs').existsSync(out) ? reject(err || new Error('no frame')) : resolve(out)));
  });
}

module.exports = { probe, render, frame };
