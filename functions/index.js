// Med Right Group Marketing Portal — server function (needs the Firebase Blaze plan).
// Lets a Super Admin set the password of any portal user. Deploy: see SETUP.md, step 3.
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');

initializeApp();

exports.setUserPassword = onCall({ region: 'us-central1' }, async req => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Sign in again, then try once more.');
  const me = await getFirestore().doc('users/' + req.auth.uid).get();
  if (!me.exists || me.get('role') !== 'super') throw new HttpsError('permission-denied', 'Only Super Admins can set passwords.');

  const { uid, email, password } = req.data || {};
  const pw = typeof password === 'string' ? password.trim() : '';
  if (pw.length < 6) throw new HttpsError('invalid-argument', 'Password must be at least 6 characters.');

  let target;
  try {
    target = uid ? await getAuth().getUser(String(uid)) : await getAuth().getUserByEmail(String(email || '').trim().toLowerCase());
  } catch (e) {
    throw new HttpsError('not-found', 'This user has no sign-in account.');
  }
  await getAuth().updateUser(target.uid, { password: pw });
  return { uid: target.uid };
});
