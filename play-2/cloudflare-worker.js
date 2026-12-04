export default {
  async fetch(request) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Accept',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Type',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const target = new URL(request.url).searchParams.get('url');
    let u;
    try { u = new URL(target); } catch { return new Response('Bad url', { status: 400, headers: cors }); }
    const allowed = u.protocol === 'https:' &&
      (u.hostname === 'github.com' || u.hostname === 'api.github.com' || u.hostname.endsWith('.githubusercontent.com'));
    if (!allowed) return new Response('Only GitHub URLs are allowed', { status: 403, headers: cors });

    const headers = new Headers();
    for (const h of ['Authorization', 'Accept']) if (request.headers.has(h)) headers.set(h, request.headers.get(h));
    const upstream = await fetch(u, { headers, redirect: 'follow' });

    const out = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(cors)) out.set(k, v);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
