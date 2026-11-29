// Post videos through a real Chrome window that you've logged into yourself — no API setup needed.
// It has its own Chrome profile (data/browser-profile) so it never touches your everyday Chrome.
// It works at a person's pace: mouse moves to each button, typing has natural rhythm, and every
// click is checked to have actually worked before moving on. If a platform asks you to verify, it stops.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const db = require('./db');

const PROFILE = path.join(db.DATA_DIR, 'browser-profile');
const CHROME = [
  process.env.CHROME_PATH,
  path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
  path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
].find((p) => p && fs.existsSync(p));

const LOGIN_URLS = {
  youtube: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fstudio.youtube.com%2F',
  instagram: 'https://www.instagram.com/accounts/login/',
};

const settings = () => db.get().settings;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const pause = (a = 600, b = 1600) => sleep(rand(a, b));

// ---------- login window: plain Chrome (not automated) so signing in works normally ----------
let loginProc = null;
let checking = null;

function openLogin(platform) {
  if (!CHROME) throw new Error('Google Chrome is not installed');
  const url = LOGIN_URLS[platform];
  if (!url) throw new Error('Unknown platform');
  fs.mkdirSync(PROFILE, { recursive: true });
  const args = [`--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check'];
  if (loginProc) {
    // Window already open: this hands the URL to it as a new tab and exits straight away.
    spawn(CHROME, [...args, url], { stdio: 'ignore' });
    return;
  }
  loginProc = spawn(CHROME, [...args, '--new-window', url], { stdio: 'ignore' });
  loginProc.on('exit', () => {
    loginProc = null;
    // Window closed: give Chrome a moment to release the profile, then see who's logged in.
    checking = sleep(2000).then(checkLogin).catch((e) => console.warn('login check failed:', e.message)).finally(() => (checking = null));
  });
}
const loginOpen = () => Boolean(loginProc) || Boolean(checking);

// ---------- one automated browser at a time ----------
let queue = Promise.resolve();
function withBrowser(fn, { headless = false } = {}) {
  const job = queue.then(async () => {
    if (loginProc) throw new Error('Close the login window first (it uses the same Chrome profile), then try again');
    if (!CHROME) throw new Error('Google Chrome is not installed');
    const { chromium } = require('playwright-core');
    // Background mode: the same normal Chrome window, just placed off-screen. To the sites it's identical
    // to the visible window (unlike real headless Chrome, which announces itself and gets flagged).
    const background = !headless && settings().browserBackground !== false;
    const ctx = await chromium.launchPersistentContext(PROFILE, {
      executablePath: CHROME,
      headless,
      viewport: { width: 1366, height: 860 },
      args: ['--no-first-run', '--no-default-browser-check', '--window-size=1366,960',
        ...(background ? ['--window-position=-32000,-32000'] : [])],
    });
    try {
      return await fn(ctx);
    } catch (e) {
      // Keep a picture of where it got stuck (data/debug/…png) so the website can show it.
      const dir = path.join(db.DATA_DIR, 'debug');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      for (const [i, pg] of ctx.pages().entries()) {
        const file = `${stamp}-${i}.png`;
        if (await pg.screenshot({ path: path.join(dir, file) }).then(() => true, () => false)) e.shot = `/media/debug/${file}`;
      }
      e.loggedOut = /logged out|log in again/i.test(e.message);
      console.error('browser-post failed:', e.message, '→ screenshots in', dir);
      throw e;
    } finally {
      await ctx.close().catch(() => {});
    }
  });
  queue = job.catch(() => {});
  return job;
}

async function checkLogin() {
  const res = await withBrowser(async (ctx) => {
    const cookies = await ctx.cookies(['https://www.youtube.com', 'https://www.instagram.com', 'https://accounts.google.com']);
    return {
      youtube: cookies.some((c) => /youtube\.com|google\.com/.test(c.domain) && ['SAPISID', '__Secure-3PAPISID', 'LOGIN_INFO'].includes(c.name)),
      instagram: cookies.some((c) => c.domain.includes('instagram.com') && c.name === 'sessionid'),
    };
  }, { headless: true });
  setLogin(res);
  return res;
}

function setLogin(patch) {
  settings().browserLogin = { ...settings().browserLogin, ...patch, checkedAt: new Date().toISOString() };
  db.save();
}

async function logout(platform) {
  await withBrowser(async (ctx) => {
    const domains = platform === 'youtube' ? [/youtube\.com$/, /google\.com$/] : [/instagram\.com$/];
    for (const domain of domains) await ctx.clearCookies({ domain });
  }, { headless: true });
  setLogin({ [platform]: false });
}

const loggedIn = (k) => Boolean(settings().browserLogin?.[k]);

// ---------- human-paced input ----------
const mousePos = new WeakMap();

// Move along a gentle curve from wherever the mouse is to a random spot inside the element.
async function moveTo(page, box) {
  const from = mousePos.get(page) || { x: rand(200, 600), y: rand(150, 400) };
  const to = { x: box.x + box.width * rand(0.3, 0.7), y: box.y + box.height * rand(0.35, 0.65) };
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const bend = Math.min(120, dist * 0.25) * (Math.random() < 0.5 ? -1 : 1);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const len = dist || 1;
  const ctrl = { x: mid.x - ((to.y - from.y) / len) * bend, y: mid.y + ((to.x - from.x) / len) * bend };
  const steps = Math.max(14, Math.min(48, Math.round(dist / 14)));
  for (let i = 1; i <= steps; i++) {
    const t0 = i / steps;
    const t = t0 < 0.5 ? 2 * t0 * t0 : 1 - (-2 * t0 + 2) ** 2 / 2; // slow start, slow finish
    const x = (1 - t) ** 2 * from.x + 2 * (1 - t) * t * ctrl.x + t * t * to.x;
    const y = (1 - t) ** 2 * from.y + 2 * (1 - t) * t * ctrl.y + t * t * to.y;
    await page.mouse.move(x, y);
    await sleep(rand(6, 16));
  }
  mousePos.set(page, to);
  return to;
}

/**
 * Move to the element, click it like a person, then confirm it worked.
 * `check` returns true once the click has had its effect.
 * Normal buttons get one retry. Final buttons (Publish, Share, Delete) pass `final: true`: they are
 * never clicked twice, because a second click could post or delete twice. They wait longer instead.
 */
async function click(page, locator, label, check, { timeout = 30000, final = false, waitMs = 6000 } = {}) {
  const el = locator.first();
  await el.waitFor({ state: 'visible', timeout });
  const attempts = final ? 1 : 2;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await el.scrollIntoViewIfNeeded().catch(() => {});
    await pause(250, 700);
    const box = await el.boundingBox();
    if (!box) throw new Error(`Couldn't find “${label}” on the page`);
    await moveTo(page, box);
    await pause(80, 260);
    await page.mouse.down();
    await sleep(rand(45, 130));
    await page.mouse.up();
    if (!check) return true;
    for (let i = 0; i < waitMs / 250; i++) {
      if (await check().catch(() => false)) return true;
      await sleep(250);
    }
    if (attempt < attempts) console.warn(`“${label}” didn't respond, trying again`);
  }
  if (final) return false; // caller decides what happened
  throw new Error(`Clicked “${label}” but nothing happened. The page may have changed; finish this one by hand.`);
}

