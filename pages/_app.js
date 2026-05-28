import "../styles/globals.css";
import Head from 'next/head';
import { useState, useEffect, createContext, useContext, useMemo, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../utils/supabaseClient';
import LoadingOverlay from '../components/LoadingOverlay';

// Auth Context
const AuthContext = createContext();
const LoadingOverlayContext = createContext();

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};

export const useLoadingOverlay = () => {
  const context = useContext(LoadingOverlayContext);
  if (!context) {
    throw new Error('useLoadingOverlay must be used within LoadingOverlayProvider');
  }
  return context;
};

export default function MyApp({ Component, pageProps }) {
  try { console.log("🧱 _app render", Component?.name); } catch (e) {}
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [overlayState, setOverlayState] = useState({ visible: false });
  const router = useRouter();
  const overlayShownAtRef = useRef(0);
  const overlayHideTimerRef = useRef(null);
  const overlayStateRef = useRef({ visible: false });

  const clearOverlayHideTimer = useCallback(() => {
    if (!overlayHideTimerRef.current) return;
    clearTimeout(overlayHideTimerRef.current);
    overlayHideTimerRef.current = null;
  }, []);

  const showLoadingOverlay = useCallback((config = {}) => {
    clearOverlayHideTimer();
    overlayShownAtRef.current = Date.now();
    const next = {
      visible: true,
      eyebrow: '',
      title: 'Working the next beat',
      caption: 'This fills the dead time while the model catches up.',
      messages: [],
      minVisibleMs: 0,
      routeTransition: false,
      ...config,
    };
    overlayStateRef.current = next;
    setOverlayState(next);
  }, [clearOverlayHideTimer]);

  const updateLoadingOverlay = useCallback((config = {}) => {
    const prev = overlayStateRef.current && typeof overlayStateRef.current === 'object'
      ? overlayStateRef.current
      : { visible: false };
    const next = {
      ...prev,
      ...config,
      visible: config.visible ?? prev.visible ?? true,
      messages: Array.isArray(config.messages) ? config.messages : prev.messages,
    };
    overlayStateRef.current = next;
    setOverlayState(next);
  }, []);

  const hideLoadingOverlay = useCallback((options = {}) => {
    const current = overlayStateRef.current && typeof overlayStateRef.current === 'object'
      ? overlayStateRef.current
      : { visible: false, minVisibleMs: 0 };
    if (!current.visible) return;

    clearOverlayHideTimer();
    const minVisibleMs = Number.isFinite(Number(options.minVisibleMs))
      ? Number(options.minVisibleMs)
      : Math.max(0, Number(current.minVisibleMs) || 0);
    const elapsed = Date.now() - overlayShownAtRef.current;
    const remaining = Math.max(0, minVisibleMs - elapsed);

    const finishHide = () => {
      overlayStateRef.current = { ...current, visible: false };
      setOverlayState((prev) => ({ ...prev, visible: false }));
      overlayHideTimerRef.current = null;
    };

    if (remaining <= 0) {
      finishHide();
      return;
    }

    overlayHideTimerRef.current = setTimeout(finishHide, remaining);
  }, [clearOverlayHideTimer]);

  useEffect(() => {
    return () => clearOverlayHideTimer();
  }, []);

  // Network instrumentation: log every fetch with a stack trace.
  // This is diagnostic-only; it does not change request/response handling.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.__fetchInstrumented) return;
    if (!window.fetch) return;

    // Opt-in: stack traces are very noisy in devtools.
    const includeFetchStackTrace = process.env.NEXT_PUBLIC_FETCH_TRACE_STACK === '1';

    window.__fetchInstrumented = true;
    window.__fetchCount = 0;
    window.__fetchLog = [];

    const originalFetch = window.fetch.bind(window);

    window.fetch = async (...args) => {
      window.__fetchCount += 1;

      let url = args[0];
      try {
        if (typeof args[0] === 'object' && args[0] && 'url' in args[0]) {
          url = args[0].url;
        }
      } catch (e) {}

      const method = (args[1] && args[1].method) ? String(args[1].method).toUpperCase() : 'GET';
      const entry = { n: window.__fetchCount, ts: Date.now(), method, url };
      try {
        window.__fetchLog.push(entry);
        if (window.__fetchLog.length > 200) window.__fetchLog.shift();
      } catch (e) {}

      try {
        console.log(`[FETCH #${entry.n}] ${entry.method} ${entry.url}`);
        if (includeFetchStackTrace) console.trace();
      } catch (e) {}

      return originalFetch(...args);
    };
  }, []);

  useEffect(() => {
    // Check active session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
      setLoading(false);
    });

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });

    return () => subscription.unsubscribe();
  }, []);

  // Protect routes
  useEffect(() => {
    if (!loading) {
      const publicRoutes = ['/login', '/signup'];
      const isPublicRoute = publicRoutes.includes(router.pathname);

      if (!user && !isPublicRoute) {
        router.push('/login');
      }
    }
  }, [user, loading, router.pathname]);

  // Debug: trace route change starts to identify which component triggers redirects
  useEffect(() => {
    const includeRouteStackTrace = process.env.NEXT_PUBLIC_ROUTE_TRACE_STACK === '1';

    const handleRouteStart = (url) => {
      try {
        console.log('[ROUTE CHANGE START]', url, { from: router.asPath });
        if (includeRouteStackTrace) console.trace();
      } catch (e) {}
    };

    router.events.on('routeChangeStart', handleRouteStart);
    return () => {
      try { router.events.off('routeChangeStart', handleRouteStart); } catch (e) {}
    };
  }, [router.events, router.asPath]);

  useEffect(() => {
    const handleRouteComplete = () => {
      if (!overlayStateRef.current?.routeTransition) return;
      hideLoadingOverlay();
    };

    const handleRouteError = () => {
      if (!overlayStateRef.current?.routeTransition) return;
      hideLoadingOverlay();
    };

    router.events.on('routeChangeComplete', handleRouteComplete);
    router.events.on('routeChangeError', handleRouteError);
    return () => {
      try { router.events.off('routeChangeComplete', handleRouteComplete); } catch (e) {}
      try { router.events.off('routeChangeError', handleRouteError); } catch (e) {}
    };
  }, [hideLoadingOverlay, router.events]);

  try { console.log("🧱 Rendering page:", Component?.name); } catch (e) {}

  const loadingOverlayValue = useMemo(() => ({
    overlayState,
    showLoadingOverlay,
    updateLoadingOverlay,
    hideLoadingOverlay,
  }), [hideLoadingOverlay, overlayState, showLoadingOverlay, updateLoadingOverlay]);

  return (
    <AuthContext.Provider value={{ user, setUser }}>
      <LoadingOverlayContext.Provider value={loadingOverlayValue}>
        <Head>
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="theme-color" media="(prefers-color-scheme: light)" content="#000000" />
          <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#000000" />
          <meta name="color-scheme" content="dark" />
          <link rel="manifest" href="/manifest.json" />
        </Head>
        <Component {...pageProps} />
        <LoadingOverlay
          visible={overlayState.visible === true}
          eyebrow={overlayState.eyebrow}
          title={overlayState.title}
          caption={overlayState.caption}
          messages={overlayState.messages}
        />
      </LoadingOverlayContext.Provider>
    </AuthContext.Provider>
  );
}
