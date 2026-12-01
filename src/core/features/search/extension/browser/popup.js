const byId = id => document.getElementById(id);
const connectionStatus = byId('connection-status');
const signin = byId('signin');
const retry = byId('retry');
const search = byId('search');
const query = byId('query');
const results = byId('search-results');
const suggestions = byId('suggestions');

const workspace = new URL(chrome.runtime.getManifest().homepage_url);

async function slate(path, params) {
  const url = new URL('/api/search/extension/' + path, workspace);
  if (params) url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    credentials: 'include',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 401) {
    signin.href = new URL('/signin?next=%2Fapp%2Fsearch', workspace).href;
    signin.hidden = false;
    throw new Error('Sign in to your workspace, then reopen Slate Search.');
  }
  if (response.status === 400) {
    const { message } = await response.json();
    throw new Error(message);
  }
  if (!response.ok) throw new Error('Slate could not complete the request. Try again.');
  return response.json();
}

function showItems(section, items) {
  const rows = items.flatMap(item => {
    const url = URL.parse(item.href, workspace);
    if (url?.origin !== workspace.origin || !url.pathname.startsWith('/app/')) return [];
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = item.title;
    const details = document.createElement('small');
    details.textContent = (item.kind === 'record' ? 'Record' : 'Page') + (item.verified ? ' · Verified' : '');
    row.append(link, details);
    return [row];
  });
  section.querySelector('ul').replaceChildren(...rows);
  section.querySelector('[role=status]').textContent = rows.length ? '' : 'No readable matches.';
}

async function searchInto(section, params) {
  section.hidden = false;
  section.querySelector('ul').replaceChildren();
  const status = section.querySelector('[role=status]');
  status.textContent = 'Searching…';
  try {
    const { items } = await slate('results', params);
    showItems(section, items);
  } catch (error) {
    status.textContent = error.message;
  }
}

async function suggest(tab, origins) {
  if (tab?.id === undefined || !tab.url) return;
  const url = URL.parse(tab.url);
  if (!url || !['https:', 'http:'].includes(url.protocol) || !origins.includes(url.origin)) return;
  let title;
  try {
    // Keep the URL inside the browser. Skip suggestions if the tab navigated
    // after activation, even to another record on the same allowed origin.
    [{ result: title }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [url.href],
      func: activatedUrl => location.href === activatedUrl ? document.title.trim().slice(0, 240) : '',
    });
  } catch {
    // The tab may have closed or navigated, revoking the activeTab grant.
    return;
  }
  if (title) await searchInto(suggestions, { title });
}

async function initialize() {
  // Capture the tab associated with this popup before waiting on the network.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const settings = await slate('settings');
  connectionStatus.textContent = workspace.host;
  search.hidden = false;
  query.focus();
  await suggest(tab, settings.origins);
}

function start() {
  retry.hidden = true;
  signin.hidden = true;
  connectionStatus.textContent = 'Connecting to Slate…';
  initialize().catch(error => {
    connectionStatus.textContent = error.message;
    retry.hidden = !signin.hidden;
  });
}

retry.addEventListener('click', start);

search.addEventListener('submit', async event => {
  event.preventDefault();
  const q = query.value.trim();
  if (!q) return;
  const button = search.querySelector('button');
  button.disabled = true;
  try {
    await searchInto(results, { q });
  } finally {
    button.disabled = false;
  }
});

start();