// Type with a natural rhythm: uneven key gaps, small breaks after words and longer ones after sentences.
async function typeText(page, text) {
  let sinceBreak = 0;
  for (const ch of text) {
    if (ch === '\n') {
      await page.keyboard.press('Shift+Enter');
      await pause(300, 800);
      continue;
    }
    await page.keyboard.type(ch);
    sinceBreak++;
    if (/[.!?]/.test(ch)) await pause(280, 650);
    else if (ch === ' ') await sleep(rand(90, 260));
    else await sleep(rand(45, 150));
    if (sinceBreak > rand(35, 70)) { // a short "thinking" pause now and then
      await pause(500, 1300);
      sinceBreak = 0;
    }
  }
}

const isChecked = async (loc) => (await loc.first().getAttribute('aria-checked')) === 'true';
const textOf = (loc) => loc.first().innerText().catch(() => '');

async function visible(locator, timeout = 2500) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
}

// ---------- YouTube Studio ----------
async function uploadYouTube(file, meta, onProgress = () => {}, { dryRun = false } = {}) {
  return withBrowser(async (ctx) => {
    const page = await ctx.newPage();
    onProgress(2, 'Opening YouTube Studio…');
    await page.goto('https://studio.youtube.com', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await pause(2500, 4000);
    if (/accounts\.google\.com/.test(page.url())) {
      setLogin({ youtube: false });
      throw new Error('Logged out of YouTube. Log in again on the Login page.');
    }
    if (/create_channel|channel_switcher/.test(page.url()) || (await visible(page.getByText(/create (a|your) channel/i), 1500))) {
      throw new Error('Your Google account has no YouTube channel yet. Create one on youtube.com first.');
    }

    onProgress(4, 'Opening the upload window…');
    const create = page.locator('#create-icon, ytcp-button#create-icon, [aria-label="Create"]');
    const uploadItem = page.locator('#text-item-0, tp-yt-paper-item:has-text("Upload videos")');
    await click(page, create, 'Create', () => visible(uploadItem, 500));
    await pause();
    const fileInput = page.locator('input[type="file"]');
    await click(page, uploadItem, 'Upload videos', async () => (await fileInput.count()) > 0);
    await pause(800, 1600);
    await fileInput.first().setInputFiles(file);
    onProgress(8, 'Video selected. Filling in the details…');

    const title = page.locator('#title-textarea #textbox');
    await title.waitFor({ state: 'visible', timeout: 90000 });
    await pause(1500, 3000);
    await click(page, title, 'Title box');
    await page.keyboard.press('Control+A');
    await sleep(rand(150, 350));
    await page.keyboard.press('Backspace');
    await pause(300, 700);
    onProgress(10, 'Typing the title…');
    await typeText(page, meta.title.slice(0, 100));
    if ((await textOf(title)).trim() !== meta.title.slice(0, 100).trim()) console.warn('YouTube title differs from what was typed');

    if (meta.description) {
      await pause();
      const desc = page.locator('#description-textarea #textbox');
      await click(page, desc, 'Description box');
      onProgress(14, 'Typing the description…');
      await typeText(page, meta.description.slice(0, 4800));
    }

    // Your cover (e.g. made with Muse): the thumbnail picker takes a JPG/PNG.
    if (meta.cover && fs.existsSync(meta.cover)) {
      const thumb = page.locator('input[type="file"][accept*="image"]');
      if (await thumb.count()) {
        await pause();
        onProgress(18, 'Adding your cover image…');
        // A cover problem must never stop the post: fall back to YouTube's automatic thumbnail.
        await thumb.first().setInputFiles(meta.cover).catch((e) => console.warn('YouTube: cover not set:', e.message));
        await pause(2500, 4000);
        if (await visible(page.getByText(/verify (your )?(account|phone)|custom thumbnails? (are|is) not/i), 1500)) {
          console.warn('YouTube: custom thumbnails need a verified channel (youtube.com/verify). Posted with an automatic thumbnail.');
        }
      } else {
        console.warn('YouTube: thumbnail upload not found; posted with an automatic thumbnail');
      }
    }

    await pause();
    onProgress(30, 'Setting “Not made for kids”…');
    const notKids = page.locator('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]');
    await click(page, notKids, 'No, it’s not made for kids', () => isChecked(notKids));

    const more = page.locator('#toggle-button:has-text("Show more"), ytcp-button#toggle-button');
    if (await visible(more)) {
      await pause();
      await click(page, more, 'Show more');
    }

    // AI-generated footage: answer "Yes" to the altered/synthetic content question.
    onProgress(34, 'Marking it as AI-generated (altered content: Yes)…');
    let altered = page.locator('tp-yt-paper-radio-button[name="VIDEO_HAS_ALTERED_CONTENT_YES"]');
    if (!(await visible(altered, 4000))) {
      altered = page.locator(':is(ytkp-altered-content-select, ytcp-altered-content-select, #altered-content-container)').getByRole('radio', { name: /^Yes/i });
    }
    if (await visible(altered, 3000)) {
      await pause();
      await click(page, altered, 'Altered content: Yes', () => isChecked(altered));
    } else {
      console.warn('YouTube: “Altered content” question not found; please set it in Studio');
    }

    if (meta.tags?.length) {
      const tags = page.locator('#tags-container input, input[aria-label="Tags"]');
      if (await visible(tags, 3000)) {
        await pause();
        await click(page, tags, 'Tags box');
        onProgress(38, 'Typing tags…');
        await typeText(page, meta.tags.join(', ') + ',');
      }
    }

    // The video link appears once YouTube has assigned an ID.
    let id = null;
    for (let i = 0; i < 60 && !id; i++) {
      const href = await page.locator('ytcp-video-info a, .video-url-fadeable a').first().getAttribute('href').catch(() => null);
      id = href?.match(/(?:shorts\/|v=|youtu\.be\/)([\w-]{11})/)?.[1] || null;
      if (!id) await sleep(1000);
    }

    const dialog = page.locator('ytcp-uploads-dialog');
    for (let i = 1; i <= 3; i++) {
      await pause(900, 1800);
      onProgress(40 + i * 4, `Next (${i}/3)…`);
      const before = await textOf(dialog);
      await click(page, page.locator('#next-button'), 'Next', async () => (await textOf(dialog)) !== before);
    }

    const vis = { public: 'PUBLIC', unlisted: 'UNLISTED', private: 'PRIVATE' }[meta.privacy] || 'PUBLIC';
    const visRadio = page.locator(`tp-yt-paper-radio-button[name="${vis}"]`);
    await pause();
    onProgress(54, `Setting visibility: ${vis.toLowerCase()}…`);
    await click(page, visRadio, `Visibility: ${vis.toLowerCase()}`, () => isChecked(visRadio));

    // Closing the browser mid-upload would cancel it, so let the file finish first.
    for (let i = 0; i < 1200; i++) {
      const label = (await textOf(page.locator('ytcp-video-upload-progress .progress-label'))) || '';
      const m = label.match(/(\d+)\s?%/);
      if (/uploading/i.test(label)) onProgress(56 + Math.round((m ? +m[1] : 0) * 0.34), `Uploading the file… ${m ? m[1] + '%' : ''}`);
      else break;
      await sleep(2000);
    }
    if (dryRun) {
      onProgress(100, 'Test run finished (not published)');
      return { id, url: id && `https://www.youtube.com/watch?v=${id}`, dryRun: true };
    }

    await pause(1000, 2000);
    onProgress(92, 'Publishing…');
    const done = page.locator('#done-button');
    // After Publish, Studio shows "Video published" or "Video processing… Checks complete".
    const confirmed = () => visible(page.getByText(/video (published|processing)|checks complete|finish processing/i), 300);
    const ok = await click(page, done, 'Publish', async () => (await confirmed()) || !(await done.isVisible()), { timeout: 60000, final: true, waitMs: 45000 });
    await pause(2000, 3500);
    if (!id) id = (await findInStudio(page, meta.title))?.id || null;
    if (!ok && !id) throw new Error('Clicked Publish but couldn’t confirm it. Check YouTube Studio before trying again.');
    onProgress(100, 'Published on YouTube');
    if (!id) throw new Error('Published, but couldn’t read the video link. Paste it in by hand.');
    return { id, url: `https://www.youtube.com/watch?v=${id}` };
  });
}

// Studio's address carries the channel ID once it has loaded: /channel/UC…
async function studioChannel(page) {
  if (!/studio\.youtube\.com/.test(page.url())) await page.goto('https://studio.youtube.com', { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 25; i++) {
    const m = page.url().match(/channel\/(UC[\w-]+)/);
    if (m) return m[1];
    await sleep(1000);
  }
  throw new Error('YouTube Studio didn’t load your channel');
}

// Find a video row in Studio's Content list (Shorts first, then long videos).
async function studioRow(page, match) {
  const ch = await studioChannel(page);
  for (const tab of ['short', 'upload']) {
    await page.goto(`https://studio.youtube.com/channel/${ch}/videos/${tab}`, { waitUntil: 'domcontentloaded' });
    await page.locator('ytcp-video-row').first().waitFor({ timeout: 20000 }).catch(() => {});
    await pause(1500, 2500);
    const row = match(page.locator('ytcp-video-row'));
    if (await row.count()) return row.first();
  }
  return null;
}

async function findInStudio(page, title) {
  const row = await studioRow(page, (rows) => rows.filter({ has: page.locator('#video-title', { hasText: title }) }));
  const href = row && (await row.locator('a[href*="/video/"]').first().getAttribute('href').catch(() => null));
  const id = href?.match(/\/video\/([\w-]{11})/)?.[1];
  return id ? { id } : null;
}

// Delete forever from YouTube Studio: row → Options → Delete forever → tick "I understand" → Delete forever.
async function deleteYouTube(id, onProgress = () => {}) {
  return withBrowser(async (ctx) => {
    const page = await ctx.newPage();
    onProgress(10, 'Opening YouTube Studio…');
    await page.goto('https://studio.youtube.com', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await pause(2000, 3500);
    if (/accounts\.google\.com/.test(page.url())) {
      setLogin({ youtube: false });
      throw new Error('Logged out of YouTube. Log in again on the Login page.');
    }
    onProgress(25, 'Finding the video…');
    const row = await studioRow(page, (rows) => rows.filter({ has: page.locator(`a[href*="${id}"]`) }));
    if (!row) return { gone: true }; // already deleted
    await row.hover();
    await pause(500, 1000);
    const menu = page.locator('tp-yt-paper-item[test-id="delete"]');
    await click(page, row.locator('ytcp-icon-button[aria-label="Options"]'), 'Options', () => visible(menu, 300));
    await pause();
    const dialog = page.locator('ytcp-confirmation-dialog, tp-yt-paper-dialog:has-text("Delete forever")').filter({ visible: true });
    await click(page, menu, 'Delete forever', () => visible(dialog, 300));
    onProgress(60, 'Confirming…');
    const tick = dialog.locator('#confirm-checkbox, ytcp-checkbox-lit, [role="checkbox"]').first();
    await pause();
    await click(page, tick, 'I understand', async () =>
      (await tick.getAttribute('aria-checked')) === 'true' || (await tick.getAttribute('checked')) !== null);
    await pause(800, 1600);
    const confirm = dialog.locator('#confirm-button, ytcp-button:has-text("Delete forever"), button:has-text("Delete forever")').last();
    const ok = await click(page, confirm, 'Delete forever (confirm)', async () => !(await dialog.first().isVisible()), { final: true, waitMs: 20000 });
    await pause(2000, 3000);
    if (!ok) throw new Error('Clicked Delete but couldn’t confirm it. Check YouTube Studio.');
    onProgress(100, 'Deleted from YouTube');
    return { gone: true };
  });
}

// ---------- Instagram web (caption = description + hashtags; no title) ----------
async function uploadInstagram(file, meta, onProgress = () => {}, { dryRun = false } = {}) {
  const caption = [meta.description, (meta.tags || []).map((t) => '#' + t.replace(/\s+/g, '')).join(' ')]
    .filter(Boolean).join('\n\n').slice(0, 2200);
  return withBrowser(async (ctx) => {
    const page = await ctx.newPage();
    onProgress(2, 'Opening Instagram…');
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await pause(3000, 5000);
    if (/\/challenge|\/checkpoint/.test(page.url())) throw new Error('Instagram wants to confirm it’s you. Log in again on the Login page and complete the check.');
    if (/accounts\/login/.test(page.url()) || (await page.locator('input[name="username"]').count())) {
      setLogin({ instagram: false });
      throw new Error('Logged out of Instagram. Log in again on the Login page.');
    }
    const notNow = page.getByRole('button', { name: /^Not now$/i });
    if (await visible(notNow)) await click(page, notNow, 'Not now');


    onProgress(6, 'Opening Create → Post…');
    const createBtn = page.locator('a:has(svg[aria-label="New post"]), a:has(svg[aria-label="Create"]), div[role="button"]:has(svg[aria-label="New post"])');
    const postItem = page.getByText(/^Post$/).filter({ visible: true });
    const selectBtn = page.getByRole('button', { name: /select from computer/i });
    await pause();
    await click(page, createBtn, 'Create', async () => (await visible(postItem, 300)) || (await visible(selectBtn, 300)));
    if (await visible(postItem, 1500)) {
      await pause(400, 900);
      await click(page, postItem, 'Post', () => visible(selectBtn, 300));
    }

    await pause();
    const fileInput = page.locator('input[type="file"]');
    await fileInput.first().waitFor({ state: 'attached', timeout: 20000 });
    await fileInput.first().setInputFiles(file);
    onProgress(15, 'Video selected…');

    const ok = page.getByRole('button', { name: /^OK$/ });
    if (await visible(ok, 6000)) { // "Video posts are now shared as reels"
      await pause(500, 1200);
      await click(page, ok, 'OK');
    }

    // Keep the original framing instead of Instagram's default square crop.
    const cropBtn = page.locator('button:has(svg[aria-label="Select crop"]), div[role="button"]:has(svg[aria-label="Select crop"])');
    const original = page.getByText(/^Original$/).filter({ visible: true });
    if (await visible(cropBtn, 10000)) {
      await pause();
      await click(page, cropBtn, 'Crop', () => visible(original, 300));
      await pause(400, 900);
      await click(page, original, 'Original size');
    }

    const dlg = page.locator('div[role="dialog"]').last();
    const next = page.getByRole('button', { name: 'Next', exact: true });
    for (const step of ['crop', 'edit']) {
      // Edit step: "Cover photo → Select from computer" takes your cover image.
      if (step === 'edit' && meta.cover && fs.existsSync(meta.cover)) {
        const coverInput = dlg.locator('input[type="file"][accept*="image"]');
        if (await coverInput.count()) {
          await pause();
          onProgress(26, 'Adding your cover image…');
          await coverInput.first().setInputFiles(meta.cover).catch((e) => console.warn('Instagram: cover not set:', e.message));
          await pause(2500, 4000);
        } else {
          console.warn('Instagram: cover picker not found; posted with the first frame as cover');
        }
      }
      await pause(1000, 2200);
      onProgress(step === 'crop' ? 22 : 30, 'Next…');
      const before = await textOf(dlg);
      await click(page, next, 'Next', async () => (await textOf(dlg)) !== before);
    }

    // The caption box has been called "Write a caption…" and "Add a caption…"; match the editable box itself.
    const box = dlg.locator('div[contenteditable="true"][role="textbox"], div[contenteditable="true"][aria-label*="caption" i]');
    await box.first().waitFor({ state: 'visible', timeout: 30000 });
    await pause();
    await click(page, box, 'Caption box');
    // The post window shows only *your* avatar ("<username>'s profile picture"); the home feed shows other accounts too.
    const alt = await dlg.locator('img[alt$="profile picture" i]').first().getAttribute('alt').catch(() => null);
    const username = alt?.replace(/'s profile picture$/i, '').trim() || null;
    if (caption) {
      onProgress(35, 'Typing the caption…');
      await typeText(page, caption);
      const typed = (await textOf(box)).replace(/\s+/g, ' ');
      if (!typed.includes(caption.slice(0, 20).replace(/\s+/g, ' ').trim())) throw new Error('The caption didn’t go in properly. Nothing was posted.');
    }
    onProgress(60, 'Caption done…');

    // Instagram asks creators to label realistic AI video, the same as YouTube's "altered content" question.
    const aiText = dlg.getByText('Add AI label', { exact: true });
    if (await visible(aiText, 4000)) {
      const sw = await nearestSwitch(dlg, aiText);
      if (sw && !(await switchOn(sw))) {
        await pause();
        onProgress(65, 'Turning on the AI label…');
        await click(page, sw, 'Add AI label', () => switchOn(sw));
      }
    } else {
      console.warn('Instagram: “Add AI label” switch not found');
    }

    if (dryRun) {
      onProgress(100, 'Test run finished (not shared)');
      return { id: null, url: null, dryRun: true };
    }

    await pause(1200, 2500);
    onProgress(75, 'Sharing…');
    const share = dlg.getByRole('button', { name: 'Share', exact: true }).or(dlg.getByText('Share', { exact: true }));
    const shared = page.getByText(/(reel|post) has been shared|reel shared|your reel has been shared/i);
    const started = await click(page, share, 'Share', () => visible(page.getByText(/sharing|has been shared|reel shared/i), 300), { final: true, waitMs: 20000 });
    if (!started) throw new Error('Clicked Share but Instagram didn’t react. Check your profile before trying again.');
    await shared.first().waitFor({ timeout: 10 * 60 * 1000 });
    onProgress(92, 'Shared! Finding the link…');

    let url = null;
    if (username) {
      await pause(2000, 3500);
      await page.goto(`https://www.instagram.com/${encodeURIComponent(username)}/reels/`, { waitUntil: 'domcontentloaded' });
      await pause(3000, 4500);
      const href = await page.locator('a[href*="/reel/"]').first().getAttribute('href').catch(() => null);
      if (href) url = new URL(href, 'https://www.instagram.com').href;
    }
    onProgress(100, 'Posted on Instagram');
    const code = url?.match(/\/reel\/([\w-]+)/)?.[1];
    return { id: code ? `web:${code}` : null, url: url || 'https://www.instagram.com/' };
  });
}

// The toggle on the same row as a label (closest switch vertically).
async function nearestSwitch(scope, labelLoc) {
  const lb = await labelLoc.first().boundingBox();
  if (!lb) return null;
  const sws = scope.locator('[role="switch"], input[type="checkbox"]');
  let best = null, bestD = Infinity;
  for (let i = 0; i < (await sws.count()); i++) {
    const b = await sws.nth(i).boundingBox();
    if (!b || b.width < 8) continue;
    const d = Math.abs(b.y + b.height / 2 - (lb.y + lb.height / 2));
    if (d < bestD) { best = sws.nth(i); bestD = d; }
  }
  return bestD < 30 ? best : null;
}
const switchOn = (sw) => sw.evaluate((e) => e.getAttribute('aria-checked') === 'true' || e.checked === true);

// Delete a Reel: open it → ⋯ More options → Delete → Delete (confirm).
async function deleteInstagram(url, onProgress = () => {}) {
  return withBrowser(async (ctx) => {
    const page = await ctx.newPage();
    onProgress(10, 'Opening the Reel…');
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await pause(3000, 4500);
    if (/accounts\/login/.test(page.url())) {
      setLogin({ instagram: false });
      throw new Error('Logged out of Instagram. Log in again on the Login page.');
    }
    if (await visible(page.getByText(/page isn.t available|content isn.t available/i), 1500)) return { gone: true };
    const more = page.locator('div[role="button"]:has(svg[aria-label="More options"]), button:has(svg[aria-label="More options"])');
    const del = page.getByRole('button', { name: /^Delete$/ });
    await click(page, more, 'More options', () => visible(del, 300));
    await pause();
    onProgress(50, 'Deleting…');
    await click(page, del, 'Delete', async () => (await del.count()) > 0 && visible(page.getByText(/delete (reel|post)\?/i), 300));
    await pause(800, 1500);
    const confirm = page.getByRole('dialog').getByRole('button', { name: /^Delete$/ }).last();
    const ok = await click(page, confirm, 'Delete (confirm)', async () => !(await visible(page.getByText(/delete (reel|post)\?/i), 200)), { final: true, waitMs: 20000 });
    await pause(2000, 3000);
    if (!ok) throw new Error('Clicked Delete but couldn’t confirm it. Check your Instagram profile.');
    onProgress(100, 'Deleted from Instagram');
    return { gone: true };
  });
}

// ---------- Instagram stats without the Meta API ----------
// Read-only: open each Reel → "View insights" and the profile, and read the numbers off the page. Nothing is clicked
// that changes anything. Runs every few hours at most, in the same off-screen Chrome as posting.
const num = (t) => {
  const m = String(t).trim().replace(/,/g, '').match(/^([\d.]+)\s*([KkMm]?)$/);
  if (!m) return null;
  return Math.round(parseFloat(m[1]) * (/k/i.test(m[2]) ? 1e3 : /m/i.test(m[2]) ? 1e6 : 1));
};
function parseInsights(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const val = (re) => {
    for (let i = lines.length - 2; i >= 0; i--) {
      if (re.test(lines[i]) && (/^--$/.test(lines[i + 1]) || num(lines[i + 1]) != null)) return num(lines[i + 1]);
    }
    return null;
  };
  return {
    views: val(/^views$/i), reach: val(/^(viewers|accounts reached|reach)$/i),
    likes: val(/^likes$/i), comments: val(/^comments$/i), saves: val(/^saves$/i), shares: val(/^shares$/i),
    interactions: val(/^interactions$/i), follows: val(/^follows$/i), profileActivity: val(/^profile activity$/i),
  };
}

async function statsInstagram(items) {
  return withBrowser(async (ctx) => {
    const page = await ctx.newPage();
    const videos = {};
    let followers = null, user = null;
    for (const it of items) {
      await page.goto(it.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await pause(3000, 4500);
      if (/accounts\/login/.test(page.url())) { setLogin({ instagram: false }); throw new Error('Logged out of Instagram. Log in again on the Login page.'); }
      if (/\/challenge|\/checkpoint/.test(page.url())) throw new Error('Instagram wants to confirm it’s you. Log in again on the Login page.');
      user = user || (it.url.match(/instagram\.com\/([^/]+)\/(reel|p)\//) || [])[1];
      if (await visible(page.getByText(/page isn.t available|content isn.t available/i), 1500)) { videos[it.key] = { gone: true }; continue; }
      const link = page.getByText(/^View insights$/i).filter({ visible: true });
      if (!(await visible(link, 6000))) continue; // not a professional account, or not your post
      await click(page, link, 'View insights', async () => /\/insights\//.test(page.url()) || (await visible(page.getByText(/^Interactions$/i), 300)));
      await pause(2500, 4000);
      videos[it.key] = parseInsights(await page.locator('body').innerText());
      await pause(1200, 2500);
    }
    if (user) {
      await page.goto(`https://www.instagram.com/${user}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await pause(2500, 4000);
      const head = await page.locator('header').first().innerText().catch(() => '');
      const m = head.replace(/\n/g, ' ').match(/([\d.,]+\s*[KkMm]?)\s+followers/i);
      if (m) followers = num(m[1]);
    }
    return { videos, followers };
  });
}

// Safe check: log-in state + the upload window opens. No file is chosen, so nothing is created or posted.
async function test(platform) {
  return withBrowser(async (ctx) => {
    const page = await ctx.newPage();
    if (platform === 'youtube') {
      await page.goto('https://studio.youtube.com', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await pause(2500, 3500);
      if (/accounts\.google\.com/.test(page.url())) {
        setLogin({ youtube: false });
        throw new Error('Logged out of YouTube. Log in again on the Login page.');
      }
      const create = page.locator('#create-icon, ytcp-button#create-icon, [aria-label="Create"]');
      const uploadItem = page.locator('#text-item-0, tp-yt-paper-item:has-text("Upload videos")');
      await click(page, create, 'Create', () => visible(uploadItem, 500));
      await pause();
      await click(page, uploadItem, 'Upload videos', async () => (await page.locator('input[type="file"]').count()) > 0);
    } else {
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await pause(3000, 4500);
      if (/\/challenge|\/checkpoint/.test(page.url())) throw new Error('Instagram wants to confirm it’s you. Log in again on the Login page and complete the check.');
      if (/accounts\/login/.test(page.url()) || (await page.locator('input[name="username"]').count())) {
        setLogin({ instagram: false });
        throw new Error('Logged out of Instagram. Log in again on the Login page.');
      }
      const notNow = page.getByRole('button', { name: /^Not now$/i });
      if (await visible(notNow)) await click(page, notNow, 'Not now');
      const createBtn = page.locator('a:has(svg[aria-label="New post"]), a:has(svg[aria-label="Create"]), div[role="button"]:has(svg[aria-label="New post"])');
      const postItem = page.getByText(/^Post$/).filter({ visible: true });
      const selectBtn = page.getByRole('button', { name: /select from computer/i });
      await click(page, createBtn, 'Create', async () => (await visible(postItem, 300)) || (await visible(selectBtn, 300)));
      if (await visible(postItem, 1500)) await click(page, postItem, 'Post', () => visible(selectBtn, 300));
    }
    await pause(800, 1500);
    return { ok: true };
  });
}

module.exports = {
  test,
  available: Boolean(CHROME),
  openLogin,
  loginOpen,
  checkLogin,
  logout,
  loggedIn,
  youtube: { connected: () => loggedIn('youtube'), upload: uploadYouTube, remove: (r, cb) => deleteYouTube(r.id, cb) },
  instagram: { connected: () => loggedIn('instagram'), upload: uploadInstagram, remove: (r, cb) => deleteInstagram(r.url, cb), stats: statsInstagram },
  parseInsights,
};
