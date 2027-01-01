export const config = { runtime: 'edge' };

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0 /OS.GatuNewTV v1.0';

export default async function handler(req) {
  const target = new URL(req.url).searchParams.get('url') || '';
  if (!/^https:\/\/(?:tv\.imgcdn\.kim|[a-z0-9.-]+\.freecdn4\.top|subscdn\.top|[a-z0-9.-]+\.nm-cdn23\.top)\//i.test(target)) {
    return new Response('bad url', { status: 400 });
  }
  let upstream;
  try {
    upstream = await fetch(target, {
      headers: { 'User-Agent': UA, Referer: 'https://net90.cc', Accept: '*/*', 'X-Requested-With': 'NetmirrorNewTV v1.0' },
    });
  } catch (err) {
    return new Response(`fetch error: ${err && err.message}`, { status: 502 });
  }
  const body = await upstream.text();
  return new Response(body, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') || 'text/plain; charset=utf-8',
      'X-Upstream-Status': String(upstream.status),
      'Cache-Control': 'no-store',
    },
  });
}
