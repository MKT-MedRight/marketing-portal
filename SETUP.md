# Med Right Group Marketing Portal — Firebase + GitHub Pages setup

Time needed: about 20 minutes. You need a Google account and a GitHub account.

## 1. Create the Firebase project
1. Go to https://console.firebase.google.com and select **Add project**. Name it `medright-marketing-portal`. Google Analytics is optional.
2. **Build › Authentication › Get started › Sign-in method**: enable **Email/Password**.
3. **Authentication › Users › Add user**: email `abdulrahman.elqolally@med-right.com` plus a strong password. This is your first Super Admin.
4. **Build › Firestore Database › Create database**: choose Production mode and a nearby region (e.g. `europe-west1` / `me-central1`).
5. **Firestore › Rules**: replace everything with the contents of `firestore.rules`, then **Publish**.
6. **Project settings (gear) › General › Your apps › Web (</>)**: register an app called `portal`. Firebase shows a `firebaseConfig` object.
7. Open `firebase-config.js` and paste those values (apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId). Keep `superAdminEmail` matching step 3.

## 2. Publish on GitHub Pages
1. On https://github.com/new create a repository, e.g. `marketing-portal`.
2. Select **uploading an existing file** and drag in **everything inside this folder**: `index.html`, `support.js`, `backend.js`, `firebase-config.js`, and the `assets/` and `presentations/` folders. Commit.
3. **Settings › Pages**: Source = *Deploy from a branch*, Branch = `main`, folder `/ (root)`. Save.
4. After about a minute the site is live at `https://<your-github-name>.github.io/marketing-portal/`.
5. Back in Firebase: **Authentication › Settings › Authorized domains › Add domain**: `<your-github-name>.github.io`.

## 3. Turn on password setting (Blaze plan, one time)
Super Admins set every user's password in the portal (Create user, and Edit user › New password). This uses a small server function, which Firebase only runs on the Blaze plan. The portal's usage should stay inside Blaze's free allowance, but Google needs a payment card on file.
1. Firebase Console › bottom-left **Upgrade** › choose **Blaze** and add a billing account. Tip: set a budget alert of $1 when asked.
2. Open **Google Cloud Shell** in your browser: https://shell.cloud.google.com (sign in with the same Google account as Firebase). It opens a terminal; nothing needs installing on your computer.
3. Paste this, then press Enter:
   ```
   git clone https://github.com/MKT-MedRight/marketing-portal && cd marketing-portal/functions && npm install && cd .. && npx firebase-tools@13.35.1 deploy --only functions --project medright-marketing-portal
   ```
   If it asks you to sign in, run `npx firebase-tools@13.35.1 login --no-localhost`, follow the link, then paste the line above again. If it asks how many days to keep container images, press Enter to accept the default.
4. It ends with **Deploy complete!** From then on, password changes in the portal work. Until then, the portal says "The password service is not set up yet".

## 4. First sign-in
Open the site and sign in as `abdulrahman.elqolally@med-right.com`. The portal creates your Super Admin profile automatically and adds the two starting presentations. Then:
- **Users › Create user** creates the account and sets its password. Tick the presentations they may open, then share the email and password with them.
- **Access** on any presentation changes who can see it.
- **Upload presentation** uploads a new `.html` deck (compressed and stored in Firestore — no paid plan needed).

## Good to know
- **Always create users in the portal** (Users › Create user), not in Firebase Console. An account made only in Firebase Console has no portal profile, so it is told it "does not have access". To fix one, create the user in the portal with the same email: the portal sets the password you choose and gives them their presentations.
- **After updating the portal files, publish `firestore.rules` again** (Firestore › Rules › replace everything › Publish). New users can't finish signing in with the old rules.
- **Deleting a user** removes their access immediately; they can no longer open anything. To add them back later, create them again with the same email and a new password.
- **Passwords**: Super Admins set them: when creating a user, or later in Edit user › New password (then share it with the user). Anyone can change their own password with **Change password** in the sidebar. There are no password-reset emails.
- **Privacy**: the two starting presentations live in the GitHub repository, so anyone with their direct link can open them. Decks uploaded through the portal are stored in Firestore and are only listed to users with access. For confidential decks, upload them through the portal (and you can delete the `presentations/` HTML files from GitHub).
- Without a filled-in `firebase-config.js`, the portal runs in **demo mode** (data stays in one browser).

- **Free plan limits (Spark)**: 1 GB stored and 50,000 reads/day. A typical 3 MB deck uses ~3 reads per opening, so this covers thousands of views per day. No Blaze upgrade and no Storage needed.
