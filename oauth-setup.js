// One-time (or once every ~60 days, if refresh fails) local setup script.
// Run with: npm run oauth-setup
// Opens a tiny local server, sends you to LinkedIn to authorize, and writes
// the resulting tokens + your person URN into state.json.
require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET, LINKEDIN_REDIRECT_URI } = process.env;

if (!LINKEDIN_CLIENT_ID || !LINKEDIN_CLIENT_SECRET || !LINKEDIN_REDIRECT_URI) {
  console.error('Missing LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET / LINKEDIN_REDIRECT_URI in .env');
  process.exit(1);
}

const STATE_PATH = path.join(__dirname, 'state.json');
const port = new URL(LINKEDIN_REDIRECT_URI).port || 3000;
const state = crypto.randomBytes(16).toString('hex');

const scope = 'openid profile w_member_social';
const authorizeUrl = `https://www.linkedin.com/oauth/v2/authorization?response_type=code` +
  `&client_id=${encodeURIComponent(LINKEDIN_CLIENT_ID)}` +
  `&redirect_uri=${encodeURIComponent(LINKEDIN_REDIRECT_URI)}` +
  `&scope=${encodeURIComponent(scope)}` +
  `&state=${state}`;

const app = express();

app.get('/callback', async (req, res) => {
  try {
    if (req.query.state !== state) {
      res.status(400).send('State mismatch — try running the script again.');
      return;
    }
    if (req.query.error) {
      res.status(400).send(`LinkedIn returned an error: ${req.query.error_description || req.query.error}`);
      return;
    }
    const code = req.query.code;

    const tokenResp = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: LINKEDIN_REDIRECT_URI,
        client_id: LINKEDIN_CLIENT_ID,
        client_secret: LINKEDIN_CLIENT_SECRET,
      }),
    });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok) {
      throw new Error(`Token exchange failed: ${JSON.stringify(tokenData)}`);
    }

    const userinfoResp = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const userinfo = await userinfoResp.json();
    if (!userinfoResp.ok) {
      throw new Error(`userinfo failed: ${JSON.stringify(userinfo)}`);
    }

    const now = Date.now();
    const newState = {
      accessToken: tokenData.access_token,
      accessTokenExpiresAt: now + tokenData.expires_in * 1000,
      refreshToken: tokenData.refresh_token || null,
      refreshTokenExpiresAt: tokenData.refresh_token_expires_in ? now + tokenData.refresh_token_expires_in * 1000 : null,
      personUrn: `urn:li:person:${userinfo.sub}`,
      postedLinks: fs.existsSync(STATE_PATH) ? (JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')).postedLinks || []) : [],
    };
    fs.writeFileSync(STATE_PATH, JSON.stringify(newState, null, 2));

    res.send('Authorized! You can close this tab and go back to the terminal.');
    console.log('\nSuccess. Wrote state.json with your access token, refresh token, and person URN.');
    console.log(newState.refreshToken
      ? 'Got a refresh token — post.js can renew the access token automatically for months.'
      : 'No refresh token was issued — you\'ll need to rerun this script every ~60 days when the access token expires.');
    console.log('\nNext: commit state.json into your PRIVATE GitHub repo (see README), then set up the daily workflow.');
    setTimeout(() => process.exit(0), 500);
  } catch (err) {
    console.error(err);
    res.status(500).send('Something went wrong — check the terminal.');
  }
});

app.listen(port, () => {
  console.log('Open this URL in your browser and log in to LinkedIn to authorize:\n');
  console.log(authorizeUrl);
  console.log(`\nWaiting for the redirect back to ${LINKEDIN_REDIRECT_URI} ...`);
});
