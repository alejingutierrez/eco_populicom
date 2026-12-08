import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/session';

// Dashboard UI + dashboard-private API routes. Everything else (public assets,
// auth pages, auth API, health check, Leaflet tiles) passes through.
//
// ⚠️ DOS listas, y AMBAS son necesarias:
//   - `config.matcher` (abajo) decide qué requests INVOCAN el middleware.
//   - `PROTECTED_PATHS` (aquí) decide cuáles EXIGEN sesión.
// Añadir una ruta solo al matcher no protege nada: el middleware corre,
// `isProtected()` devuelve false y la request pasa. Pasó con
// /api/eco-executive-summary y /api/eco-terms (#98 solo tocó el matcher, y
// eco-terms siguió respondiendo 500 sin sesión en prod en vez de 401).
const PROTECTED_PATHS = [
  /^\/overview(\/.*)?$/,
  /^\/dashboard(\/.*)?$/,
  /^\/mentions(\/.*)?$/,
  /^\/search(\/.*)?$/,
  /^\/sentiment(\/.*)?$/,
  /^\/topics(\/.*)?$/,
  /^\/geography(\/.*)?$/,
  /^\/alerts(\/.*)?$/,
  /^\/settings(\/.*)?$/,
  /^\/narrative(\/.*)?$/,
  /^\/exec(\/.*)?$/,
  // Maqueta estática de la vista ejecutiva: se servía sin sesión.
  /^\/exec-mockups(\/.*)?$/,
  /^\/api\/exec-overview(\/.*)?$/,
  /^\/api\/overview(\/.*)?$/,
  /^\/api\/eco-data(\/.*)?$/,
  /^\/api\/eco-geo(\/.*)?$/,
  /^\/api\/geo(\/.*)?$/,
  /^\/api\/eco-mentions(\/.*)?$/,
  /^\/api\/eco-insights(\/.*)?$/,
  /^\/api\/eco-metric-insight(\/.*)?$/,
  /^\/api\/eco-topic-description(\/.*)?$/,
  /^\/api\/eco-executive-summary(\/.*)?$/,
  /^\/api\/eco-terms(\/.*)?$/,
  /^\/api\/alerts(\/.*)?$/,
  /^\/api\/agencies(\/.*)?$/,
  /^\/api\/users(\/.*)?$/,
  /^\/api\/ai(\/.*)?$/,
  /^\/api\/narrative(\/.*)?$/,
  /^\/api\/scorecard(\/.*)?$/,
  /^\/api\/mentions(\/.*)?$/,
  /^\/api\/sentiment(\/.*)?$/,
  /^\/api\/chat(\/.*)?$/,
  // El reporte exportable devuelve el período completo de una agencia: nunca
  // puede servirse sin sesión.
  /^\/api\/export(\/.*)?$/,
  // Configuración, historial, vista previa y envío de prueba de los reportes.
  // Estaban fuera del middleware: sin él no hay cabeceras de identidad y el
  // chequeo de agencia de cada ruta se quedaba sin datos con los que decidir.
  /^\/api\/reports(\/.*)?$/,
  // Importación de exportes (Configuración → Importar menciones) y panel de
  // calidad. Solo estas rutas de /api/admin: /api/admin/diagnostics se
  // autentica con el secreto del cron, no con sesión.
  /^\/api\/admin\/imports(\/.*)?$/,
  // Panel de calidad de la interpretación: sesión + capacidad manage_users.
  /^\/api\/admin\/quality(\/.*)?$/,
];

function isProtected(pathname: string): boolean {
  return PROTECTED_PATHS.some((re) => re.test(pathname));
}

// Conservative CSP that allows the known externals the dashboard depends on:
//   - Leaflet core + tiles from unpkg and CARTO basemaps
//   - Google Fonts (css + gstatic)
//   - React + ReactDOM from unpkg
//   - Google Tag Manager / GA4 (ver GA más abajo)
//   - Inline <style> in the prototype index.html (acceptable: the file is
//     server-rendered, not user-content, so no XSS vector through it)
// Google Tag Manager + GA4 (public/eco-analytics.js): gtm.js/gtag.js salen de
// googletagmanager.com y los hits van a *.google-analytics.com /
// *.analytics.google.com (región incluida, p. ej. region1.google-analytics.com).
// tagmanager.google.com + gstatic son del modo Vista previa de GTM.
const GA = {
  script: 'https://www.googletagmanager.com https://tagmanager.google.com',
  style: 'https://www.googletagmanager.com https://tagmanager.google.com',
  img: 'https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com https://ssl.gstatic.com https://www.gstatic.com',
  connect: 'https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com',
};

