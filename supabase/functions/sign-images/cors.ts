// CORS for the web app (docs/PWA.md). Pure logic, so node:test covers it. `WEB_ALLOWED_ORIGINS` is a comma-separated list of origins that
// are compared exactly (scheme, host and port): no wildcards, no suffix matching. Unset or empty means no CORS handling at all.
// CORS only decides whether a browser page may read the answer; authorization is unchanged (JWT + authorize_image_access).
export function withCors(
  handler: (req: Request) => Promise<Response>, allowList: () => string | undefined,
): (req: Request) => Promise<Response> {
  return async (req) => {
    const allowed = (allowList() ?? '').split(',').map((o) => o.trim()).filter((o) => o !== '');
    if (allowed.length === 0) return handler(req);
    const origin = req.headers.get('Origin');
    const match = origin !== null && allowed.includes(origin) ? origin : null;
    if (match !== null && req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': match,
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-region',
          'Access-Control-Max-Age': '600',
          Vary: 'Origin',
        },
      });
    }
    let res: Response;
    try {
      res = await handler(req);
    } catch {
      console.error('sign-images: error_class=unhandled');   // an error reply must carry the headers too, or the page cannot read it
      res = new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }
    res.headers.set('Vary', 'Origin');
    if (match !== null) {
      res.headers.set('Access-Control-Allow-Origin', match);
      res.headers.set('Access-Control-Expose-Headers', 'Retry-After');
    }
    return res;
  };
}
