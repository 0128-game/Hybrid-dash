/* Googleドライブの動画をストリーミング再生するための Service Worker。
   <video> は認証ヘッダーを付けられないため、ここで中継して付ける。
   アクセストークンは保存せず、毎回ページに問い合わせる。 */
const API = 'https://www.googleapis.com/drive/v3/files/';
const PREFIX = new URL('__drive/', self.registration.scope).href;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  if (e.request.url.startsWith(PREFIX)) e.respondWith(stream(e));
});

function askToken(client) {
  return new Promise(resolve => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 5000);
    ch.port1.onmessage = m => { clearTimeout(t); resolve(m.data); };
    client.postMessage({ type: 'drive-token' }, [ch.port2]);
  });
}

async function stream(e) {
  const url = new URL(e.request.url);
  const id = url.pathname.split('/').pop();
  const size = Number(url.searchParams.get('size')) || 0;
  const client = await self.clients.get(e.clientId);
  const token = client && await askToken(client);
  if (!token) return new Response(null, { status: 401 });

  const headers = { Authorization: 'Bearer ' + token };
  const range = e.request.headers.get('Range');
  if (range) headers.Range = range;
  let res;
  try {
    res = await fetch(`${API}${id}?alt=media&supportsAllDrives=true`, { headers, signal: e.request.signal });
  } catch (err) {
    return new Response(null, { status: 502 });
  }
  if (!res.ok) {
    client.postMessage({ type: 'drive-error', id, status: res.status, token });
    return new Response(null, { status: res.status });
  }

  const out = new Headers({
    'Content-Type': url.searchParams.get('type') || res.headers.get('Content-Type') || 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600' // ループ時の再取得を減らす
  });
  const len = res.headers.get('Content-Length');
  if (len) out.set('Content-Length', len);
  if (res.status === 206) {
    // CORS の制限で Content-Range が読めない場合は、要求範囲とファイルサイズから組み立てる
    let cr = res.headers.get('Content-Range');
    const m = /^bytes=(\d+)-(\d*)$/.exec(range || '');
    if (!cr && m && size) {
      const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      cr = `bytes ${m[1]}-${end}/${size}`;
    }
    if (cr) out.set('Content-Range', cr);
  }
  return new Response(res.body, { status: res.status, headers: out });
}