const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://unpkg.com ${GA.script}`,
  `style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com ${GA.style}`,
  "font-src 'self' https://fonts.gstatic.com data:",
  // basemaps.cartocdn.com sin subdominio: los tiles con llave (rastertiles/…?key=) de oct-2026.
  `img-src 'self' data: blob: https://basemaps.cartocdn.com https://*.basemaps.cartocdn.com https://*.tile.openstreetmap.org ${GA.img}`,
  `connect-src 'self' https://cognito-idp.us-east-1.amazonaws.com ${GA.connect}`,
  // 'self' permite que páginas del mismo origen (p. ej. el prototype del
  // dashboard) embeban /settings/reports en un iframe. Cross-origin sigue
  // bloqueado, así que no abre vector de clickjacking.
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function addSecurityHeaders(response: NextResponse, request: NextRequest): NextResponse {
  // Headers applied to every matched response (including redirects / 401s).
  response.headers.set('Content-Security-Policy', CSP);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  // SAMEORIGIN match con frame-ancestors 'self' arriba: permite embedding
  // desde el prototype same-origin pero impide cross-origin clickjacking.
  response.headers.set('X-Frame-Options', 'SAMEORIGIN');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  // Only advertise HSTS once the ALB is serving HTTPS — on plain HTTP browsers
  // ignore it, but when we move to TLS this turns on automatically.
  const proto = request.headers.get('x-forwarded-proto') || request.nextUrl.protocol.replace(':', '');
  if (proto === 'https') {
    response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (!isProtected(pathname)) return NextResponse.next();

  const session = await getSessionFromRequest(request);
  if (session) {
    const headers = new Headers(request.headers);
    // Las cabeceras de identidad solo las fija el middleware. Se borran las que
    // traiga el cliente: si el token no tenía correo o agencia, la cabecera del
    // cliente sobrevivía y pasaba por identidad verificada.
    headers.delete('x-eco-user-sub');
    headers.delete('x-eco-user-email');
    headers.delete('x-eco-user-agency');
    headers.set('x-eco-user-sub', session.sub);
    if (session.email) headers.set('x-eco-user-email', session.email);
    if (session.agencySlug) headers.set('x-eco-user-agency', session.agencySlug);
    return addSecurityHeaders(NextResponse.next({ request: { headers } }), request);
  }

  // API routes get a 401 JSON; everything else bounces to sign-in.
  if (pathname.startsWith('/api/')) {
    return addSecurityHeaders(
      NextResponse.json({ error: 'Not authenticated' }, { status: 401 }),
      request,
    );
  }
  const redirect = request.nextUrl.clone();
  redirect.pathname = '/sign-in';
  redirect.search = `?next=${encodeURIComponent(pathname + (search || ''))}`;
  return addSecurityHeaders(NextResponse.redirect(redirect), request);
}

export const config = {
  matcher: [
    '/overview/:path*',
    '/dashboard/:path*',
    '/mentions/:path*',
    '/search/:path*',
    '/sentiment/:path*',
    '/topics/:path*',
    '/geography/:path*',
    '/alerts/:path*',
    '/settings/:path*',
    '/narrative/:path*',
    '/exec/:path*',
    '/exec',
    '/exec-mockups/:path*',
    '/exec-mockups',
    '/overview',
    '/dashboard',
    '/mentions',
    '/search',
    '/sentiment',
    '/topics',
    '/geography',
    '/alerts',
    '/settings',
    '/narrative',
    '/api/exec-overview/:path*',
    '/api/exec-overview',
    '/api/overview/:path*',
    '/api/eco-data/:path*',
    '/api/eco-geo/:path*',
    // Análisis de la página de Geografía (/api/geo/analysis).
    '/api/geo/:path*',
    '/api/eco-mentions/:path*',
    '/api/eco-insights/:path*',
    '/api/eco-metric-insight/:path*',
    '/api/eco-topic-description/:path*',
    // Un `:path*` NO cubre la ruta desnuda en todos los casos, así que los
    // endpoints sin segmentos hijos se listan en las DOS formas (igual que
    // /api/exec-overview arriba). Se omitió al añadir el endpoint y quedó
    // accesible sin sesión en prod: `resolveAgencyId` sin sesión acepta
    // `?agency=<slug>` (rama "public/seed"), así que un anónimo podía pedir el
    // resumen de cualquier agencia. El endpoint además tiene su propio
    // requireAuth como defensa en profundidad.
    '/api/eco-executive-summary/:path*',
    '/api/eco-executive-summary',
    // eco-terms (nube de palabras) también estaba fuera del matcher y respondía
    // sin sesión — verificado en prod: devolvía 500 de SQL en vez de 401, que es
    // la señal de que la query se estaba ejecutando para un anónimo.
    '/api/eco-terms/:path*',
    '/api/eco-terms',
    '/api/alerts/:path*',
    '/api/agencies/:path*',
    '/api/users/:path*',
    '/api/ai/:path*',
    '/api/narrative/:path*',
    // El Scorecard se consume en su raíz: van las dos formas.
    '/api/scorecard/:path*',
    '/api/scorecard',
    // Análisis de la página de Menciones (/api/mentions/analysis).
    '/api/mentions/:path*',
    // Análisis de la página de Sentimiento (/api/sentiment/analysis).
    '/api/sentiment/:path*',
    '/api/chat/:path*',
    '/api/export/:path*',
    '/api/reports',
    '/api/reports/:path*',
    '/api/admin/imports',
    '/api/admin/imports/:path*',
    '/api/admin/quality',
    '/api/admin/quality/:path*',
  ],
};
