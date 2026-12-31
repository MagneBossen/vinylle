const REDIRECT_URI = window.location.origin + window.location.pathname;
redirectUriField.value = REDIRECT_URI;

const redirectHintEl = document.getElementById('redirectHint');

// Spotify rejects "localhost" as a redirect address (loopback must be written
// 127.0.0.1), so a DJ on localhost would hit a dead end on Spotify's side.
const ON_LOCALHOST = window.location.hostname === 'localhost';
const LOOPBACK_URL = window.location.href.replace('//localhost', '//127.0.0.1');
if(ON_LOCALHOST){
  const warn = document.getElementById('localhostWarn');
  const link = document.createElement('a');
  link.href = LOOPBACK_URL;
  link.textContent = LOOPBACK_URL.replace(/[?#].*$/, '');
  warn.append('Spotify doesn’t accept localhost addresses. Open this page at ', link,
    ' instead, and use that address as the Redirect URI.');
  warn.hidden = false;
}

document.getElementById('redirectCopy').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  try{
    await navigator.clipboard.writeText(REDIRECT_URI);
    btn.textContent = 'Copied';
  }catch(err){
    redirectUriField.select();
    btn.textContent = '⌘C';
  }
  setTimeout(() => { btn.textContent = 'Copy'; }, 1600);
});

// ── House app vs your own app ──────────────────────────────────────────────
// The server can hand out the site owner's client ID (SPOTIFY_CLIENT_ID on the
// host). Then connecting is one click for anyone the owner has put on the
// app's allowlist; anyone else can still bring their own app.
let houseClientId = null;
const houseBox = document.getElementById('houseBox');
const useOwnAppBtn = document.getElementById('useOwnAppBtn');
const useHouseAppBtn = document.getElementById('useHouseAppBtn');
const needAccount = document.getElementById('needAccount');
const spotifyFieldsBox = document.getElementById('spotifyFields');

function readPref(key){ try{ return localStorage.getItem(key); }catch(e){ return null; } }
function writePref(key, v){ try{ v == null ? localStorage.removeItem(key) : localStorage.setItem(key, v); }catch(e){} }

function ownAppMode(){
  return !houseClientId || readPref('bs_own_app') === '1';
}

function renderAppMode(){
  const own = ownAppMode();
  houseBox.hidden = own;
  spotifyFieldsBox.hidden = !own;
  useHouseAppBtn.hidden = !houseClientId;
  needAccount.textContent = own
    ? 'Your own Spotify app (free, about 5 minutes; steps below).'
    : 'A Spotify account the host has added to this site’s list.';
}
useOwnAppBtn.addEventListener('click', () => {
  writePref('bs_own_app', '1');
  renderAppMode();
  spotifyFieldsBox.open = true;
});
useHouseAppBtn.addEventListener('click', () => {
  writePref('bs_own_app', null);
  renderAppMode();
});

fetch('/config')
  .then(r => r.ok ? r.json() : null)
  .then(cfg => {
    houseClientId = cfg && typeof cfg.houseClientId === 'string' ? cfg.houseClientId : null;
    renderAppMode();
  })
  .catch(() => renderAppMode());

// The client ID the current login was made with: the house one or the DJ's
// own. Token refreshes must use the same one. Older logins only saved
// bs_client_id, which was always the one used.
function authClientId(){
  return readPref('bs_auth_client_id') || readPref('bs_client_id');
}

// The client ID box: once an ID is saved it shows as dots plus the last 4
// characters (enough to check it's the right one), with Change to replace
// it. Empty, it offers a Paste button. The real value stays in the input.
const clientIdInput = document.getElementById('clientId');
const cidPaste = document.getElementById('cidPaste');
const cidSaved = document.getElementById('cidSaved');
const canPaste = !!(window.isSecureContext && navigator.clipboard && navigator.clipboard.readText);

