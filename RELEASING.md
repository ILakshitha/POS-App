# Releasing

## Build a Windows installer

1. Put the new version in `package.json` (`"version": "0.2.0"`). The app reads it from there.
2. Commit, then tag and push: `git tag v0.2.0 && git push origin v0.2.0`.
3. The **Release** workflow (`.github/workflows/release.yml`) builds `POS_0.2.0_x64-setup.exe`
   on Windows and attaches it to a **draft** release. Check it, then press *Publish*.

You can also start the workflow by hand from the repository's Actions tab.

The installer installs for the current Windows user (no admin prompt) and installs the
WebView2 runtime if the PC lacks it (needs internet once). Shop data is kept in
`%APPDATA%\com.ishan.pos-app\` and is not touched by installing or uninstalling.
Do not change `identifier` in `tauri.conf.json`: the data folder is named after it.

## Turn on automatic updates (once)

Updates are signed. Until the steps below are done the app shows
"Automatic updates are not set up" in Settings and works normally.

1. Make a signing key on your own computer (keep the password):
   `npx tauri signer generate -w ~/.tauri/pos-app.key`
   Back up `~/.tauri/pos-app.key` somewhere safe. If it is lost, installed copies
   can never be updated again and must be reinstalled by hand.
2. In the GitHub repository, *Settings → Secrets and variables → Actions*, add:
   - `TAURI_SIGNING_PRIVATE_KEY`: the contents of `~/.tauri/pos-app.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password
3. In `src-tauri/tauri.conf.json` add, with your public key (`~/.tauri/pos-app.key.pub`)
   and repository:
   ```json
   "bundle": { "createUpdaterArtifacts": true, ... },
   "plugins": {
     "updater": {
       "pubkey": "CONTENTS OF pos-app.key.pub",
       "endpoints": ["https://github.com/OWNER/REPO/releases/latest/download/latest.json"]
     }
   }
   ```
4. Release as above. The workflow then also uploads `latest.json` and signatures.
   Copies installed from this release onward find newer published releases through
   *Settings → App → Check for updates*.

Drafts are not visible to the updater: an update reaches the shop only when the release is published.
The repository must be public for this address to work (or host `latest.json` and the installer elsewhere).
