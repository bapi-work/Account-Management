import { h, api, field, input, form, toast } from './ui.js';
import * as pages from './pages.js';

const { session } = pages;
const root = document.getElementById('app');
const ROUTES = [
  ['', 'Dashboard', pages.dashboard], ['invoices', 'Invoices', pages.invoices], ['usage', 'Usage', pages.usage], ['services', 'Services', pages.services],
  ['users', 'Users', pages.users, 'admin'], ['settings', 'Settings', pages.settings, 'admin'], ['activity', 'Activity log', pages.activity, 'admin'],
];

function applyBranding(b) {
  session.branding = b;
  document.title = b.appName;
  const [r, g, bl] = [1, 3, 5].map(i => parseInt(b.color.slice(i, i + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  document.documentElement.style.setProperty('--brand', b.color);
  document.documentElement.style.setProperty('--on-brand', 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.05 ? '#ffffff' : '#0b0b0b');
  document.getElementById('favicon').href = b.logo ? `/api/branding/logo?v=${b.logo}` : '/icon.svg';
}
const brand = () => { const b = session.branding; return h('div.brand', {}, b.logo ? h('img', { src: `/api/branding/logo?v=${b.logo}`, alt: '' }) : h('span.mark', { 'aria-hidden': 'true' }, b.appName[0].toUpperCase()), b.appName); };
const authPage = (...kids) => root.replaceChildren(h('main.auth', { style: { maxWidth: 'none' } }, h('div.panel', {}, brand(), ...kids)));
const enter = r => { session.user = r.user; if (/^#\/(set-password|forgot)/.test(location.hash)) location.hash = '/'; else render(); };

function login() {
  authPage(session.branding.tagline && h('p.muted', {}, session.branding.tagline),
    form({}, async v => enter(await api('POST', '/login', v)), field('Email', input('email', '', { type: 'email', autocomplete: 'username' })), field('Password', input('password', '', { type: 'password', autocomplete: 'current-password' })), h('button.primary', {}, 'Sign in')),
    h('a.small', { href: '#/forgot' }, 'Forgot your password?'));
}
function forgot() {
  const box = h('div', {}, form({}, async v => { await api('POST', '/forgot', v); box.replaceChildren(h('p', {}, 'If that address has an account, a link is on its way. If nothing arrives, ask your admin for a link.')); }, field('Email', input('email', '', { type: 'email' })), h('button.primary', {}, 'Send reset link')));
  authPage(box, h('a.small', { href: '#/' }, 'Back to sign in'));
}
function setPassword(token) {
  authPage(form({}, async v => {
    if (v.password !== v.again) throw new Error('The passwords do not match.');
    enter(await api('POST', '/set-password', { token, password: v.password }));
  }, field('New password', input('password', '', { type: 'password', autocomplete: 'new-password' }), 'At least 10 characters.'), field('New password again', input('again', '', { type: 'password', autocomplete: 'new-password' })), h('button.primary', {}, 'Save and sign in')), h('a.small', { href: '#/' }, 'Back to sign in'));
}

let turn = 0, shown = '';
async function render() {
  const me = ++turn;
  const [path, search] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, ...args] = path.split('/'), query = Object.fromEntries(new URLSearchParams(search));
  if (name === 'set-password') return setPassword(args[0]);
  if (!session.user) return name === 'forgot' ? forgot() : login();
  if (session.user.must_change_password) return authPage(h('p', {}, 'Choose your own password before you continue.'), pages.passwordForm(() => { session.user.must_change_password = false; toast('Password changed'); render(); }));

  const nav = ROUTES.filter(r => !r[3] || session.user.can.includes(r[3]));
  const page = name === 'account' ? pages.account : name === 'invoices' && args[0] ? pages.invoice : nav.find(r => r[0] === name)?.[2];
  let content;
  try { content = page ? await page(args, query) : [h('h1', {}, 'Page not found'), h('a', { href: '#/' }, 'Go to the dashboard')]; }
  catch (e) {
    if (!session.user) return;
    content = [h('h1', {}, e.status === 404 ? 'Not found' : 'This page could not be loaded'), h('p', {}, e.message), h('div', {}, h('button', { onclick: render }, 'Try again'))];
  }
  if (me !== turn) return; // a newer navigation won
  const main = h('main', { tabindex: -1 }, content.filter(Boolean));
  const y = shown === path ? scrollY : 0;
  root.replaceChildren(h('div.shell', {}, h('div.side', {}, brand(),
    h('nav.nav', { 'aria-label': 'Main' }, nav.map(([k, label]) => h('a', { href: `#/${k}`, 'aria-current': k === name ? 'page' : null }, label))),
    h('div.who', {}, h('div', {}, session.user.name), h('div.muted.small', {}, session.user.role[0].toUpperCase() + session.user.role.slice(1)),
      h('div', {}, h('a.small', { href: '#/account' }, 'Account'), h('button.link.small', { onclick: async () => { await api('POST', '/logout').catch(() => {}); session.user = null; location.hash = '/'; render(); } }, 'Sign out')))), main));
  scrollTo(0, y);
  if (shown !== path) main.focus({ preventScroll: true });
  shown = path;
}
addEventListener('hashchange', () => { document.querySelectorAll('dialog').forEach(d => d.close()); render(); });
addEventListener('signed-out', () => { if (session.user) { session.user = null; toast('Your session has ended. Sign in again.'); render(); } });
addEventListener('branding', async () => { applyBranding(await api('GET', '/branding')); render(); });

try {
  applyBranding(await api('GET', '/branding'));
  session.user = (await api('GET', '/me')).user;
  render();
} catch (e) { root.replaceChildren(h('main', {}, h('h1', {}, 'The app could not start'), h('p', {}, e.message))); }
