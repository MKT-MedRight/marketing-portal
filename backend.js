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
  // A second, in-memory Auth instance creates accounts without signing the Super Admin out.
  let secAuth = null;
  const second = () => (secAuth = secAuth || A.initializeAuth(initializeApp(cfg, 'secondary'), { persistence: A.inMemoryPersistence }));
  // An invite holds a new user's profile and access until their first sign-in. It lets an account
  // that exists in Authentication without a portal profile (made in Firebase Console, re-added after
  // being deleted, or left half-made by a failed save) finish setting itself up.
  const inviteRef = email => F.doc(db, 'invites', (email || '').toLowerCase());
  // Free-plan password management: the browser can't set another user's password directly, so the
  // portal keeps each user's current password (readable by Super Admins only) and changes it by
  // signing in as that user on the second Auth instance.
  const secretRef = uid => F.doc(db, 'secrets', uid);
  const noPw = () => Object.assign(new Error('This user’s current password isn’t saved in the portal yet. Type the password they use now in “Their current password” below, then save again. You only need to do this once. If nobody knows it, delete the user here, delete their email in Firebase Console › Authentication › Users, then create them again.'), { code: 'no-saved-pw' });
  async function setOtherPassword(uid, email, next, oldPw) {
    const snap = await F.getDoc(secretRef(uid));
    const saved = snap.exists() && snap.data().pw;
    const current = saved || oldPw;
    if (!current) throw noPw();
    const s = second();
    try { await A.signInWithEmailAndPassword(s, email, current); }
    catch (e) {
      console.error(e);
      if (e && e.code === 'auth/too-many-requests') throw new Error(authMsg(e));
      if (!saved) throw Object.assign(new Error('That isn’t this user’s current password. Check it and try again.'), { code: 'no-saved-pw' });
      throw noPw();
    }
    try { await A.updatePassword(s.currentUser, next); }
    finally { try { await A.signOut(s); } catch (e) {} }
    await F.setDoc(secretRef(uid), { pw: next, updatedAt: today() });
  }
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
      listUnsubs.push(F.onSnapshot(F.collection(db, 'users'), s => { users = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || '')); emit(); }, e => console.error(e)));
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

  async function claimInvite(user, ref) {
    const email = (user.email || '').toLowerCase();
    const inv = await F.getDoc(inviteRef(email));
    if (!inv.exists()) return false;
    const { name, dept, role, fileIds } = inv.data();
    if (role === 'user') for (const fid of fileIds || []) {
      try { await F.updateDoc(F.doc(db, 'files', fid), { access: F.arrayUnion(user.uid) }); } catch (e) { console.warn('Could not add access to ' + fid, e); }
    }
    await F.setDoc(ref, { name, email, dept, role });
    try { await F.deleteDoc(inviteRef(email)); } catch (e) {}
    return true;
  }

  const loadMsg = e => e && e.code === 'permission-denied'
    ? 'The portal could not read your account. Ask the Marketing Department to publish the latest Firestore rules.'
    : 'Could not load your account. Check your connection and try again.';

  async function onUser(user) {
    if (meUnsub) { meUnsub(); meUnsub = null; }
    clearLists();
    if (!user) { me = null; users = []; files = []; emit(); return; }
    const ref = F.doc(db, 'users', user.uid);
    try {
      const snap = await F.getDoc(ref);
      if (!snap.exists()) {
        if ((user.email || '').toLowerCase() === BOOT) await bootstrap(user, ref);
        else if (!(await claimInvite(user, ref))) return fail('This account does not have access. Contact the Marketing Department.');
      }
    } catch (e) { console.error(e); return fail(loadMsg(e)); }
    meUnsub = F.onSnapshot(ref, s => {
      if (!s.exists()) return fail('Your access has been removed. Contact the Marketing Department.');
      me = { id: s.id, ...s.data() }; authError = '';
      subscribeLists(); emit();
    }, e => { console.error(e); fail(loadMsg(e)); });
  }

  const authMsg = e => ({
    'auth/invalid-credential': 'Email or password is incorrect.', 'auth/requires-recent-login': 'For security, sign out and sign in again, then change your password.', 'auth/wrong-password': 'Email or password is incorrect.', 'auth/user-not-found': 'Email or password is incorrect.', 'auth/invalid-email': 'Enter a valid email address.',
    'auth/too-many-requests': 'Too many attempts. Try again in a few minutes.', 'auth/network-request-failed': 'No connection. Check your internet and try again.',
    'auth/email-already-in-use': 'This email already has an account.', 'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/password-does-not-meet-requirements': 'This password does not meet the password rules set in Firebase. Use a longer password with letters, numbers and a symbol.',
    'auth/user-disabled': 'This account has been turned off. Contact the Marketing Department.',
    'auth/operation-not-allowed': 'Email and password sign-in is turned off. Turn it on in Firebase Console › Authentication › Sign-in method.',
    'permission-denied': 'The portal’s security rules blocked this. Publish the latest firestore.rules in Firebase Console › Firestore › Rules.',
    'unavailable': 'No connection. Check your internet and try again.'
  }[e && e.code] || (e && e.message) || 'Something went wrong.');
  const wrap = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); throw Object.assign(new Error(authMsg(e)), { code: e && e.code }); } };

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
    changeMyPassword: async (current, next) => {
      const u = auth.currentUser;
      if (!u) throw new Error('Sign in again, then change your password.');
      try { await A.reauthenticateWithCredential(u, A.EmailAuthProvider.credential(u.email, current)); }
      catch (e) { console.error(e); throw new Error(['auth/invalid-credential', 'auth/wrong-password'].includes(e && e.code) ? 'Your current password is incorrect.' : authMsg(e)); }
      try { await A.updatePassword(u, next); } catch (e) { console.error(e); throw new Error(authMsg(e)); }
      if (me && me.role === 'super') { try { await F.setDoc(secretRef(u.uid), { pw: next, updatedAt: today() }); } catch (e) { console.error(e); } }
    },
    canSetPasswords: true,
    createUser: wrap(async ({ name, email, dept, role, pw, oldPw, fileIds }) => {
      email = email.trim().toLowerCase();
      if (users.some(u => (u.email || '').toLowerCase() === email)) throw new Error('A user with this email already exists.');
      // Save the invite first: if a later step fails, the user still finishes setting up at first sign-in.
      await F.setDoc(inviteRef(email), { name, email, dept, role, fileIds: role === 'user' ? fileIds : [], createdAt: today() });
      let cred;
      try { cred = await A.createUserWithEmailAndPassword(second(), email, pw); }
      catch (e) {
        if (e && e.code === 'auth/email-already-in-use') {
          // The sign-in account exists already (made in Firebase Console, or a deleted user added back).
          // With its current password, sign in as it and set the new one. The invite stays meanwhile,
          // so the user can still sign in with their existing password.
          const s = second();
          if (!oldPw) throw Object.assign(new Error(email + ' already has a sign-in account. Type the password it uses now in “Their current password” below, then select Create user again. If nobody knows it, delete this email in Firebase Console › Authentication › Users, then create the user again.'), { code: 'no-saved-pw' });
          try { cred = await A.signInWithEmailAndPassword(s, email, oldPw); }
          catch (e2) {
            console.error(e2);
            if (e2 && e2.code === 'auth/too-many-requests') throw e2;
            throw Object.assign(new Error('That isn’t this account’s current password. Check it and try again.'), { code: 'no-saved-pw' });
          }
          await A.updatePassword(cred.user, pw);
        } else {
          try { await F.deleteDoc(inviteRef(email)); } catch (e2) {}
          throw e;
        }
      }
      const uid = cred.user.uid;
      try { await A.signOut(second()); } catch (e) {}
      await F.setDoc(F.doc(db, 'users', uid), { name, email, dept, role });
      await F.setDoc(secretRef(uid), { pw, updatedAt: today() });
      await syncAccess(uid, role, fileIds);
      try { await F.deleteDoc(inviteRef(email)); } catch (e) {}
      return { existing: false };
    }),
    updateUser: wrap(async (id, { name, dept, role, pw, oldPw, fileIds }) => {
      if (pw) { const u = users.find(x => x.id === id); await setOtherPassword(id, u ? u.email : '', pw, oldPw); }
      await F.updateDoc(F.doc(db, 'users', id), { name, dept, role });
      await syncAccess(id, role, fileIds);
    }),
    deleteUser: wrap(async id => {
      const u = users.find(x => x.id === id);
      await syncAccess(id, 'user', []);
      await F.deleteDoc(F.doc(db, 'users', id));
      try { await F.deleteDoc(secretRef(id)); } catch (e) {}
      if (u && u.email) { try { await F.deleteDoc(inviteRef(u.email)); } catch (e) {} }
    }),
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
    async changeMyPassword(current, next) {
      const u = data.users.find(x => x.id === uid);
      if (!u) throw new Error('Sign in again, then change your password.');
      if (u.pw !== await sha(current)) throw new Error('Your current password is incorrect.');
      const hash = await sha(next);
      data.users = data.users.map(x => x.id === uid ? { ...x, pw: hash } : x); persist();
    },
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
