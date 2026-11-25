// Med Right Group Marketing Portal — data backend.
// Uses Firebase when firebase-config.js is filled in; otherwise a local demo mode (browser storage).
const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';

export const SEED_FILES = [
  { id: 'f-audit', title: 'Internal Audit Presentation', titleAr: '', desc: 'Foundations, governance and how Internal Audit works with every department.', lang: 'English', company: 'group', src: 'presentations/internal-audit.html', thumb: 'presentations/thumbs/internal-audit.jpg', addedAt: '2026-11-25' },
  { id: 'f-aml', title: 'Compliance, Governance & AML', titleAr: 'الالتزام والحوكمة ومكافحة غسل الأموال', desc: 'Compliance, governance and anti-money-laundering awareness for employees.', lang: 'Arabic', company: 'group', src: 'presentations/mkt-mright.html', thumb: 'presentations/thumbs/mkt-mright.jpg', addedAt: '2026-11-25' }
];

export async function createBackend() {
  let cfg = null;
  try { cfg = (await import('./firebase-config.js')).default; } catch (e) {}
  if (cfg && cfg.apiKey && cfg.projectId) return firebaseBackend(cfg);
  return localBackend();
}

const today = () => new Date().toISOString().slice(0, 10);
const byDate = (a, b) => (b.addedAt || '').localeCompare(a.addedAt || '');