function syncClientIdField(editing){
  if(editing === undefined) editing = document.activeElement === clientIdInput;
  const saved = localStorage.getItem('bs_client_id') || '';
  const masked = !!saved && !editing && clientIdInput.value.trim() === saved;
  cidSaved.hidden = !masked;
  clientIdInput.hidden = masked;
  cidPaste.hidden = masked || !canPaste || !!clientIdInput.value.trim();
  if(masked) document.getElementById('cidMask').textContent = '•'.repeat(12) + saved.slice(-4);
}
function saveClientId(){
  const v = clientIdInput.value.trim();
  if(v) localStorage.setItem('bs_client_id', v);
  else clientIdInput.value = localStorage.getItem('bs_client_id') || '';
  syncClientIdField(false);
}
clientIdInput.addEventListener('input', () => syncClientIdField(true));
clientIdInput.addEventListener('blur', saveClientId);
clientIdInput.addEventListener('keydown', (e) => { if(e.key === 'Enter') clientIdInput.blur(); });
cidPaste.addEventListener('click', async () => {
  try{
    const text = (await navigator.clipboard.readText()).trim();
    if(!text) return;
    clientIdInput.value = text;
    saveClientId();
  }catch(e){
    // Clipboard blocked: fall back to typing/pasting into the box.
    clientIdInput.focus();
  }
});
document.getElementById('cidChange').addEventListener('click', () => {
  clientIdInput.value = '';
  cidSaved.hidden = true;
  clientIdInput.hidden = false;
  clientIdInput.focus();
  syncClientIdField(true);
});

function randomString(len){
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  // PKCE verifier and state must be unguessable: use the browser's CSPRNG.
  // 62 chars over 0-255 has a slight bias; rejection keeps it uniform.
  let s = '';
  const buf = new Uint8Array(1);
  while(s.length < len){
    crypto.getRandomValues(buf);
    if(buf[0] < 248) s += chars[buf[0] % chars.length];
  }
  return s;
}

function base64urlFromBuffer(buf){
  let str = '';
  const bytes = new Uint8Array(buf);
  for(let i=0;i<bytes.length;i++) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

async function codeChallengeFromVerifier(verifier){
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return base64urlFromBuffer(digest);
}

connectBtn.addEventListener('click', async () => {
  if(ON_LOCALHOST){
    setConnState('error', 'open 127.0.0.1 instead of localhost');
    return;
  }
  const own = ownAppMode();
  const clientId = own ? document.getElementById('clientId').value.trim() : houseClientId;
  if(!clientId){
    setConnState('error', 'enter your client id first');
    return;
  }
  const verifier = randomString(64);
  // `state` ties Spotify's redirect back to a login this page started, so a
  // crafted ?code= link can't connect the DJ to someone else's account.
  const state = randomString(32);
  localStorage.setItem('bs_verifier', verifier);
  localStorage.setItem('bs_oauth_state', state);
  localStorage.setItem('bs_auth_client_id', clientId);
  writePref('bs_auth_house', own ? null : '1');
  if(own) localStorage.setItem('bs_client_id', clientId);
  const challenge = await codeChallengeFromVerifier(verifier);
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: 'playlist-read-private playlist-read-collaborative',
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state
  });
  window.location.href = 'https://accounts.spotify.com/authorize?' + params.toString();
});

// Every call to Spotify's login server goes through here: it gives up after
// 15 s instead of hanging, and Disconnect can cancel it. `connGen` goes up on
// every Disconnect, so an answer that arrives afterwards is ignored.
const SPOTIFY_TIMEOUT_MS = 15000;
const spotifyCalls = new Set();
let connGen = 0;
function spotifyFetch(url, opts){
  const ctl = new AbortController();
  spotifyCalls.add(ctl);
  const timer = setTimeout(() => ctl.abort(), SPOTIFY_TIMEOUT_MS);
  return fetch(url, Object.assign({}, opts, { signal: ctl.signal })).finally(() => {
    clearTimeout(timer);
    spotifyCalls.delete(ctl);
  });
}

