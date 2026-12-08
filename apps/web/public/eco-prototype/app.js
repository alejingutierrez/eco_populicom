// App root — production mount (no tweaks panel, fixed Mando theme)
const { useState, useEffect, useCallback } = React;
const { Sidebar, Header, CommandPalette, MentionDrawer } = window.ECO_SHELL;
// Responsive breakpoint hook (defined in shell.js, loaded earlier). Screens
// and the shell branch inline layouts on this since @media can't reach them.
const useBreakpoint = window.ecoUseBreakpoint || (() => 'desktop');
const ChatDrawer = (window.ECO_CHAT && window.ECO_CHAT.ChatDrawer) || (() => null);
// Analítica (public/eco-analytics.js, cargado en index.html antes que este
// bundle). No-op si el script no cargó (bloqueador, arnés). NO se llama
// `ecoTrack`: Babel convierte los const de nivel superior en `var`, que en un
// script clásico pisa `window.ecoTrack` y lo vuelve recursivo.
const ecoTrackApp = (name, params, opts) => {
  if (window.ecoTrack) return window.ecoTrack(name, params, opts);
  if (opts && opts.callback) opts.callback();
};
// Cómo se llegó a la pantalla que se va a mostrar. Quien navega lo marca justo
// antes de setActive; el page_view lo consume. Sin marca = navegación desde
// dentro de una pantalla (un enlace, un "ver todos").
let ecoNavMethod = 'landing';
function markNav(method) { ecoNavMethod = method; }
const { OverviewScreen, DashboardScreen, MentionsScreen, SearchScreen, SentimentScreen, TopicsScreen, GeographyScreen, AlertsScreen, SettingsScreen, NarrativeScreen, TablaScreen, SalaScreen, RadarScreen } = window.ECO_SCREENS;

// Toast system — replaces browser alert()/confirm() for ephemeral messages.
// Shared state stored on window and observed by the React <ToastHost>.
(function initToastBus() {
  if (window.ecoToast) return;
  const listeners = new Set();
  let nextId = 1;
  window.ecoToast = function (kind, text, opts) {
    const toast = { id: nextId++, kind: kind || 'info', text: String(text || ''), ttl: (opts && opts.ttl) || 3600 };
    listeners.forEach((fn) => fn({ type: 'add', toast }));
    setTimeout(() => {
      listeners.forEach((fn) => fn({ type: 'remove', id: toast.id }));
    }, toast.ttl);
    return toast.id;
  };
  window.ecoConfirm = function (text) {
    return new Promise((resolve) => {
      const id = nextId++;
      const toast = { id, kind: 'confirm', text, onChoice: (v) => resolve(v) };
      listeners.forEach((fn) => fn({ type: 'add', toast }));
    });
  };
  window.__ecoToastBus = { listeners, remove: (id) => listeners.forEach((fn) => fn({ type: 'remove', id })) };
})();

