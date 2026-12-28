const routes = [];
const cleanups = new Set();
const scrollPositions = new Map();
let current = null;
let generation = 0;
let historyDispatchQueued = false;
let renderedHash = location.hash;

export function registerRoute(route) {
  routes.push(route);
  return () => routes.splice(routes.indexOf(route), 1);
}

function match(path) {
  for (const route of routes) {
    const names = [];
    const pattern = route.path.replace(/:[^/]+/g, (part) => {
      names.push(part.slice(1));
      return '([^/]+)';
    });
    const result = path.match(new RegExp(`^${pattern}/?$`));
    if (!result) continue;
    try {
      return { route, params: Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(result[index + 1])])) };
    } catch {
      return null;
    }
  }
  return null;
}

function hashLocation() {
  try {
    const raw = location.hash.slice(1) || '/';
    if (raw === 'product' || raw === 'legacy') return { path: '/', search: '' };
    const parsed = new URL(raw, 'https://stonemark.local');
    return { path: parsed.pathname, search: parsed.search };
  } catch {
    return { path: '/', search: '' };
  }
}

export function onRouteCleanup(cleanup) {
  cleanups.add(cleanup);
  return () => cleanups.delete(cleanup);
}

export function navigate(path, options = {}) {
  const target = new URL(path, 'https://stonemark.local');
  const hash = `#${target.pathname}${target.search}`;
  if (location.hash === hash) return;
  const historyUrl = `${location.pathname}${location.search}${hash}`;
  if (options.replace) history.replaceState({}, '', historyUrl);
  else {
    saveScroll();
    history.pushState({}, '', historyUrl);
  }
  void dispatch();
}

function saveScroll(hash = renderedHash) {
  const container = document.querySelector('.c-content');
  scrollPositions.set(hash, container?.scrollTop ?? 0);
}

async function dispatch() {
  const id = ++generation;
  for (const cleanup of cleanups) cleanup();
  cleanups.clear();
  const { path, search } = hashLocation();
  current = match(path) || match('/');
  const params = new URLSearchParams(search);
  document.querySelectorAll('[data-route]').forEach((link) => {
    const selected = link.dataset.route === current?.route.nav;
    link.classList.toggle('c-on', selected);
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.querySelectorAll('.c-view').forEach((view) => {
    view.hidden = view.id !== `view-${current?.route.key}`;
  });
  const controller = new AbortController();
  cleanups.add(() => controller.abort());
  if (current?.route.render) {
    await current.route.render(current.params, {
      generation: id,
      search: params,
      signal: controller.signal,
      isCurrent: () => generation === id,
      cleanup: onRouteCleanup,
    });
  }
  if (generation !== id) return;
  const container = document.querySelector('.c-content');
  if (container) container.scrollTop = scrollPositions.get(location.hash) || 0;
  renderedHash = location.hash;
  window.dispatchEvent(new CustomEvent('stonemark:route', { detail: current }));
}

export function currentRoute() { return current; }
export function startRouter() {
  const handleHistoryChange = () => {
    if (historyDispatchQueued) return;
    historyDispatchQueued = true;
    queueMicrotask(() => {
      historyDispatchQueued = false;
      saveScroll();
      void dispatch();
    });
  };
  addEventListener('popstate', handleHistoryChange);
  addEventListener('hashchange', handleHistoryChange);
  return dispatch();
}
export function back() { if (history.length > 1) history.back(); else navigate('/'); }
