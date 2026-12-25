// Fails loudly while there is still time to act. This LinkedIn app has no refresh
// token (self-serve "Share on LinkedIn" apps don't get one), so the access token is a
// hard deadline: when it lapses, every workflow stops and only a manual reauth fixes
// it. This runs weekly and opens an issue once the window gets short.
const fs = require('fs');
const path = require('path');

const WARN_DAYS = 21;
const state = JSON.parse(fs.readFileSync(path.join(__dirname, 'state.json'), 'utf8'));

const hasRefresh = Boolean(state.refreshToken);
const expiresAt = hasRefresh ? state.refreshTokenExpiresAt : state.accessTokenExpiresAt;
const label = hasRefresh ? 'refresh token' : 'access token (no refresh token issued)';

if (!expiresAt) {
  console.error('state.json has no usable expiry timestamp. Rerun `node oauth-setup.js` locally.');
  process.exitCode = 1;
} else {
  const days = Math.floor((expiresAt - Date.now()) / 86400000);
  const expires = new Date(expiresAt).toISOString().slice(0, 10);
  console.log(`LinkedIn ${label} expires ${expires} (${days} days away).`);

  if (days <= WARN_DAYS) {
    console.error(`\nACTION NEEDED: LinkedIn access expires in ${days} days, on ${expires}.`);
    console.error('Fix: run `node oauth-setup.js` locally, sign in, then commit and push the updated state.json.');
    console.error('This app has no refresh token, so nothing renews automatically. If the date passes,');
    console.error('both the daily post and the weekly carousel stop until you reauthorise.');
    process.exitCode = 1;
  }
}