function ToastHost() {
  const [toasts, setToasts] = useState([]);
  useEffect(() => {
    const fn = (evt) => {
      if (evt.type === 'add') setToasts((ts) => [...ts, evt.toast]);
      else if (evt.type === 'remove') setToasts((ts) => ts.filter((t) => t.id !== evt.id));
    };
    window.__ecoToastBus.listeners.add(fn);
    return () => window.__ecoToastBus.listeners.delete(fn);
  }, []);
  const close = (id) => window.__ecoToastBus.remove(id);
  if (toasts.length === 0) return null;
  return (
    <div style={{ position: 'fixed', bottom: 24, right: 24, zIndex: 2500, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {toasts.map((t) => {
        const base = {
          padding: '10px 16px', borderRadius: 8, border: '1px solid var(--hairline)',
          boxShadow: '0 10px 30px rgba(0,0,0,0.25)', fontSize: 12, fontWeight: 600,
          display: 'flex', alignItems: 'center', gap: 10, minWidth: 240, maxWidth: 420,
        };
        const palette = t.kind === 'err' ? { bg: 'var(--neg-bg)', fg: 'var(--neg)' }
          : t.kind === 'ok' ? { bg: 'var(--pos-bg)', fg: 'var(--pos)' }
          : t.kind === 'warn' ? { bg: 'var(--warn-bg)', fg: 'var(--warn)' }
          : t.kind === 'confirm' ? { bg: 'var(--canvas)', fg: 'var(--text)' }
          : { bg: 'var(--canvas-2)', fg: 'var(--text)' };
        return (
          <div key={t.id} style={{ ...base, background: palette.bg, color: palette.fg }}>
            {t.kind !== 'confirm' && <span className="dot" style={{ background: 'currentColor' }} />}
            <span style={{ flex: 1 }}>{t.text}</span>
            {t.kind === 'confirm' ? (
              <>
                <button className="btn" style={{ fontSize: 11 }} onClick={() => { t.onChoice(false); close(t.id); }}>Cancelar</button>
                <button className="btn btn-primary" style={{ fontSize: 11 }} onClick={() => { t.onChoice(true); close(t.id); }}>Confirmar</button>
              </>
            ) : (
              <button onClick={() => close(t.id)} style={{ background: 'transparent', border: 'none', color: 'currentColor', cursor: 'pointer', fontSize: 14, lineHeight: 1 }}>×</button>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Map URL path <-> active screen so deep links, browser back/forward and
// bookmarks all work. `/` y rutas desconocidas resuelven a Overview (vista
// diaria, espejo del correo). El path `/dashboard` sigue funcionando para no
// romper bookmarks; ahora muestra el Scorecard táctico.
const PATH_TO_SCREEN = {
  '/': 'overview',
  '/overview': 'overview',
  '/dashboard': 'dashboard',
  '/mentions': 'mentions',
  '/search': 'search',
  '/sentiment': 'sentiment',
  '/topics': 'topics',
  '/geography': 'geography',
  '/alerts': 'alerts',
  '/settings': 'settings',
  '/narrative': 'narrative',
  // Vista ejecutiva multi-agencia (solo cuando agency === '__all__').
  '/exec/pulso': 'exec-pulso',
  '/exec/tabla': 'exec-tabla',
  '/exec/sala': 'exec-sala',
  '/exec/radar': 'exec-radar',
};
const SCREEN_TO_PATH = {
  overview: '/overview',
  dashboard: '/dashboard',
  mentions: '/mentions',
  search: '/search',
  sentiment: '/sentiment',
  topics: '/topics',
  geography: '/geography',
  alerts: '/alerts',
  settings: '/settings',
  narrative: '/narrative',
  'exec-pulso': '/exec/pulso',
  'exec-tabla': '/exec/tabla',
  'exec-sala': '/exec/sala',
  'exec-radar': '/exec/radar',
};

// Topics has a nested drill-in route (/topics/<slug>). Resolve any such path
// back to the 'topics' screen so deep links and browser Back/forward keep the
// dashboard on the right tab. Exact matches win first.
function screenFromPath(pathname) {
  if (PATH_TO_SCREEN[pathname]) return PATH_TO_SCREEN[pathname];
  if (pathname.indexOf('/topics/') === 0) return 'topics';
  return null;
}

// Error boundary — without this a render crash in any screen white-screens
// the whole dashboard.
class EcoErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) {
    console.error('[ECO] render crash', error, info?.componentStack);
    ecoTrackApp('app_error', { error_type: 'render', error_message: (error && error.message) || String(error) });
  }
  render() {
    if (this.state.error) {
      // WS-A5: antes esto volcaba el stack trace crudo como contenido principal
      // de la pantalla, a un usuario de gobierno. Ahora el stack va detrás de un
      // <details> cerrado (para que soporte igual pueda pedirlo), el mensaje es
      // humano, y la recuperación no usa location.href — que recarga toda la app
      // y pierde el estado — sino que limpia el error y reintenta el render.
      const h = React.createElement;
      const err = this.state.error;
      const detail = String((err && (err.stack || err.message)) || err);
      return h('div', {
        role: 'alert',
        style: {
          padding: 'var(--sp-8)', maxWidth: 620, margin: '10vh auto',
          background: 'var(--canvas)', border: '1px solid var(--hairline-strong)',
          borderRadius: 'var(--r-lg)',
        },
      }, [
        h('div', { key: 'eye', className: 'section-eyebrow', style: { color: 'var(--neg)' } }, 'No se pudo mostrar esta pantalla'),
        h('h2', { key: 'h', style: { margin: 'var(--sp-2) 0 0', fontFamily: 'var(--ff-display)', fontSize: 'var(--fs-display-lg)', lineHeight: 1.2, color: 'var(--text)' } },
          'Algo falló al dibujar esta vista'),
        h('p', { key: 'p1', style: { marginTop: 'var(--sp-3)', fontSize: 'var(--fs-body)', lineHeight: 1.6, color: 'var(--text-2)' } },
          'Tus datos están intactos: el fallo es al pintar la pantalla, no al leerlos. Puedes reintentar, y si vuelve a pasar, prueba otra sección del menú.'),
        h('div', { key: 'btns', style: { marginTop: 'var(--sp-5)', display: 'flex', gap: 'var(--sp-2)', flexWrap: 'wrap' } }, [
          h('button', {
            key: 'r', className: 'btn btn-primary',
            onClick: () => { this.setState({ error: null }); },
          }, 'Reintentar'),
          h('button', {
            key: 'o', className: 'btn',
            onClick: () => { try { localStorage.setItem('eco.active', 'overview'); } catch (_) {} this.setState({ error: null }); },
          }, 'Ir al Overview'),
        ]),
        h('details', { key: 'd', style: { marginTop: 'var(--sp-5)' } }, [
          h('summary', {
            key: 's',
            style: { fontSize: 'var(--fs-body-sm)', color: 'var(--text-3)', cursor: 'pointer' },
          }, 'Detalle técnico (para soporte)'),
          h('pre', {
            key: 'pre',
            style: {
              marginTop: 'var(--sp-2)', padding: 'var(--sp-3)', background: 'var(--surface-inset)',
              borderRadius: 'var(--r-sm)', fontSize: 'var(--fs-overline)', color: 'var(--text-2)',
              whiteSpace: 'pre-wrap', overflow: 'auto', maxHeight: 200, fontFamily: 'var(--ff-mono)',
            },
          }, detail),
        ]),
      ]);
    }
    return this.props.children;
  }
}

// `mando` es el único tema desde WS-F5 (costa y gaceta retirados). El atributo
// data-theme se conserva en <html> por compatibilidad, pero tokens.css ya no
// depende de él: los tokens viven en :root incondicional.
// Claro por defecto desde «Instrumento» (sep-2026); oscuro es modo real, no accidente.
const TWEAK_DEFAULTS = { theme: 'mando', mode: 'light', density: 'normal', collapsed: false };

// El ORDEN de las claves importa: app.js lo usa como secuencia para el prefijo
// numérico de data-screen-label (Object.keys(...).indexOf(active) + 1). Se
// mantiene alineado con getNav() de shell.js; 'search' y las exec-* van al final
// porque no están en el rail de análisis.
const SCREEN_META = {
  overview:  { label: 'Overview',      eyebrow: null },
  topics:    { label: 'Tópicos',       eyebrow: 'Temas detectados' },
  narrative: { label: 'Narrativas',    eyebrow: 'Clusters emergentes · ramificaciones' },
  dashboard: { label: 'Scorecard',     eyebrow: 'Scorecard táctico · tiempo real' },
  mentions:  { label: 'Menciones',     eyebrow: 'Flujo de conversación' },
  sentiment: { label: 'Sentimiento',   eyebrow: 'Análisis emocional' },
  geography: { label: 'Geografía',     eyebrow: '78 municipios · Puerto Rico' },
  alerts:    { label: 'Alertas',       eyebrow: 'Reglas y vigilancia activa' },
  settings:  { label: 'Configuración', eyebrow: 'Usuarios y plantillas' },
  search:    { label: 'Búsqueda',      eyebrow: 'Resultados en todas las menciones' },
  'exec-pulso': { label: 'Pulso ciudadano',     eyebrow: 'Vista ejecutiva · las seis preguntas del ciudadano' },
  'exec-tabla': { label: 'Tabla de posiciones', eyebrow: 'Vista ejecutiva · ranking de salud digital' },
  'exec-sala':  { label: 'Sala de mando',       eyebrow: 'Vista ejecutiva · sala de mando multi-agencia' },
  'exec-radar': { label: 'Radar de crisis',     eyebrow: 'Vista ejecutiva · sala situacional' },
};

// El selector de agencias toma SIEMPRE la lista del backend
// (`AGENCIES_FULL` viene de /api/eco-data). El fallback ya no incluye
// menciones inventadas — si el API falla, mostramos lista vacía y la UI
// resuelve con su empty state en lugar de fingir agencias falsas.
const AGENCIES = (window.ECO_DATA && window.ECO_DATA.AGENCIES_FULL) || [];

// Sentinel de la vista ejecutiva multi-agencia. Cuando la agencia seleccionada
// es '__all__' (solo staff — lo inyecta AGENCIES_FULL), el dashboard muestra
// las 3 pantallas ejecutivas (Tabla / Sala / Radar) en vez de las de una sola
// agencia. Esas pantallas consumen /api/exec-overview (NO /api/eco-data), así
// que da igual que el slug '__all__' no resuelva en el boot de eco-data.
const ALL_AGENCIES_KEY = '__all__';
const EXEC_SCREENS = ['exec-pulso', 'exec-tabla', 'exec-sala', 'exec-radar'];
// La portada es el Pulso ciudadano (8-dic-2026); Tabla, Sala y Radar siguen detrás.
const DEFAULT_EXEC_SCREEN = 'exec-pulso';
function isExecScreen(key) { return EXEC_SCREENS.indexOf(key) !== -1; }

function App() {
  const [theme] = useState(TWEAK_DEFAULTS.theme);
  // `eco.mode.v2`, no `eco.mode`: la clave vieja se escribía en CADA carga, así
  // que nadie la había elegido. Ver el script del <head> de index.html.
  const [mode, setMode] = useState(() => localStorage.getItem('eco.mode.v2') || TWEAK_DEFAULTS.mode);
  const [density] = useState(TWEAK_DEFAULTS.density);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('eco.collapsed') === 'true');
  const bp = useBreakpoint();
  // Off-canvas navigation drawer state (only meaningful at <=768px).
  const [menuOpen, setMenuOpen] = useState(false);
  // On tablet the rail auto-collapses to an icon column (CSS sets 64px); on
  // mobile it becomes a full-label off-canvas drawer; on desktop honor the
  // user's toggle. Keeping the rendered `collapsed` in sync with the CSS grid
  // width is what prevents labels from clipping inside a 64px column.
  const effectiveCollapsed = bp === 'tablet' ? true : bp === 'mobile' ? false : collapsed;
  // Close the drawer whenever we leave mobile (e.g. rotate / resize up).
  useEffect(() => { if (bp !== 'mobile' && menuOpen) setMenuOpen(false); }, [bp, menuOpen]);

  // URL path is the source of truth for the active screen on initial load, so
  // deep links like /mentions or /geography work from a fresh browser.
  const [active, setActiveRaw] = useState(() => {
    const fromPath = screenFromPath(location.pathname);
    return fromPath || localStorage.getItem('eco.active') || 'overview';
  });
  const setActive = useCallback((next) => {
    const path = SCREEN_TO_PATH[next];
    // Push the section's base path even when already on that section (e.g.
    // clicking "Tópicos" while drilled into a topic) so nested screens can
    // collapse their drill-in. pushState doesn't emit popstate, so we also fire
    // a custom event that the nested screens listen for.
    if (path && location.pathname !== path) {
      history.pushState({ eco: next }, '', path);
      window.dispatchEvent(new Event('eco:locationchange'));
    }
    setActiveRaw(next);
  }, []);

  // Keep the app in sync when the user presses back/forward in the browser.
  useEffect(() => {
    const handler = () => {
      const fromPath = screenFromPath(location.pathname);
      if (fromPath) { markNav('back_forward'); setActiveRaw(fromPath); }
    };
    window.addEventListener('popstate', handler);
    return () => window.removeEventListener('popstate', handler);
  }, []);

  const [agency, setAgency] = useState(() => {
    // Prefer the live agency list from /api/eco-data over the seed mock — the
    // mock has fictional slugs (dtop, salud) that aren't in the real DB, so
    // falling back to AGENCIES[0] picked a slug the backend would never honor.
    const list = (window.ECO_DATA && window.ECO_DATA.AGENCIES_FULL) || AGENCIES;
    const saved = localStorage.getItem('eco.agency');
    if (saved && list.some((a) => a.key === saved)) return saved;
    // Honor the JWT-bound agency before falling back to the alphabetically
    // first slug (otherwise a ddecpr user lands on aaa charts at first boot).
    const jwtSlug = window.ECO_DATA && window.ECO_DATA.USER_AGENCY_SLUG;
    if (jwtSlug && list.some((a) => a.key === jwtSlug)) return jwtSlug;
    return (list[0] && list[0].key) || 'aaa';
  });
  // Mismo default que pide el boot de index.html (window.ECO_DEFAULT_PERIOD),
  // para que el chip iluminado y la ventana consultada nunca discrepen.
  const [period, setPeriod] = useState(() => localStorage.getItem('eco.period') || window.ECO_DEFAULT_PERIOD || '7D');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [drawerMention, setDrawerMention] = useState(null);
  const [mentionsFilter, setMentionsFilter] = useState(null);
  // Query del buscador global. La setea el command palette (⌘K → "ver todos
  // los resultados") y la lee SearchScreen. Inicializa desde ?q= si el usuario
  // entra por deep-link a /search.
  const [searchQuery, setSearchQuery] = useState(() => {
    try { return new URLSearchParams(location.search).get('q') || ''; } catch (_) { return ''; }
  });

  // Sesión + RBAC: el SPA consulta /api/auth/me al boot para gatear navegación y
  // controles (rol, capacidades, páginas permitidas por usuario). window.ECO_SESSION
  // lo leen shell.js (filtros de nav/⌘K) y screens.js (gating de tabs de config).
  const [session, setSession] = useState(() => window.ECO_SESSION || null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { user: null }))
      .then((d) => {
        if (cancelled || !d || !d.user) return;
        window.ECO_SESSION = d.user; setSession(d.user);
        if (window.ecoAnalytics) window.ecoAnalytics.setUser(d.user);
        // login / sign_up los deja /sign-in en sessionStorage: se emiten aquí,
        // ya con user_id, en vez de perderse en la navegación hacia la SPA.
        try {
          const pending = JSON.parse(sessionStorage.getItem('eco.analytics.pending') || '[]');
          sessionStorage.removeItem('eco.analytics.pending');
          pending.forEach((e) => e && e.event && ecoTrackApp(e.event, e.params));
        } catch (_) {}
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  // Guard de deep-link: si el usuario no puede ver la pantalla activa (override de
  // páginas o capacidad insuficiente), redirige a overview.
  useEffect(() => {
    if (session && typeof window.ecoCanSeePage === 'function' && !window.ecoCanSeePage(active)) {
      markNav('redirect');
      setActive('overview');
    }
  }, [session, active, setActive]);

  // Coherencia agencia ↔ pantalla para la vista ejecutiva '__all__'.
  //  • Con '__all__' seleccionada: si la pantalla activa NO es ejecutiva
  //    (una de una sola agencia), saltar a la pantalla ejecutiva por defecto.
  //    Esto también corre tras el reload que dispara el cambio de agencia, así
  //    que seleccionar "TODAS" aterriza en Sala de mando.
  //  • Con una agencia real seleccionada: si la pantalla activa es ejecutiva,
  //    volver a overview (evita quedar atascado en una vista multi-agencia).
  useEffect(() => {
    if (agency === ALL_AGENCIES_KEY) {
      if (!isExecScreen(active)) { markNav('redirect'); setActive(DEFAULT_EXEC_SCREEN); }
    } else if (isExecScreen(active)) {
      markNav('redirect');
      setActive('overview');
    }
  }, [agency, active, setActive]);

  useEffect(() => { localStorage.setItem('eco.active', active); }, [active]);
  const firstMode = React.useRef(true);
  useEffect(() => {
    localStorage.setItem('eco.mode.v2', mode);
    if (firstMode.current) { firstMode.current = false; return; }
    ecoTrackApp('theme_change', { mode });
  }, [mode]);
  useEffect(() => { localStorage.setItem('eco.collapsed', String(collapsed)); }, [collapsed]);

  // Sign-out helper exposed globally so the sidebar user menu can call it.
  window.ecoSignOut = useCallback(async () => {
    await new Promise((resolve) => ecoTrackApp('logout', null, { callback: resolve }));
    if (window.ecoAnalytics) window.ecoAnalytics.clearUser();
    try {
      await fetch('/api/auth/session', { method: 'DELETE', credentials: 'same-origin' });
    } catch (_) {}
    try { localStorage.clear(); } catch (_) {}
    location.href = '/sign-in';
  }, []);

  // Period and agency drive the /api/eco-data query. A reload re-runs the
  // boot loader with the new slug/period so the dashboard reflects real data.
  const firstRun = React.useRef(true);
  useEffect(() => {
    const prev = localStorage.getItem('eco.period');
    localStorage.setItem('eco.period', period);
    if (firstRun.current) return;
    if (prev !== period) {
      ecoTrackApp('period_change', { from_period: prev, to_period: period }, { callback: () => window.location.reload() });
    }
  }, [period]);
  useEffect(() => {
    const prev = localStorage.getItem('eco.agency');
    localStorage.setItem('eco.agency', agency);
    if (firstRun.current) { firstRun.current = false; return; }
    if (prev !== agency) {
      ecoTrackApp('agency_change', { from_agency: prev, to_agency: agency }, { callback: () => window.location.reload() });
    }
  }, [agency]);

  useEffect(() => {
    // index.html ya pone data-theme/data-mode en <html> para que los tokens
    // existan desde el primer byte (sin FOUC, y para que un crash de render no
    // deje al error boundary sin sistema de diseño). Esto sólo los mantiene en
    // sync cuando el usuario cambia de modo.
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-mode', mode);
    document.documentElement.setAttribute('data-density', density);
  }, [theme, mode, density]);

  useEffect(() => {
    const handler = (e) => {
      const metaKey = e.metaKey || e.ctrlKey;
      if (metaKey && e.key.toLowerCase() === 'k') { e.preventDefault(); openCommand('keyboard'); return; }
      if (metaKey && e.key === 'Enter') {
        e.preventDefault();
        setChatOpen((v) => { if (!v) ecoTrackApp('chat_open', { trigger: 'keyboard' }); return !v; });
        return;
      }
      if (e.key === 'Escape') { setCmdOpen(false); setDrawerMention(null); setChatOpen(false); return; }
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      if (!metaKey && !e.altKey) {
        const map = { o: 'overview', d: 'dashboard', m: 'mentions', s: 'sentiment', t: 'topics', g: 'geography', a: 'alerts', n: 'narrative' };
        const k = e.key.toLowerCase();
        if (map[k]) { markNav('keyboard'); setActive(map[k]); return; }
        if (e.key === '[' || e.key === ']') { setCollapsed(!collapsed); return; }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [collapsed]);

  // Contexto que viaja en todo evento + page_view virtual por pantalla.
  useEffect(() => {
    if (window.ecoAnalytics) window.ecoAnalytics.setContext({ agency_slug: agency, period, screen_name: active });
  }, [agency, period, active]);
  useEffect(() => {
    const label = (SCREEN_META[active] || {}).label || active;
    document.title = label + ' · ECO';
    ecoTrackApp('page_view', {
      page_location: location.origin + location.pathname,
      page_path: location.pathname,
      page_title: document.title,
      nav_method: ecoNavMethod || 'in_page',
    });
    ecoNavMethod = null;
  }, [active]);
  useEffect(() => {
    if (!drawerMention) return;
    ecoTrackApp('mention_open', {
      mention_source: drawerMention.source || drawerMention.platform || drawerMention.pageType,
      mention_sentiment: drawerMention.sentiment,
      mention_domain: drawerMention.domain,
    });
  }, [drawerMention && drawerMention.id]);
  const openCommand = (trigger) => { ecoTrackApp('command_palette_open', { trigger }); setCmdOpen(true); };
  const openChat = (trigger) => { ecoTrackApp('chat_open', { trigger }); setChatOpen(true); };

  const screenMeta = SCREEN_META[active];
  const ScreenComponent = {
    overview: OverviewScreen,
    dashboard: DashboardScreen,
    mentions: MentionsScreen,
    search: SearchScreen,
    sentiment: SentimentScreen,
    topics: TopicsScreen,
    geography: GeographyScreen,
    alerts: AlertsScreen,
    settings: SettingsScreen,
    narrative: NarrativeScreen,
    'exec-pulso': PulsoScreen,
    'exec-tabla': TablaScreen,
    'exec-sala': SalaScreen,
    'exec-radar': RadarScreen,
  }[active];

  return (
    <div className="eco-app" data-collapsed={effectiveCollapsed} data-menu-open={menuOpen} data-density={density} data-chat-open={chatOpen}>
      <Sidebar
        active={active} onNav={(k) => { markNav('sidebar'); setActive(k); setMenuOpen(false); }}
        collapsed={effectiveCollapsed} setCollapsed={setCollapsed}
        agency={((window.ECO_DATA && window.ECO_DATA.AGENCIES_FULL) || AGENCIES).find(a => a.key === agency)}
        agencies={(window.ECO_DATA && window.ECO_DATA.AGENCIES_FULL) || AGENCIES}
        setAgency={setAgency}
        mode={mode} setMode={setMode}
      />
      {bp === 'mobile' && menuOpen && <div className="eco-menu-backdrop" onClick={() => setMenuOpen(false)} />}
      <div className="eco-main">
        <Header
          title={screenMeta.label}
          period={period} setPeriod={setPeriod}
          agency={agency}
          agencies={(window.ECO_DATA && window.ECO_DATA.AGENCIES_FULL) || AGENCIES}
          onOpenCommand={() => openCommand('button')}
          onOpenMenu={() => setMenuOpen(true)}
          onOpenChat={() => openChat('button')}
          // Narrativas (oct-2026) usa ventanas FIJAS por bloque —serie de 30
          // días, tablero 7 contra 7, mapa de 26 semanas, propagación de toda
          // la vida— que terminan ayer. Un selector que solo moviera una parte
          // de la página la haría contradecirse (pasó en ago-2026), así que ahí
          // se oculta y el header dice qué ventanas usa.
          showPeriod={active !== 'narrative'}
        />
        <main className="eco-page"
          data-screen-label={`${String(Object.keys(SCREEN_META).indexOf(active) + 1).padStart(2, '0')} ${screenMeta.label}`}>
          <ScreenComponent
            onMentionClick={setDrawerMention}
            period={period} setPeriod={setPeriod}
            mentionsFilter={mentionsFilter} setMentionsFilter={setMentionsFilter}
            searchQuery={searchQuery} setSearchQuery={setSearchQuery}
            agency={agency}
            setActive={setActive}
            bp={bp}
          />
        </main>
      </div>

      {cmdOpen && <CommandPalette
        onClose={() => setCmdOpen(false)}
        onNav={(k) => { markNav('command_palette'); setActive(k); setCmdOpen(false); }}
        onSetPeriod={(p) => { setPeriod(p); }}
        onSetMode={(m) => { setMode(m); }}
        onMentionClick={(m) => { setDrawerMention(m); setCmdOpen(false); }}
        onOpenMentionsWithFilter={(f) => { markNav('command_palette'); setMentionsFilter(f); setActive('mentions'); }}
        onSearchAll={(query) => {
          ecoTrackApp('search', { search_term: query, search_source: 'command_palette' });
          markNav('command_palette'); setSearchQuery(query); setActive('search'); setCmdOpen(false);
        }}
      />}
      {drawerMention && (
        <MentionDrawer
          mention={drawerMention}
          onClose={() => setDrawerMention(null)}
          onNavigate={(screen) => { markNav('mention_drawer'); setDrawerMention(null); setActive(screen); }}
          onMentionClick={(m) => setDrawerMention(m)}
        />
      )}
      <ChatDrawer
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        agency={agency}
        period={period}
        screen={active}
        screenLabel={screenMeta.label}
        filters={mentionsFilter || (searchQuery ? { q: searchQuery } : null)}
      />
      <ToastHost />
    </div>
  );
}

function boot() {
  if (!window.ECO_DATA || !window.ECO_SHELL || !window.ECO_SCREENS) {
    setTimeout(boot, 30);
    return;
  }
  const root = document.getElementById('eco-root');
  if (!root) { setTimeout(boot, 30); return; }
  ReactDOM.createRoot(root).render(
    <EcoErrorBoundary>
      <App />
    </EcoErrorBoundary>
  );
}
boot();
