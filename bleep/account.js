// account.js — signing in, and the "My clips" list.
// Accounts and saved clips live in Supabase (see config.js and supabase-setup.sql).
// Clips are still cleaned on your own device; only clips you choose to save get uploaded.

import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const $ = id => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
const BUCKET = 'clips';
export const MAX_BYTES = 50 * 1024 * 1024;   // Supabase free plan: 50 MB per file

const configured = !!(SUPABASE_URL && SUPABASE_KEY && window.supabase);
const sb = configured ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;
let user = null;

// ---------- Which screen is showing ----------
function render() {
  document.body.classList.toggle('signed-in', !!user);
  show('authView', !user);
  show('topbar', !!user);
  if (user) {
    $('who').textContent = user.email;
    if ($('app').classList.contains('hidden') && $('clipsView').classList.contains('hidden')) tab('app');
  } else {
    show('app', false); show('clipsView', false);
  }
}
export function tab(which) {
  show('app', which === 'app'); show('clipsView', which === 'clips');
  $('tabApp').classList.toggle('on', which === 'app');
  $('tabClips').classList.toggle('on', which === 'clips');
  if (which === 'clips') loadClips();
}
$('tabApp').onclick = () => tab('app');
$('tabClips').onclick = () => tab('clips');

// ---------- Sign in / create account ----------
let authMode = 'signin';   // 'signin' | 'signup' | 'reset' | 'newpass'
function setAuthMode(m) {
  authMode = m;
  $('authTitle').textContent = { signin: 'Sign in', signup: 'Create an account', reset: 'Reset your password',
    newpass: 'Choose a new password' }[m];
  $('authGo').textContent = { signin: 'Sign in', signup: 'Create account', reset: 'Email me a reset link',
    newpass: 'Save new password' }[m];
  show('emailRow', m !== 'newpass');
  show('passRow', m !== 'reset');
  $('pass').autocomplete = m === 'signin' ? 'current-password' : 'new-password';
  show('toSignup', m === 'signin'); show('toSignin', m !== 'signin' && m !== 'newpass'); show('toReset', m === 'signin');
  authMsg('');
}
function authMsg(text, bad = false) { $('authMsg').textContent = text; $('authMsg').classList.toggle('err', bad); }
$('toSignup').onclick = e => { e.preventDefault(); setAuthMode('signup'); };
$('toSignin').onclick = e => { e.preventDefault(); setAuthMode('signin'); };
$('toReset').onclick = e => { e.preventDefault(); setAuthMode('reset'); };

const friendly = msg => ({
  'Invalid login credentials': 'Wrong email or password.',
  'User already registered': 'There’s already an account with that email. Try signing in.',
  'Email not confirmed': 'You need to confirm your email first — check your inbox (and spam).',
}[msg] || msg);

$('authForm').onsubmit = async e => {
  e.preventDefault();
  if (!sb) return;
  const email = $('email').value.trim(), password = $('pass').value;
  $('authGo').disabled = true; authMsg('');
  try {
    if (authMode === 'signin') {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } else if (authMode === 'signup') {
      if (password.length < 6) throw new Error('Pick a password with at least 6 characters.');
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) throw error;
      if (!data.session) { setAuthMode('signin'); authMsg('Almost done! Check your email for a link to confirm your account, then sign in.'); }
    } else if (authMode === 'reset') {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.href.split('#')[0] });
      if (error) throw error;
      authMsg('If that email has an account, a reset link is on its way. Check your inbox (and spam).');
    } else if (authMode === 'newpass') {
      if (password.length < 6) throw new Error('Pick a password with at least 6 characters.');
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw error;
      user = (await sb.auth.getUser()).data.user; render();
    }
  } catch (err) {
    authMsg(friendly(err.message || String(err)), true);
  } finally {
    $('authGo').disabled = false;
  }
};
$('signOut').onclick = async () => { await sb?.auth.signOut(); location.reload(); };

