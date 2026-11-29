// Tiny JSON-file store. Single user, single process — no database needed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const EMPTY = { projects: [], settings: {}, tokens: {}, channel: {} };

function load() {
  try {
    return { ...EMPTY, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
  } catch {
    return structuredClone(EMPTY);
  }
}

let state = load();

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

const id = () => crypto.randomBytes(6).toString('hex');

module.exports = {
  DATA_DIR,
  id,
  get: () => state,
  save,
  project: (pid) => state.projects.find((p) => p.id === pid),
  update(pid, patch) {
    const p = state.projects.find((x) => x.id === pid);
    if (!p) return null;
    Object.assign(p, patch, { updatedAt: new Date().toISOString() });
    save();
    return p;
  },
};