/* ---------------- Firebase ---------------- */
async function firebaseBackend(cfg) {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(FB + 'firebase-app.js'), import(FB + 'firebase-auth.js'), import(FB + 'firebase-firestore.js')
  ]);
  const app = initializeApp(cfg);
  const auth = A.getAuth(app), db = F.getFirestore(app);
  // Files are gzip-compressed and stored in Firestore as ~900 KB chunks (works on the free Spark plan).
  const CHUNK = 900 * 1024;
  const gzip = async blob => new Uint8Array(await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  const gunzip = async bytes => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  const cache = {};
  let secAuth = null;
  const second = () => (secAuth = secAuth || A.getAuth(initializeApp(cfg, 'secondary')));
  const BOOT = (cfg.superAdminEmail || 'abdulrahman.elqolally@med-right.com').toLowerCase();
  let cb = () => {}, me = null, users = [], files = [], authError = '';
  let meUnsub = null, listUnsubs = [], listKey = '';
  const emit = () => cb({ mode: 'firebase', me, users, files, authError });
  const clearLists = () => { listUnsubs.forEach(u => u()); listUnsubs = []; listKey = ''; };
  const fail = msg => { authError = msg; me = null; users = []; files = []; clearLists(); emit(); A.signOut(auth); };

  function subscribeLists() {
    const key = me.id + ':' + me.role;
    if (key === listKey) return;
    clearLists(); listKey = key;
    const onFiles = q => F.onSnapshot(q, s => { files = s.docs.map(d => ({ id: d.id, ...d.data() })).sort(byDate); emit(); }, e => console.error(e));
    if (me.role === 'super') {
      listUnsubs.push(onFiles(F.collection(db, 'files')));
      listUnsubs.push(F.onSnapshot(F.collection(db, 'users'), s => { users = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); emit(); }, e => console.error(e)));
    } else {
      users = [me];
      listUnsubs.push(onFiles(F.query(F.collection(db, 'files'), F.where('access', 'array-contains', me.id))));
    }
  }

  async function bootstrap(user, ref) {
    await F.setDoc(ref, { name: 'Abdulrahman', email: user.email.toLowerCase(), dept: 'Marketing Department', role: 'super' });
    const existing = await F.getDocs(F.query(F.collection(db, 'files'), F.limit(1)));
    if (existing.empty) for (const f of SEED_FILES) { const { id, ...rest } = f; await F.setDoc(F.doc(db, 'files', id), { ...rest, access: [] }); }
  }

  async function onUser(user) {
    if (meUnsub) { meUnsub(); meUnsub = null; }
    clearLists();
    if (!user) { me = null; users = []; files = []; emit(); return; }
    const ref = F.doc(db, 'users', user.uid);
    try {
      const snap = await F.getDoc(ref);
      if (!snap.exists()) {
        if ((user.email || '').toLowerCase() === BOOT) await bootstrap(user, ref);
        else return fail('This account does not have access. Contact the Marketing Department.');
      }
    } catch (e) { console.error(e); return fail('Could not load your account. Check the Firestore rules.'); }
    meUnsub = F.onSnapshot(ref, s => {
      if (!s.exists()) return fail('Your access has been removed. Contact the Marketing Department.');
      me = { id: s.id, ...s.data() }; authError = '';
      subscribeLists(); emit();
    });
  }

  const authMsg = e => ({
    'auth/invalid-credential': 'Email or password is incorrect.', 'auth/wrong-password': 'Email or password is incorrect.', 'auth/user-not-found': 'Email or password is incorrect.', 'auth/invalid-email': 'Enter a valid email address.',
    'auth/too-many-requests': 'Too many attempts. Try again in a few minutes.', 'auth/network-request-failed': 'No connection. Check your internet and try again.',
    'auth/email-already-in-use': 'This email already has an account. If it belonged to a deleted user, remove it in Firebase Console › Authentication first.', 'auth/weak-password': 'Password must be at least 6 characters.'
  }[e && e.code] || (e && e.message) || 'Something went wrong.');
  const wrap = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); throw new Error(authMsg(e)); } };

  async function syncAccess(uid, role, fileIds) {
    const b = F.writeBatch(db);
    for (const f of files) {
      const has = (f.access || []).includes(uid), want = role === 'user' && fileIds.includes(f.id);
      if (has && !want) b.update(F.doc(db, 'files', f.id), { access: F.arrayRemove(uid) });
      if (!has && want) b.update(F.doc(db, 'files', f.id), { access: F.arrayUnion(uid) });
    }
    await b.commit();
  }

  return {
    mode: 'firebase',
    async start(fn) { cb = fn; await new Promise(res => { let first = true; A.onAuthStateChanged(auth, async u => { await onUser(u); if (first) { first = false; res(); } }); }); emit(); },
    login: wrap(async (email, pw) => { authError = ''; await A.signInWithEmailAndPassword(auth, email, pw); }),
    logout: () => A.signOut(auth),
    resetPassword: wrap(email => A.sendPasswordResetEmail(auth, email)),
    canSetPasswords: false,
    createUser: wrap(async ({ name, email, dept, role, pw, fileIds }) => {
      const cred = await A.createUserWithEmailAndPassword(second(), email, pw);
      const uid = cred.user.uid; await A.signOut(second());
      await F.setDoc(F.doc(db, 'users', uid), { name, email, dept, role });
      await syncAccess(uid, role, fileIds);
    }),
    updateUser: wrap(async (id, { name, dept, role, fileIds }) => { await F.updateDoc(F.doc(db, 'users', id), { name, dept, role }); await syncAccess(id, role, fileIds); }),
    deleteUser: wrap(async id => { await syncAccess(id, 'user', []); await F.deleteDoc(F.doc(db, 'users', id)); }),
    setFileAccess: wrap((fid, uids) => F.updateDoc(F.doc(db, 'files', fid), { access: uids })),
    uploadFile: wrap(async (file, meta) => {
      if (file.size > 40 * 1024 * 1024) throw new Error('File is too large (max 40 MB).');
      const ref = F.doc(F.collection(db, 'files'));
      const bytes = await gzip(file);
      const n = Math.ceil(bytes.length / CHUNK);
      for (let i = 0; i < n; i++) await F.setDoc(F.doc(db, 'files', ref.id, 'chunks', String(i).padStart(3, '0')), { data: F.Bytes.fromUint8Array(bytes.subarray(i * CHUNK, (i + 1) * CHUNK)) });
      await F.setDoc(ref, { ...meta, chunks: n, size: file.size, src: null, thumb: null, addedAt: today() });
    }),
    deleteFile: wrap(async f => {
      await F.deleteDoc(F.doc(db, 'files', f.id));
      for (let i = 0; i < (f.chunks || 0); i++) { try { await F.deleteDoc(F.doc(db, 'files', f.id, 'chunks', String(i).padStart(3, '0'))); } catch (e) {} }
    }),
    fileUrl: async f => {
      if (f.src) return f.src;
      if (cache[f.id]) return cache[f.id];
      const parts = [];
      for (let i = 0; i < (f.chunks || 0); i++) { const s = await F.getDoc(F.doc(db, 'files', f.id, 'chunks', String(i).padStart(3, '0'))); parts.push(s.data().data.toUint8Array()); }
      const all = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
      const html = await gunzip(all);
      return (cache[f.id] = URL.createObjectURL(new Blob([html], { type: 'text/html' })));
    },
    reset: null
  };
}