// Every Web API call (playlists, /me) goes through here, on top of
// spotifyFetch's timeout. A 401 means the access token ran out: refresh once
// and retry. A 429 means slow down: wait what Spotify asks (a short wait at
// most; a long one is handed back to the caller to explain) and retry.
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function spotifyApi(url){
  for(let attempt = 0; ; attempt++){
    const res = await spotifyFetch(url, { headers: { 'Authorization': 'Bearer ' + accessToken } });
    if(res.status === 401 && attempt === 0){
      const token = await refreshOnce();
      if(!token) return res;
      accessToken = token;
      continue;
    }
    if(res.status === 429 && attempt < 2){
      const wait = Number(res.headers.get('Retry-After'));
      const secs = Number.isFinite(wait) && wait > 0 ? wait : 2;
      if(secs > 20) return res;
      await sleep(secs * 1000);
      continue;
    }
    return res;
  }
}

// Several calls can hit a 401 at once (a playlist's name and items load in
// parallel): they share one refresh instead of racing two.
let refreshing = null;
function refreshOnce(){
  if(!refreshing) refreshing = refreshAccessToken().finally(() => { refreshing = null; });
  return refreshing;
}

// Access tokens last an hour (Spotify says how long in expires_in). Refresh a
// few minutes before that — and again whenever the tab comes back to the
// front, since browsers throttle timers in background tabs.
const REFRESH_EARLY_MS = 5 * 60 * 1000;
let tokenExpiresAt = 0;
let refreshTimer = null;
function noteTokenExpiry(expiresIn){
  tokenExpiresAt = Date.now() + (Number(expiresIn) > 0 ? Number(expiresIn) : 3600) * 1000;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(keepTokenFresh, Math.max(10000, tokenExpiresAt - Date.now() - REFRESH_EARLY_MS));
}
async function keepTokenFresh(){
  if(!accessToken || !localStorage.getItem('bs_refresh_token')) return;
  if(Date.now() < tokenExpiresAt - REFRESH_EARLY_MS) return;
  const gen = connGen;
  const token = await refreshOnce();
  if(gen !== connGen) return;
  if(token){ accessToken = token; return; }
  if(Date.now() < tokenExpiresAt){
    // Probably just a network blip: the current token still works, try again soon.
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(keepTokenFresh, 60000);
    return;
  }
  accessToken = null;
  loadPlaylistBtn.disabled = true;
  setConnState('', 'Spotify login expired — connect again');
}
document.addEventListener('visibilitychange', () => {
  if(document.visibilityState === 'visible') keepTokenFresh();
});

// Connecting or reconnecting: if it's slow, the Disconnect button turns up as Stop.
function setConnecting(text){
  setConnState('pending', text);
}

async function exchangeCodeForToken(code){
  const verifier = localStorage.getItem('bs_verifier');
  const clientId = authClientId();
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    code_verifier: verifier
  });
  const res = await spotifyFetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {'Content-Type':'application/x-www-form-urlencoded'},
    body: body.toString()
  });
  if(!res.ok){
    let code = '';
    try{ code = (await res.json()).error || ''; }catch(e){}
    throw new Error(
      code === 'invalid_client' ? 'Spotify doesn’t recognise this client ID — check it in your app settings'
      : code === 'invalid_grant' ? 'that login expired — press Connect again'
      : res.status === 429 ? 'Spotify is busy — wait a minute and try again'
      : 'couldn’t log in to Spotify' + (code ? ' (' + code + ')' : '') + ' — press Connect again'
    );
  }
  const data = await res.json();
  if(data.refresh_token) localStorage.setItem('bs_refresh_token', data.refresh_token);
  noteTokenExpiry(data.expires_in);
  return data.access_token;
}

async function refreshAccessToken(){
  const clientId = authClientId();
  const refreshToken = localStorage.getItem('bs_refresh_token');
  if(!clientId || !refreshToken) return null;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId
  });
  // A network failure, a timeout or a Disconnect all end up as "no token".
  try{
    const res = await spotifyFetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {'Content-Type':'application/x-www-form-urlencoded'},
      body: body.toString()
    });
    if(!res.ok) return null;
    const data = await res.json();
    if(data.refresh_token) localStorage.setItem('bs_refresh_token', data.refresh_token);
    noteTokenExpiry(data.expires_in);
    return data.access_token;
  }catch(e){
    return null;
  }
}