// ---------- Saving a clip ----------
const safeName = n => n.replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').slice(-80) || 'clip.mp4';
export async function saveClip(file) {
  if (!user) throw new Error('Sign in to save clips.');
  if (file.size > MAX_BYTES) throw new Error(`This clip is ${(file.size / 1048576).toFixed(0)} MB — saved clips can be up to 50 MB. You can still download it.`);
  const path = `${user.id}/${Date.now()}-${safeName(file.name)}`;
  const { error } = await sb.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(/exceeded|too large|size/i.test(error.message)
    ? 'This clip is too big to save (50 MB max). You can still download it.' : error.message);
}

// ---------- My clips ----------
const niceName = n => n.replace(/^\d+-/, '').replace(/_/g, ' ');
const mb = b => (b / 1048576).toFixed(1) + ' MB';
async function loadClips() {
  const list = $('clipList');
  list.textContent = 'Loading…';
  const { data, error } = await sb.storage.from(BUCKET).list(user.id, { limit: 1000, sortBy: { column: 'created_at', order: 'desc' } });
  if (error) { list.textContent = 'Couldn’t load your clips: ' + error.message; return; }
  const clips = (data || []).filter(f => f.id && f.name !== '.emptyFolderPlaceholder');
  list.textContent = '';
  const total = clips.reduce((s, f) => s + (f.metadata?.size || 0), 0);
  $('clipsInfo').textContent = clips.length
    ? `${clips.length} saved clip${clips.length === 1 ? '' : 's'} · ${mb(total)}`
    : '';
  if (!clips.length) {
    list.innerHTML = '<p class="empty">No saved clips yet. Make a clean clip and tap “Save to My Clips”.</p>';
    return;
  }
  for (const f of clips) list.appendChild(clipRow(f));
}

function clipRow(f) {
  const path = `${user.id}/${f.name}`;
  const row = document.createElement('div');
  row.className = 'clip';
  const top = document.createElement('div');
  top.className = 'clipTop';
  const meta = document.createElement('div');
  meta.className = 'clipMeta';
  const t = document.createElement('div'); t.className = 'clipName'; t.textContent = niceName(f.name);
  const d = document.createElement('div'); d.className = 'note';
  d.textContent = `${new Date(f.created_at).toLocaleString()} · ${mb(f.metadata?.size || 0)}`;
  meta.append(t, d);
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'mini ' + cls; b.textContent = label; b.onclick = fn; return b; };
  let player = null;
  const play = btn('▶ Play', '', async () => {
    if (player) { player.remove(); player = null; play.textContent = '▶ Play'; return; }
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
    if (error) return alert(error.message);
    player = document.createElement('video');
    player.controls = true; player.playsInline = true; player.src = data.signedUrl;
    row.appendChild(player); player.play().catch(() => {});
    play.textContent = '■ Close';
  });
  const dl = btn('Download', '', async () => {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600, { download: niceName(f.name) });
    if (error) return alert(error.message);
    const a = document.createElement('a'); a.href = data.signedUrl; a.download = niceName(f.name);
    document.body.appendChild(a); a.click(); a.remove();
  });
  const del = btn('Delete', 'danger', async () => {
    if (!confirm(`Delete “${niceName(f.name)}”? This can’t be undone.`)) return;
    const { error } = await sb.storage.from(BUCKET).remove([path]);
    if (error) return alert(error.message);
    loadClips();
  });
  const btns = document.createElement('div'); btns.className = 'clipBtns'; btns.append(play, dl, del);
  top.append(meta, btns);
  row.appendChild(top);
  return row;
}

// ---------- Start ----------
setAuthMode('signin');
if (!configured) {
  show('authForm', false);
  authMsg('Accounts aren’t set up yet. (Owner: fill in bleep/config.js — see supabase-setup.sql.)', true);
  render();
} else {
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') { user = null; render(); setAuthMode('newpass'); return; }
    if (authMode === 'newpass') return;   // stay on "new password" until it's saved
    user = session?.user ?? null;
    render();
  });
}
