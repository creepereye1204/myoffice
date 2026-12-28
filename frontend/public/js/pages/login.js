import { api, API_BASE, setSession, getToken } from '../shared/common.js';

const $ = (s) => document.querySelector(s);
const query = new URLSearchParams(location.search);
const fragment = new URLSearchParams(location.hash.slice(1));
const googleCode = fragment.get('google_code');
const googleError = fragment.get('google_error');
if (fragment.has('google_code') || fragment.has('google_error')) {
  history.replaceState(history.state, '', location.pathname + location.search);
}

function safeNext(path) {
  // 역슬래시와 제어 문자가 섞인 경로도 외부 주소로 해석될 수 있다.
  return path?.startsWith('/') && !path.startsWith('//') && !/[\\\x00-\x1f\x7f]/.test(path) ? path : '/';
}

const next = safeNext(googleCode ? fragment.get('next') : query.get('next'));
let signupOpen = true;
let googleEnabled = false;
let exchangingGoogle = Boolean(googleCode);

function showGoogle() {
  $('#google-login').hidden = !googleEnabled || exchangingGoogle || $('#login-form').hidden;
}

api('/api/auth/config').then((c) => {
  signupOpen = c.signup;
  googleEnabled = c.google === true;
  if (!signupOpen) $('#tab-signup').hidden = true;
  showGoogle();
}).catch(() => {});

$('#google-start').addEventListener('click', () => {
  location.href = `${API_BASE}/api/auth/google/start?next=${encodeURIComponent(next)}`;
});

function finishLogin({ token, user }) {
  setSession(token, user);
  location.replace(next);
}

async function exchangeGoogleCode() {
  try {
    finishLogin(await api('/api/auth/google/exchange', {
      method: 'POST', body: { code: googleCode }, credentials: 'include',
    }));
  } catch {
    exchangingGoogle = false;
    showGoogle();
    $('#err').textContent = '구글 로그인에 실패했습니다.';
  }
}

function tab(name) {
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $('#login-form').hidden = name !== 'login';
  $('#signup-form').hidden = name !== 'signup' || !signupOpen;
  $('#signup-closed').hidden = name !== 'signup' || signupOpen;
  showGoogle();
  $('#err').textContent = '';
  (name === 'login' ? $('#login-form') : $('#signup-form')).querySelector('input')?.focus();
}
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => tab(b.dataset.tab)));
if (query.get('tab') === 'signup') tab('signup');
if (googleCode) {
  exchangeGoogleCode();
} else if (googleError) {
  $('#err').textContent = googleError === 'state' ? '구글 로그인을 다시 시도해 주세요.'
    : googleError === 'signup_closed' ? '가입이 닫혀 있습니다.'
    : '구글 로그인에 실패했습니다.';
} else if (getToken()) {
  api('/api/auth/me').then(() => location.replace(next)).catch(() => {});
}

async function submit(form, path, body) {
  if (exchangingGoogle) return;
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  $('#err').textContent = '';
  try {
    finishLogin(await api(path, { method: 'POST', body }));
  } catch (e) {
    $('#err').textContent = e.message;
    btn.disabled = false;
  }
}

$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  submit(e.target, '/api/auth/login', { username: f.get('username').trim().toLowerCase(), password: f.get('password') });
});

$('#signup-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  if (f.get('password') !== f.get('password2')) { $('#err').textContent = '비밀번호 확인이 다릅니다'; return; }
  submit(e.target, '/api/auth/signup', {
    username: f.get('username').trim().toLowerCase(), name: f.get('name').trim(), password: f.get('password'),
  });
});