disconnectBtn.addEventListener('click', () => {
  // Also stops a connect or reconnect that's still going.
  connGen++;
  spotifyCalls.forEach(ctl => ctl.abort());
  if(new URLSearchParams(window.location.search).has('code')) window.history.replaceState({}, document.title, REDIRECT_URI);
  localStorage.removeItem('bs_refresh_token');
  localStorage.removeItem('bs_verifier');
  localStorage.removeItem('bs_oauth_state');
  clearTimeout(refreshTimer);
  accessToken = null;
  loadPlaylistBtn.disabled = true;
  setConnState('', 'not connected');
});

// { ok, name } — or { ok: false, status } when Spotify turns the account
// away. A network hiccup counts as ok: the login itself already worked.
async function fetchMe(){
  try{
    const res = await spotifyApi('https://api.spotify.com/v1/me');
    if(res.status === 401 || res.status === 403 || res.status === 429) return { ok: false, status: res.status };
    if(!res.ok) return { ok: true, name: null };
    const data = await res.json();
    return { ok: true, name: data.display_name || data.id || null };
  }catch(e){
    return { ok: true, name: null };
  }
}

function accountError(status){
  if(status === 403){
    // Development-mode apps only let in accounts on their allowlist.
    return readPref('bs_auth_house') === '1'
      ?'this Spotify account isn’t on the host’s list yet — ask the host to add it'
      : 'Spotify turned this account away — add it under User Management in your Spotify app';
  }
  if(status === 429) return 'Spotify is busy — wait a minute and try again';
  return 'Spotify login expired — press Connect again';
}

// After a login or refresh: check the account is actually let in before
// calling it connected. Returns false (and says why) if it isn't.
async function confirmAccount(gen){
  const me = await fetchMe();
  if(gen !== connGen) return false;
  if(!me.ok){
    accessToken = null;
    loadPlaylistBtn.disabled = true;
    setConnState('error', accountError(me.status));
    return false;
  }
  setConnState('connected', me.name ? 'connected as ' + me.name : 'connected');
  loadPlaylistBtn.disabled = false;
  return true;
}

async function tryRestoreSession(){
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  if(code){
    const clientId = localStorage.getItem('bs_client_id');
    if(clientId) document.getElementById('clientId').value = clientId;
    syncClientIdField();
    const expected = localStorage.getItem('bs_oauth_state');
    localStorage.removeItem('bs_oauth_state');
    if(!expected || params.get('state') !== expected){
      window.history.replaceState({}, document.title, REDIRECT_URI);
      setConnState('error', 'login check failed — press Connect again');
      return;
    }
    const gen = connGen;
    setConnecting('connecting…');
    try{
      const token = await exchangeCodeForToken(code);
      if(gen !== connGen) return;
      accessToken = token;
      window.history.replaceState({}, document.title, REDIRECT_URI);
      await confirmAccount(gen);
    }catch(err){
      window.history.replaceState({}, document.title, REDIRECT_URI);
      if(gen !== connGen) return;
      setConnState('error', err.name === 'AbortError' ? 'Spotify didn\u2019t answer \u2014 try again' : (err.message || 'connection failed'));
    }
    return;
  }
  const storedClientId = localStorage.getItem('bs_client_id');
  const storedRefresh = localStorage.getItem('bs_refresh_token');
  if(storedClientId) document.getElementById('clientId').value = storedClientId;
  syncClientIdField();
  if(!storedRefresh || !authClientId()) return;
  const gen = connGen;
  setConnecting('reconnecting…');
  const token = await refreshAccessToken();
  if(gen !== connGen) return;
  if(token){
    accessToken = token;
    await confirmAccount(gen);
  }else{
    setConnState('', 'couldn\u2019t reconnect \u2014 connect again');
  }
}
function isIOS(){
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

// Spotify's embed can't hold a login on iOS Safari, and a phone-sized touch
// screen can't run the deck anyway — so the DJ seat is desktop-only. Surfaced
// on the role picker rather than as a banner nobody reads.
function canBeDj(){
  if(isIOS()) return false;
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const smallest = Math.min(window.screen.width, window.screen.height);
  return !(coarse && smallest <= 500);
}

// Only once every DJ script has loaded: reconnecting touches the stage.
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tryRestoreSession, { once: true });
else tryRestoreSession();


