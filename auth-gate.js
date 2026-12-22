(() => {
  'use strict';

  const API_BASE = 'https://ngoai-v1.dokg123phuong.workers.dev';
  const APP_ID = 'phantang';
  const TOKEN_KEY = 'bc_token_v1';
  const META_KEY = 'bc_auth_meta_v1';
  const DATA_CACHE = 'bc-data-cache-v1';
  const DATA_URL = `${API_BASE}/api/data/${APP_ID}`;
  const CSRF_HEADERS = { 'X-Requested-With': 'BeanChaos-App' };

  const getToken = () => {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  };
  const setToken = (t) => {
    try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch {}
  };
  const readMeta = () => {
    try {
      const m = JSON.parse(localStorage.getItem(META_KEY) || 'null');
      return m && typeof m === 'object' ? m : null;
    } catch { return null; }
  };
  const writeMeta = (m) => {
    try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch {}
  };

  const authHeaders = (extra = {}) => {
    const tok = getToken();
    return {
      ...CSRF_HEADERS,
      ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
      ...extra,
    };
  };

  const updateAccountUI = (meta) => {
    const emailEl = document.getElementById('bcAccountEmail');
    const devEl = document.getElementById('bcDeviceLabel');
    const adminLink = document.getElementById('bcAdminLink');
    if (emailEl) emailEl.textContent = meta?.email || 'Đã xác thực';
    if (devEl) {
      const cnt = meta?.activeCount && meta?.maxDevices ? ` • ${meta.activeCount}/${meta.maxDevices} máy` : '';
      devEl.textContent = `${meta?.deviceLabel || 'Thiết bị hiện tại'}${cnt}`;
    }
    if (adminLink) adminLink.hidden = !meta?.isAdmin;
  };

  const setSyncStatus = (text) => {
    const el = document.getElementById('bcSyncStatus');
    if (el) el.textContent = text;
  };

  const clearProtectedData = async () => {
    try {
      if ('caches' in window) await caches.delete(DATA_CACHE);
    } catch {}
    setToken('');
    try { localStorage.removeItem(META_KEY); } catch {}
  };

  let redirecting = false;
  const goLogin = async (reason = '') => {
    if (redirecting) return;
    redirecting = true;
    await clearProtectedData();
    const next = encodeURIComponent(location.origin + location.pathname);
    const r = reason ? `&reason=${encodeURIComponent(reason)}` : '';
    location.replace(`${API_BASE}/login?next=${next}${r}`);
  };

  const showGateStatus = (msg) => {
    const main = document.getElementById('appMain');
    if (main) {
      main.innerHTML = `<div style="min-height:60dvh;display:grid;place-items:center;text-align:center;color:var(--muted);font-size:0.92rem"><p>${msg}</p></div>`;
    }
  };

  const exchangeCodeIfPresent = async () => {
    const params = new URLSearchParams(location.search);
    const code = params.get('bc_code');
    if (!code) return false;
    try {
      const res = await fetch(`${API_BASE}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) {
        await goLogin('oauth_error');
        return 'redirect';
      }
      const info = await res.json();
      setToken(info.token);
      writeMeta({
        email: info.email,
        isAdmin: !!info.isAdmin,
        deviceLabel: info.deviceLabel || '',
        expiresAt: info.expiresAt || 0,
        maxDevices: info.maxDevices || 2,
        checkedAt: Date.now(),
      });
      params.delete('bc_code');
      const cleanUrl = location.pathname + (params.toString() ? `?${params.toString()}` : '') + location.hash;
      history.replaceState(null, '', cleanUrl);
      return true;
    } catch {
      await goLogin('oauth_error');
      return 'redirect';
    }
  };

  const verifySession = async () => {
    const tok = getToken();
    if (!tok) {
      await goLogin('');
      return false;
    }
    if (!navigator.onLine) {
      const meta = readMeta();
      if (meta && meta.expiresAt && Number(meta.expiresAt) < Date.now()) {
        await goLogin('expired');
        return false;
      }
      updateAccountUI(meta);
      setSyncStatus('Offline • lưu tạm trên máy');
      return true;
    }
    try {
      const res = await fetch(`${API_BASE}/api/session/check`, {
        method: 'GET',
        cache: 'no-store',
        headers: authHeaders(),
      });
      if (res.status === 401 || res.status === 403) {
        const body = await res.json().catch(() => ({}));
        await goLogin(body.reason || 'revoked');
        return false;
      }
      if (res.ok) {
        const info = await res.json();
        const meta = {
          email: info.email,
          isAdmin: !!info.isAdmin,
          deviceLabel: info.deviceLabel || '',
          expiresAt: info.expiresAt || 0,
          maxDevices: info.maxDevices || 2,
          activeCount: info.activeCount || 1,
          checkedAt: Date.now(),
        };
        writeMeta(meta);
        updateAccountUI(meta);
        return true;
      }
    } catch {
      const meta = readMeta();
      if (meta && meta.expiresAt && Number(meta.expiresAt) < Date.now()) {
        await goLogin('expired');
        return false;
      }
      updateAccountUI(meta);
    }
    return true;
  };

  const loadProtectedData = async () => {
    let scriptText = '';
    if (navigator.onLine) {
      try {
        const res = await fetch(DATA_URL, {
          method: 'GET',
          cache: 'no-store',
          headers: authHeaders(),
        });
        if (res.status === 401 || res.status === 403) {
          await goLogin('revoked');
          return false;
        }
        if (res.ok) {
          scriptText = await res.text();
          if ('caches' in window) {
            const cache = await caches.open(DATA_CACHE);
            await cache.put(DATA_URL, new Response(scriptText, {
              headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
            }));
          }
        }
      } catch {}
    }
    if (!scriptText && 'caches' in window) {
      const cache = await caches.open(DATA_CACHE);
      const cached = await cache.match(DATA_URL);
      if (cached) scriptText = await cached.text();
    }
    if (!scriptText) {
      showGateStatus('Không thể tải dữ liệu câu hỏi. Vui lòng kiểm tra kết nối mạng rồi tải lại trang.');
      return false;
    }
    const s = document.createElement('script');
    s.textContent = scriptText;
    document.head.appendChild(s);
    return !!window.CDHA_DATA;
  };

  const logout = async () => {
    try {
      await fetch(`${API_BASE}/api/logout`, {
        method: 'POST',
        headers: authHeaders(),
      });
    } catch {}
    await clearProtectedData();
    location.replace(`${API_BASE}/login?reason=logged_out&next=${encodeURIComponent(location.origin + location.pathname)}`);
  };

  const pullProgress = async (appId) => {
    if (!navigator.onLine) return null;
    try {
      const res = await fetch(`${API_BASE}/api/progress/${encodeURIComponent(appId)}`, {
        method: 'GET',
        cache: 'no-store',
        headers: authHeaders(),
      });
      if (res.status === 401) { await goLogin('revoked'); return null; }
      if (!res.ok) return null;
      const data = await res.json();
      setSyncStatus('Đã đồng bộ tài khoản Google');
      return data;
    } catch {
      setSyncStatus('Chưa kết nối đồng bộ');
      return null;
    }
  };

  const pushProgress = async (appId, payload) => {
    if (!navigator.onLine) { setSyncStatus('Offline • sẽ đồng bộ khi có mạng'); return false; }
    try {
      const res = await fetch(`${API_BASE}/api/progress/${encodeURIComponent(appId)}`, {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
      if (res.status === 401) { await goLogin('revoked'); return false; }
      if (res.ok) { setSyncStatus('Đã đồng bộ tài khoản Google'); return true; }
    } catch {}
    setSyncStatus('Lỗi đồng bộ tạm thời');
    return false;
  };

  const clearProgress = async (appId) => {
    if (!navigator.onLine) return false;
    try {
      const res = await fetch(`${API_BASE}/api/progress/${encodeURIComponent(appId)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (res.status === 401) { await goLogin('revoked'); return false; }
      if (res.ok) { setSyncStatus('Đã xóa tiến độ trên cả 2 máy'); return true; }
    } catch {}
    return false;
  };

  window.BC_AUTH = {
    getMeta: readMeta,
    verifySession,
    logout,
    pullProgress,
    pushProgress,
    clearProgress,
    setSyncStatus,
    updateAccountUI: () => updateAccountUI(readMeta()),
  };

  const boot = async () => {
    showGateStatus('Đang xác thực…');
    const ex = await exchangeCodeIfPresent();
    if (ex === 'redirect') return;
    const ok = await verifySession();
    if (!ok) return;
    updateAccountUI(readMeta());
    const dataOk = await loadProtectedData();
    if (!dataOk) return;

    const appScript = document.createElement('script');
    appScript.src = 'app.js';
    document.body.appendChild(appScript);

    window.addEventListener('online', () => { verifySession(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') verifySession();
    });
  };

  boot();
})();