/* ---------------- Local demo ---------------- */
const SEED_USERS = [
  { id: 'u1', name: 'Abdulrahman', email: 'marketing@med-right.com', dept: 'Marketing Department', role: 'super', pw: 'MedRight@2026' },
  { id: 'u2', name: 'Internal Audit Team', email: 'audit@med-right.com', dept: 'Internal Audit', role: 'user', pw: 'Welcome@2026' },
  { id: 'u3', name: 'Compliance Team', email: 'compliance@med-right.com', dept: 'Compliance', role: 'user', pw: 'Welcome@2026' },
  { id: 'u4', name: 'HR Team', email: 'hr@med-right.com', dept: 'Human Resources', role: 'user', pw: 'Welcome@2026' }
];
const SEED_ACCESS = { 'f-audit': ['u2', 'u3'], 'f-aml': ['u2', 'u3', 'u4'] };
async function sha(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mrp:' + s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
async function seed() { const users = []; for (const { pw, ...u } of SEED_USERS) users.push({ ...u, pw: await sha(pw) }); return { users, files: SEED_FILES.map(f => ({ ...f, access: [...SEED_ACCESS[f.id]] })) }; }
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('mrp_files', 1); r.onupgradeneeded = () => r.result.createObjectStore('f'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function idbPut(k, v) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction('f', 'readwrite'); t.objectStore('f').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); }
async function idbGet(k) { const db = await idb(); return new Promise((res, rej) => { const q = db.transaction('f').objectStore('f').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function idbDel(k) { const db = await idb(); return new Promise(res => { const t = db.transaction('f', 'readwrite'); t.objectStore('f').delete(k); t.oncomplete = res; }); }

function localBackend() {
  const KEY = 'mrp_portal_v2', SKEY = KEY + '_session';
  let data = null, uid = null, cb = () => {};
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {} };
  const emit = () => {
    const me = data.users.find(u => u.id === uid) || null;
    const files = !me ? [] : me.role === 'super' ? data.files : data.files.filter(f => (f.access || []).includes(me.id));
    cb({ mode: 'local', me, users: me && me.role === 'super' ? data.users : me ? [me] : [], files, authError: '' });
  };
  const applyAccess = (id, role, fileIds) => { data.files = data.files.map(f => { const a = (f.access || []).filter(x => x !== id); if (role === 'user' && fileIds.includes(f.id)) a.push(id); return { ...f, access: a }; }); };
  const taken = (email, except) => data.users.some(u => u.email.toLowerCase() === email.toLowerCase() && u.id !== except);
  return {
    mode: 'local',
    async start(fn) {
      cb = fn;
      try { data = JSON.parse(localStorage.getItem(KEY)); uid = localStorage.getItem(SKEY); } catch (e) {}
      if (!data || !data.users) { data = await seed(); persist(); }
      data.users = data.users.map(u => u.dept === 'Marketing Unit' ? { ...u, dept: 'Marketing Department' } : u);
      data.files = data.files.map(f => f.access ? f : { ...f, access: Array.isArray(f.shared) ? f.shared : [] });
      if (!data.users.find(u => u.id === uid)) uid = null;
      emit();
    },
    async login(email, pw) {
      const u = data.users.find(x => x.email.toLowerCase() === email.toLowerCase());
      if (!u || u.pw !== await sha(pw)) throw new Error('Email or password is incorrect.');
      uid = u.id; try { localStorage.setItem(SKEY, uid); } catch (e) {} emit();
    },
    async logout() { uid = null; try { localStorage.removeItem(SKEY); } catch (e) {} emit(); },
    async resetPassword() { throw new Error('Contact the Marketing Department to reset your password.'); },
    canSetPasswords: true,
    async createUser({ name, email, dept, role, pw, fileIds }) {
      if (taken(email)) throw new Error('A user with this email already exists.');
      const id = 'u' + Date.now(); data.users.push({ id, name, email, dept, role, pw: await sha(pw) });
      applyAccess(id, role, fileIds); persist(); emit();
    },
    async updateUser(id, { name, email, dept, role, pw, fileIds }) {
      if (email && taken(email, id)) throw new Error('A user with this email already exists.');
      const hash = pw ? await sha(pw) : null;
      data.users = data.users.map(u => u.id === id ? { ...u, name, dept, role, email: email || u.email, pw: hash || u.pw } : u);
      applyAccess(id, role, fileIds); persist(); emit();
    },
    async deleteUser(id) { data.users = data.users.filter(u => u.id !== id); applyAccess(id, 'user', []); persist(); emit(); },
    async setFileAccess(fid, uids) { data.files = data.files.map(f => f.id === fid ? { ...f, access: [...uids] } : f); persist(); emit(); },
    async uploadFile(file, meta) {
      const id = 'f-' + Date.now();
      try { await idbPut(id, file); } catch (e) { throw new Error('Could not store the file in this browser.'); }
      data.files = [{ ...meta, id, src: null, thumb: null, addedAt: today() }, ...data.files]; persist(); emit();
    },
    async deleteFile(f) { if (!f.src) idbDel(f.id); data.files = data.files.filter(x => x.id !== f.id); persist(); emit(); },
    async fileUrl(f) { if (f.src) return f.src; const blob = await idbGet(f.id); if (!blob) throw new Error('missing'); return URL.createObjectURL(new Blob([blob], { type: 'text/html' })); },
    async reset() { data = await seed(); persist(); if (!data.users.find(u => u.id === uid)) uid = null; emit(); }
  };
}
