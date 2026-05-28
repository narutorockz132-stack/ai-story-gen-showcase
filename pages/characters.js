import { useEffect, useState, useRef, useMemo } from "react";
import { useRouter } from "next/router";
import { supabase } from '../utils/supabaseClient';
import { useAuth, useLoadingOverlay } from './_app';
import { ArrowRight, RefreshCw, Trash2 } from "lucide-react";
import LoadingOverlay from '../components/LoadingOverlay';
import { countWords, safeTrimToWords } from "../utils/wordUtils";
import { getLoadingPreset } from '../lib/loading/presets';

const MAX_CHARACTER_DESCRIPTION_WORDS = 150;

export default function CharactersPage() {
  const router = useRouter();
  const { title, idea } = router.query;
  const { user } = useAuth();
  const { showLoadingOverlay } = useLoadingOverlay();

  useEffect(() => {
    try {
      document?.documentElement?.classList?.remove?.('editor-page');
      document?.body?.classList?.remove?.('editor-page');
    } catch (e) {}
  }, []);

  const getCanonicalStoryId = () => {
    try {
      const raw = router.query?.story ?? router.query?.storyId;
      const v = Array.isArray(raw) ? raw[0] : raw;
      return v ? String(v) : null;
    } catch (e) {
      return null;
    }
  };

  const storyId = getCanonicalStoryId();

  // Enable with `?debugClobber=1` to trace overwrites of controlled inputs.
  const clobberDiagEnabled = () => {
    try {
      if (typeof window === 'undefined') return false;
      const sp = new URLSearchParams(window.location.search);
      const v = sp.get('debugClobber');
      return v === '1' || v === 'true' || v === 'yes';
    } catch (e) {
      return false;
    }
  };

  const describeActiveEl = () => {
    try {
      if (typeof document === 'undefined') return null;
      const el = document.activeElement;
      if (!el) return null;
      const tag = String(el.tagName || '').toLowerCase();
      const name = el.getAttribute ? el.getAttribute('name') : null;
      const id = el.getAttribute ? el.getAttribute('id') : null;
      return { tag, name, id };
    } catch (e) {
      return null;
    }
  };

  const logClobber = (label, payload = {}) => {
    try {
      if (!clobberDiagEnabled()) return;
      console.groupCollapsed(`%c[CLOBBER] ${label}`, 'color:#ff5a5f;font-weight:bold', {
        ...payload,
        activeEl: describeActiveEl(),
      });
      console.trace('[CLOBBER trace]');
      console.groupEnd();
    } catch (e) {}
  };

  const [characters, _setCharacters] = useState([
    { name: "", description: "" },
    { name: "", description: "" },
    { name: "", description: "" },
  ]);

  const setCharacters = (next, meta = null) => {
    if (!clobberDiagEnabled()) {
      _setCharacters(next);
      return;
    }
    _setCharacters((prev) => {
      const resolved = (typeof next === 'function') ? next(prev) : next;
      try {
        const prevArr = Array.isArray(prev) ? prev : [];
        const nextArr = Array.isArray(resolved) ? resolved : [];
        const prevLen = prevArr.length;
        const nextLen = nextArr.length;
        if (prevLen !== nextLen) {
          logClobber('setCharacters(length)', { ...(meta && typeof meta === 'object' ? meta : {}), from: prevLen, to: nextLen });
        }
      } catch (e) {}
      return resolved;
    });
  };
  const [newChar, setNewChar] = useState({ name: "", description: "" });
  const [loading, setLoading] = useState(false);
  const [creatingStory, setCreatingStory] = useState(false);
  const [error, setError] = useState(null);
  const charactersOverlayConfig = useMemo(() => getLoadingPreset('generatingCharacters'), []);
  const pendingAutoCharacters = router.isReady
    && !loading
    && !creatingStory
    && !!title
    && !!idea
    && Array.isArray(characters)
    && characters.length > 0
    && characters.every((c) => !c.name && !c.description);

  // Cache the current Supabase access token for API-route auth (RLS-safe).
  const accessTokenRef = useRef(null);
  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession()
      .then(({ data }) => {
        if (!mounted) return;
        accessTokenRef.current = data?.session?.access_token || null;
      })
      .catch(() => {});

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      accessTokenRef.current = session?.access_token || null;
    });

    return () => {
      mounted = false;
      try { subscription?.unsubscribe?.(); } catch (e) {}
    };
  }, []);

  const getAuthHeaders = () => {
    const token = accessTokenRef.current;
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  useEffect(() => {
    if (!router.isReady) return;

    // Load characters from Supabase (story.characters is the source of truth)
    const sid = (() => {
      try {
        const raw = Array.isArray(storyId) ? storyId[0] : storyId;
        return raw ? String(raw) : null;
      } catch (e) {
        return null;
      }
    })();
    if (!sid) return;

    (async () => {
      try {
        const { data, error } = await supabase
          .from('stories')
          .select('characters')
          .eq('id', sid)
          .maybeSingle();

        if (error) {
          console.warn('[CHARACTERS] Failed to fetch story.characters:', error);
          return;
        }

        const chars = data?.characters;
        if (Array.isArray(chars) && chars.length > 0) {
          setCharacters(chars);
        }
      } catch (err) {
        console.warn('[CHARACTERS] Failed to load characters from Supabase:', err);
      }
    })();
  }, [router.isReady, storyId]);

  useEffect(() => {
    if (!router.isReady) return;
    const isEmptyPlaceholders = characters.every((c) => !c.name && !c.description);
    if (title && idea && isEmptyPlaceholders) {
      fetchCharacters();
    }
  }, [router.isReady, title, idea, storyId, characters]);

  const persistTimerRef = useRef(null);

  const autoResizeTextarea = (el) => {
    try {
      if (!el) return;
      // Ensure no internal scrollbar; grow/shrink to fit content.
      el.style.overflowY = 'hidden';
      // Use auto first so the element keeps a reasonable minimum height,
      // then expand to fit content.
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    } catch (e) {}
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    requestAnimationFrame(() => {
      try {
        document
          .querySelectorAll('textarea[data-autoresize="true"]')
          .forEach((el) => autoResizeTextarea(el));
      } catch (e) {}
    });
  }, [characters, newChar.description]);

  const persistCharacters = async (charsToPersist) => {
    if (!storyId || !Array.isArray(charsToPersist)) return;
    try {
      const safeCharacters = charsToPersist.map((c) => ({
        ...c,
        description: safeTrimToWords(c?.description || '', 150),
      }));
      await fetch('/api/saveCharacters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ storyId, characters: safeCharacters }),
      });
    } catch (err) {
      console.warn('Failed to persist characters automatically:', err);
    }
  };

  const schedulePersist = (nextChars) => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      persistCharacters(nextChars || characters);
      persistTimerRef.current = null;
    }, 800);
  };

  const fetchCharacters = async () => {
    if (!router.isReady) {
      console.warn('Router not ready; skipping character generation for now');
      return;
    }

    const resolvedTitle = (() => {
      const v = Array.isArray(title) ? title[0] : title;
      return v ? String(v) : '';
    })();
    const resolvedIdea = (() => {
      const v = Array.isArray(idea) ? idea[0] : idea;
      return v ? String(v) : '';
    })();

    if (!resolvedTitle || !resolvedIdea) {
      console.warn("Missing title or idea:", { title, idea, storyId });
      setError('Missing title or idea. Go back and generate a title first.');
      return;
    }

    setLoading(true);
    setError(null);
    let attempts = 0;
    let lastErr = null;
    const maxAttempts = 3;
    while (attempts < maxAttempts) {
      attempts += 1;
      try {
        const res = await fetch("/api/generateCharacters", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({ title: resolvedTitle, idea: resolvedIdea, storyId }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data.characters && Array.isArray(data.characters) && data.characters.length) {
          setCharacters(data.characters);
          // Persist generated characters immediately for this story
          try {
            await persistCharacters(data.characters);
          } catch (e) {
            // non-fatal
          }
          lastErr = null;
          break;
        } else {
          throw new Error('Invalid characters payload');
        }
      } catch (err) {
        lastErr = err;
        console.warn(`Attempt ${attempts} to fetch characters failed:`, err);
        if (attempts < maxAttempts) {
          // small backoff
          await new Promise((r) => setTimeout(r, 700));
        }
      }
    }

    if (lastErr) {
      console.error('Error fetching characters after retries:', lastErr);
      setError('Failed to generate characters. Please try again.');
    }
    setLoading(false);
  };

  const handleChange = (index, field, value) => {
    const updated = [...characters];

    if (field === 'description') {
      const next = String(value || '');
      const nextCount = countWords(next);
      const prevCount = countWords(updated[index]?.description || '');

      // Controlled-input enforcement: never allow the 81st word to enter state.
      // Allow edits that reduce word count (so users can recover if a description
      // was generated/imported above the limit).
      if (nextCount > MAX_CHARACTER_DESCRIPTION_WORDS && nextCount > prevCount) {
        return;
      }
    }

    updated[index] = { ...updated[index], [field]: value };
    setCharacters(updated);
    schedulePersist(updated);
  };

  const handleRemove = (index) => {
    const updated = characters.filter((_, i) => i !== index);
    setCharacters(updated);
    schedulePersist(updated);
  };

  const handleAdd = () => {
    if (!newChar.name.trim() || !newChar.description.trim()) return;
    setCharacters([...characters, newChar]);
    setNewChar({ name: "", description: "" });
    schedulePersist([...characters, newChar]);
  };

    const handleNext = async () => {
      if (creatingStory) return;
      setError(null);

      const resolvedTitle = (() => {
        const v = Array.isArray(title) ? title[0] : title;
        return v ? String(v) : '';
      })();
      const resolvedIdea = (() => {
        const v = Array.isArray(idea) ? idea[0] : idea;
        return v ? String(v) : '';
      })();

      const normalizedCharacters = (Array.isArray(characters) ? characters : [])
        .filter((c) => c && String(c.name || '').trim())
        .map((c, i) => ({
          id: c.id || (c.name ? (String(c.name).toLowerCase().replace(/\s+/g, '-') + '-' + i) : String(i)),
          name: String(c.name || '').trim(),
          description: safeTrimToWords(String(c.description || ''), 150),
          present: c.present !== false,
        }));

      // Existing-story flow (rare): just persist edits and proceed.
      if (storyId) {
        try {
          if (Array.isArray(characters)) {
            const res = await fetch('/api/saveCharacters', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
              body: JSON.stringify({ storyId, characters: normalizedCharacters }),
            });

            if (!res.ok) {
              const body = await res.json().catch(() => ({}));
              console.warn('Failed to persist characters:', res.status, body);
            }
          }
        } catch (err) {
          console.error('Error persisting characters on Next:', err);
        }

        try {
          const q = new URLSearchParams();
          q.set('story', String(storyId));
          if (resolvedTitle) q.set('title', resolvedTitle);
          if (resolvedIdea) q.set('idea', resolvedIdea);
          showLoadingOverlay({ ...getLoadingPreset('routeToPlot'), routeTransition: true, minVisibleMs: 400 });
          router.push(`/plot?${q.toString()}`);
        } catch (e) {
          showLoadingOverlay({ ...getLoadingPreset('routeToPlot'), routeTransition: true, minVisibleMs: 400 });
          router.push('/plot');
        }
        return;
      }

      // Validated-creation flow: story does not exist until characters are confirmed.
      if (!user || !user.id) {
        setError('User not loaded. Please log in again.');
        return;
      }

      if (!resolvedTitle || !resolvedIdea) {
        setError('Missing title or idea. Go back and generate a title first.');
        return;
      }

      if (!normalizedCharacters || normalizedCharacters.length === 0) {
        setError('Please generate characters before continuing.');
        return;
      }

      setCreatingStory(true);
      try {
        const payload = {
          user_id: user.id,
          title: resolvedTitle,
          description: resolvedIdea,
          characters: normalizedCharacters,
        };

        const { data, error: insertErr } = await supabase
          .from('stories')
          .insert([payload])
          .select('id');

        if (insertErr) throw insertErr;
        const newId = Array.isArray(data) ? data?.[0]?.id : data?.id;
        if (!newId) throw new Error('Story insert succeeded but no id was returned');

        const q = new URLSearchParams();
        q.set('story', String(newId));
        q.set('title', resolvedTitle);
        q.set('idea', resolvedIdea);
        showLoadingOverlay({ ...getLoadingPreset('routeToPlot'), routeTransition: true, minVisibleMs: 400 });
        router.push(`/plot?${q.toString()}`);
      } catch (err) {
        console.error('Failed to create story after characters:', err);
        setError('Failed to create story. Please try again.');
      } finally {
        setCreatingStory(false);
      }
    };

  if (loading || creatingStory || pendingAutoCharacters) {
    return <LoadingOverlay visible {...(creatingStory ? getLoadingPreset('routeToPlot') : charactersOverlayConfig)} />;
  }

  return (
    <div className="h-[100dvh] min-h-screen bg-gradient-to-br from-indigo-900 via-violet-900 to-indigo-900 text-white relative overflow-x-hidden overflow-y-auto overscroll-contain">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute inset-0 opacity-70 bg-gradient-to-b from-white/5 via-transparent to-transparent" />
      </div>

      <div className="relative z-10 flex items-center px-6 py-4">
        <button
          type="button"
          onClick={() => router.push('/')}
          className="inline-flex items-center hover:opacity-90 transition"
          aria-label="Home"
        >
          <img src="/logo/storygenlogo.png" alt="DreamPress" className="h-20 sm:h-24 w-auto" />
        </button>
      </div>

      <div className="relative z-10 max-w-3xl mx-auto px-6 py-12 pb-[calc(3rem+env(safe-area-inset-bottom,0px))]">
        <div className="text-center mb-8">
          <div className="text-xs font-semibold tracking-widest text-white/70">CHARACTERS</div>
          <div className="mt-2 text-sm text-white/55">Create characters for your story</div>
        </div>

        {error && (
          <div className="mb-6 bg-red-500/20 border border-red-500 text-red-200 px-4 py-3 rounded-2xl text-center">
            {error}
          </div>
        )}

        <div className="space-y-6">
            {characters.map((char, idx) => (
              <div key={idx} className="bg-zinc-950/70 backdrop-blur-sm border border-white/10 rounded-3xl overflow-hidden shadow-2xl">
                <div className="p-6">
                  <div className="flex items-start justify-between gap-4">
                    <input
                      type="text"
                      value={char.name}
                      onChange={(e) => handleChange(idx, 'name', e.target.value)}
                      placeholder={`Character ${idx + 1}`}
                      className="min-w-0 flex-1 bg-transparent text-white text-xl sm:text-2xl font-extrabold tracking-tight placeholder:text-white/40 outline-none"
                    />

                    <button
                      onClick={() => handleRemove(idx)}
                      className="w-10 h-10 rounded-full bg-black/30 ring-1 ring-white/10 hover:ring-white/20 transition inline-flex items-center justify-center text-[#e43662] hover:brightness-110"
                      aria-label="Remove character"
                      title="Remove"
                      type="button"
                    >
                      <Trash2 size={18} strokeWidth={2.2} />
                    </button>
                  </div>

                  <div className="mt-4 h-px bg-white/10" />

                  <div className="mt-4">
                    <div className="text-xs text-white/50 mb-2">{countWords(char.description)} / {MAX_CHARACTER_DESCRIPTION_WORDS} words</div>
                    <textarea
                      value={char.description}
                      data-autoresize="true"
                      onInput={(e) => autoResizeTextarea(e.currentTarget)}
                      onChange={(e) => {
                        handleChange(idx, 'description', e.target.value);
                        autoResizeTextarea(e.currentTarget);
                      }}
                      className="w-full bg-transparent text-white placeholder:text-white/40 outline-none transition text-sm leading-relaxed resize-none overflow-hidden"
                      rows={8}
                      placeholder="Character description..."
                    />
                  </div>
                </div>
              </div>
            ))}

            <div className="bg-zinc-950/70 backdrop-blur-sm border border-white/10 rounded-3xl overflow-hidden shadow-2xl">
              <div className="p-6">
                <div className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">Add a character</div>
                <div className="mt-1 text-sm text-white/60">Invite a new personality into your story</div>

                <div className="mt-4 space-y-4">
                  <div>
                    <label className="block text-white/70 font-semibold mb-2 text-sm">Name</label>
                    <input
                      type="text"
                      value={newChar.name}
                      onChange={(e) => setNewChar({ ...newChar, name: e.target.value })}
                      className="w-full bg-transparent text-white p-0 outline-none"
                      placeholder="New character name..."
                    />
                  </div>
                  <div>
                    <label className="block text-white/70 font-semibold mb-2 text-sm">Description</label>
                    <div className="text-xs text-white/50 -mt-1 mb-2">
                      {countWords(newChar.description)} / {MAX_CHARACTER_DESCRIPTION_WORDS} words
                    </div>
                    <div className="h-px bg-white/10" />
                    <textarea
                      value={newChar.description}
                      data-autoresize="true"
                      onInput={(e) => autoResizeTextarea(e.currentTarget)}
                      onChange={(e) => {
                        const next = String(e.target.value || '');
                        const nextCount = countWords(next);
                        const prevCount = countWords(newChar.description || '');
                        if (nextCount > MAX_CHARACTER_DESCRIPTION_WORDS && nextCount > prevCount) return;
                        setNewChar({ ...newChar, description: next });
                        autoResizeTextarea(e.currentTarget);
                      }}
                      className="w-full bg-transparent text-white placeholder:text-white/40 outline-none transition text-sm leading-relaxed resize-none overflow-hidden pt-4"
                      rows={8}
                      placeholder="Character description..."
                    />
                  </div>
                  <div className="flex items-center justify-end gap-3">
                    <button
                      type="button"
                      onClick={() => setNewChar({ name: "", description: "" })}
                      className="text-sm text-white/70 hover:text-white px-3 py-2 transition"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={handleAdd}
                      disabled={!newChar.name.trim() || !newChar.description.trim()}
                      className="px-6 py-3 rounded-full bg-[#e43662] text-white text-sm font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed hover:brightness-110"
                      style={{ boxShadow: '0 0 14px rgba(228,54,98,0.40)' }}
                    >
                      Add
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-4">
              <button
                onClick={fetchCharacters}
                disabled={loading || creatingStory}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-white/10 hover:bg-white/20 ring-1 ring-white/20 text-white/90 hover:text-white transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <RefreshCw size={18} strokeWidth={2.4} className={loading ? 'animate-spin' : ''} />
                <span className="text-sm font-semibold">Regenerate</span>
              </button>

              <button
                onClick={handleNext}
                disabled={loading || creatingStory || !(Array.isArray(characters) && characters.some((c) => String(c?.name || '').trim() && String(c?.description || '').trim()))}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-[#e43662] text-white font-semibold transition hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ boxShadow: '0 0 14px rgba(228,54,98,0.45)' }}
              >
                <span className="text-sm">{creatingStory ? 'Creating…' : 'Next'}</span>
                <ArrowRight size={18} strokeWidth={2.6} />
              </button>
            </div>
          </div>
      </div>
    </div>
  );
}
