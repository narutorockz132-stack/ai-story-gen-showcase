// /pages/editor.js
import React, { useState, useEffect, useRef } from 'react';
import { Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2 as LucideLoader, MousePointerClick, Plus, Minus, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { supabase } from '../utils/supabaseClient';
import { useAuth } from './_app';
import { countWords, safeTrimToWords } from '../utils/wordUtils';
import { TextSelection } from 'prosemirror-state';
import ChapterHeader from '../components/editor/ChapterHeader';
import EditorViewport from '../components/editor/EditorViewport';
import DirectorPanel from '../components/editor/DirectorPanel';
import ChoiceCards from '../components/editor/ChoiceCards';
import Toolbar from '../components/editor/Toolbar';
import { loadStory } from '../lib/editor/loadStory';
// LogoutButton is provided globally in the app layout; removed local import to avoid duplicate buttons

// Truncate text by word count based on screen size
function truncateByWords(text, isMobile) {
  const maxWords = isMobile ? 5 : 14;
  const words = text.trim().split(/\s+/);
  if (words.length > maxWords) {
    return words.slice(0, maxWords).join(' ') + '...';
  }
  return text;
}

function sanitizeChoiceClientText(text, { preserveLeading = false } = {}) {
  const s = String(text || '')
    .replace(/\\+"/g, '"')
    .replace(/\\+'/g, "'")
    .replace(/\.(?:[\s.]*\.)+/g, '...')
    .replace(/(?:\.(?:\s+\.)){2,}/g, '...')
    .replace(/\.\.\s+\./g, '...')
    .replace(/\.\s+\.\./g, '...');

  return preserveLeading ? s.replace(/\s+$/g, '') : s.trim();
}

export default function EditorPage() {
  const router = useRouter();
  const { user } = useAuth();
  const DEBUG = true;
  const SCROLL_DIAG = false;

  // Mobile UX: hide the native page scrollbar (keep scrolling enabled).
  useEffect(() => {
    try {
      document?.documentElement?.classList?.add?.('editor-page');
      document?.body?.classList?.add?.('editor-page');
    } catch (e) {}

    return () => {
      try {
        document?.documentElement?.classList?.remove?.('editor-page');
        document?.body?.classList?.remove?.('editor-page');
      } catch (e) {}
    };
  }, []);

  const [lastGenerateMetrics, setLastGenerateMetrics] = useState(null);

  const summarizeOpenRouterMetrics = (m) => {
    if (!m || typeof m !== 'object') return null;
    if (m.kind === 'openrouter-summary') {
      const calls = Array.isArray(m.calls) ? m.calls : [];
      return {
        calls,
        callsCount: calls.length,
        totalApproxPromptTokens: Number(m.totalApproxPromptTokens) || 0,
        totalPromptChars: Number(m.totalPromptChars) || 0,
        models: Array.isArray(m.models) ? m.models.map((x) => String(x || '')).filter(Boolean) : [],
      };
    }

    // Continuation metrics shape: { repair, continuation, totalApproxPromptTokens, totalPromptChars }
    const flattenCalls = (x) => {
      const out = [];
      const walk = (node) => {
        if (!node) return;
        if (node && typeof node === 'object' && Array.isArray(node.calls)) {
          for (const c of node.calls) walk(c);
          return;
        }
        if (node && typeof node === 'object' && node.kind === 'openrouter-call') out.push(node);
      };
      walk(x);
      return out;
    };

    const repairCalls = flattenCalls(m.repair);
    const contCalls = flattenCalls(m.continuation);
    const calls = [...repairCalls, ...contCalls];
    const models = [...new Set(calls.map((c) => String(c?.model || '')).filter(Boolean))];

    const repairTok = Number(m?.repair?.totalApproxPromptTokens) || repairCalls.reduce((acc, c) => acc + (Number(c?.approxPromptTokens) || 0), 0);
    const contTok = Number(m?.continuation?.totalApproxPromptTokens) || contCalls.reduce((acc, c) => acc + (Number(c?.approxPromptTokens) || 0), 0);
    const totalTok = Number(m.totalApproxPromptTokens) || (repairTok + contTok);

    return {
      calls,
      callsCount: calls.length,
      models,
      repairApproxPromptTokens: repairTok || 0,
      continuationApproxPromptTokens: contTok || 0,
      totalApproxPromptTokens: totalTok || 0,
    };
  };

  const normalizeQueryId = (raw) => {
    try {
      const v = Array.isArray(raw) ? raw[0] : raw;
      if (v === undefined || v === null || v === '') return null;
      return String(v);
    } catch (e) {
      return null;
    }
  };

  const getStoryIdFromRouter = () => {
    try {
      return normalizeQueryId(router?.query?.story ?? router?.query?.storyId);
    } catch (e) {
      return null;
    }
  };
  const debugLog = (...args) => {
    if (!DEBUG) return;
    try {
      console.log('[EDITOR DEBUG]', new Date().toISOString().slice(11, 23), ...args);
    } catch (e) {}
  };



  // The real scroll container is the .ScrollableTextArea viewport (overflow-y-auto), not window and not view.dom.
  const getViewportEl = (editor) => {
    try {
      if (editorViewportRef?.current) return editorViewportRef.current;
    } catch (e) {}
    try {
      const viewDom = editor?.view?.dom;
      const closest = viewDom?.closest?.('.ScrollableTextArea');
      if (closest) return closest;
    } catch (e) {}
    return null;
  };

  // Scroll the viewport so that `rect` (client coords) is visible.
  const scrollViewportToRect = (rect, viewport) => {
    try {
      if (!viewport || typeof viewport.scrollTop !== 'number') return;
      if (!rect || typeof rect.top !== 'number' || typeof rect.bottom !== 'number') return;

      const vpRect = viewport.getBoundingClientRect();
      const padding = 24;

      const rectTop = (rect.top - vpRect.top) + viewport.scrollTop;
      const rectBottom = (rect.bottom - vpRect.top) + viewport.scrollTop;

      const viewTop = viewport.scrollTop;
      const viewBottom = viewport.scrollTop + viewport.clientHeight;

      let next = viewport.scrollTop;
      if (rectBottom + padding > viewBottom) {
        next = rectBottom - viewport.clientHeight + padding;
      } else if (rectTop - padding < viewTop) {
        next = rectTop - padding;
      }

      if (!Number.isFinite(next)) return;
      if (next < 0) next = 0;
      viewport.scrollTop = next;

      if (SCROLL_DIAG) {
        console.log('[SCROLL VIEWPORT]', {
          viewTopBefore: viewTop,
          viewTopAfter: viewport.scrollTop,
          rectTop,
          rectBottom,
          viewportClientHeight: viewport.clientHeight,
        });
      }
    } catch (e) {}
  };

  // Single source of truth for scrolling:
  // Only scroll AFTER the real insert, AFTER ghost unmounts, in the next frame.
  const scrollEditorToEndAfterInsert = () => {
    try {
      if (typeof requestAnimationFrame !== 'function') return;
    } catch (e) {
      return;
    }

    // Set selection + focus immediately after insert.
    try {
      const ed = editorRef.current;
      if (!ed) return;
      const endPos = ed?.state?.doc?.content?.size;
      if (typeof endPos !== 'number') return;
      try {
        ed.commands?.setTextSelection?.(endPos);
        ed.commands?.focus?.();
      } catch (e) {
        try {
          const endSel = TextSelection.atEnd(ed.state.doc);
          ed.view.dispatch(ed.state.tr.setSelection(endSel));
        } catch (e2) {}
      }
    } catch (e) {}

    // AFTER insertion + AFTER ghost finishes
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try {
          const ed = editorRef.current;
          if (!ed) return;
          const viewport = getViewportEl(ed);
          if (!viewport) return;

          const endPos = ed?.state?.doc?.content?.size;
          if (typeof endPos !== 'number') return;

          // Compute coords and scroll the viewport so the end is visible.
          let coords = null;
          try {
            coords = ed.view.coordsAtPos(endPos);
          } catch (e) {
            try {
              coords = ed.view.coordsAtPos(Math.max(0, endPos - 1));
            } catch (e2) {}
          }
          if (coords) {
            scrollViewportToRect({ top: coords.top, bottom: coords.bottom }, viewport);
          }
        } catch (e) {}
      });
    });
  };

  // AI insertion MUST be cursor-independent and MUST NOT be droppable.
  // If the editor is in an "applying" phase, we queue microtasks until it is ready.
  const appendAIText = async (text) => {
    const raw = String(text || '');
    const normalized = raw.replace(/\r\n/g, '\n').replace(/\s+$/g, '');
    if (!normalized.trim()) return false;

    const queueSoon = (fn) => {
      try {
        if (typeof queueMicrotaskSafe === 'function') return queueMicrotaskSafe(fn);
      } catch (e) {}
      try {
        if (typeof queueMicrotask === 'function') return queueMicrotask(fn);
      } catch (e) {}
      Promise.resolve().then(fn);
    };

    return await new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        resolve(!!ok);
      };

      const attempt = () => {
        const ed = editorRef.current;
        if (!ed) return done(false);

        if (editorStateRef.current?.applying) {
          // Required behavior: do NOT fail; queue and retry.
          return queueSoon(attempt);
        }

        const { state, view } = ed;
        const paragraph = state?.schema?.nodes?.paragraph;
        if (!paragraph) return done(false);

        const getTrailingEmptyBlockRange = (doc) => {
          const topDoc = doc;
          const docEnd = typeof topDoc?.content?.size === 'number' ? topDoc.content.size : 0;
          let pos = docEnd;
          let trimFrom = docEnd;
          let sawTrailingEmpty = false;

          for (let index = (topDoc?.childCount || 0) - 1; index >= 0; index -= 1) {
            const child = topDoc.child(index);
            pos -= child.nodeSize;
            const isEmptyTextBlock = child?.isTextblock === true && !String(child.textContent || '').trim();
            if (!isEmptyTextBlock) break;
            trimFrom = pos;
            sawTrailingEmpty = true;
          }

          return sawTrailingEmpty ? { from: trimFrom, to: docEnd } : { from: docEnd, to: docEnd };
        };

        // Always append at the hard end of the document, never at the cursor.
        // Do not preserve a synthetic trailing empty paragraph.
        // Split on blank lines (tolerate whitespace-only lines) so "\n \n" is still a paragraph break.
        const paraChunksRaw = normalized.split(/\n\s*\n+/g);

        const normalizeChunkToLine = (chunk, { preserveLeading = false } = {}) => {
          let line = String(chunk || '');
          line = line.replace(/\n/g, ' ').replace(/[\t ]+/g, ' ');
          if (preserveLeading) {
            line = line.replace(/[\t ]+$/g, '');
          } else {
            line = line.trim();
          }
          return line;
        };

        const nodes = [];
        for (let idx = 0; idx < paraChunksRaw.length; idx++) {
          const line = normalizeChunkToLine(paraChunksRaw[idx], { preserveLeading: false });
          if (!line) continue;
          nodes.push(paragraph.create(null, state.schema.text(line)));
        }

        try {
          try { isApplyingContentRef.current = true; } catch (e) {}
          try { editorStateRef.current = { ...(editorStateRef.current || {}), applying: true }; } catch (e) {}
          try { isProgrammaticUpdateRef.current = true; } catch (e) {}
          try {
            isEditorStableRef.current =
              !isApplyingContentRef.current &&
              !isProgrammaticUpdateRef.current &&
              !isHydratingContentRef.current &&
              !isSwitchingChapter.current;
          } catch (e) {}

          const appendRange = getTrailingEmptyBlockRange(state.doc);
          let tr = state.tr;

          // Treat trailing blank paragraphs as disposable spacer, not a real append target.
          // This keeps AI inserts attached to the last non-empty paragraph rather than wherever
          // the user left the cursor inside a run of empty lines at the end.
          tr = tr.replaceWith(appendRange.from, appendRange.to, nodes);
          view.dispatch(tr);

          // Consider committed once dispatched.
          done(true);
        } catch (e) {
          console.warn('[AI APPEND FAILED]', e);
          done(false);
        } finally {
          queueSoon(() => {
            try { isProgrammaticUpdateRef.current = false; } catch (e) {}
            try { editorStateRef.current = { ...(editorStateRef.current || {}), applying: false }; } catch (e) {}
            try { isApplyingContentRef.current = false; } catch (e) {}
            try {
              isEditorStableRef.current =
                !isApplyingContentRef.current &&
                !isProgrammaticUpdateRef.current &&
                !isHydratingContentRef.current &&
                !isSwitchingChapter.current;
            } catch (e) {}
          });
        }
      };

      attempt();
    });
  };

  const hasHydratedFromSupabaseRef = useRef(false);
  const hasLoadedRealContentRef = useRef(false);
  const hasAppliedInitialContentRef = useRef(false);
  const hasLoadedChaptersRef = useRef(false);

  // === Clobber diagnostics (debug-only) ===
  // Enable with `?debugClobber=1` (log likely clobbers) or `?debugClobber=all` (log all tracked diffs).
  const clobberDiagLevel = () => {
    try {
      if (typeof window === 'undefined') return false;
      const sp = new URLSearchParams(window.location.search);
      const v = sp.get('debugClobber');
      if (!v) return 'off';
      const vv = String(v).trim().toLowerCase();
      if (vv === 'all' || vv === '2') return 'all';
      if (vv === '1' || vv === 'true' || vv === 'yes') return 'clobber';
      return 'off';
    } catch (e) {
      return 'off';
    }
  };

  const describeActiveEl = () => {
    try {
      if (typeof document === 'undefined') return null;
      const el = document.activeElement;
      if (!el) return null;
      const tag = String(el.tagName || '').toLowerCase();
      const type = el.getAttribute ? el.getAttribute('type') : null;
      const name = el.getAttribute ? el.getAttribute('name') : null;
      const id = el.getAttribute ? el.getAttribute('id') : null;
      const cls = el.getAttribute ? el.getAttribute('class') : null;
      return { tag, type, name, id, class: cls };
    } catch (e) {
      return null;
    }
  };

  const logClobber = (label, payload = {}) => {
    try {
      const level = clobberDiagLevel();
      if (level === 'off') return;
      const event = {
        ts: Date.now(),
        label,
        ...payload,
        activeEl: describeActiveEl(),
      };
      try {
        if (typeof window !== 'undefined') {
          window.__clobberEvents = Array.isArray(window.__clobberEvents) ? window.__clobberEvents : [];
          window.__clobberEvents.push(event);
          if (window.__clobberEvents.length > 200) window.__clobberEvents.splice(0, window.__clobberEvents.length - 200);
        }
      } catch (e) {}

      console.groupCollapsed(`%c[CLOBBER] ${label}`, 'color:#ff5a5f;font-weight:bold', event);
      console.trace('[CLOBBER trace]');
      console.groupEnd();
    } catch (e) {}
  };
  
  // Core state
  const [chapters, _setChapters] = useState([
    {
      id: 1,
      title: 'Chapter 1',
      description: '',
      presentCharacterIds: null,
      location: '',
      background: '',
      writingStyle: 'Default',
      customStyle: '',
      tone: '',
      storyText: '',
      memory: '',
      backups: [],
    },
  ]);

  // Wrap setChapters to trace unexpected overwrites of editable chapter fields.
  // Existing call sites do not need to pass a reason; the stack trace will show it.
  const setChapters = (next, meta = null) => {
    if (clobberDiagLevel() === 'off') {
      _setChapters(next);
      return;
    }
    _setChapters((prev) => {
      const resolved = (typeof next === 'function') ? next(prev) : next;
      try {
        const level = clobberDiagLevel();
        const idx = (typeof selectedChapterIndexRef?.current === 'number') ? selectedChapterIndexRef.current : 0;
        const prevArr = Array.isArray(prev) ? prev : [];
        const nextArr = Array.isArray(resolved) ? resolved : [];
        const prevCh = prevArr[idx] || {};
        const nextCh = nextArr[idx] || {};
        const keys = ['title', 'description', 'location', 'background', 'tone', 'writingStyle', 'customStyle', 'presentCharacterIds'];
        const diffs = {};
        let changed = false;
        let clobberLike = false;
        const clobberKeys = [];
        for (const k of keys) {
          const a = prevCh?.[k];
          const b = nextCh?.[k];
          const aStr = (typeof a === 'string') ? a : (a == null ? '' : JSON.stringify(a));
          const bStr = (typeof b === 'string') ? b : (b == null ? '' : JSON.stringify(b));
          if (aStr !== bStr) {
            changed = true;
            diffs[k] = { from: a, to: b };
            const keyClobber = (typeof a === 'string' && a.trim()) && (typeof b === 'string' && !b.trim());
            if (keyClobber) {
              clobberLike = true;
              clobberKeys.push(k);
            }
          }
        }
        // Default to logging only likely clobbers; use debugClobber=all to log all diffs.
        if (changed && (level === 'all' || clobberLike)) {
          logClobber('setChapters', {
            ...(meta && typeof meta === 'object' ? meta : {}),
            selectedChapterIndex: idx,
            clobberLike,
            clobberKeys,
            diffs,
          });
        }
      } catch (e) {}
      return resolved;
    });
  };
  
  const [globalCharacters, setGlobalCharacters] = useState([]);
  const [selectedChapterIndex, setSelectedChapterIndex] = useState(0);
  const [storyTitle, _setStoryTitle] = useState('');
  const [storyDescription, _setStoryDescription] = useState('');
  const [storyRow, setStoryRow] = useState(null);
  // Story-level custom writing style prompt (NOT per-chapter).
  const [storyCustomStyle, _setStoryCustomStyle] = useState('');
  const storyCustomStyleTouchedRef = useRef(false);

  const setStoryTitle = (next, meta = null) => {
    if (clobberDiagLevel() === 'off') return _setStoryTitle(next);
    _setStoryTitle((prev) => {
      const resolved = (typeof next === 'function') ? next(prev) : next;
      if (String(prev ?? '') !== String(resolved ?? '')) {
        const level = clobberDiagLevel();
        const clobberLike = (String(prev || '').trim() && !String(resolved || '').trim());
        if (level === 'all' || clobberLike) {
          logClobber('setStoryTitle', { ...(meta && typeof meta === 'object' ? meta : {}), from: prev, to: resolved, clobberLike });
        }
      }
      return resolved;
    });
  };

  const setStoryDescription = (next, meta = null) => {
    if (clobberDiagLevel() === 'off') return _setStoryDescription(next);
    _setStoryDescription((prev) => {
      const resolved = (typeof next === 'function') ? next(prev) : next;
      if (String(prev ?? '') !== String(resolved ?? '')) {
        const level = clobberDiagLevel();
        const clobberLike = (String(prev || '').trim() && !String(resolved || '').trim());
        if (level === 'all' || clobberLike) {
          logClobber('setStoryDescription', { ...(meta && typeof meta === 'object' ? meta : {}), from: prev, to: resolved, clobberLike });
        }
      }
      return resolved;
    });
  };

  const setStoryCustomStyle = (next, meta = null) => {
    if (clobberDiagLevel() === 'off') return _setStoryCustomStyle(next);
    _setStoryCustomStyle((prev) => {
      const resolved = (typeof next === 'function') ? next(prev) : next;
      if (String(prev ?? '') !== String(resolved ?? '')) {
        const level = clobberDiagLevel();
        const clobberLike = (String(prev || '').trim() && !String(resolved || '').trim());
        if (level === 'all' || clobberLike) {
          logClobber('setStoryCustomStyle', { ...(meta && typeof meta === 'object' ? meta : {}), from: prev, to: resolved, clobberLike });
        }
      }
      return resolved;
    });
  };
  
  // UI state
  const [showSettings, setShowSettings] = useState(true); // legacy flag (unused visually)
  const [showChapterSettings, setShowChapterSettings] = useState(false);
  const [showChapterDropdown, setShowChapterDropdown] = useState(false);
  const [expandedCharacter, setExpandedCharacter] = useState(null);
  const [showToneModal, setShowToneModal] = useState(false);
  const [showBackups, setShowBackups] = useState(false);
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [showConfirmDeleteChar, setShowConfirmDeleteChar] = useState(false);
  const [charToDelete, setCharToDelete] = useState(null);
  const [showCharacterEditor, setShowCharacterEditor] = useState(false);
  const [dismissedCharLimitWarning, setDismissedCharLimitWarning] = useState(false);
  // Concluding chapter toggle: instructs model to ease out rather than continue
  const [concludingChapter, setConcludingChapter] = useState(false);
  
  // Generation state
  const [loading, setLoading] = useState(false);
  const [loadingStory, setLoadingStory] = useState(false);
  const [saving, setSaving] = useState(false);
  // Non-blocking UI overlay for “generation silently returned nothing”.
  // Shape: { title, message, details, ts, kind }
  const [generationOverlay, setGenerationOverlay] = useState(null);
  const [storyChoices, setStoryChoices] = useState([]);
  const [storyChoicesForIndex, setStoryChoicesForIndex] = useState(null);
  // Persist choices outside editor-driven reactivity (per chapter)
  const storyChoicesRef = useRef({});
  // Tracks where the current `storyChoices` came from (fresh generation vs local cache)
  const storyChoicesSourceRef = useRef(null);
  // Global per-insert commit flag (ghost-first UX): true only after the REAL editor insertion commits.
  const insertionCommittedRef = useRef(false);
  // Ghost-first UX phase gate: hide cards while we are ghosting/inserting.
  const [insertionPhase, setInsertionPhase] = useState('idle');
  // Stores cursor state per chapter at the moment choices were generated,
  // so clicking a choice inserts deterministically at the same selection.
  // Shape: { [chapterIndex]: { from: number|null, to: number|null, textSoFar: string } }
  const generationCursorByChapterRef = useRef({});
  // Canonical anchor for deterministic branching. Captured on chapter load and after AI insert.
  // Shape: { [chapterIndex]: number }
  const lastGenerationAnchorByChapterRef = useRef({});
  const [hasStoryChanged, setHasStoryChanged] = useState(false);
  const [updatingChoices, setUpdatingChoices] = useState(false);
  // Track last AI-generated content per chapter and unsynced edits (per-chapter)
  const [lastGeneratedContentByChapter, setLastGeneratedContentByChapter] = useState({});
  const [hasUnsyncedEditsByChapter, setHasUnsyncedEditsByChapter] = useState({});
  // Per-chapter committed flag: true when the chapter has been explicitly committed
  // (user clicked Start/Begin/Continue, AI generation completed, or chapter loaded from Supabase)
  const [hasCommittedChapterByIndex, setHasCommittedChapterByIndex] = useState({});
  // Monotonic per-chapter CTA visibility: once true, never reset
  const [chapterStartedById, setChapterStartedById] = useState({});
  // Monotonic per-chapter Primary CTA dismissal: once dismissed, stays dismissed until reload
  const [primaryCTADismissedById, setPrimaryCTADismissedById] = useState({});
  // Per-chapter Primary CTA acknowledgment: explicitly dismissed by user action (CTA click or story change acknowledgment)
  const [storyChangeAcknowledgedById, setStoryChangeAcknowledgedById] = useState({});
  // Keep a ref of the current selected chapter index to avoid stale closures in onUpdate
  const selectedChapterIndexRef = useRef(selectedChapterIndex);
  // Keep a ref of latest chapters so event handlers don't rely on stale closures.
  const chaptersRef = useRef(chapters);
  // Timestamp of the most recent local chapter mutation (title/metadata/add/delete/move).
  // Used to prevent Supabase hydration from clobbering newer local edits.
  const lastChaptersMutationAtRef = useRef(0);
  // Track the active storyId so we can safely reset state when navigating between stories.
  const activeStoryIdRef = useRef(null);
  // Track which storyId the Supabase chapter hydration guard was applied for.
  const loadedStoryIdRef = useRef(null);
  // Track which storyId is currently hydrating from Supabase (prevents illegal hydration flag resets).
  const hydratingStoryIdRef = useRef(null);

  useEffect(() => {
    try { chaptersRef.current = chapters; } catch (e) {}
  }, [chapters]);

  const markChaptersMutated = () => {
    try { lastChaptersMutationAtRef.current = Date.now(); } catch (e) {}
  };

  const onToggleConcludingChapter = () => {
    try {
      const next = !concludingChapter;
      setConcludingChapter(next);
      try {
        setGenerationOverlay({ title: `Concluding chapter: ${next ? 'ON' : 'OFF'}` });
      } catch (e) {}
      setTimeout(() => { try { setGenerationOverlay(null); } catch (e) {} }, 1200);
    } catch (e) {}
  };

  // If the user navigates between stories without a full reload, reset all chapter/editor state
  // so no chapter content can bleed across stories.
  useEffect(() => {
    if (!router.isReady) return;
    const nextStoryId = getStoryIdFromRouter();
    if (!nextStoryId) return;

    const prevStoryId = activeStoryIdRef.current;
    if (prevStoryId && prevStoryId !== nextStoryId) {
      try { console.warn('[EDITOR] storyId changed; resetting editor state', { from: prevStoryId, to: nextStoryId }); } catch (e) {}

      try { isSwitchingChapter.current = true; } catch (e) {}
      try { hydratingStoryIdRef.current = nextStoryId; } catch (e) {}
      try { hasHydratedFromSupabaseRef.current = false; } catch (e) {}
      try { setHydrated(false); } catch (e) {}
      try { hasLoadedRealContentRef.current = false; } catch (e) {}
      try { hasAppliedInitialContentRef.current = false; } catch (e) {}
      try { hasLoadedChaptersRef.current = false; } catch (e) {}
      try { chaptersInitializedRef.current = false; } catch (e) {}
      try { loadedStoryIdRef.current = null; } catch (e) {}

      try { storyChoicesRef.current = {}; } catch (e) {}
      try { storyChoicesSourceRef.current = null; } catch (e) {}
      try { generationCursorByChapterRef.current = {}; } catch (e) {}
      try { lastGenerationAnchorByChapterRef.current = {}; } catch (e) {}
      try { restoredChoicesKeySetRef.current = new Set(); } catch (e) {}

      try { setShowChapterDropdown(false); } catch (e) {}
      try { setShowChapterSettings(false); } catch (e) {}
      try { setShowToneModal(false); } catch (e) {}
      try { setShowBackups(false); } catch (e) {}
      try { setShowConfirmDelete(false); } catch (e) {}
      try { setShowConfirmDeleteChar(false); } catch (e) {}

      try { setStoryChoices([]); } catch (e) {}
      try { setStoryChoicesForIndex(null); } catch (e) {}
      try { setGenerationOverlay(null); } catch (e) {}
      try { setLastGeneratedContentByChapter({}); } catch (e) {}
      try { setHasUnsyncedEditsByChapter({}); } catch (e) {}
      try { setHasCommittedChapterByIndex({}); } catch (e) {}
      try { setChapterStartedById({}); } catch (e) {}
      try { setPrimaryCTADismissedById({}); } catch (e) {}
      try { setStoryChangeAcknowledgedById({}); } catch (e) {}
      try { setDismissedCharLimitWarning(false); } catch (e) {}

      try { setStoryTitle(''); } catch (e) {}
      try { setStoryDescription(''); } catch (e) {}
      try { setStoryRow(null); } catch (e) {}
      try { setGlobalCharacters([]); } catch (e) {}

      // Reset chapters immediately so we never render stale chapter text.
      try {
        setChapters([
          {
            id: 1,
            title: 'Chapter 1',
            description: '',
            presentCharacterIds: null,
            location: '',
            background: '',
            writingStyle: 'Default',
            customStyle: '',
            tone: '',
            storyText: '',
            memory: '',
            backups: [],
          },
        ]);
      } catch (e) {}
      try { setSelectedChapterIndex(0); } catch (e) {}
      try { latestContentRef.current = ''; } catch (e) {}
      try { setDebouncedContent(''); } catch (e) {}
      try {
        if (editorRef.current?.commands?.setContent) {
          isProgrammaticUpdateRef.current = true;
          editorRef.current.commands.setContent('');
          queueMicrotaskSafe(() => {
            try { isProgrammaticUpdateRef.current = false; } catch (e) {}
          });
        }
      } catch (e) {
        try { isProgrammaticUpdateRef.current = false; } catch (e2) {}
      }

      // Allow the new story to hydrate normally.
      setTimeout(() => {
        try { isSwitchingChapter.current = false; } catch (e) {}
        try { updateEditorStability(); } catch (e) {}
      }, 0);
    }

    activeStoryIdRef.current = nextStoryId;
  }, [router.isReady, router.query?.story, router.query?.storyId]);

  // === Choice diagnostics (debug-only) ===
  const choicesDiagEnabled = () => {
    try {
      if (typeof window === 'undefined') return false;
      const sp = new URLSearchParams(window.location.search);
      const dg = sp.get('debugGen') ?? sp.get('debug');
      const dc = sp.get('debugChoices');
      return dg === '1' || dg === 'true' || dc === '1' || dc === 'true';
    } catch (e) {
      return false;
    }
  };

  const summarizeChoicesForLog = (arr) => {
    const a = Array.isArray(arr) ? arr : [];
    const types = {};
    for (const item of a) {
      if (item && typeof item === 'object') {
        const t = String(item.type || 'object');
        types[t] = (types[t] || 0) + 1;
      } else {
        types.string = (types.string || 0) + 1;
      }
    }
    return { count: a.length, types };
  };

  const logChoicesStage = (stage, arr, extra = {}) => {
    try {
      if (!choicesDiagEnabled()) return;
      const summary = summarizeChoicesForLog(arr);
      console.log('[CHOICES]', stage, { ...extra, ...summary });
    } catch (e) {}
  };

  const previewChoicesForLog = (arr, n = 3) => {
    try {
      const a = Array.isArray(arr) ? arr : [];
      const cap = Math.max(0, Math.min(8, Number(n) || 0));
      const out = [];
      for (const item of a) {
        if (out.length >= cap) break;
        const t = (item && typeof item === 'object') ? String(item.text || '') : String(item || '');
        const oneLine = t.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (!oneLine) continue;
        out.push(oneLine.length > 140 ? oneLine.slice(0, 140) + '…' : oneLine);
      }
      return out;
    } catch (e) {
      return [];
    }
  };

  const shouldClearChoicesForReason = (reason) => reason === 'chapter-switch' || reason === 'explicit-clear' || reason === 'director-insert';

  // Never clear choices just because the editor is unstable.
  const maybeClearStoryChoices = (reason) => {
    if (!shouldClearChoicesForReason(reason)) return;
    setStoryChoices([]);
  };

  const maybeClearStoryChoicesForIndex = (reason) => {
    if (!shouldClearChoicesForReason(reason)) return;
    setStoryChoicesForIndex(null);
  };

  const visibleStoryChoices = (() => {
    // Single source of truth: render only from state, never from the ref cache.
    if (storyChoicesForIndex !== selectedChapterIndex) return [];
    return Array.isArray(storyChoices) ? storyChoices : [];
  })();

  const cachedStoryChoicesForSelectedChapter = (() => {
    try {
      const cached = (storyChoicesRef.current || {})[selectedChapterIndex];
      return Array.isArray(cached) ? cached : [];
    } catch (e) {
      return [];
    }
  })();
  const hasCachedStoryChoicesForSelectedChapter =
    visibleStoryChoices.length === 0 && cachedStoryChoicesForSelectedChapter.length > 0;

  // === Local-only persistence for unresolved AI choices (temporary UI state) ===
  const getCanonicalStoryId = () => {
    try {
      const raw = router?.query?.storyId ?? router?.query?.story ?? storyRow?.id;
      const val = Array.isArray(raw) ? raw[0] : raw;
      if (val === undefined || val === null || val === '') return null;
      return String(val);
    } catch (e) {
      return null;
    }
  };

  const normalizeChoiceCacheChapterKey = (raw) => {
    try {
      const s = String(raw ?? '').trim();
      if (!s) return '';
      return s.length > 160 ? s.slice(0, 160) : s;
    } catch (e) {
      return '';
    }
  };

  const getChoiceCacheChapterKey = (chapterLike, chapterIndex) => {
    const chapterId = normalizeChoiceCacheChapterKey(chapterLike?.id);
    if (chapterId) return `id:${chapterId}`;
    if (typeof chapterIndex === 'number' && Number.isFinite(chapterIndex)) {
      return `idx:${Math.max(0, Math.floor(chapterIndex))}`;
    }
    return '';
  };

  const makeChoicesKey = (storyId, chapterKey) => {
    const storyPart = String(storyId || '').trim();
    const chapterPart = String(chapterKey || '').trim();
    if (!storyPart || !chapterPart) return '';
    return `ai-choices:${storyPart}:${chapterPart}`;
  };

  const makeLegacyChoicesKey = (storyId, chapterIndex) => {
    const storyPart = String(storyId || '').trim();
    if (!storyPart) return '';
    if (!(typeof chapterIndex === 'number' && Number.isFinite(chapterIndex))) return '';
    return `ai-choices:${storyPart}:${Math.max(0, Math.floor(chapterIndex))}`;
  };

  const computeChoicesContentFingerprint = (content) => {
    try {
      const plain = htmlToPlainText(String(content || ''));
      return String(plain || '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim()
        .slice(-4000);
    } catch (e) {
      return '';
    }
  };

  const getCurrentChapterContentForChoiceCache = () => {
    try {
      return String(latestContentRef.current || chapter?.storyText || chapter?.content || '');
    } catch (e) {
      return '';
    }
  };

  const captureLastGenerationAnchor = (chapterIndex) => {
    try {
      const ed = editorRef.current;
      if (!ed) return;
      const docSize = typeof ed.state?.doc?.content?.size === 'number' ? ed.state.doc.content.size : null;
      if (typeof docSize !== 'number') return;
      lastGenerationAnchorByChapterRef.current = {
        ...(lastGenerationAnchorByChapterRef.current || {}),
        [chapterIndex]: docSize,
      };
    } catch (e) {}
  };

  const readCachedChoices = (key) => {
    try {
      if (!key) return null;
      if (typeof window === 'undefined') return null;
      const raw = window.localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);

      // Back-compat:
      // - Old format: string[]
      // - Current format: {text,type}[]
      // - New format (v2): { choices: [...], cursorFrom, cursorTo }
      const payload = (() => {
        if (Array.isArray(parsed)) return { choices: parsed };
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.choices)) return parsed;
        return null;
      })();
      if (!payload) return null;

      const choices = payload.choices
        .map((item) => {
          if (item && typeof item === 'object') {
            const text = sanitizeChoiceClientText(item.text, { preserveLeading: true });
            if (!text) return null;
            const type = String(item.type || 'normal');
            const closedDialogueThisTurn = item.closedDialogueThisTurn === true;
            const displayText = sanitizeChoiceClientText(item.displayText);
            return {
              text,
              type,
              ...(closedDialogueThisTurn ? { closedDialogueThisTurn: true } : {}),
              ...(displayText ? { displayText } : {}),
            };
          }
          const text = sanitizeChoiceClientText(item, { preserveLeading: true });
          if (!text) return null;
          return { text, type: 'normal' };
        })
        .filter(Boolean);

      const cursorFrom = (typeof payload.cursorFrom === 'number' && Number.isFinite(payload.cursorFrom)) ? payload.cursorFrom : null;
      const cursorTo = (typeof payload.cursorTo === 'number' && Number.isFinite(payload.cursorTo)) ? payload.cursorTo : null;
      const chapterKey = typeof payload.chapterKey === 'string' ? payload.chapterKey : '';
      const contentFingerprint = typeof payload.contentFingerprint === 'string' ? payload.contentFingerprint : '';
      return { choices, cursorFrom, cursorTo, chapterKey, contentFingerprint };
    } catch (e) {
      return null;
    }
  };

  const writeCachedChoices = (key, choices, meta = {}) => {
    try {
      if (!key) return;
      if (typeof window === 'undefined') return;
      if (!Array.isArray(choices) || choices.length === 0) return;

      // Persist only minimal fields.
      const toStore = choices
        .map((c) => {
          if (c && typeof c === 'object') {
            const text = sanitizeChoiceClientText(c.text, { preserveLeading: true });
            if (!text) return null;
            const base = { text, type: String(c.type || 'normal') };
            const displayText = sanitizeChoiceClientText(c.displayText);
            const withDisplay = displayText ? { ...base, displayText } : base;
            return c.closedDialogueThisTurn === true ? { ...withDisplay, closedDialogueThisTurn: true } : withDisplay;
          }
          const text = sanitizeChoiceClientText(c, { preserveLeading: true });
          if (!text) return null;
          return { text, type: 'normal' };
        })
        .filter(Boolean);

      if (toStore.length === 0) return;

      const cursorFrom = (typeof meta?.cursorFrom === 'number' && Number.isFinite(meta.cursorFrom)) ? meta.cursorFrom : null;
      const cursorTo = (typeof meta?.cursorTo === 'number' && Number.isFinite(meta.cursorTo)) ? meta.cursorTo : null;
      const chapterKey = typeof meta?.chapterKey === 'string' ? meta.chapterKey : '';
      const contentFingerprint = typeof meta?.contentFingerprint === 'string' ? meta.contentFingerprint : '';
      const payload = {
        v: 3,
        choices: toStore,
        ...(chapterKey ? { chapterKey } : {}),
        ...(contentFingerprint ? { contentFingerprint } : {}),
        ...(cursorFrom !== null ? { cursorFrom } : {}),
        ...(cursorTo !== null ? { cursorTo } : {}),
      };
      window.localStorage.setItem(key, JSON.stringify(payload));
    } catch (e) {}
  };

  const clearCachedChoices = (key) => {
    try {
      if (!key) return;
      if (typeof window === 'undefined') return;
      window.localStorage.removeItem(key);
    } catch (e) {}
  };

  // Dedupe AI choices WITHOUT mutating text ("dumb by design").
  const dedupeChoices = (arr) => {
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const out = [];
    for (const item of arr) {
      const isObj = !!(item && typeof item === 'object');
      const s = isObj ? String(item.text || '') : ((item === undefined || item === null) ? '' : String(item));
      const t = s.trim();
      if (!t) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(isObj ? { ...item, text: t } : t);
    }
    return out;
  };

  const DIALOGUE_TAG_VERBS = [
    'said',
    'asked',
    'replied',
    'whispered',
    'murmured',
    'shouted',
    'yelled',
    'called',
    'added',
    'continued',
    'insisted',
    'snapped',
    'sighed',
    'admitted',
    'observed',
    'warned',
    'promised',
    'told',
    'muttered',
    'stammered',
  ];

  const endsWithCommaBeforeClosingQuoteWithPartialAttribution = (text) => {
    const s = String(text || '').replace(/\s+$/g, '');
    // Incomplete attribution patterns only.
    return /,\s*"(?:\s*[a-z]{0,24})?$/.test(s);
  };

  const endsWithCommaQuoteSpeakerName = (text) => {
    const s = String(text || '').replace(/\s+$/g, '');
    return /,\s*"\s+[A-Z][a-z]{0,24}$/.test(s);
  };

  const extractTrailingSpeakerNameAfterCommaQuote = (text) => {
    try {
      const s = String(text || '').replace(/\s+$/g, '');
      const m = s.match(/,\s*"\s+([A-Z][a-z]{0,24})$/);
      return m?.[1] ? String(m[1]) : '';
    } catch (e) {
      return '';
    }
  };

  const endsNearClosedQuoteWithoutTag = (text, withinChars = 20) => {
    const s = String(text || '').replace(/\s+$/g, '');
    const lastQuoteIndex = s.lastIndexOf('"');
    if (lastQuoteIndex < 0) return false;

    const quoteCount = (s.match(/"/g) || []).length;
    if (quoteCount % 2 === 1) return false;

    const after = s.slice(lastQuoteIndex + 1);
    if (after.length > withinChars) return false;

    const afterLower = after.toLowerCase();
    const hasTagVerb = new RegExp(`\\b(${DIALOGUE_TAG_VERBS.join('|')})\\b`, 'i').test(afterLower);
    if (hasTagVerb) return false;

    const afterTrim = after.trim();
    if (!afterTrim) return true;
    if (/^[\.,;:!?\-–—\(\)\[\]]+$/.test(afterTrim)) return true;
    // Proper Name token after close quote usually means attribution is present,
    // BUT "," <Name> is treated as incomplete in mid-branch mode and handled separately.
    if (/^[A-Z][a-z]{0,24}$/.test(afterTrim)) return false;
    if (/^[a-z]{1,24}$/.test(afterTrim)) return true;
    return false;
  };

  const computeNeedsDialogueAttribution = (textSoFar) => {
    return (
      endsWithCommaBeforeClosingQuoteWithPartialAttribution(textSoFar) ||
      endsWithCommaQuoteSpeakerName(textSoFar) ||
      endsNearClosedQuoteWithoutTag(textSoFar, 20)
    );
  };

  const computeNeedsPostAttributionBeat = (textSoFar) => {
    try {
      const s = String(textSoFar || '').replace(/\s+$/g, '');
      const tail = s.slice(Math.max(0, s.length - 220));

      // Only consider this if there's a quote recently (dialogue context).
      if (!/["”]/.test(tail)) return false;

      // Trigger if we end with a dialogue tag verb + comma.
      // (e.g. "..." Daniel said,)
      return /\b(?:said|muttered|snapped|growled|whispered|replied)\s*,\s*$/i.test(tail);
    } catch (e) {
      return false;
    }
  };

  const isInsideOpenQuote = (fullText) => {
    const quotes = String(fullText || '').match(/["“”]/g);
    return !!(quotes && quotes.length % 2 === 1);
  };

  const filterChoicesForDialogueAttribution = (choices, characterNames) => {
    if (!Array.isArray(choices) || choices.length === 0) return [];

    const getText = (item) => {
      if (item && typeof item === 'object') return String(item.text || '');
      return String(item || '');
    };

    const withText = (item, text) => {
      const t = String(text || '');
      if (item && typeof item === 'object') return { ...item, text: t };
      return t;
    };

    const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const safeNames = (Array.isArray(characterNames) ? characterNames : [])
      .map((n) => String(n || '').trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);

    const nameAlt = safeNames.length ? safeNames.map(escapeRegExp).join('|') : null;
    const verbAlt = DIALOGUE_TAG_VERBS.map(escapeRegExp).join('|');

    const tagStartRe = nameAlt
      ? new RegExp(`^(?:${nameAlt}|he|she|they|i|we)\\b\\s+(?:${verbAlt})\\b`, 'i')
      : new RegExp(`^(?:he|she|they|i|we)\\b\\s+(?:${verbAlt})\\b`, 'i');

    const subjectPronounRe = /^(?:he|she|they|i|we)\b/i;

    const out = [];
    for (const raw of choices) {
      const s0 = getText(raw);
      const s = s0.replace(/^\s+/, '');
      if (!s) continue;

      // Never allow starting a new quoted line when we're forcing attribution.
      if (s0.trimStart().startsWith('"')) continue;

      // Explicit dialogue tag for same speaker is allowed (Name said / he added / etc).
      if (tagStartRe.test(s)) {
        out.push(withText(raw, s0));
        continue;
      }

      // Lowercase narration is allowed, BUT reject bare subject pronouns without a tag verb.
      if (/^[a-z]/.test(s)) {
        if (subjectPronounRe.test(s) && !tagStartRe.test(s)) continue;
        out.push(withText(raw, s0));
        continue;
      }

      // Otherwise reject (e.g. starts with a new proper noun/action line).
    }
    return out;
  };

  // Mid-branch safety net: keep AI turns short so the user can steer.
  // Filters out options that look like multi-sentence monologues or exceed a word budget.
  const filterChoicesForMidBranchTurnBudget = (choices, { maxWords = 40, maxSentenceEnders = 1 } = {}) => {
    try {
      if (!Array.isArray(choices) || choices.length === 0) return [];

      const getText = (item) => {
        if (item && typeof item === 'object') return String(item.text || '');
        return String(item || '');
      };

      const countWords = (s) => {
        const m = String(s || '').trim().match(/[A-Za-z0-9']+/g);
        return m ? m.length : 0;
      };

      const countSentenceEnders = (s) => {
        const m = String(s || '').match(/[.!?]+/g);
        return m ? m.length : 0;
      };

      const countBlankLines = (s) => {
        const m = String(s || '').match(/\n\s*\n/g);
        return m ? m.length : 0;
      };

      return choices.filter((opt) => {
        const t = String(getText(opt) || '').trim();
        if (!t) return false;
        // Mid-branch should never spill into multiple paragraphs.
        if (countBlankLines(t) > 0) return false;
        // Hard character cap as a final safety net.
        if (t.length > 420) return false;
        if (countWords(t) > maxWords) return false;
        if (countSentenceEnders(t) > maxSentenceEnders) return false;
        return true;
      });
    } catch (e) {
      // Fail-open: never crash rendering/generation.
      return Array.isArray(choices) ? choices : [];
    }
  };

  // Global cap for choice cards (even outside mid-branch): keep them skimmable and avoid multi-paragraph dumps.
  const filterChoicesForChoiceCardLength = (
    choices,
    { maxWords = 110, maxSentenceEnders = 3, maxChars = 900, maxBlankLines = 0 } = {}
  ) => {
    try {
      if (!Array.isArray(choices) || choices.length === 0) return [];

      const getText = (item) => {
        if (item && typeof item === 'object') return String(item.text || '');
        return String(item || '');
      };

      const countWords = (s) => {
        const m = String(s || '').trim().match(/[A-Za-z0-9']+/g);
        return m ? m.length : 0;
      };

      const countSentenceEnders = (s) => {
        const m = String(s || '').match(/[.!?]+/g);
        return m ? m.length : 0;
      };

      const countBlankLines = (s) => {
        const m = String(s || '').match(/\n\s*\n/g);
        return m ? m.length : 0;
      };

      const withText = (raw, text) => {
        if (raw && typeof raw === 'object') return { ...raw, text };
        return text;
      };

      const clampWords = (s, limit) => {
        const text = String(s || '').trim();
        if (!text) return '';
        const tokens = text.match(/[A-Za-z0-9']+|[^A-Za-z0-9']+/g) || [text];
        let words = 0;
        let out = '';
        for (const tok of tokens) {
          if (/[A-Za-z0-9']+/.test(tok)) words++;
          if (words > limit) break;
          out += tok;
        }
        return out.trim();
      };

      const clampChars = (s, limit) => {
        const text = String(s || '').trim();
        if (!text) return '';
        if (text.length <= limit) return text;
        const cut = text.slice(0, Math.max(1, limit));
        const lastSpace = cut.lastIndexOf(' ');
        return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim();
      };

      const trimToSentences = (s, maxSentences) => {
        const text = String(s || '').trim();
        if (!text) return '';
        if (!maxSentences || maxSentences <= 0) return text;

        const out = [];
        let start = 0;
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          if (ch !== '.' && ch !== '!' && ch !== '?') continue;

          // Include closing quote if it immediately follows punctuation.
          let end = i + 1;
          const next = text[end];
          if (next === '"' || next === '”' || next === "'") end++;

          out.push(text.slice(start, end).trim());
          start = end;

          if (out.length >= maxSentences) break;
        }

        // If we found no sentence enders, keep as-is (word/char caps will handle it).
        if (out.length === 0) return text;

        const joined = out.join(' ').replace(/\s+/g, ' ').trim();
        return joined || text;
      };

      // Keep at least one longer option untrimmed (but still paragraph-collapsed) to preserve divergence.
      // This avoids the “only one card” outcome due to hard rejection.
      const rawTexts = choices.map((opt) => String(getText(opt) || ''));
      const stats = rawTexts.map((t) => ({
        words: countWords(t),
        chars: t.length,
        blanks: countBlankLines(t),
        enders: countSentenceEnders(t),
      }));
      const violates = (t, st) => {
        if (!t) return false;
        if (st.blanks > maxBlankLines) return true;
        if (st.chars > maxChars) return true;
        if (st.words > maxWords) return true;
        if (st.enders > maxSentenceEnders) return true;
        return false;
      };
      const violatingIdxs = stats
        .map((st, idx) => ({ idx, st }))
        .filter(({ idx, st }) => violates(rawTexts[idx], st));
      const keepLongIdx = violatingIdxs.length
        ? violatingIdxs
            .slice()
            .sort((a, b) => (b.st.words - a.st.words) || (b.st.chars - a.st.chars))
            .map((x) => x.idx)[0]
        : -1;

      // Choice cards should stay skimmable, but must not be forced down to 1–2 sentences.
      // Use the provided maxSentenceEnders as the trim target.
      const targetSentences = Math.max(1, Number.isFinite(maxSentenceEnders) ? maxSentenceEnders : 3);

      const trimmed = choices
        .map((opt, idx) => {
          const t0 = rawTexts[idx];
          if (!String(t0 || '').trim()) return null;
          const hadLeadingSpace = /^\s/.test(t0);

          // Collapse multi-paragraph dumps to a single paragraph first.
          const singlePara = t0
            .split(/\n\s*\n+/g)
            .map((p) => String(p || '').trim())
            .filter(Boolean)
            .slice(0, Math.max(1, maxBlankLines + 1))
            .join('\n');

          const st = stats[idx];
          const needsTrim = violates(singlePara, {
            ...st,
            blanks: countBlankLines(singlePara),
            chars: singlePara.length,
            words: countWords(singlePara),
            enders: countSentenceEnders(singlePara),
          });

          // In choice-card mode, never preserve a single long option.
          // If the model under-produces, the API should retry; the editor should not protect a bad option.
          const shouldPreserveLong = false;
          let t = singlePara;

          if (needsTrim && !shouldPreserveLong) {
            t = trimToSentences(t, targetSentences);
          }

          // Always enforce skimmability caps (trim, never drop).
          t = clampWords(t, maxWords);
          t = clampChars(t, maxChars);

          t = String(t || '').trim();
          if (hadLeadingSpace && t && !/^\s/.test(t)) t = ` ${t}`;
          if (!t) return null;
          return withText(opt, t);
        })
        .filter(Boolean);

      return trimmed;
    } catch (e) {
      return Array.isArray(choices) ? choices : [];
    }
  };
  
  // Track mobile viewport for responsive truncation
  const [isMobile, setIsMobile] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const [showDirector, setShowDirector] = useState(false);
  const [directorSuggestions, setDirectorSuggestions] = useState([]);
  const [generatingDirector, setGeneratingDirector] = useState(false);
  const lastDirectorSuggestionsAttemptRef = useRef(0);

  // UI-only flag to suppress the global "Generating..." overlay
  const [suppressGlobalGenerating, setSuppressGlobalGenerating] = useState(false);
  // Note: derived `isGenerating` flag is defined later from existing flags

  // Fake generation progress bar (determinate): climbs slowly and only hits 100% on completion.
  const [generationProgress, setGenerationProgress] = useState(0);
  const [showGenerationProgress, setShowGenerationProgress] = useState(false);
  const generationProgressIntervalRef = useRef(null);
  const generationProgressHideTimeoutRef = useRef(null);

  // Amount of context (in characters) to send immediately before the cursor for mid-sentence branching.
  const CURSOR_WINDOW = 800;
  
  // Typewriter UI-only state (animation overlay, never mutates TipTap)
  const [isTypewriting, setIsTypewriting] = useState(false);
  const isTypewritingRef = useRef(false);
  useEffect(() => {
    isTypewritingRef.current = !!isTypewriting;
  }, [isTypewriting]);
  const shouldAutoFollowGhostRef = useRef(false);
  const ghostDebugRunIdRef = useRef(0);
  const [typewriterText, setTypewriterText] = useState('');
  const [typewriterFullText, setTypewriterFullText] = useState('');
  const typewriterRunIdRef = useRef(0);
  
  
  // Character management
  const [newCharName, setNewCharName] = useState('');
  const [newCharDesc, setNewCharDesc] = useState('');
  const lastValidDescriptionRef = useRef({});
  const lastValidNewCharDescRef = useRef('');
  const MAX_CHARACTER_DESCRIPTION_WORDS = 150;

  const autoResizeTextarea = (el) => {
    try {
      if (!el) return;
      el.style.overflowY = 'hidden';
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    } catch (e) {}
  };

  // Chapter Settings: when editing characters, descriptions are `overflow-hidden`
  // and rely on autoresize. Run autoresize on mount/expand so existing long text
  // isn't clipped (and no scrollbars are needed).
  useEffect(() => {
    if (!showChapterSettings) return;
    if (!showCharacterEditor) return;
    const id = requestAnimationFrame(() => {
      try {
        const nodes = document.querySelectorAll('.chapter-settings-mode textarea[data-autoresize="true"]');
        nodes.forEach((el) => autoResizeTextarea(el));
      } catch (e) {}
    });
    return () => {
      try { cancelAnimationFrame(id); } catch (e) {}
    };
  }, [showChapterSettings, showCharacterEditor, expandedCharacter, globalCharacters]);
  
  // Story state
  const [hasStarted, setHasStarted] = useState(false);
  // Explicit hydration flag: true only after Supabase data load resolves
  const [hydrated, setHydrated] = useState(false);
  // Save status indicator (UI-only; does not change save triggers/timing)
  const [saveStatus, setSaveStatus] = useState('saved');
  const saveStatusRef = useRef(saveStatus);
  useEffect(() => {
    saveStatusRef.current = saveStatus;
  }, [saveStatus]);
  const [showSaveStatus, setShowSaveStatus] = useState(false);
  const saveStatusHideTimerRef = useRef(null);
  const clearSaveStatusHideTimer = () => {
    try {
      if (saveStatusHideTimerRef.current) {
        clearTimeout(saveStatusHideTimerRef.current);
        saveStatusHideTimerRef.current = null;
      }
    } catch (e) {}
  };
  const markUnsaved = () => {
    clearSaveStatusHideTimer();
    try { setSaveStatus('unsaved'); } catch (e) {}
    try { setShowSaveStatus(true); } catch (e) {}
  };
  const markSyncing = () => {
    clearSaveStatusHideTimer();
    try { setSaveStatus('syncing'); } catch (e) {}
    try { setShowSaveStatus(true); } catch (e) {}
  };
  const markSaved = () => {
    clearSaveStatusHideTimer();
    try { setSaveStatus('saved'); } catch (e) {}
    // Option A UX: do NOT flash "Saved" on every autosave.
    // Once a write succeeds, immediately hide the status indicator.
    try { setShowSaveStatus(false); } catch (e) {}
  };
  const [startClicked, setStartClicked] = useState(false);
  const [isNewStoryFromPlot, setIsNewStoryFromPlot] = useState(false);
  const existingStoryDescriptionRef = useRef(null);
  
  const chapter = chapters[selectedChapterIndex];

    useEffect(() => {
      if (!Array.isArray(globalCharacters) || globalCharacters.length === 0) return;
      if (!Array.isArray(chapters) || chapters.length === 0) return;

      const allIds = globalCharacters.map(c => c.id);
      const allIdSet = new Set(allIds);

      setChapters((prev) => {
        if (!Array.isArray(prev) || prev.length === 0) return prev;
        let changed = false;

        const next = prev.map((ch) => {
          if (!ch) return ch;

          // Default only when the field is missing (undefined/null).
          // Intentionally empty arrays must be preserved.
          if (ch.presentCharacterIds === undefined || ch.presentCharacterIds === null) {
            changed = true;
            return {
              ...ch,
              presentCharacterIds: allIds,
            };
          }

          const currentIds = ch.presentCharacterIds;
          // Preserve explicit per-chapter edits. Do not auto-add newly created
          // characters to existing chapters; only remove IDs that no longer exist.
          const normalizedIds = Array.isArray(currentIds)
            ? currentIds.filter((id) => allIdSet.has(id))
            : [...allIds];

          // Preserve object identity if nothing changed.
          if (Array.isArray(currentIds)) {
            if (
              currentIds.length === normalizedIds.length &&
              currentIds.every((id, idx) => id === normalizedIds[idx])
            ) {
              return ch;
            }
          }

          changed = true;
          return {
            ...ch,
            presentCharacterIds: normalizedIds,
          };
        });

        return changed ? next : prev;
      });
    }, [globalCharacters, chapters]);
  const storyTextRef = useRef(chapter.storyText);

  const mergeChapter = (prevChapter, nextChapter) => {
    const prev = prevChapter || {};
    const next = nextChapter || {};

    const merged = { ...prev, ...next };

    const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
    const mergeField = (key, fallback) => {
      if (hasOwn(next, key) && next[key] !== undefined) return next[key];
      if (prev[key] !== undefined) return prev[key];
      return fallback;
    };

    // Preserve chapter settings fields unless explicitly overridden.
    merged.writingStyle = mergeField('writingStyle', 'Default');
    merged.customStyle = mergeField('customStyle', '');
    merged.tone = mergeField('tone', '');

    return merged;
  };

  const mergeStorySettingsIntoChapter = (chapter, settingsData) => {
    if (!settingsData) return chapter;

    const patch = {};

    const settingsWritingStyle = typeof settingsData?.writing_style === 'string'
      ? settingsData.writing_style.trim()
      : '';
    const settingsCustomStyle = typeof settingsData?.custom_style_prompt === 'string'
      ? settingsData.custom_style_prompt
      : '';
    const settingsTone = typeof settingsData?.tone === 'string'
      ? settingsData.tone
      : '';

    // Only apply story_settings when the chapter has placeholders/missing values.
    // This avoids clobbering any chapter-level overrides that might exist in state.
    if ((chapter?.writingStyle === undefined || chapter?.writingStyle === null || chapter?.writingStyle === 'Default') && settingsWritingStyle) {
      // Avoid writing identical placeholder back.
      if (settingsWritingStyle !== 'Default') patch.writingStyle = settingsWritingStyle;
    }
    // Custom style prompt is story-level only; do not merge into chapter state.
    if ((chapter?.tone === undefined || chapter?.tone === null || chapter?.tone === '') && settingsTone) {
      patch.tone = settingsTone;
    }

    if (Object.keys(patch).length === 0) return chapter;
    return mergeChapter(chapter, patch);
  };
  
  // 🔥 CRITICAL: TipTap ownership via ref
  // latestContentRef holds the snapshot buffer (read-only for save)
  // TipTap invariant:
  // setContent is ONLY used for chapter load or explicit user actions (AI insert, backup restore).
  // Live typing is never overwritten by React state.
  const latestContentRef = useRef('');
  // Tracks which chapter the editor's current HTML belongs to (prevents cross-chapter writes during switch races).
  const editorContentOwnerIndexRef = useRef(0);
  const editorRef = useRef(null);
  const wasEditorFocusedRef = useRef(false);
  const ignoreNextEditorBlurRef = useRef(false);
  const isApplyingContentRef = useRef(false);
  const isHydratingContentRef = useRef(false);
  // Marks any non-user TipTap mutations (setContent/insert/delete/selection restores).
  // This is used to prevent onUpdate from scheduling debounced saves or dirty flags.
  const isProgrammaticUpdateRef = useRef(false);
  // Applying guard token to avoid clearing too early when multiple operations overlap.
  const applyingGuardTokenRef = useRef(0);
  const queueMicrotaskSafe = (fn) => {
    try {
      if (typeof queueMicrotask === 'function') return queueMicrotask(fn);
    } catch (e) {}
    Promise.resolve().then(fn);
  };
  const holdApplyingThroughNextTick = () => {
    const token = (applyingGuardTokenRef.current || 0) + 1;
    applyingGuardTokenRef.current = token;
    try { isApplyingContentRef.current = true; } catch (e) {}
    try {
      isEditorStableRef.current =
        !isApplyingContentRef.current &&
        !isProgrammaticUpdateRef.current &&
        !isHydratingContentRef.current &&
        !isSwitchingChapter.current;
    } catch (e) {}
    const clearIfLatest = () => {
      try {
        if (applyingGuardTokenRef.current === token) {
          isApplyingContentRef.current = false;
          try {
            isEditorStableRef.current =
              !isApplyingContentRef.current &&
              !isProgrammaticUpdateRef.current &&
              !isHydratingContentRef.current &&
              !isSwitchingChapter.current;
          } catch (e) {}
        }
      } catch (e) {}
    };
    // Prefer rAF (covers the next paint); fallback to microtask.
    try {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => queueMicrotaskSafe(clearIfLatest));
        return;
      }
    } catch (e) {}
    queueMicrotaskSafe(clearIfLatest);
  };
  const withApplyingGuard = (fn) => {
    holdApplyingThroughNextTick();
    return fn();
  };
  const editorStateRef = useRef({ applying: false });
  const [editorReady, setEditorReady] = useState(false);
  const editorViewportRef = useRef(null);
  // Mobile-only: always-visible scroll indicator for the internal editor viewport.
  const [mobileEditorScrollbar, setMobileEditorScrollbar] = useState({ visible: false, thumbTop: 0, thumbHeight: 0 });
  const mobileEditorScrollbarRafRef = useRef(null);
  const mobileEditorScrollbarTrackRef = useRef(null);
  const mobileEditorScrollbarDragRef = useRef({
    dragging: false,
    startY: 0,
    startThumbTop: 0,
    thumbHeight: 0,
    trackHeight: 0,
    clientHeight: 0,
    scrollHeight: 0,
    pointerId: null,
  });
  const ghostRef = useRef(null);
  const [startedChapters, setStartedChapters] = useState({});
  const isSwitchingChapter = useRef(false);
  const isSavingRef = useRef(false);
  // Editor stability flag: gates saves. It must reflect only editor lifecycle state
  // (applying/programmatic/hydrating/switching), not choice generation or debounce.
  const isEditorStableRef = useRef(false);
  // Guard to prevent late overwrites of chapters (production race condition)
  const chaptersInitializedRef = useRef(false);
  // Tracks which chapter the user was typing in when the debounced snapshot was scheduled
  const typingChapterIndexRef = useRef(0);
  // Ensure localStorage restore runs only once
  const localStorageLoadedRef = useRef(false);
  const DISABLE_LOCALSTORAGE_RESTORE = false;
  // Cache-restore guard: a given chapter only restores cached choices once (when cache exists)
  const restoredChoicesKeySetRef = useRef(new Set());
  const debouncedChapterIndexRef = useRef(null);
  const debouncedChapterIdRef = useRef(null);
  // Debounced editor snapshot state to avoid frequent React updates from onUpdate
  const [debouncedContent, setDebouncedContent] = useState('');
  const debouncedContentRef = useRef(debouncedContent);
  const debounceTimerRef = useRef(null);
  // Keep a ref of the latest selectedChapterIndex for debounce ownership checks

  const isTouchDevice =
    typeof window !== 'undefined' &&
    ('ontouchstart' in window || navigator.maxTouchPoints > 0);

  const blurEditorForGeneration = () => {
    try {
      const editor = editorRef.current;
      if (editor) {
        ignoreNextEditorBlurRef.current = true;
        editor.commands?.blur?.();
      }
    } catch (e) {}

    try {
      const el = typeof document !== 'undefined' ? document.activeElement : null;
      if (el && typeof el.blur === 'function') el.blur();
    } catch (e) {}
  };

  useEffect(() => {
    try { selectedChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
  }, [selectedChapterIndex]);

  const clampNum = (n, min, max) => {
    if (!Number.isFinite(n)) return min;
    if (!Number.isFinite(min)) min = 0;
    if (!Number.isFinite(max)) max = min;
    return Math.min(max, Math.max(min, n));
  };

  const updateMobileEditorScrollbarFromViewport = () => {
    const vp = editorViewportRef.current;
    if (!vp) return;

    const scrollHeight = vp.scrollHeight || 0;
    const clientHeight = vp.clientHeight || 0;
    const scrollTop = vp.scrollTop || 0;

    // Use the actual rendered track height so the thumb aligns perfectly at the bottom.
    const trackHeight = (() => {
      try {
        const el = mobileEditorScrollbarTrackRef.current;
        const h = el?.clientHeight;
        return (typeof h === 'number' && Number.isFinite(h)) ? h : 0;
      } catch (e) {
        return 0;
      }
    })();

    const overflow = scrollHeight - clientHeight;
    // During initial mount/hydration the track can briefly measure as 0px.
    // Don't "lock" the thumb off in that transient state — just retry on the next tick.
    if (!(trackHeight > 1)) {
      try {
        if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
          window.setTimeout(() => scheduleMobileEditorScrollbarUpdate(), 50);
        }
      } catch (e) {}
      return;
    }
    if (!(overflow > 1) || !(clientHeight > 1)) {
      setMobileEditorScrollbar((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    // Make the thumb intentionally smaller (mobile aesthetic), while still proportional.
    const THUMB_SCALE = 0.33;
    const minThumbPx = 12;
    const rawThumbHeight = (clientHeight / scrollHeight) * trackHeight * THUMB_SCALE;
    const thumbHeight = Math.round(clampNum(rawThumbHeight, minThumbPx, trackHeight));

    const maxThumbTop = Math.max(0, trackHeight - thumbHeight);
    const nextThumbTop = maxThumbTop === 0
      ? 0
      : Math.round(clampNum((scrollTop / overflow) * maxThumbTop, 0, maxThumbTop));

    setMobileEditorScrollbar({ visible: true, thumbTop: nextThumbTop, thumbHeight });
  };

  const scheduleMobileEditorScrollbarUpdate = () => {
    try {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        updateMobileEditorScrollbarFromViewport();
        return;
      }
    } catch (e) {
      updateMobileEditorScrollbarFromViewport();
      return;
    }

    if (mobileEditorScrollbarRafRef.current) return;
    mobileEditorScrollbarRafRef.current = window.requestAnimationFrame(() => {
      mobileEditorScrollbarRafRef.current = null;
      updateMobileEditorScrollbarFromViewport();
    });
  };

  // Keep the mobile scrollbar in sync with the internal editor viewport.
  useEffect(() => {
    const vp = editorViewportRef.current;
    if (!vp) return;

    scheduleMobileEditorScrollbarUpdate();

    // Content/layout can populate after the first paint (editor mount, hydration, font load).
    // Kick several delayed recalcs so we don't "lose" the thumb until the user scrolls.
    let t1 = null;
    let t2 = null;
    let t3 = null;
    let t4 = null;
    let t5 = null;
    try { t1 = window.setTimeout(() => scheduleMobileEditorScrollbarUpdate(), 60); } catch (e) {}
    try { t2 = window.setTimeout(() => scheduleMobileEditorScrollbarUpdate(), 240); } catch (e) {}
    try { t3 = window.setTimeout(() => scheduleMobileEditorScrollbarUpdate(), 600); } catch (e) {}
    try { t4 = window.setTimeout(() => scheduleMobileEditorScrollbarUpdate(), 1200); } catch (e) {}
    try { t5 = window.setTimeout(() => scheduleMobileEditorScrollbarUpdate(), 2000); } catch (e) {}

    // Fonts can change line heights without DOM mutations; re-measure after fonts settle.
    try {
      if (document?.fonts?.ready && typeof document.fonts.ready.then === 'function') {
        document.fonts.ready.then(() => scheduleMobileEditorScrollbarUpdate()).catch(() => {});
      }
    } catch (e) {}

    // Some WebView/installed-mode cases only stabilize sizes after window load.
    const onLoad = () => scheduleMobileEditorScrollbarUpdate();
    try { window.addEventListener('load', onLoad); } catch (e) {}

    const onScroll = () => scheduleMobileEditorScrollbarUpdate();
    try {
      vp.addEventListener('scroll', onScroll, { passive: true });
    } catch (e) {
      try { vp.addEventListener('scroll', onScroll); } catch (e2) {}
    }

    const onResize = () => scheduleMobileEditorScrollbarUpdate();
    try { window.addEventListener('resize', onResize); } catch (e) {}

    let ro = null;
    let mo = null;
    try {
      if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(() => scheduleMobileEditorScrollbarUpdate());
        ro.observe(vp);
        const first = vp.firstElementChild;
        if (first) ro.observe(first);
      }
    } catch (e) {}

    // TipTap content can change scrollHeight without resizing the viewport element itself
    // (and the initial content node can mount after this effect). A MutationObserver keeps
    // the thumb from "vanishing" after hydration/chapter switches.
    try {
      if (typeof MutationObserver === 'function') {
        mo = new MutationObserver(() => scheduleMobileEditorScrollbarUpdate());
        mo.observe(vp, { childList: true, subtree: true, characterData: true });
      }
    } catch (e) {}

    return () => {
      try { vp.removeEventListener('scroll', onScroll); } catch (e) {}
      try { window.removeEventListener('resize', onResize); } catch (e) {}
      try { window.removeEventListener('load', onLoad); } catch (e) {}
      try { ro?.disconnect?.(); } catch (e) {}
      try { mo?.disconnect?.(); } catch (e) {}
      try { if (t1) window.clearTimeout(t1); } catch (e) {}
      try { if (t2) window.clearTimeout(t2); } catch (e) {}
      try { if (t3) window.clearTimeout(t3); } catch (e) {}
      try { if (t4) window.clearTimeout(t4); } catch (e) {}
      try { if (t5) window.clearTimeout(t5); } catch (e) {}
    };
  }, [editorReady, selectedChapterIndex, showChapterSettings]);

  // Also re-sync the mobile scrollbar when editor content changes (typing, inserts, AI).
  useEffect(() => {
    if (!editorReady) return;
    if (showChapterSettings) return;
    scheduleMobileEditorScrollbarUpdate();
  }, [editorReady, debouncedContent, typewriterText, showChapterSettings]);

  // If we temporarily replace the editor viewport (Chapter Settings), clear any drag state
  // and re-measure when returning so the thumb doesn't appear "frozen".
  useEffect(() => {
    try {
      if (showChapterSettings) {
        mobileEditorScrollbarDragRef.current = { ...mobileEditorScrollbarDragRef.current, dragging: false, pointerId: null };
        setMobileEditorScrollbar((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      // Returning from settings: viewport ref will re-bind via the main effect; also kick a measure.
      scheduleMobileEditorScrollbarUpdate();
    } catch (e) {}
  }, [showChapterSettings]);

  const onMobileEditorScrollbarPointerDown = (e) => {
    try {
      const vp = editorViewportRef.current;
      if (!vp) return;
      if (!e || typeof e.clientY !== 'number') return;

      const scrollHeight = vp.scrollHeight || 0;
      const clientHeight = vp.clientHeight || 0;
      const overflow = scrollHeight - clientHeight;
      const trackHeight = (() => {
        try {
          const el = mobileEditorScrollbarTrackRef.current;
          const h = el?.clientHeight;
          return (typeof h === 'number' && Number.isFinite(h)) ? h : 0;
        } catch (e) {
          return 0;
        }
      })();
      if (!(overflow > 1) || !(clientHeight > 1) || !(trackHeight > 1)) return;

      const thumbHeight = mobileEditorScrollbar.thumbHeight;
      const startThumbTop = mobileEditorScrollbar.thumbTop;
      const pointerId = typeof e.pointerId === 'number' ? e.pointerId : null;

      mobileEditorScrollbarDragRef.current = {
        dragging: true,
        startY: e.clientY,
        startThumbTop,
        thumbHeight,
        trackHeight,
        clientHeight,
        scrollHeight,
        pointerId,
      };

      try { e.currentTarget?.setPointerCapture?.(e.pointerId); } catch (e2) {}
      try { e.preventDefault?.(); } catch (e2) {}
      try { e.stopPropagation?.(); } catch (e2) {}
    } catch (err) {}
  };

  const onMobileEditorScrollbarPointerMove = (e) => {
    try {
      const s = mobileEditorScrollbarDragRef.current;
      if (!s?.dragging) return;
      if (!e || typeof e.clientY !== 'number') return;
      if (typeof s.pointerId === 'number' && typeof e.pointerId === 'number' && s.pointerId !== e.pointerId) return;

      const vp = editorViewportRef.current;
      if (!vp) return;

      const maxThumbTop = Math.max(0, (s.trackHeight || 0) - (s.thumbHeight || 0));
      const deltaY = e.clientY - (s.startY || 0);
      const nextThumbTop = clampNum((s.startThumbTop || 0) + deltaY, 0, maxThumbTop);

      const overflow = Math.max(0, (s.scrollHeight || 0) - (s.clientHeight || 0));
      const nextScrollTop = maxThumbTop === 0 ? 0 : (nextThumbTop / maxThumbTop) * overflow;

      vp.scrollTop = nextScrollTop;
      scheduleMobileEditorScrollbarUpdate();
      try { e.preventDefault?.(); } catch (e2) {}
      try { e.stopPropagation?.(); } catch (e2) {}
    } catch (err) {}
  };

  const endMobileEditorScrollbarDrag = (e) => {
    try {
      const s = mobileEditorScrollbarDragRef.current;
      if (!s?.dragging) return;
      if (typeof s.pointerId === 'number' && typeof e?.pointerId === 'number' && s.pointerId !== e.pointerId) return;
      mobileEditorScrollbarDragRef.current = { ...s, dragging: false, pointerId: null };
      try { e.currentTarget?.releasePointerCapture?.(e.pointerId); } catch (e2) {}
      try { e.preventDefault?.(); } catch (e2) {}
      try { e.stopPropagation?.(); } catch (e2) {}
    } catch (err) {}
  };

  // Restore cached unresolved AI choices on load and on chapter switch.
  // If found, keep them available but do NOT display until Primary CTA is clicked.
  useEffect(() => {
    if (!router.isReady) return;
    const storyId = getCanonicalStoryId();
    if (!storyId) return;
    const chapterKey = getChoiceCacheChapterKey(chapter, selectedChapterIndex);
    const key = makeChoicesKey(storyId, chapterKey);
    if (!key) return;

    let cachedPayload = readCachedChoices(key);
    const legacyKey = makeLegacyChoicesKey(storyId, selectedChapterIndex);
    if (!cachedPayload && legacyKey && legacyKey !== key) {
      cachedPayload = readCachedChoices(legacyKey);
      if (cachedPayload && Array.isArray(cachedPayload.choices) && cachedPayload.choices.length > 0) {
        writeCachedChoices(key, cachedPayload.choices, {
          cursorFrom: cachedPayload.cursorFrom,
          cursorTo: cachedPayload.cursorTo,
          chapterKey,
          contentFingerprint: cachedPayload.contentFingerprint || computeChoicesContentFingerprint(getCurrentChapterContentForChoiceCache()),
        });
        clearCachedChoices(legacyKey);
      }
    }

    if (cachedPayload?.chapterKey && chapterKey && cachedPayload.chapterKey !== chapterKey) {
      clearCachedChoices(key);
      return;
    }

    const currentFingerprint = computeChoicesContentFingerprint(getCurrentChapterContentForChoiceCache());
    if (cachedPayload?.contentFingerprint && currentFingerprint && cachedPayload.contentFingerprint !== currentFingerprint) {
      clearCachedChoices(key);
      if (legacyKey && legacyKey !== key) clearCachedChoices(legacyKey);
      return;
    }
    // Editor is the final authority: never allow cache to overproduce cards.
    const MAX_CACHED_CARDS = 6;
    const cached = (Array.isArray(cachedPayload) ? cachedPayload : (cachedPayload?.choices || null))
      ? (Array.isArray(cachedPayload) ? cachedPayload : cachedPayload.choices).slice(0, MAX_CACHED_CARDS)
      : null;
    if (cached && cached.length > 0) {
      // IMPORTANT: never allow the cache-restore path to hide or overwrite
      // freshly generated choices.
      //
      // This effect can run after the user has already generated choices
      // (e.g., when router/storyId hydrates), and the previous behavior
      // would set `storyChoicesForIndex` to null, causing the UI to stop
      // rendering choice cards even though they exist.
      try {
        const alreadyVisibleForThisChapter =
          storyChoicesForIndex === selectedChapterIndex && Array.isArray(storyChoices) && storyChoices.length > 0;
        const existingRefForThisChapter = (storyChoicesRef.current || {})[selectedChapterIndex];
        const alreadyHaveAnyForThisChapter = Array.isArray(existingRefForThisChapter) && existingRefForThisChapter.length > 0;
        const source = storyChoicesSourceRef.current;
        if (alreadyVisibleForThisChapter || (source === 'fresh' && alreadyHaveAnyForThisChapter)) {
          if (!restoredChoicesKeySetRef.current.has(key)) restoredChoicesKeySetRef.current.add(key);
          logChoicesStage('cache-restore-skip(already-have-visible)', alreadyVisibleForThisChapter ? storyChoices : existingRefForThisChapter, {
            source: 'cache',
            alreadyVisibleForThisChapter,
            sourceRef: source,
          });
          return;
        }
      } catch (e) {}

      // Restore cached choices once per chapter key; do not re-apply on re-renders.
      if (restoredChoicesKeySetRef.current.has(key)) return;
      restoredChoicesKeySetRef.current.add(key);

      // Restore cursor snapshot (when available) so cached choices behave like fresh ones.
      try {
        const cursorFrom = !Array.isArray(cachedPayload) ? cachedPayload?.cursorFrom : null;
        const cursorTo = !Array.isArray(cachedPayload) ? cachedPayload?.cursorTo : null;
        if (typeof cursorFrom === 'number' && Number.isFinite(cursorFrom)) {
          generationCursorByChapterRef.current = {
            ...(generationCursorByChapterRef.current || {}),
            [selectedChapterIndex]: {
              ...(generationCursorByChapterRef.current || {})[selectedChapterIndex],
              from: cursorFrom,
              to: (typeof cursorTo === 'number' && Number.isFinite(cursorTo)) ? cursorTo : cursorFrom,
              head: cursorFrom,
            },
          };
        }
      } catch (e) {}

      storyChoicesSourceRef.current = 'cache';
      logChoicesStage('cache-restore(set-ref-only)', cached, { source: 'cache' });
      try { storyChoicesRef.current[selectedChapterIndex] = cached; } catch (e) {}
      // IMPORTANT: do NOT set storyChoices/storyChoicesForIndex here.
      // Cached choices become visible only when the Primary CTA is clicked.
    } else {
      // Do not clear existing in-memory choices here; this path is primarily for restore.
      // Clearing choices is handled explicitly (e.g., after a successful insert).
      logChoicesStage('cache-restore-empty(no-op)', [], { source: 'cache' });
    }
  }, [router.isReady, router.query?.storyId, router.query?.story, storyRow?.id, selectedChapterIndex, chapter?.id, chapter?.storyText, chapter?.content]);

  // Diagnostic watcher: identify the last transition from non-empty -> empty.
  const prevStoryChoicesLenRef = useRef(0);
  useEffect(() => {
    if (!choicesDiagEnabled()) return;
    const prev = Number(prevStoryChoicesLenRef.current || 0);
    const next = Array.isArray(storyChoices) ? storyChoices.length : 0;
    if (prev > 0 && next === 0) {
      try {
        console.warn('[CHOICES] transitioned non-empty -> empty', {
          prevCount: prev,
          nextCount: next,
          source: storyChoicesSourceRef.current,
          storyChoicesForIndex,
          selectedChapterIndex,
          updatingChoices,
        });
        console.trace('[CHOICES] non-empty -> empty trace');
      } catch (e) {}
    }
    prevStoryChoicesLenRef.current = next;
  }, [storyChoices, storyChoicesForIndex, selectedChapterIndex, updatingChoices]);

  // TEMP: trace re-renders / state transitions for choices.
  useEffect(() => {
    try {
      console.log('CHOICES EFFECT FIRE', {
        chapter: selectedChapterIndex,
        count: Array.isArray(storyChoices) ? storyChoices.length : 0,
      });
    } catch (e) {}
  }, [selectedChapterIndex]);

  // Track mobile viewport for story choice truncation
  useEffect(() => {
    const handleResize = () => {
      const w = window.innerWidth;
      setIsMobile(w < 640);
      setIsDesktop(w >= 768);
    };
    
    // Set initial state
    handleResize();
    
    // Add resize listener
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // When Chapter Settings opens as an overlay (desktop), blur the editor so keystrokes
  // don't continue editing behind the drawer. Preserve the prior focus flag for restore.
  useEffect(() => {
    if (!showChapterSettings) return;
    try { ignoreNextEditorBlurRef.current = true; } catch (e) {}
    try { editorRef.current?.commands?.blur?.(); } catch (e) {}
    try { editorRef.current?.view?.dom?.blur?.(); } catch (e) {}
  }, [showChapterSettings]);

  // Dismiss Primary CTA when Director Mode opens
  useEffect(() => {
    if (showDirector && chapter) {
      setPrimaryCTADismissedById((prev) => ({ ...prev, [chapter.id]: true }));
    }
  }, [showDirector, chapter]);

  // Dismiss Primary CTA when choices are generated
  useEffect(() => {
    // Only dismiss for the chapter that the current choice set belongs to.
    // Otherwise, switching/adding chapters while old choices exist can suppress the
    // empty-state Primary CTA for the newly-selected chapter.
    if (
      storyChoices.length > 0 &&
      chapter &&
      storyChoicesSourceRef.current === 'fresh' &&
      storyChoicesForIndex === selectedChapterIndex
    ) {
      setPrimaryCTADismissedById((prev) => ({ ...prev, [chapter.id]: true }));
    }
  }, [storyChoices.length, chapter, storyChoicesForIndex, selectedChapterIndex]);

  const updateEditorStability = () => {
    try {
      // Editor stability gates saves. It must reflect only editor lifecycle state,
      // not choice generation, debounce state, or content equality.
      isEditorStableRef.current =
        !isApplyingContentRef.current &&
        !isProgrammaticUpdateRef.current &&
        !isHydratingContentRef.current &&
        !isSwitchingChapter.current;
    } catch (e) {
      isEditorStableRef.current = false;
    }
  };

  const scheduleDebouncedContentUpdate = () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    // capture ownership of this debounce for the currently selected chapter
    const debounceOwner = selectedChapterIndexRef.current;
    const debounceOwnerChapterId = (() => {
      try {
        const list = chaptersRef.current;
        if (!Array.isArray(list)) return null;
        return list?.[debounceOwner]?.id ?? null;
      } catch (e) {
        return null;
      }
    })();
    debounceTimerRef.current = setTimeout(() => {
      // If the selected chapter changed since scheduling, discard this debounce
      if (debounceOwner !== selectedChapterIndexRef.current) {
        debounceTimerRef.current = null;
        return;
      }

      // If the chapter identity changed at the same index (reorder/delete/replace), discard.
      try {
        const currentId = Array.isArray(chaptersRef.current) ? chaptersRef.current?.[debounceOwner]?.id : null;
        if (debounceOwnerChapterId && currentId !== debounceOwnerChapterId) {
          debounceTimerRef.current = null;
          return;
        }
      } catch (e) {}

      // If we're switching chapters, discard
      if (isSwitchingChapter.current) {
        debounceTimerRef.current = null;
        return;
      }

      const html = latestContentRef.current || '';
      debouncedChapterIndexRef.current = debounceOwner;
      debouncedChapterIdRef.current = debounceOwnerChapterId;
      setDebouncedContent(html);

      // Authoritative: update chapter state with this snapshot
      try {
        setChapters((prev) => {
          if (!Array.isArray(prev)) return prev;
          const copy = [...prev];
          if (debounceOwner < 0 || debounceOwner >= copy.length) return prev;
          if (debounceOwnerChapterId && copy?.[debounceOwner]?.id !== debounceOwnerChapterId) return prev;
          copy[debounceOwner] = { ...copy[debounceOwner], storyText: html };
          return copy;
        });
      } catch (e) {
        console.warn('Failed to update chapter content from debounce:', e);
      }

      // Perform immediate, authoritative save for this chapter only
      try {
        // immediateSaveChapter is guarded by isEditorStableRef, so this will proceed
        immediateSaveChapter(debounceOwner, html).catch((err) => {
          console.warn('Debounced immediate save failed:', err);
        });
      } catch (e) {
        console.warn('Debounced save error:', e);
      }

      debounceTimerRef.current = null;
      // re-evaluate stability now that debounce cleared
      try { updateEditorStability(); } catch (e) {}
    }, 500);
  };

  // Create TipTap editor exactly once on mount. Do NOT gate on router/data.
  useEffect(() => {
    if (editorRef.current) return;

    editorRef.current = new Editor({
      editable: true,
      extensions: [
        StarterKit.configure({
          horizontalRule: false,
        }),
        Placeholder.configure({ placeholder: 'Start writing your story...' })
      ],
      content: '',
      onFocus: () => {
        wasEditorFocusedRef.current = true;
      },
      onBlur: ({ event }) => {
        if (ignoreNextEditorBlurRef.current) {
          ignoreNextEditorBlurRef.current = false;
          return;
        }

        // Keep desktop UX intact: clicking a button/input (like Generate) will blur the editor,
        // but we still consider the editor "user-engaged" and allow focus restoration.
        try {
          const rt = event?.relatedTarget;
          const tag = rt?.tagName;
          if (tag && ['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A'].includes(tag)) {
            return;
          }
        } catch (e) {}

        wasEditorFocusedRef.current = false;
      },
      onUpdate: ({ editor }) => {
        const applying = !!isApplyingContentRef.current;
        const hydrating = !!isHydratingContentRef.current;
        const switching = !!isSwitchingChapter.current;
        const programmatic = !!isProgrammaticUpdateRef.current;
        console.log('[onUpdate]', {
          applying,
          hydrating,
          switching,
          programmatic,
          chapter: selectedChapterIndexRef.current,
        });
        latestContentRef.current = editor.getHTML();
        // Ignore onUpdate while applying AI
        if (applying) return;
        // Any programmatic update should not schedule saves or dirty flags.
        if (hydrating || switching || programmatic) return;
        // Only user-originated edits should flip the save indicator.
        // Clicking buttons (Generate/Director/etc) can blur the editor; any incidental transactions
        // that happen while blurred should not mark the document unsaved.
        try {
          const focused = (typeof editor.isFocused === 'function') ? editor.isFocused() : !!editor.isFocused;
          if (!focused) return;
        } catch (e) {
          // If we can't determine focus, fail open.
        }

        // User-originated mutation: block any in-flight hydration from clobbering state.
        try { markChaptersMutated(); } catch (e) {}

        // UI-only: acknowledge immediate content change
        try { markUnsaved(); } catch (e) {}
        // Mark unsynced edits for user-originated updates.
        try {
          const idx = selectedChapterIndexRef.current;
          setHasUnsyncedEditsByChapter((prev) => {
            const next = {
              ...prev,
              [idx]: true,
            };
            console.log('[UNSYNCED SET]', next);
            return next;
          });
        } catch (e) {}
        try {
          // mark that user has provided real content when typing (editor focused)
          if (editor.isFocused && typeof editor.isFocused === 'function') {
            if (editor.isFocused()) hasLoadedRealContentRef.current = true;
          } else if (editor.isFocused) {
            // some versions expose boolean
            if (editor.isFocused) hasLoadedRealContentRef.current = true;
          }
        } catch (e) {}
        try {
          // also mark that the editor has applied initial content once user types
          hasAppliedInitialContentRef.current = true;
        } catch (e) {}
        // record which chapter the user was typing in at the moment of this update
        try { typingChapterIndexRef.current = selectedChapterIndexRef.current; } catch (e) {}
        try { editorContentOwnerIndexRef.current = selectedChapterIndexRef.current; } catch (e) {}
        scheduleDebouncedContentUpdate();
      },
      editorProps: {
        handleDOMEvents: {
          beforeinput: () => !!isTypewritingRef.current,
          keydown: () => !!isTypewritingRef.current,
          paste: () => !!isTypewritingRef.current,
        },
        attributes: {
          class: 'editor-content max-w-none focus:outline-none',
          style: `
            min-height: 0;
            height: 100%;
            font-size: 1rem;
            line-height: 1.75;
            font-family: Stratos, system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
          `,
        }
      }
    });

    // Expose for debugging
    try {
      if (typeof window !== 'undefined') window.__EDITOR__ = editorRef.current;
    } catch (e) {}

    setEditorReady(true);

    return () => {
      try {
        if (editorRef.current) {
          editorRef.current.destroy();
          editorRef.current = null;
        }
      } catch (e) {}
      try {
        if (typeof window !== 'undefined') window.__EDITOR__ = undefined;
      } catch (e) {}
    };
  }, []);

  // Detect unsynced edits: compare current editor content to last AI-generated snapshot for the chapter
  useEffect(() => {
    try {
      const current = htmlToPlainText(debouncedContent || '');
      const last = htmlToPlainText(lastGeneratedContentByChapter[selectedChapterIndex] || '');
      // Only detect new user edits (set to true). Do NOT clear here — clearing
      // must be done only via explicit actions (AI generation/choice selection/chapter switch).
      if (!last) return; // nothing to compare against
      if (current !== last) {
        setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: true }));
      }
    } catch (e) {
      console.warn('Failed to compare editor content for unsynced edits:', e);
    }
  }, [debouncedContent, selectedChapterIndex, lastGeneratedContentByChapter]);

  // Auto-follow ghost during typewriter animation (safe):
  // - Never toggles editor editable
  // - Never uses scrollIntoView on ghost nodes
  // - Only scrolls if the user was already near bottom when the ghost started
  useEffect(() => {
    if (!isTypewriting) return;
    if (!shouldAutoFollowGhostRef.current) return;

    try {
      const ed = editorRef.current;
      const viewport = getViewportEl(ed);
      const ghostEl = ghostRef.current;
      if (!viewport || !ghostEl) return;

      if (typeof requestAnimationFrame !== 'function') return;
      requestAnimationFrame(() => {
        try {
          if (!isTypewritingRef.current) return;
          if (!shouldAutoFollowGhostRef.current) return;
          const rect = ghostEl.getBoundingClientRect();
          scrollViewportToRect(rect, viewport);
        } catch (e) {}
      });
    } catch (e) {}
  }, [typewriterText, isTypewriting]);

  // Debug: log when router.asPath changes in Editor
  useEffect(() => {
    try {
      console.log('[ASPATH CHANGE] Editor', router.asPath);
      console.trace();
    } catch (e) {}
  }, [router.asPath]);
  
  // Character limit calculation (derived from debounced snapshot to avoid frequent recalcs)
  const characterCount = (debouncedContent || '').replace(/<[^>]*>/g, '').length;
  const characterLimit = 40000;
  const formatInt = (n) => Number(n || 0).toLocaleString();
  const isNearLimit = characterCount >= characterLimit * 0.9;

  // Clear pending debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, []);
  
  // Enforce flow: editor requires a story id

  // CTA visibility is controlled per-chapter via `startedChapters` and not by focus.
  
  // Migration: normalize localStorage
  useEffect(() => {
    if (DISABLE_LOCALSTORAGE_RESTORE) return;
    try {
      if (typeof window === 'undefined') return;
      // Only globalCharacters and presentCharacterIds are allowed in localStorage restore now.
    } catch (err) {
      console.warn('Migration failed:', err);
    }
  }, []);
  
  // Load story from Supabase if story ID in URL
  useEffect(() => {
    loadStory({
      debugLog,
      router,
      supabase,
      getStoryIdFromRouter,
      hydratingStoryIdRef,
      hasHydratedFromSupabaseRef,
      setHydrated,
      hasAppliedInitialContentRef,
      hasLoadedChaptersRef,
      loadedStoryIdRef,
      setLoadingStory,
      setStoryRow,
      setStoryTitle,
      setStoryDescription,
      existingStoryDescriptionRef,
      globalCharacters,
      setGlobalCharacters,
      lastValidDescriptionRef,
      countWords,
      MAX_CHARACTER_DESCRIPTION_WORDS,
      storyCustomStyleTouchedRef,
      setStoryCustomStyle,
      setStoryCustomStyle,
      mergeStorySettingsIntoChapter,
      setChapters,
      chapters,
      chaptersInitializedRef,
      mergeChapter,
      lastChaptersMutationAtRef,
      hasLoadedRealContentRef,
      editorRef,
      isHydratingContentRef,
      updateEditorStability,
      isProgrammaticUpdateRef,
      queueMicrotaskSafe,
      captureLastGenerationAnchor,
      latestContentRef,
      setHasCommittedChapterByIndex,
      selectedChapterIndex,
      setSelectedChapterIndex,
      setHasStarted,
      storyCustomStyle,
    });
  }, [router.isReady, router.query.story, router.query.storyId]);

  // Load from localStorage (for new stories from plotEditor)
  useEffect(() => {
    // If localStorage restore is disabled, skip this entire effect
    if (DISABLE_LOCALSTORAGE_RESTORE) return;
    // If URL already contains a story id, do NOT restore from localStorage
    const hasStoryId = !!normalizeQueryId(router.query?.story ?? router.query?.storyId);
    if (hasStoryId) return;
    debugLog('LOCALSTORAGE EFFECT FIRED', {
      hydrated: hasHydratedFromSupabaseRef.current,
      hasStoryId: !!(router.query.story || router.query.storyId),
    });
    try {
      if (router.query?.story || router.query?.storyId) {
        const serverHasNoContent = Array.isArray(chapters) && chapters.length > 0 && chapters.every((ch) => {
          return (!ch.storyText || ch.storyText.trim() === '');
        });
        if (!serverHasNoContent) return;
      }

      const savedChapters = (!DISABLE_LOCALSTORAGE_RESTORE && typeof window !== 'undefined') ? localStorage.getItem('currentChapters') : null;
      if (savedChapters && !localStorageLoadedRef.current) {
        const parsed = JSON.parse(savedChapters);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const formattedChapters = parsed.map((ch, index) => ({
            id: index + 1,
            title: ch.title || `Chapter ${index + 1}`,
            description: ch.summary || ch.description || '',
            presentCharacterIds: Array.isArray(ch.presentCharacterIds)
              ? ch.presentCharacterIds
              : (Array.isArray(globalCharacters) && globalCharacters.length ? globalCharacters.map(c => c.id) : []),
            location: ch.location || ch.setting || '',
            background: '',
            writingStyle: ch.writingStyle || 'Default',
            customStyle: ch.customStyle || '',
            tone: ch.tone || '',
            storyText: ch.storyText || '',
            memory: '',
            backups: [],
          }));

          const chaptersEqual = Array.isArray(chapters) && chapters.length === formattedChapters.length && chapters.every((c, i) => {
            const titleA = (c.title || `Chapter ${i + 1}`);
            const titleB = formattedChapters[i].title;
            const storyEmptyA = !(c.storyText && c.storyText.trim());
            const storyEmptyB = !(formattedChapters[i].storyText && formattedChapters[i].storyText.trim());
            return titleA === titleB && storyEmptyA === storyEmptyB;
          });

          if (!chaptersEqual) {
            // Only apply localStorage chapters if the current state has NO server-provided content.
            setChapters((prev) => {
              try {
                const hasServerContent = Array.isArray(prev) && prev.some((c) => c && c.storyText && c.storyText.trim());
                if (hasServerContent) return prev;
                // apply formatted chapters and mark initialized
                chaptersInitializedRef.current = Array.isArray(formattedChapters) && formattedChapters.some((c) => c && c.storyText && c.storyText.trim());
                // side-effects: select first chapter and mark started state
                try { setSelectedChapterIndex(0); } catch (e) {}
                try { setHasStarted(false); } catch (e) {}
                return formattedChapters.map((ch, idx) => mergeChapter(prev?.[idx], ch));
              } catch (err) {
                return prev;
              }
            });
            // mark localStorage restore as having run so this effect won't rerun
            localStorageLoadedRef.current = true;
          }
        }
      }

      const savedChars = (!DISABLE_LOCALSTORAGE_RESTORE && typeof window !== 'undefined') ? localStorage.getItem('globalCharacters') : null;
      if (savedChars) {
        const parsedChars = JSON.parse(savedChars);
        if (Array.isArray(parsedChars) && parsedChars.length > 0) {
          const charsEqual = Array.isArray(globalCharacters) && globalCharacters.length === parsedChars.length && globalCharacters.every((g, i) => {
            return (g.name === parsedChars[i].name) && ((g.description || '') === (parsedChars[i].description || ''));
          });
          if (!charsEqual) {
            {
              const prevById = new Map((globalCharacters || []).map((g) => [g.id, g.description || '']));
              const hardened = parsedChars.map((c) => {
                const id = c.id;
                const nextDesc = (c.description || '');
                const valid = countWords(nextDesc) <= MAX_CHARACTER_DESCRIPTION_WORDS;
                const desc = valid
                  ? nextDesc
                  : (prevById.get(id) ?? lastValidDescriptionRef.current[id] ?? '');
                if (valid) lastValidDescriptionRef.current[id] = nextDesc;
                return { ...c, description: desc, present: (c.present !== false) };
              });
              setGlobalCharacters(hardened);
            }
          }
        }
      }
    } catch (err) {
      console.warn('Failed to load localStorage data:', err);
    }
  }, [router.isReady]);

  // Chapter switch: set editor content exactly when `selectedChapterIndex` changes.
  useEffect(() => {
    try { selectedChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
    if (!editorRef.current) return;
    try {
      isSwitchingChapter.current = true;
      try { updateEditorStability(); } catch (e) {}
      // Clear any pending debounced update owned by previous chapter
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      // Mark that initial content hasn't been applied yet for this switch
      try { hasAppliedInitialContentRef.current = false; } catch (e) {}
      const chapterText = chapters[selectedChapterIndex]?.storyText || '';
      // Load new content without causing saves
      try { isHydratingContentRef.current = true; } catch (e) {}
      try { updateEditorStability(); } catch (e) {}
      try {
        isProgrammaticUpdateRef.current = true;
        try { updateEditorStability(); } catch (e) {}
        editorRef.current.commands.setContent(chapterText || '');
        queueMicrotaskSafe(() => {
          try { isProgrammaticUpdateRef.current = false; } catch (e) {}
          try { isHydratingContentRef.current = false; } catch (e) {}
          try { editorContentOwnerIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { captureLastGenerationAnchor(selectedChapterIndex); } catch (e) {}
          try { updateEditorStability(); } catch (e) {}
        });
      } catch (e) {
        try { isProgrammaticUpdateRef.current = false; } catch (e2) {}
      }
      // commands.setContent has been invoked; mark applied
      try { hasAppliedInitialContentRef.current = true; } catch (e) {}
      latestContentRef.current = chapterText || '';
      try { setHasStoryChanged(false); } catch (e) {}
      try { setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false })); } catch (e) {}
      setDebouncedContent(chapterText || '');
      // content matches selected chapter and no debounce pending -> remain unstable
      // keep isSwitchingChapter true briefly to ensure switching itself doesn't allow saves
    } catch (e) {
      console.warn('Failed to set chapter content on switch:', e);
    } finally {
      // allow autosave and other actions after a short delay
      setTimeout(() => {
        isSwitchingChapter.current = false;
        try { updateEditorStability(); } catch (e) {}
        try {
          debugLog('CHAPTER SWITCH COMPLETE');
          debugLog('EDITOR STABLE + HYDRATION UNLOCK', {
            stable: isEditorStableRef.current,
            hydrated: hasHydratedFromSupabaseRef.current,
          });
        } catch (e) {}
      }, 50);
    }
  }, [selectedChapterIndex]);

  // Recompute stability whenever key inputs change
  useEffect(() => {
    try { updateEditorStability(); } catch (e) {}
  }, [debouncedContent, selectedChapterIndex, editorReady, chapters]);

  // Ensure typingChapterIndexRef follows UI chapter selection immediately
  useEffect(() => {
    try { typingChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
  }, [selectedChapterIndex]);
  
  // Persist to localStorage
  useEffect(() => {
    try {
      if (DISABLE_LOCALSTORAGE_RESTORE) return;
      if (typeof window === 'undefined') return;
      if (router.query?.story || router.query?.storyId) return;
      localStorage.setItem('globalCharacters', JSON.stringify(globalCharacters));
    } catch (err) {
      console.warn('Failed to save globalCharacters:', err);
    }
  }, [globalCharacters]);
  
  const chaptersPersistTimerRef = useRef(null);
  useEffect(() => {
    if (DISABLE_LOCALSTORAGE_RESTORE) return;
    if (typeof window === 'undefined') return;
    if (router.query?.story || router.query?.storyId) return;

    if (chaptersPersistTimerRef.current) clearTimeout(chaptersPersistTimerRef.current);
    chaptersPersistTimerRef.current = setTimeout(() => {
      try {
        const toSave = chapters.map((ch) => ({
          title: ch.title,
          summary: ch.description,
          storyText: ch.storyText || '',
          presentCharacterIds: Array.isArray(ch.presentCharacterIds) ? ch.presentCharacterIds : [],
          location: ch.location || '',
        }));
        if (!DISABLE_LOCALSTORAGE_RESTORE) localStorage.setItem('currentChapters', JSON.stringify(toSave));
      } catch (err) {
        console.warn('Failed to persist chapters:', err);
      }
    }, 500);
    return () => {
      if (chaptersPersistTimerRef.current) clearTimeout(chaptersPersistTimerRef.current);
    };
  }, [chapters]);

  // Clear hasUnsyncedEditsByChapter when generation starts
  useEffect(() => {
    if (updatingChoices) {
      setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
    }
  }, [updatingChoices, selectedChapterIndex]);
  
  // Persist characters to server when changed (debounced)
  const persistTimerRef = useRef(null);
  const persistCharacters = async (chars) => {
    try {
      const finalStoryId = getStoryIdFromRouter();
      if (!finalStoryId || !Array.isArray(chars)) return;

      const safeChars = chars.map((c) => ({
        ...c,
        description: safeTrimToWords(c?.description || '', 150),
      }));
      await fetch('/api/saveCharacters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storyId: finalStoryId, characters: safeChars }),
      });
    } catch (err) {
      console.warn('Failed to persist characters from editor:', err);
    }
  };

  const schedulePersist = (nextChars) => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      persistCharacters(nextChars || globalCharacters);
      persistTimerRef.current = null;
    }, 500);
  };

  // 🔥 CRITICAL: Save reads from latestContentRef ONLY
  const immediateSaveChapter = async (chapterIndex, newText, { showStatus = false } = {}) => {
    debugLog('IMMEDIATE SAVE ATTEMPT', {
      chapterIndex,
      hydrated: hasHydratedFromSupabaseRef.current,
      stable: isEditorStableRef.current,
      switching: isSwitchingChapter.current,
    });
    if (isSwitchingChapter.current) {
      debugLog('IMMEDIATE SAVE BLOCKED: switching chapter');
      return false; // Never save during chapter switch
    }
    // Do not save unless the editor is stable
    if (!isEditorStableRef.current) {
      debugLog('IMMEDIATE SAVE BLOCKED: editor unstable');
      return false;
    }
    
    try {
      const finalStoryId = getStoryIdFromRouter();
      if (!finalStoryId) return false;
      // UI-only: we're actually attempting a Supabase write.
      try { if (showStatus) markSyncing(); } catch (e) {}
      const chapterNumber = chapterIndex + 1;
      const ch = (() => {
        try {
          const list = chaptersRef.current;
          if (Array.isArray(list) && list[chapterIndex]) return list[chapterIndex];
        } catch (e) {}
        return (Array.isArray(chapters) && chapters[chapterIndex]) ? chapters[chapterIndex] : {};
      })();

      // Build present_characters payload from globalCharacters and chapter's presentCharacterIds
      const presentCharacters = (Array.isArray(globalCharacters) ? globalCharacters.map((c) => ({
        id: c.id,
        name: c.name,
        description: safeTrimToWords(c.description || '', 150),
        present: Array.isArray(ch.presentCharacterIds) ? ch.presentCharacterIds.includes(c.id) : true,
      })) : []);

      // IMPORTANT: do NOT write default/empty metadata back to Supabase.
      // Only include fields that are explicitly present in state.
      const row = {
        story_id: finalStoryId,
        chapter_number: chapterNumber,
        content: newText,
      };

      const title = (typeof ch.title === 'string') ? ch.title.trim() : '';
      if (title) row.title = title;
      const description = (typeof ch.description === 'string') ? ch.description.trim() : '';
      if (description) row.description = description;
      const bg = (typeof ch.background === 'string') ? ch.background.trim() : '';
      if (bg) row.background_info = bg;
      const loc = (typeof ch.location === 'string') ? ch.location.trim() : '';
      if (loc) row.location = loc;

      if (
        Array.isArray(globalCharacters) &&
        globalCharacters.length > 0 &&
        Array.isArray(ch.presentCharacterIds)
      ) {
        row.present_characters = presentCharacters;
      }

      const { error: upsertErr } = await supabase
        .from('chapters')
        .upsert([row], { onConflict: 'story_id,chapter_number' });

      if (upsertErr) {
        console.warn('Immediate chapter upsert failed:', upsertErr);
        try { if (showStatus) markUnsaved(); } catch (e) {}
        return false;
      }

      // Even when we suppress the status UI during autosaves, end in a clean
      // "saved + hidden" state after a successful write.
      try { markSaved(); } catch (e) {}
      return true;
    } catch (e) {
      console.warn('Immediate save failed:', e);
      try { if (showStatus) markUnsaved(); } catch (e2) {}
      return false;
    }
  };

  // 🔥 CRITICAL: Main save function - reads from ref, writes to Supabase
  const saveStoryInternal = async ({ showAlert = false, isAuto = false, force = false, overrideChapters = null } = {}) => {
    if (!user) return;
    // Avoid autosave spam (and save indicator flashes) when there are no unsaved changes.
    if (isAuto && !force) {
      try {
        if (saveStatusRef.current !== 'unsaved') {
          debugLog('AUTOSAVE SKIPPED: no unsaved changes');
          return;
        }
      } catch (e) {}
    }
    debugLog('SAVE ATTEMPT', {
      hydrated: hasHydratedFromSupabaseRef.current,
      stable: isEditorStableRef.current,
      switching: isSwitchingChapter.current,
      isAuto,
      chapterCount: chapters?.length,
      nonEmpty: chapters?.filter(c => c.storyText?.trim()).length,
    });
    // Enforce single-writer + stability (unless force)
    if (isSavingRef.current) {
      debugLog('SAVE BLOCKED: already saving');
      return;
    }
    if (!force) {
      if (isSwitchingChapter.current) return; // Never save during chapter switch
      if (!isEditorStableRef.current) return; // Do not save unless editor is stable
    }

    isSavingRef.current = true;

    try {
      let hadSaveError = false;
      // Block autosaves until we've loaded real content from Supabase or user has typed
      if (isAuto && !hasLoadedRealContentRef.current) {
        debugLog('AUTOSAVE BLOCKED: no real content loaded yet');
        return;
      }
      // Also block autosaves until the editor has applied the initial content visibly
      if (isAuto && !hasAppliedInitialContentRef.current) {
        debugLog('AUTOSAVE BLOCKED: initial content not yet applied to editor');
        return;
      }
      if (!hasHydratedFromSupabaseRef.current && !force) {
        debugLog('SAVE BLOCKED: not hydrated');
        return;
      }
      if (!force) {
        if (!isEditorStableRef.current) {
          debugLog('SAVE BLOCKED: editor unstable');
          return;
        }
        if (isSwitchingChapter.current) {
          debugLog('SAVE BLOCKED: switching chapter');
          return;
        }
      }
      debugLog('SAVE COMMITTING TO SUPABASE');
      let finalStoryId = getStoryIdFromRouter();

      if (!finalStoryId) {
        if (!isAuto) {
          alert('No story id found. Please create a story on the Title page first.');
          try {
            router.push('/title');
          } catch (e) {
            console.warn('Redirect to title page failed:', e);
          }
        }
        return;
      } else {
        // UI-only: we're actually attempting a Supabase commit.
        // Avoid flashing the save indicator during autosaves (including when the user is running AI generations).
        try { if (!isAuto) markSyncing(); } catch (e) {}
        try { console.log('[EDITOR] saveStoryInternal updating story id:', finalStoryId); } catch (e) {}
        // IMPORTANT: Avoid clobbering story metadata with empty strings.
        // The story row fetch can fail transiently (or be blocked by RLS) while the
        // editor still hydrates chapters. In that scenario, `storyTitle/storyDescription`
        // may still be default '' and would overwrite the DB.
        const updateData = {
          updated_at: new Date().toISOString(),
          // Persist character presence at story level
          characters: globalCharacters.map((c) => ({
            id: c.id,
            name: c.name,
            description: safeTrimToWords(c.description || '', 150),
          })),
        };

        const storyTitleTrim = (typeof storyTitle === 'string') ? storyTitle.trim() : '';
        if (storyTitleTrim) updateData.title = storyTitleTrim;
        const storyDescriptionTrim = (typeof storyDescription === 'string') ? storyDescription.trim() : '';
        if (storyDescriptionTrim) updateData.description = storyDescriptionTrim;

        await supabase
          .from('stories')
          .update(updateData)
          .eq('id', finalStoryId);
      }

      const baseChapters = Array.isArray(overrideChapters)
        ? overrideChapters
        : (Array.isArray(chapters) ? chapters : []);

      const contentOwnerIndex = (typeof editorContentOwnerIndexRef.current === 'number')
        ? editorContentOwnerIndexRef.current
        : selectedChapterIndex;
      const clampedContentOwnerIndex = (baseChapters.length > 0)
        ? Math.min(Math.max(contentOwnerIndex, 0), baseChapters.length - 1)
        : contentOwnerIndex;

      // Update current chapter with latest content from TipTap (only when saving the live in-editor state).
      const updatedChapters = Array.isArray(overrideChapters)
        ? baseChapters
        : (() => {
            return baseChapters.map((ch, idx) => {
              if (idx === clampedContentOwnerIndex) {
                return { ...ch, storyText: latestContentRef.current };
              }
              return ch;
            });
          })();

      const memoryChapterText = (() => {
        try {
          const ch = Array.isArray(updatedChapters) ? updatedChapters[clampedContentOwnerIndex] : null;
          return String(ch?.storyText || latestContentRef.current || '');
        } catch (e) {
          return String(latestContentRef.current || '');
        }
      })();

      // Build DB rows for chapters table
      const chaptersToSave = (updatedChapters || []).map((ch, index) => ({
        story_id: finalStoryId,
        chapter_number: index + 1,
        content: ch.storyText || '',
        ...(typeof ch.title === 'string' && ch.title.trim() ? { title: ch.title.trim() } : {}),
        ...(typeof ch.description === 'string' && ch.description.trim() ? { description: ch.description.trim() } : {}),
        ...(typeof ch.background === 'string' && ch.background.trim() ? { background_info: ch.background.trim() } : {}),
        ...(typeof ch.location === 'string' && ch.location.trim() ? { location: ch.location.trim() } : {}),
        ...(
          Array.isArray(globalCharacters) &&
          globalCharacters.length > 0 &&
          Array.isArray(ch.presentCharacterIds)
            ? {
                present_characters: globalCharacters.map(c => ({
                  id: c.id,
                  name: c.name,
                  description: safeTrimToWords(c.description || '', 150),
                  present: ch.presentCharacterIds.includes(c.id),
                })),
              }
            : {}
        ),
      }));

      // Only upsert if we have anything at all, or if user manually clicked Save
      const hasAnyChapterContent = (chaptersToSave || []).some((row) => {
        const content = (row.content || '').trim();
        const title = (row.title || '').trim();
        const desc = (row.description || '').trim();
        const bg = (row.background_info || '').trim();
        const loc = (row.location || '').trim();
        return content || title || desc || bg || loc;
      });

      if (hasAnyChapterContent || !isAuto) {
        if (chaptersToSave.length > 0) {
          const { error: upsertErr } = await supabase
            .from('chapters')
            .upsert(chaptersToSave, { onConflict: 'story_id,chapter_number' });

          if (upsertErr) {
            hadSaveError = true;
            console.warn('Chapters upsert failed:', upsertErr);
          }
        }
      }

      // IMPORTANT: Upsert does not remove deleted chapters.
      // If the user deleted chapters locally, delete any trailing chapter rows in Supabase
      // so they cannot reappear after reload.
      try {
        const desiredCount = Array.isArray(chaptersToSave) ? chaptersToSave.length : 0;
        if (desiredCount > 0) {
          const { error: deleteErr } = await supabase
            .from('chapters')
            .delete()
            .eq('story_id', finalStoryId)
            .gt('chapter_number', desiredCount);
          if (deleteErr) {
            hadSaveError = true;
            console.warn('Chapters delete cleanup failed:', deleteErr);
          }
        }
      } catch (e) {
        hadSaveError = true;
        console.warn('Chapters delete cleanup failed (exception):', e);
      }

      // IMPORTANT: Avoid clobbering story_settings with empty defaults when the initial
      // story_settings fetch failed transiently.
      const settings = { story_id: finalStoryId };
      try {
        const toneTrim = (typeof chapters?.[0]?.tone === 'string') ? chapters[0].tone.trim() : '';
        if (toneTrim) settings.tone = toneTrim;

        const ws = (typeof chapters?.[0]?.writingStyle === 'string') ? chapters[0].writingStyle.trim() : '';
        if (ws) settings.writing_style = ws;

        const customTrim = (typeof storyCustomStyle === 'string') ? storyCustomStyle.trim() : '';
        // Only write custom_style_prompt if the user touched it OR it is non-empty.
        if (storyCustomStyleTouchedRef.current || customTrim) settings.custom_style_prompt = customTrim;
      } catch (e) {}

      // Only upsert if we have at least one field besides story_id.
      if (Object.keys(settings).length > 1) {
        try {
          await supabase
            .from('story_settings')
            .upsert(settings, { onConflict: 'story_id' });
        } catch (e) {
          hadSaveError = true;
          console.warn('Error upserting story_settings:', e);
        }
      }

      // UI-only: saved only if all detected writes succeeded.
      try {
        if (hadSaveError) markUnsaved();
        else markSaved();
      } catch (e) {}

      if (showAlert) alert('Story saved successfully!');
    } catch (error) {
      console.error('Save error:', error);
      try { markUnsaved(); } catch (e) {}
      if (showAlert) alert('Failed to save story: ' + (error.message || error));
    } finally {
      isSavingRef.current = false;
    }
  };
  
  // (removed) do not clear choices automatically on chapter switch — CTA is responsible for clearing choices
  
  // Chapter management
  const shouldMarkUnsavedForChapterPatch = (patch) => {
    try {
      if (!patch || typeof patch !== 'object') return false;
      const keys = Object.keys(patch);
      if (keys.length === 0) return false;

      // UI-only fields that should NOT trigger the save-status indicator.
      // (These are not persisted to Supabase; they are purely local/editor UX.)
      const UI_ONLY_KEYS = new Set(['memory', 'backups']);
      return keys.some((k) => !UI_ONLY_KEYS.has(k));
    } catch (e) {
      // Fail open: if we cannot confidently classify, treat as save-relevant.
      return true;
    }
  };

  const updateChapter = (updatedChapter) => {
    markChaptersMutated();
    setChapters((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      const updated = [...list];
      const idx = (typeof selectedChapterIndexRef.current === 'number') ? selectedChapterIndexRef.current : selectedChapterIndex;
      const safeIdx = Number.isFinite(idx) ? Math.min(Math.max(idx, 0), Math.max(0, updated.length - 1)) : selectedChapterIndex;
      const current = updated[safeIdx] || {};
      updated[safeIdx] = mergeChapter(current, updatedChapter);
      return updated;
    });
    try {
      if (shouldMarkUnsavedForChapterPatch(updatedChapter)) markUnsaved();
    } catch (e) {}
  };
  
  const addChapter = () => {
    markChaptersMutated();
    const base = Array.isArray(chaptersRef.current) ? chaptersRef.current : (Array.isArray(chapters) ? chapters : []);
    const nextIndex = base.length;
    const defaultPresentIds = (Array.isArray(globalCharacters) && globalCharacters.length > 0)
      ? globalCharacters.map((c) => c.id)
      : undefined;
    const newChapter = {
      id: `local-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      title: `Chapter ${nextIndex + 1}`,
      description: '',
      presentCharacterIds: defaultPresentIds,
      location: '',
      background: '',
      writingStyle: 'Default',
      customStyle: '',
      tone: '',
      storyText: '',
      memory: '',
      backups: [],
    };
    const nextChapters = [...base, newChapter];
    setChapters(nextChapters);
    setSelectedChapterIndex(nextIndex);

    // Persist immediately so the new chapter doesn't disappear on reload.
    // Use force + overrideChapters to avoid relying on async state timing.
    try {
      saveStoryInternal({ showAlert: false, isAuto: false, force: true, overrideChapters: nextChapters });
    } catch (e) {
      // Non-fatal; autosave/manual save can still persist later.
    }
  };

  // If a chapter was created/loaded before characters hydrated, default it to “all present”.
  // Important: do NOT override an explicit empty array (user deliberately removed everyone).
  useEffect(() => {
    try {
      if (!Array.isArray(globalCharacters) || globalCharacters.length === 0) return;
      const allIds = globalCharacters.map((c) => c.id);
      setChapters((prev) => {
        if (!Array.isArray(prev) || prev.length === 0) return prev;
        let changed = false;
        const next = prev.map((ch) => {
          if (!ch) return ch;
          if (Array.isArray(ch.presentCharacterIds)) return ch;
          changed = true;
          return { ...ch, presentCharacterIds: allIds };
        });
        return changed ? next : prev;
      });
    } catch (e) {}
  }, [globalCharacters]);
  
  const deleteChapter = () => {
    if (chapters.length <= 1) return;
    markChaptersMutated();
    const updated = chapters.filter((_, i) => i !== selectedChapterIndex);
    const nextIndex = Math.max(0, selectedChapterIndex - 1);
    setChapters(updated);
    setSelectedChapterIndex(nextIndex);
    setShowConfirmDelete(false);

    // Persist deletion immediately so removed chapters don't reappear after reload.
    // Use force + overrideChapters to avoid relying on editor stability during a delete action.
    try {
      saveStoryInternal({ showAlert: false, isAuto: false, force: true, overrideChapters: updated });
    } catch (e) {
      // Non-fatal; autosave/manual save can still persist later.
    }
  };
  
  const moveChapter = (fromIndex, toIndex) => {
    if (toIndex < 0 || toIndex >= chapters.length || fromIndex === toIndex) return;
    markChaptersMutated();
    const updated = [...chapters];
    const [moved] = updated.splice(fromIndex, 1);
    updated.splice(toIndex, 0, moved);
    // Keep chapter IDs stable; chapter order is represented by array index + chapter_number on save.
    setChapters(updated);
    setSelectedChapterIndex(toIndex);
  };
  
  // AI Generation
  const generateBranchChoices = async (overrideChapterContent, options = {}) => {
    blurEditorForGeneration();

    const appendChoices = options && options.appendChoices === true;
    const desiredCountRaw = options && typeof options.desiredCount === 'number' ? options.desiredCount : null;
    if (!(typeof desiredCountRaw === 'number' && Number.isFinite(desiredCountRaw) && desiredCountRaw > 0)) {
      throw new Error('generateBranchChoices requires options.desiredCount (positive number)');
    }
    const desiredCount = Math.max(1, Math.min(10, Math.floor(desiredCountRaw)));

    if (!appendChoices) {
      setUpdatingChoices(true);
    }
    setLoading(true);
    try { setGenerationOverlay(null); } catch (e) {}
    setHasStoryChanged(false); // Clear dirty state when generating new choices
    
    try {
      let didSetChoices = false;
      const chapterContentForRequest =
        typeof overrideChapterContent === 'string' ? overrideChapterContent : (latestContentRef.current || '');

      try {
        const ed = editorRef.current;
        if (ed && ed.state && ed.state.doc) {
          console.log('[DOC DEBUG] docSize:', ed.state.doc.content.size);
          console.log(
            '[DOC DEBUG] docEnd:',
            ed.state.doc.textBetween(
              Math.max(0, ed.state.doc.content.size - 120),
              ed.state.doc.content.size,
              '\n',
              '\n'
            )
          );
        }
      } catch (e) {}

      // Build generation snapshot from the live chapter tail (same tick).
      const anchorState = (() => {
        try {
          const ed = editorRef.current;
          if (!ed) return null;
          const doc = ed.state.doc;
          const docSize = typeof doc?.content?.size === 'number' ? doc.content.size : 0;
          const isWordCharLocal = (ch) => {
            try {
              const c = String(ch || '');
              if (!c) return false;
              return /^[A-Za-z0-9']$/.test(c);
            } catch (e) {
              return false;
            }
          };

          const docEnd = docSize;
          const anchor = docEnd;
          const cursorAtEnd = true;

          const fullText = doc.textBetween(0, docEnd, '\n\n', '\n\n');
          // Generation context must not be sliced at the cursor.
          // Choice insertion must target the same tail context, not the user's
          // incidental editor selection, which may be inside an older word.
          const textSoFar = fullText;
          const fullTextToCursor = fullText;

          // Cursor context for mid-word detection.
          const cursorPrevChar = anchor > 0 ? doc.textBetween(anchor - 1, anchor, '', '') : '';
          const cursorNextChar = doc.textBetween(anchor, Math.min(docSize, anchor + 1), '', '');
          const isMidWord = isWordCharLocal(cursorPrevChar) && isWordCharLocal(cursorNextChar);
          const midWordFragment = (() => {
            try {
              let left = '';
              let i = anchor;
              while (i > 0) {
                const ch = doc.textBetween(i - 1, i, '', '');
                if (!isWordCharLocal(ch)) break;
                left = ch + left;
                i -= 1;
              }

              let right = '';
              let j = anchor;
              while (j < docSize) {
                const ch = doc.textBetween(j, Math.min(docSize, j + 1), '', '');
                if (!isWordCharLocal(ch)) break;
                right += ch;
                j += 1;
              }

              return (left + right).trim();
            } catch (e) {
              return '';
            }
          })();

          // Store insertion point as a collapsed range at the same anchor.
          return {
            from: anchor,
            to: anchor,
            head: anchor,
            textSoFar,
            fullTextToCursor,
            cursorAtEnd,
            insertionPoint: anchor,
            cursorPrevChar,
            cursorNextChar,
            isMidWord,
            midWordFragment,
          };
        } catch (e) {
          return null;
        }
      })();

      const fallbackTextSoFar = htmlToPlainText(chapterContentForRequest);
      const generationState = anchorState || { from: null, to: null, textSoFar: fallbackTextSoFar };

      try {
        generationCursorByChapterRef.current = {
          ...(generationCursorByChapterRef.current || {}),
          [selectedChapterIndex]: generationState,
        };
      } catch (e) {}

      const presentCharacters =
        (Array.isArray(chapter.presentCharacterIds) && chapter.presentCharacterIds.length > 0)
          ? globalCharacters.filter(c => chapter.presentCharacterIds.includes(c.id))
          : globalCharacters;
      const charactersList = presentCharacters.map(c => ({ name: c.name, description: safeTrimToWords(c.description || '', 150) }));

      // Determine modes BEFORE generation.
      // (Attribution/beat/dialogue-complete-only are not branch-direction choices.)
      const needsDialogueAttribution = computeNeedsDialogueAttribution(generationState.textSoFar);
      const needsPostAttributionBeat = !needsDialogueAttribution && computeNeedsPostAttributionBeat(generationState.textSoFar);
      const anchorText = generationState.textSoFar;
      const insideOpenQuoteNow = isInsideOpenQuote(anchorText);
      const dialogueCompleteOnly = insideOpenQuoteNow;
      const midWordNow = false;

      // This pipeline is generating choice cards.
      // Do NOT force mid-branch completion rules when choices are requested.
      const choiceRequest = true;

      const midBranchReason = (() => {
        if (insideOpenQuoteNow) return 'insideOpenQuote';
        if (needsPostAttributionBeat) return 'postAttributionBeat';
        if (midWordNow) return 'midWord';
        return null;
      })();

      const computedMidBranch = !!midBranchReason;
      const effectiveMidBranchRaw = (typeof options?.midBranchOverride === 'boolean') ? options.midBranchOverride : computedMidBranch;
      const effectiveMidBranch = effectiveMidBranchRaw;

      // If midBranch is forced off, mode completions should not apply.
      const effectiveNeedsDialogueAttribution = effectiveMidBranch ? needsDialogueAttribution : false;
      const effectiveNeedsPostAttributionBeat = effectiveMidBranch ? needsPostAttributionBeat : false;
      const effectiveDialogueCompleteOnly = effectiveMidBranch ? dialogueCompleteOnly : false;

      const getChoiceText = (item) => {
        if (item && typeof item === 'object') return String(item.text || '');
        return String(item || '');
      };

      const tokenizeForSimilarity = (s) => {
        const t = String(s || '')
          .toLowerCase()
          .replace(/[^a-z0-9'\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (!t) return [];
        return t.split(' ').filter(Boolean);
      };

      const jaccardSimilarity = (a, b) => {
        const A = new Set(tokenizeForSimilarity(a));
        const B = new Set(tokenizeForSimilarity(b));
        if (A.size === 0 || B.size === 0) return 0;
        let inter = 0;
        for (const x of A) if (B.has(x)) inter++;
        const union = A.size + B.size - inter;
        return union > 0 ? inter / union : 0;
      };

      const makeRequest = async () => {
        const debugGen = (() => {
          try {
            if (typeof window === 'undefined') return false;
            const sp = new URLSearchParams(window.location.search);
            const v = sp.get('debugGen') ?? sp.get('debug');
            return v === '1' || v === 'true';
          } catch (e) {
            return false;
          }
        })();

        const debugChoices = choicesDiagEnabled();

        const apiUrl = debugGen ? '/api/generate?debug=1' : '/api/generate';

        const requestNonce = (() => {
          try {
            // Force variation across repeated "More" clicks even if textSoFar is identical.
            // Server uses this only as a diversity seed (not persisted).
            return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
          } catch (e) {
            return String(Date.now());
          }
        })();

        const priorChoicesForAppend = (() => {
          try {
            if (!appendChoices) return [];
            const existing = Array.isArray(storyChoices) ? storyChoices : [];
            return existing
              .map((c) => (c && typeof c === 'object' ? String(c.text || '') : String(c || '')))
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(-6);
          } catch (e) {
            return [];
          }
        })();

        // IMPORTANT: derive characters at request-time to avoid stale closures when
        // the user edits character names/descriptions and immediately generates.
        const charactersForRequest = (() => {
          try {
            const chNow = (Array.isArray(chapters) && chapters[selectedChapterIndex]) ? chapters[selectedChapterIndex] : chapter;
            const globalsNow = Array.isArray(globalCharacters) ? globalCharacters : [];
            const presentNow =
              (Array.isArray(chNow?.presentCharacterIds) && chNow.presentCharacterIds.length > 0)
                ? globalsNow.filter((c) => chNow.presentCharacterIds.includes(c.id))
                : globalsNow;
            return presentNow.map((c) => ({
              name: c.name,
              description: safeTrimToWords(c.description || '', 150),
            }));
          } catch (e) {
            return charactersList;
          }
        })();

        // Debug log: compare what user sees vs what API receives.
        try {
          console.log('[GEN DEBUG before /api/generate]', {
            apiUrl,
            from: typeof generationState?.from === 'number' ? generationState.from : null,
            to: typeof generationState?.to === 'number' ? generationState.to : null,
            textSoFarTail: String(generationState.textSoFar || '').slice(-80),
            midBranchReason: (typeof options?.midBranchOverride === 'boolean') ? 'override' : midBranchReason,
          });
        } catch (e) {}

        const response = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            storyId: (() => {
              try { return getCanonicalStoryId(); } catch (e) { return null; }
            })(),
            chapterId: chapter?.id ?? null,
            chapterIndex: selectedChapterIndex,
            choiceRequest: true,
            concludingChapter: concludingChapter === true,
            desiredCount,
            seedNonce: requestNonce,
            priorChoices: priorChoicesForAppend,
            recentlyInsertedChoice: (options && typeof options.recentlyInsertedChoice === 'string') ? options.recentlyInsertedChoice : null,
            insertionPoint: (typeof generationState.insertionPoint === 'number') ? generationState.insertionPoint : null,
            // Cursor metadata (best-effort) for server-side splice quality.
            cursorPrevChar: (typeof generationState?.cursorPrevChar === 'string' || typeof generationState?.cursorPrevChar === 'number') ? String(generationState.cursorPrevChar) : '',
            cursorNextChar: (typeof generationState?.cursorNextChar === 'string' || typeof generationState?.cursorNextChar === 'number') ? String(generationState.cursorNextChar) : '',
            isMidWord: generationState?.isMidWord === true,
            midWordFragment: (typeof generationState?.midWordFragment === 'string' || typeof generationState?.midWordFragment === 'number') ? String(generationState.midWordFragment) : '',
            title: chapter.title,
            description: chapter.description,
            characters: charactersForRequest,
            // Compatibility: send full chapter content too, but generation is driven by textSoFar.
            chapterContent: chapterContentForRequest,
            textSoFar: generationState.textSoFar,
            tone: chapter.tone || '',
            location: chapter.location,
            background: chapter.background,
            writingStyle: chapter.writingStyle,
            customStyle: storyCustomStyle,
          }),
        });

        // Debug: capture the raw response body so “blank choices” can be diagnosed
        // even when JSON parsing fails or the UI swallows an error.
        const rawText = await response.text().catch(() => '');
        let data = null;
        try {
          data = rawText ? JSON.parse(rawText) : null;
        } catch (e) {
          data = null;
        }

        if (debugGen || debugChoices) {
          try {
            const serverChoicesCount = Array.isArray(data?.choices) ? data.choices.length : null;
            const serverTextLen = typeof data?.text === 'string' ? data.text.length : null;
            const preview = String(rawText || '').replace(/\s+/g, ' ').trim();
            console.log('[CHOICES] /api/generate response', {
              ok: response.ok,
              status: response.status,
              hasJson: !!data,
              serverChoicesCount,
              serverTextLen,
              bodyPreview: preview.length > 420 ? preview.slice(0, 420) + '…' : preview,
            });
          } catch (e) {}
        }

        if (!response.ok) {
          const msg = data?.error?.message || data?.error || `HTTP ${response.status}`;
          throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
        }
        // Back-compat: either {text} or {choices:[{text,...}]}
        if (Array.isArray(data?.choices) && data.choices.length > 0) {
          const choices = data.choices
            .map((c) => {
              const tt = sanitizeChoiceClientText(c?.text, { preserveLeading: true });
              if (!tt) return null;
              const dt = sanitizeChoiceClientText(c?.displayText);
              return {
                text: tt,
                closedDialogueThisTurn: c?.closedDialogueThisTurn === true,
                ...(dt ? { displayText: dt } : {}),
              };
            })
            .filter(Boolean);

          if ((debugGen || debugChoices) && (!choices || choices.length === 0)) {
            try {
              console.warn('[CHOICES] parsed 0 choices from server payload', {
                serverChoicesCount: Array.isArray(data?.choices) ? data.choices.length : null,
                serverTextLen: typeof data?.text === 'string' ? data.text.length : null,
              });
            } catch (e) {}
          }
          return { choices, metrics: data?.metrics ?? null };
        }

        const t = String(data?.text || '');
        return {
          text: t,
          closedDialogueThisTurn: data?.closedDialogueThisTurn === true,
          metrics: data?.metrics ?? null,
        };
      };

      const v = await makeRequest();
      try {
        if (v && typeof v === 'object' && 'metrics' in v) {
          setLastGenerateMetrics(v.metrics || null);
        }
      } catch (e) {}
      let choices = (() => {
        if (v && typeof v === 'object' && Array.isArray(v.choices)) {
          return v.choices
            .map((c) => {
              const text = sanitizeChoiceClientText(getChoiceText(c), { preserveLeading: true });
              if (!text) return null;
              const closedDialogueThisTurn = !!(c && typeof c === 'object' && c.closedDialogueThisTurn);
              const displayText = (c && typeof c === 'object') ? sanitizeChoiceClientText(c.displayText) : '';
              return { text, closedDialogueThisTurn, ...(displayText ? { displayText } : {}) };
            })
            .filter(Boolean);
        }

        const text = sanitizeChoiceClientText(getChoiceText(v), { preserveLeading: true });
        if (!text) return [];
        const closedDialogueThisTurn = !!(v && typeof v === 'object' && v.closedDialogueThisTurn);
        return [{ text, closedDialogueThisTurn }];
      })();

      // Keep only as many as requested.
      choices = (Array.isArray(choices) ? choices : []).slice(0, desiredCount);

      logChoicesStage('after-trim-fulfilled', choices, { source: 'raw' });

      if (choicesDiagEnabled()) {
        try {
          console.log('[CHOICES] after-trim sample', { sample: previewChoicesForLog(choices, 3) });
        } catch (e) {}
      }

      const rawChoicesInitial = Array.isArray(choices) ? choices.slice() : [];

      const debugGen = (() => {
        try {
          if (typeof window === 'undefined') return false;
          const sp = new URLSearchParams(window.location.search);
          const v = sp.get('debugGen') ?? sp.get('debug');
          return v === '1' || v === 'true';
        } catch (e) {
          return false;
        }
      })();

      // No regeneration / multi-call: the editor treats the first response as authoritative.

      // Tag choices for UX classification as early as possible.
      // Keep items typed until render.
      choices = dedupeChoices(choices);
      logChoicesStage('after-dedupe-initial', choices, { source: 'dedupe' });
      const earlyChoiceType = needsDialogueAttribution ? 'attribution' : (needsPostAttributionBeat ? 'beat' : 'normal');
      const earlyChoiceItems = choices
        .map((t) => {
          const text = sanitizeChoiceClientText(getChoiceText(t), { preserveLeading: true });
          if (!text) return null;
          const closedDialogueThisTurn = !!(t && typeof t === 'object' && t.closedDialogueThisTurn);
          const displayText = (t && typeof t === 'object') ? sanitizeChoiceClientText(t.displayText) : '';
          return { text, type: earlyChoiceType, closedDialogueThisTurn, ...(displayText ? { displayText } : {}) };
        })
        .filter(Boolean);

      logChoicesStage('after-tag-early', earlyChoiceItems, { source: 'tag-early', needsDialogueAttribution, needsPostAttributionBeat });

      // Attribution is a stylistic preference, not a structural constraint.
      // Do not early-return or reduce choices based on attribution heuristics.

      const insideOpenQuote = isInsideOpenQuote(generationState.fullTextToCursor || generationState.textSoFar);
      if (insideOpenQuote && !choiceRequest) {
        const before = choices.length;
        choices = choices.filter((opt) => {
          const t = String(getChoiceText(opt) || '').trimStart();
          return !(t.startsWith('"') || t.startsWith('“'));
        });
        if (debugGen) {
          console.log('[INSIDE-QUOTE FILTER]', { before, after: choices.length });
        }
        logChoicesStage('after-inside-quote-filter', choices, { source: 'filter', insideOpenQuote, effectiveMidBranch });
      }

      // Attribution filter disabled: never discard options just because attribution is "missing".
      logChoicesStage('after-attribution-filter(bypassed)', choices, { source: 'filter', needsDialogueAttribution });

      // No refill requests: if filters drop everything, fall back to the pre-filter list.

      // Mode completions must NEVER be deleted by turn/length filters.
      // They should always render as cards even if they're longer than we'd like.
      if (needsPostAttributionBeat) {
        if (debugGen) {
          console.log('[MODE BYPASS] skipping turn/length filters', { needsPostAttributionBeat });
        }
      } else {
        // Mid-branch safety net: keep turns short (next beat only).
        // This should NOT apply to normal generation flows.
        if (effectiveMidBranch && !choiceRequest) {
          const before = choices.length;
          const filtered = filterChoicesForMidBranchTurnBudget(choices, { maxWords: 40 });
          const after = Array.isArray(filtered) ? filtered.length : 0;
          if (after > 0) {
            choices = filtered;
          } else if (debugGen) {
            console.log('[MID-BRANCH TURN-BUDGET FILTER] skipped (would drop all)', { before, after });
          }
          if (debugGen && after > 0) {
            console.log('[MID-BRANCH TURN-BUDGET FILTER]', { before, after });
          }
          logChoicesStage('after-mid-branch-turn-budget-filter', choices, { source: 'filter', effectiveMidBranch, applied: after > 0 });
        }

        // Always keep choice cards short and single-paragraph.
        {
          const before = choices.length;
          const filtered = filterChoicesForChoiceCardLength(choices, { maxWords: 170, maxSentenceEnders: 6, maxBlankLines: 0, maxChars: 1400 });
          const after = Array.isArray(filtered) ? filtered.length : 0;
          if (after > 0) choices = filtered;
          if (debugGen) {
            console.log('[CHOICE LENGTH FILTER] (soft-trim)', { before, after });
          }
          logChoicesStage('after-choice-length-filter', choices, { source: 'filter', applied: after > 0 });
        }
      }

      // Final dedupe can accidentally collapse distinct options after trimming
      // (e.g., two choices share the same first N sentences and trimming removes divergence).
      // Never allow this step to reduce us below the requested desiredCount.
      const beforeFinalDedupe = Array.isArray(choices) ? choices.slice() : [];
      const dedupedFinal = dedupeChoices(beforeFinalDedupe);
      if (
        Array.isArray(dedupedFinal) &&
        Array.isArray(beforeFinalDedupe) &&
        dedupedFinal.length > 0 &&
        beforeFinalDedupe.length > 0 &&
        dedupedFinal.length < Math.min(desiredCount, beforeFinalDedupe.length)
      ) {
        choices = beforeFinalDedupe;
        logChoicesStage('after-dedupe-final(skipped-preserve-count)', choices, { source: 'dedupe', desiredCount });
      } else {
        choices = dedupedFinal;
        logChoicesStage('after-dedupe-final', choices, { source: 'dedupe' });
      }

      // No multi-call/refill: if filters would drop everything, keep the original set.
      if (Array.isArray(choices) && choices.length === 0 && rawChoicesInitial.length > 0) {
        choices = rawChoicesInitial.slice(0, desiredCount);
        logChoicesStage('after-filter-fallback-to-raw', choices, { source: 'fallback' });
      }

      if (choicesDiagEnabled() && Array.isArray(choices) && choices.length === 0) {
        try {
          console.warn('[CHOICES] 0 choices after client filters', {
            desiredCount,
            rawCount: rawChoicesInitial.length,
            rawSample: previewChoicesForLog(rawChoicesInitial, 2),
          });
        } catch (e) {}
      }

      // Tag choices for UX classification.
      const choiceType = needsDialogueAttribution ? 'attribution' : (needsPostAttributionBeat ? 'beat' : 'normal');
      let choiceItems = choices
        .map((t) => {
          const text = sanitizeChoiceClientText(getChoiceText(t), { preserveLeading: true });
          if (!text) return null;
          const displayText = (t && typeof t === 'object') ? sanitizeChoiceClientText(t.displayText) : '';
          return { text, type: choiceType, ...(displayText ? { displayText } : {}) };
        })
        .filter(Boolean);

      // NOTE: Do not invent/fill choices client-side. If the model under-produces,
      // the API route is responsible for retrying/filling.

      logChoicesStage('after-tag-final', choiceItems, { source: 'tag-final', choiceType, needsDialogueAttribution, needsPostAttributionBeat });
      
      const usedContent = chapterContentForRequest || '';

      if (choiceItems.length > 0) {
        let finalChoiceItems = appendChoices
          ? (Array.isArray(storyChoices) ? [...storyChoices, ...choiceItems] : [...choiceItems])
          : choiceItems;

        // Editor is the final authority: cap visible cards independently from request count.
        const MAX_VISIBLE_CHOICES = 6;
        finalChoiceItems = (Array.isArray(finalChoiceItems) ? finalChoiceItems : []).slice(0, MAX_VISIBLE_CHOICES);

        storyChoicesSourceRef.current = 'fresh';
        logChoicesStage(appendChoices ? 'appendStoryChoices(fresh-final)' : 'setStoryChoices(fresh-final)', finalChoiceItems, { source: 'fresh', appendChoices, desiredCount });
        try { storyChoicesRef.current[selectedChapterIndex] = finalChoiceItems; } catch (e) {}
        setStoryChoices(finalChoiceItems);
        setStoryChoicesForIndex(selectedChapterIndex);
        try { updateEditorStability(); } catch (e) {}
        didSetChoices = true;

        // Persist unresolved choices for this story+chapter (localStorage only)
        try {
          const storyId = getCanonicalStoryId();
          if (storyId) {
            const chapterKey = getChoiceCacheChapterKey(chapter, selectedChapterIndex);
            const key = makeChoicesKey(storyId, chapterKey);
            writeCachedChoices(key, finalChoiceItems, {
              cursorFrom: (typeof generationState?.from === 'number' ? generationState.from : null),
              cursorTo: (typeof generationState?.to === 'number' ? generationState.to : null),
              chapterKey,
              contentFingerprint: computeChoicesContentFingerprint(usedContent),
            });
            const legacyKey = makeLegacyChoicesKey(storyId, selectedChapterIndex);
            if (legacyKey && legacyKey !== key) clearCachedChoices(legacyKey);
          }
        } catch (e) {}
      } else {
        storyChoicesSourceRef.current = null;
        // If generation produced no usable cards, surface it in the UI (do not silently disappear).
        try {
          setGenerationOverlay({
            kind: 'choices-empty',
            ts: Date.now(),
            title: 'Generation failed',
            message: 'Couldn’t generate new choices. Please try again.',
          });
        } catch (e) {}
        if (choicesDiagEnabled()) {
          console.warn('[CHOICES] setStoryChoices(empty) after generation');
          console.trace('[CHOICES] empty-after-generation trace');
        }
        // Unstable/empty generation is not invalid; do NOT clear existing choices here.
      }

      // Save the last-generated snapshot for this chapter so we can detect user edits
      setLastGeneratedContentByChapter((prev) => ({ ...prev, [selectedChapterIndex]: usedContent }));
      setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
      setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));

      setHasStoryChanged(false);
      return;
    } catch (err) {
      console.error(err);
      // Surface errors that would otherwise be silent (e.g., API returned non-200, JSON parse failed, etc).
      try {
        setGenerationOverlay({
          kind: 'choices-error',
          ts: Date.now(),
          title: 'Generation failed',
          message: 'Couldn’t generate choices. Please try again.',
        });
      } catch (e) {}
      // Symmetric rollback:
      // - If we already successfully set choices, do not clear them on a later error.
      // - If we clear choices, also clear storyChoicesForIndex to avoid UI dead-state.
      try {
        if (typeof didSetChoices !== 'undefined' && didSetChoices) {
          return;
        }
      } catch (e) {}
      if (choicesDiagEnabled()) {
        console.warn('[CHOICES] setStoryChoices(empty) due to error');
        console.trace('[CHOICES] error-empty trace');
      }
      // Unstable editor / transient error is not invalid; do NOT clear existing choices here.
    } finally {
      setLoading(false);
      if (!appendChoices) {
        setUpdatingChoices(false);
      }
    }
  };
  
  const generateDirectorSuggestions = async () => {
    setGeneratingDirector(true);
    try {
      const presentCharacters =
        (Array.isArray(chapter.presentCharacterIds) && chapter.presentCharacterIds.length > 0)
          ? globalCharacters.filter(c => chapter.presentCharacterIds.includes(c.id))
          : globalCharacters;
      const charactersList = presentCharacters.map(c => ({ name: c.name, description: safeTrimToWords(c.description || '', 150) }));

      const response = await fetch('/api/director', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chapterContent: latestContentRef.current,
          mode: 'suggestions',
        }),
      });

      const data = await response.json().catch(() => null);

      // Don't wipe existing suggestions on transient API failures.
      if (!response.ok) {
        console.error('Director suggestions request failed:', data);
        return;
      }

      if (data && Array.isArray(data.suggestions)) {
        const cleaned = dedupeChoices(data.suggestions);
        setDirectorSuggestions(cleaned);
      } else {
        setDirectorSuggestions([]);
      }
    } catch (err) {
      console.error(err);
      // Keep previous suggestions if we had them; avoids "suggestions disappear".
    } finally {
      setGeneratingDirector(false);
    }
  };

  // === Generation vs Insertion split ===
  // Called by CTA buttons: only generates choices/paths, does NOT insert text
  const handleGeneratePaths = async (overrideContent) => {
    try {
      blurEditorForGeneration();
      setSuppressGlobalGenerating(true);
      // preserve started state for CTA dismissal
      if (selectedChapterIndex === 0) {
        setStartClicked(true);
        setHasStarted(true);
      }
      setStartedChapters((s) => ({ ...s, [selectedChapterIndex]: true }));
      await generateBranchChoices(overrideContent, { desiredCount: 2 });
    } catch (e) {
      console.error('Generation failed:', e);
    } finally {
      setSuppressGlobalGenerating(false);
    }
  };

  // Shared helper: Animate typewriter effect UI-only (no TipTap mutations)
  const animateTypewriter = async (fullText) => {
    const TYPEWRITER_CHAR_DELAY_MS = 40;
    const runId = ++typewriterRunIdRef.current;
    ghostDebugRunIdRef.current = runId;
    setTypewriterFullText(fullText);
    setTypewriterText('');
    setIsTypewriting(true);

    const nextFrame = () => new Promise((resolve) => {
      try {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => resolve());
          return;
        }
      } catch (e) {}
      setTimeout(() => resolve(), 0);
    });

    // Always auto-follow the ghost so the user sees what's being typed.
    shouldAutoFollowGhostRef.current = true;
    
    for (let i = 0; i < fullText.length; i++) {
      if (runId !== typewriterRunIdRef.current) break;
      await new Promise((resolve) => setTimeout(resolve, TYPEWRITER_CHAR_DELAY_MS));
      if (runId !== typewriterRunIdRef.current) break;
      setTypewriterText(fullText.slice(0, i + 1));
    }
    
    // Only the currently-active run may clean up the ghost UI.
    if (runId === typewriterRunIdRef.current) {
      // Critical: prevent a brief “double content” flash.
      // We tear down the ghost, then give React a frame to unmount it,
      // before the caller performs a real TipTap insertion.
      try { await nextFrame(); } catch (e) {}
      try {
        setTypewriterText('');
        setIsTypewriting(false);
        shouldAutoFollowGhostRef.current = false;
      } catch (e) {
        try { setTypewriterText(''); } catch (e2) {}
        try { setIsTypewriting(false); } catch (e2) {}
        try { shouldAutoFollowGhostRef.current = false; } catch (e2) {}
      }
      try { await nextFrame(); } catch (e) {}
    }
  };

  const cancelTypewriter = () => {
    // Bump run id so any in-flight loop exits quickly.
    typewriterRunIdRef.current += 1;
    // Immediate teardown reduces “ghost flash” during interrupts.
    try { setTypewriterText(''); } catch (e) {}
    try { setIsTypewriting(false); } catch (e) {}
    try { shouldAutoFollowGhostRef.current = false; } catch (e) {}
    ghostDebugRunIdRef.current = 0;
  };

  // Helper: Convert plain text with \n\n separators to <p> block nodes
  const convertTextToParagraphs = (text) => {
    if (!text) return '';
    return text
      .split(/\n\s*\n+/)
      .map(p => p.trim())
      .filter(Boolean)
      .map(p => `<p>${p}</p>`)
      .join('');
  };

  // Deletion handling helpers
  // Convert TipTap HTML to plain text for heuristics (API does its own conversion too).
  const htmlToPlainText = (html) => {
    if (!html) return '';
    let s = String(html);
    s = s.replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
    s = s.replace(/<\s*br\s*\/?>/gi, '\n');
    s = s.replace(/<\s*\/(p|div|h\d|li|blockquote)\s*>/gi, '\n');
    s = s.replace(/<\s*(p|div|h\d|li|blockquote)[^>]*>/gi, '');
    s = s.replace(/<[^>]+>/g, '');
    s = s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/g, "'");
    s = s.replace(/\r\n/g, '\n');
    s = s.replace(/[ \t]+/g, ' ');
    s = s.replace(/\n{3,}/g, '\n\n');
    return s.trim();
  };

  function findNarrativeAnchor(text) {
    // Prefer last completed paragraph
    const paragraphs = String(text || '').split(/\n\s*\n/);

    for (let i = paragraphs.length - 1; i >= 0; i--) {
      const p = paragraphs[i].trim();
      if (!p) continue;

      // Must end with sentence punctuation or closed quote
      if (/[.!?]["”']?\s*$/.test(p)) {
        return paragraphs.slice(0, i + 1).join('\n\n');
      }
    }

    // Fallback: last 1–2 sentences
    const sentences = String(text || '').match(/[^.!?]+[.!?]["”']?/g);
    if (sentences && sentences.length) {
      return sentences.slice(-2).join(' ');
    }

    return String(text || '');
  }

  const getCursorGenerationState = () => {
    try {
      const ed = editorRef.current;
      if (!ed) return null;
      const sel = ed.state.selection;
      const head = typeof sel?.head === 'number' ? sel.head : null;
      if (typeof head !== 'number') return null;
      const cursorPos = head;
      const start = Math.max(0, cursorPos - CURSOR_WINDOW);
      const textSoFar = ed.state.doc.textBetween(start, cursorPos, '\n\n', '\n\n');
      return { from: cursorPos, to: cursorPos, head: cursorPos, textSoFar };
    } catch (e) {
      return null;
    }
  };

  // Editor-side guard: if the cursor snapshot was inside an unclosed quote,
  // and the model starts the suffix with a *new* opening quote, drop that
  // first quote to avoid accidental "" in dialogue.
  const stripRedundantLeadingDialogueQuote = (textSoFar, suffix) => {
    try {
      const soFar = String(textSoFar || '');
      let out = String(suffix || '');
      if (!soFar || !out) return out;

      // Only consider the last paragraph/segment (keeps the heuristic local).
      const lastSegment = soFar.split(/\n\s*\n+/).pop() || soFar;

      // Robust inside-quote detector (handles mixed curly/straight quotes):
      // - “ forces inside=true
      // - ” forces inside=false
      // - " toggles inside
      let isInsideOpenQuote = false;
      for (let i = 0; i < lastSegment.length; i++) {
        const ch = lastSegment[i];
        if (ch === '“') {
          isInsideOpenQuote = true;
          continue;
        }
        if (ch === '”') {
          isInsideOpenQuote = false;
          continue;
        }
        if (ch === '"') {
          isInsideOpenQuote = !isInsideOpenQuote;
          continue;
        }
      }
      if (!isInsideOpenQuote) return out;

      // Find first non-whitespace char in the suffix.
      const leadingWsMatch = out.match(/^(\s*)/);
      const ws = leadingWsMatch ? leadingWsMatch[1] : '';
      const rest = out.slice(ws.length);
      if (!rest) return out;

      const first = rest[0];
      if (first !== '"' && first !== '“') return out;

      // A complete quoted line is already valid insertion text. Do not strip
      // the opening quote just because an older cursor snapshot thought the
      // previous paragraph was still inside dialogue.
      if (/^["“][^"”\n]{1,220}["”]\s*(?:[A-Za-z]|$)/.test(rest)) return out;

      // If it looks like the model is starting a NEW spoken line (quote + letter/number), strip.
      // If it looks like it's closing a quote immediately (quote + punctuation/whitespace), keep.
      const afterQuote = rest.slice(1);
      const afterTrimmed = afterQuote.replace(/^\s+/, '');
      const nextChar = afterTrimmed[0] || '';
      const looksLikeNewDialogue = /^[A-Za-z0-9]/.test(nextChar);
      if (!looksLikeNewDialogue) return out;

      return ws + rest.slice(1);
    } catch (e) {
      return String(suffix || '');
    }
  };

  // Called when user explicitly clicks a generated choice (inserts text)
  const handleInsertGeneratedText = async (choice, choiceIndex = 0) => {
    if (!editorRef.current) return;

    // Do not mark Unsaved for AI inserts; these are immediately saved.

    // Ghost-first UX: once the click happens, we consider it committed intent.
    // The real insert MUST eventually happen.
    insertionCommittedRef.current = false;

    const choiceText = (choice && typeof choice === 'object') ? String(choice.text || '') : String(choice || '');
    const choiceType = (choice && typeof choice === 'object') ? String(choice.type || 'normal') : 'normal';
    const closedDialogueThisTurn = !!(choice && typeof choice === 'object' && choice.closedDialogueThisTurn);
    const rawChoiceText = choiceText;

    // Choice cards insert at the generation anchor. Director mode keeps the append helper.
    const cursorState = (generationCursorByChapterRef.current || {})[selectedChapterIndex] || null;
    const finalizedChoiceText = stripRedundantLeadingDialogueQuote(cursorState?.textSoFar, rawChoiceText);

    setHasStoryChanged(false);
    storyChoicesSourceRef.current = null;

    // Normal choice cards use the same ghost/typewriter location as the final
    // insertion. Director mode also uses appendAIText, but through its own path.
    setInsertionPhase('ghosting');

    let didInsert = false;
    let insertionPromise = null;

    const insertFinalizedChoiceIntoEditor = async () => {
      if (didInsert) return true;
      if (insertionPromise) return insertionPromise;

      insertionPromise = (async () => {
        const ok = await appendAIText(finalizedChoiceText);
        if (ok) {
          didInsert = true;
          insertionCommittedRef.current = true;
        }
        return ok;
      })();

      return insertionPromise;
    };

    try {
      // Phase 1: Show typewriter animation (ghost paragraph only, no TipTap mutations)
      await animateTypewriter(finalizedChoiceText);

      // Phase 2: Insert real content at the same append location after animation completes
      const insertOk = await insertFinalizedChoiceIntoEditor();
      if (!insertOk) {
        console.warn('[CHOICE INSERT FAILED] appendAIText returned false');
        return;
      }

      // AFTER insertion + AFTER ghost finishes
      scrollEditorToEndAfterInsert();

      // Capture final content after animation completes
      const finalHTML = editorRef.current.getHTML();
      latestContentRef.current = finalHTML;

      // Update deterministic branching anchor after successful insert.
      try { captureLastGenerationAnchor(selectedChapterIndex); } catch (e) {}

      // AI insertion is real, save-worthy content; unlock autosave immediately.
      try { isApplyingContentRef.current = false; } catch (e) {}
      try { isProgrammaticUpdateRef.current = false; } catch (e) {}
      try { updateEditorStability(); } catch (e) {}
      try { hasAppliedInitialContentRef.current = true; } catch (e) {}
      try { hasLoadedRealContentRef.current = true; } catch (e) {}

      // Update debounced persistence
      try { typingChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
      try { debouncedChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
      try { debouncedChapterIdRef.current = chaptersRef.current?.[selectedChapterIndex]?.id ?? null; } catch (e) {}
      setDebouncedContent(finalHTML);

      // Save this as the last AI-generated content for the chapter
      setLastGeneratedContentByChapter((prev) => ({ ...prev, [selectedChapterIndex]: finalHTML }));
      setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
      setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));

      // IMMEDIATE SAVE after AI insert.
      // If save fails: log only (no rollback, no UI/card changes).
      const saveOk = await immediateSaveChapter(selectedChapterIndex, finalHTML, { showStatus: false });
      if (!saveOk) {
        console.warn('[AI INSERT] immediate save failed; leaving content + UI as-is');
        return;
      }

      // After a confirmed successful insert + save, clear unresolved choices.
      try {
        const storyId = getCanonicalStoryId();
        if (storyId) {
          const chapterKey = getChoiceCacheChapterKey(chapter, selectedChapterIndex);
          const key = makeChoicesKey(storyId, chapterKey);
          clearCachedChoices(key);
          const legacyKey = makeLegacyChoicesKey(storyId, selectedChapterIndex);
          if (legacyKey && legacyKey !== key) clearCachedChoices(legacyKey);
        }
      } catch (e) {}

      try { delete (storyChoicesRef.current || {})[selectedChapterIndex]; } catch (e) {}
      maybeClearStoryChoices('explicit-clear');
      maybeClearStoryChoicesForIndex('explicit-clear');

      // After inserting AI text, regenerate choices from the new content
      // Selecting a mode completion (attribution/beat) or closing an open quote ends mid-branch constraints.
      // Defer generation to the next frame so selection/state is stable.
      try {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
        } else {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      } catch (e) {}

      // Auto-regenerate only after the real insert is committed AND saved.
      if (!insertionCommittedRef.current) {
        console.warn('[AI INSERT] generation skipped: insertion not committed');
        return;
      }
      if (choiceType === 'attribution' || choiceType === 'beat' || closedDialogueThisTurn) {
        await generateBranchChoices(finalHTML, { midBranchOverride: false, desiredCount: 2, recentlyInsertedChoice: finalizedChoiceText });
      } else {
        await generateBranchChoices(finalHTML, { desiredCount: 2, recentlyInsertedChoice: finalizedChoiceText });
      }
    } catch (err) {
      console.error('Failed to insert generated text:', err);
    } finally {
      setInsertionPhase('idle');
      // If an exception occurred before insertion, force-insert the finalized chunk so content is never lost.
      if (!didInsert) {
        try {
          cancelTypewriter();
          await insertFinalizedChoiceIntoEditor();
          // AFTER insertion + AFTER ghost finishes
          scrollEditorToEndAfterInsert();
        } catch (e) {}
      }
    }
  };
  
  // 🔥 CRITICAL: AI insert uses typewriter effect, then IMMEDIATE SAVE
  const handleDirectorSuggestionClick = async (suggestion) => {
    setGeneratingDirector(true);
    try {
      insertionCommittedRef.current = false;
      setInsertionPhase('ghosting');
      const presentCharacters =
        (Array.isArray(chapter.presentCharacterIds) && chapter.presentCharacterIds.length > 0)
          ? globalCharacters.filter(c => chapter.presentCharacterIds.includes(c.id))
          : globalCharacters;
      const charactersList = presentCharacters.map(c => ({ name: c.name, description: safeTrimToWords(c.description || '', 150) }));

      const response = await fetch('/api/director', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chapterContent: latestContentRef.current,
          mode: 'expand',
          directorPrompt: suggestion,
        }),
      });

      const data = await response.json();
      
      if (!response.ok) {
        console.error('[DIRECTOR] expand request failed:', data);
        try {
          setGenerationOverlay({
            kind: 'director-error',
            ts: Date.now(),
            title: 'Director failed',
            message: data?.error?.message || 'Director execution failed. Please try again.',
            details: data || null,
          });
        } catch (e) {}
        return;
      }

      if (data.content && editorRef.current) {
        const finalized = String(data.content || '');
        let didInsert = false;
        let insertionPromise = null;

        const insertFinalizedDirectorIntoEditor = async () => {
          if (didInsert) return true;
          if (insertionPromise) return insertionPromise;

          insertionPromise = (async () => {
            const ok = await appendAIText(finalized);
            if (ok) {
              didInsert = true;
              insertionCommittedRef.current = true;
            }
            return ok;
          })();

          return insertionPromise;
        };

        // Phase 1: Show typewriter animation (ghost paragraph only, no TipTap mutations)
        await animateTypewriter(finalized);
        
        // Phase 2: Insert real content atomically after animation completes
        const insertOk = await insertFinalizedDirectorIntoEditor();
        if (!insertOk) {
          console.warn('[DIRECTOR INSERT FAILED] appendAIText returned false');
          return;
        }

        // AFTER insertion + AFTER ghost finishes
        scrollEditorToEndAfterInsert();
        try {
          // Capture final content after insertion completes
          const finalText = editorRef.current.getHTML();
          latestContentRef.current = finalText;
          try { hasAppliedInitialContentRef.current = true; } catch (e) {}
          
          // IMMEDIATE SAVE after AI insert
          const saveOk = await immediateSaveChapter(selectedChapterIndex, finalText, { showStatus: false });
          if (!saveOk) {
            console.warn('[DIRECTOR INSERT] immediate save failed; leaving content + UI as-is');
            return;
          }
          
          // Update React state
          try { typingChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { debouncedChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { debouncedChapterIdRef.current = chaptersRef.current?.[selectedChapterIndex]?.id ?? null; } catch (e) {}
          setDebouncedContent(finalText);
          updateChapter({ memory: '' });
          setLastGeneratedContentByChapter((prev) => ({ ...prev, [selectedChapterIndex]: finalText }));
          setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
          setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));

          // Director Mode changes the chapter content; any existing choices are now stale.
          // After a confirmed successful insert + save, clear unresolved choices and regenerate.
          try {
            const storyId = getCanonicalStoryId();
            if (storyId) {
              const chapterKey = getChoiceCacheChapterKey(chapter, selectedChapterIndex);
              const key = makeChoicesKey(storyId, chapterKey);
              clearCachedChoices(key);
              const legacyKey = makeLegacyChoicesKey(storyId, selectedChapterIndex);
              if (legacyKey && legacyKey !== key) clearCachedChoices(legacyKey);
            }
          } catch (e) {}

          try { delete (storyChoicesRef.current || {})[selectedChapterIndex]; } catch (e) {}
          maybeClearStoryChoices('director-insert');
          maybeClearStoryChoicesForIndex('director-insert');

          // Defer to the next frame so editor/selection state is stable.
          try {
            if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
              await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
            } else {
              await new Promise((resolve) => setTimeout(resolve, 0));
            }
          } catch (e) {}

          if (insertionCommittedRef.current) {
            try {
              await generateBranchChoices(finalText, { desiredCount: 2, recentlyInsertedChoice: finalized });
            } catch (e) {
              console.warn('[DIRECTOR INSERT] choice regeneration failed (non-fatal)', e);
            }
          }

          if (!insertionCommittedRef.current) {
            console.warn('[DIRECTOR INSERT] suggestions skipped: insertion not committed');
            return;
          }
          await generateDirectorSuggestions();
        } catch (err) {
          console.error(err);
        }

        // Safety: if the animation was interrupted or an error happened before insertion,
        // force-insert so content is never lost (only the animation is skipped).
        if (!didInsert) {
          try {
            cancelTypewriter();
            await insertFinalizedDirectorIntoEditor();
            // AFTER insertion + AFTER ghost finishes
            scrollEditorToEndAfterInsert();
          } catch (e) {}
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setGeneratingDirector(false);
      setInsertionPhase('idle');
    }
  };
  
  const handleCustomDirectorInput = async () => {
    if (!chapter.memory?.trim()) return;
    
    setGeneratingDirector(true);
    try {
      insertionCommittedRef.current = false;
      setInsertionPhase('ghosting');
      const presentCharacters =
        (Array.isArray(chapter.presentCharacterIds) && chapter.presentCharacterIds.length > 0)
          ? globalCharacters.filter(c => chapter.presentCharacterIds.includes(c.id))
          : globalCharacters;
      const charactersList = presentCharacters.map(c => ({ name: c.name, description: safeTrimToWords(c.description || '', 150) }));

      const response = await fetch('/api/director', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chapterContent: latestContentRef.current,
          mode: 'expand',
          directorPrompt: chapter.memory,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        console.error('[DIRECTOR] expand request failed:', data);
        try {
          setGenerationOverlay({
            kind: 'director-error',
            ts: Date.now(),
            title: 'Director failed',
            message: data?.error?.message || 'Director execution failed. Please try again.',
            details: data || null,
          });
        } catch (e) {}
        return;
      }

      if (data.content && editorRef.current) {
        const finalized = String(data.content || '');
        let didInsert = false;
        let insertionPromise = null;

        const insertFinalizedDirectorIntoEditor = async () => {
          if (didInsert) return true;
          if (insertionPromise) return insertionPromise;

          insertionPromise = (async () => {
            const ok = await appendAIText(finalized);
            if (ok) {
              didInsert = true;
              insertionCommittedRef.current = true;
            }
            return ok;
          })();

          return insertionPromise;
        };

        // Phase 1: Show typewriter animation (ghost paragraph only, no TipTap mutations)
        await animateTypewriter(finalized);
        
        // Phase 2: Insert real content atomically after animation completes
        const insertOk = await insertFinalizedDirectorIntoEditor();
        if (!insertOk) {
          console.warn('[DIRECTOR INSERT FAILED] appendAIText returned false');
          return;
        }

        // AFTER insertion + AFTER ghost finishes
        scrollEditorToEndAfterInsert();
        try {
          // Capture final content after insertion completes
          const finalText = editorRef.current.getHTML();
          latestContentRef.current = finalText;
          try { hasAppliedInitialContentRef.current = true; } catch (e) {}
          
          // IMMEDIATE SAVE after AI insert
          const saveOk = await immediateSaveChapter(selectedChapterIndex, finalText, { showStatus: false });
          if (!saveOk) {
            console.warn('[DIRECTOR INSERT] immediate save failed; leaving content + UI as-is');
            return;
          }
          
          // Update React state
          try { typingChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { debouncedChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
          try { debouncedChapterIdRef.current = chaptersRef.current?.[selectedChapterIndex]?.id ?? null; } catch (e) {}
          setDebouncedContent(finalText);
          updateChapter({ memory: '' });
          setLastGeneratedContentByChapter((prev) => ({ ...prev, [selectedChapterIndex]: finalText }));
          setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
          setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));

          // Director Mode changes the chapter content; any existing choices are now stale.
          // After a confirmed successful insert + save, clear unresolved choices and regenerate.
          try {
            const storyId = getCanonicalStoryId();
            if (storyId) {
              const chapterKey = getChoiceCacheChapterKey(chapter, selectedChapterIndex);
              const key = makeChoicesKey(storyId, chapterKey);
              clearCachedChoices(key);
              const legacyKey = makeLegacyChoicesKey(storyId, selectedChapterIndex);
              if (legacyKey && legacyKey !== key) clearCachedChoices(legacyKey);
            }
          } catch (e) {}

          try { delete (storyChoicesRef.current || {})[selectedChapterIndex]; } catch (e) {}
          maybeClearStoryChoices('director-insert');
          maybeClearStoryChoicesForIndex('director-insert');

          // Defer to the next frame so editor/selection state is stable.
          try {
            if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
              await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
            } else {
              await new Promise((resolve) => setTimeout(resolve, 0));
            }
          } catch (e) {}

          if (insertionCommittedRef.current) {
            try {
              await generateBranchChoices(finalText, { desiredCount: 2, recentlyInsertedChoice: finalized });
            } catch (e) {
              console.warn('[DIRECTOR INSERT] choice regeneration failed (non-fatal)', e);
            }
          }

          if (!insertionCommittedRef.current) {
            console.warn('[DIRECTOR INSERT] suggestions skipped: insertion not committed');
            return;
          }
          await generateDirectorSuggestions();
        } catch (err) {
          console.error(err);
        }

        // Safety: if the animation was interrupted or an error happened before insertion,
        // force-insert so content is never lost (only the animation is skipped).
        if (!didInsert) {
          try {
            cancelTypewriter();
            await insertFinalizedDirectorIntoEditor();
            // AFTER insertion + AFTER ghost finishes
            scrollEditorToEndAfterInsert();
          } catch (e) {}
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setGeneratingDirector(false);
      setInsertionPhase('idle');
    }
  };
  
  const handleSave = async () => {
    if (!user) {
      alert('You must be logged in to save');
      return;
    }
    setSaving(true);
    await saveStoryInternal({ showAlert: true });
    setSaving(false);
  };
  
  // Backup system
  // Backup system: run on an interval and compare against the debounced snapshot
  useEffect(() => {
    if (!editorReady) return;

    // keep debouncedContentRef in sync
    debouncedContentRef.current = debouncedContent;

    const interval = setInterval(() => {
      const current = debouncedContentRef.current || '';
      if (storyTextRef.current !== current) {
        const latestChapter = (() => {
          try {
            const list = chaptersRef.current;
            if (!Array.isArray(list)) return null;
            return list?.[selectedChapterIndex] ?? null;
          } catch (e) {
            return null;
          }
        })();

        const existingBackups = Array.isArray(latestChapter?.backups) ? latestChapter.backups : [];
        updateChapter({
          backups: [
            { timestamp: Date.now(), text: current },
            ...existingBackups,
          ].slice(0, 10),
        });
        storyTextRef.current = current;
      }
    }, 15000);

    return () => clearInterval(interval);
  }, [editorReady, selectedChapterIndex, debouncedContent]);
  
  // Periodic autosave (30s idle)
  useEffect(() => {
    if (!router.isReady) return;
    if (!user) return;
    if (!hasStarted && !router.query.story && !router.query.storyId) return;

    const hasMeaningfulChapters = Array.isArray(chapters) && chapters.some((ch) => {
      return (
        (ch.title && ch.title.trim()) ||
        (ch.description && ch.description.trim()) ||
        (ch.storyText && ch.storyText.trim()) ||
        (ch.background && ch.background.trim()) ||
        (ch.location && ch.location.trim())
      );
    });
    // NOTE: Do NOT gate rendering or autosave on characters.
    // Only require a story id or meaningful chapters to proceed.
    if (!router.query.story && !router.query.storyId && !hasMeaningfulChapters) {
      return;
    }

    // Autosave interval (every 10 seconds)
    const interval = setInterval(() => {
      debugLog('AUTOSAVE TICK', {
        hydrated: hasHydratedFromSupabaseRef.current,
        stable: isEditorStableRef.current,
        switching: isSwitchingChapter.current,
      });
      if (!isSwitchingChapter.current) {
        saveStoryInternal({ showAlert: false, isAuto: true });
      }
    }, 10000);

    const handleBeforeUnload = (e) => {
      if (hasMeaningfulChapters || router.query.story || router.query.storyId) {
        if (!isSwitchingChapter.current) {
          saveStoryInternal({ showAlert: false, isAuto: true });
        }
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (hasMeaningfulChapters || router.query.story || router.query.storyId) {
          if (!isSwitchingChapter.current) {
            saveStoryInternal({ showAlert: false, isAuto: true });
          }
        }
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(interval);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [router.isReady, user, chapters, globalCharacters]);

  // Keep debouncedContentRef in sync whenever state updates
  useEffect(() => {
    debouncedContentRef.current = debouncedContent;
  }, [debouncedContent]);

  // Persist debounced editor content into current chapter (editor -> chapter state)
  // Reads from `debouncedContent` (do NOT use latestContentRef here) and skips during chapter switching.
  useEffect(() => {
    if (isSwitchingChapter.current) return;

    if (debouncedChapterIndexRef.current !== selectedChapterIndex) return;
    try {
      const expectedId = debouncedChapterIdRef.current;
      const currentId = chaptersRef.current?.[selectedChapterIndex]?.id;
      if (expectedId && currentId && currentId !== expectedId) return;
    } catch (e) {}

    try {
      const chapterIndex = selectedChapterIndex;
      const newText = debouncedContent || '';
      setChapters((prev) => {
        if (!Array.isArray(prev) || prev.length === 0) return prev;
        if (chapterIndex < 0 || chapterIndex >= prev.length) return prev;
        const expectedId = debouncedChapterIdRef.current;
        if (expectedId && prev?.[chapterIndex]?.id !== expectedId) return prev;
        const current = prev[chapterIndex] || {};
        if ((current.storyText || '') === newText) return prev;
        const next = prev.slice();
        next[chapterIndex] = { ...current, storyText: newText };
        return next;
      });
    } catch (e) {
      console.warn('Failed to persist editor content into chapter:', e);
    }
  }, [debouncedContent]);

  // previousDebouncedRef was used previously to set unsynced edits on any debounced change.
  // That behavior caused AI-insertions to incorrectly mark unsynced edits. Rely on the
  // dedicated comparison against `lastGeneratedContentByChapter` instead (above).
  
  // Auto-generate director suggestions when Director Mode is toggled on
  useEffect(() => {
    if (!showDirector) return;
    if (directorSuggestions.length > 0) return;
    if (generatingDirector) return;

    const now = Date.now();
    if (now - lastDirectorSuggestionsAttemptRef.current < 4000) return;
    lastDirectorSuggestionsAttemptRef.current = now;

    generateDirectorSuggestions();
  }, [showDirector, directorSuggestions.length, generatingDirector, selectedChapterIndex]);
  
  // Detect new-story flow from Plot builder
  useEffect(() => {
    if (DISABLE_LOCALSTORAGE_RESTORE) {
      setIsNewStoryFromPlot(false);
      return;
    }
    if (!router.isReady) return;
    try {
      const hasLocal = typeof window !== 'undefined' && (
        !!localStorage.getItem('currentChapters') || !!localStorage.getItem('globalCharacters')
      );

      const allChaptersEmpty = Array.isArray(chapters) && chapters.length > 0 && chapters.every((ch) => {
        return (!ch.storyText || ch.storyText.trim() === '');
      });

      const result = Boolean(hasLocal && allChaptersEmpty);
      setIsNewStoryFromPlot(result);
    } catch (e) {
      console.warn('isNewStoryFromPlot check failed:', e);
      setIsNewStoryFromPlot(false);
    }
  }, [router.isReady, router.query?.story, router.query?.storyId, chapters]);
  
  const isGenerating = generatingDirector || updatingChoices || loading;

  // Safety: blur editor when generation starts (prevents mobile keyboard popups).
  useEffect(() => {
    try {
      const editor = editorRef.current;
      if (!isGenerating || !editor) return;

      let focused = false;
      try {
        focused = (typeof editor.isFocused === 'function') ? editor.isFocused() : !!editor.isFocused;
      } catch (e) {}

      if (focused) {
        ignoreNextEditorBlurRef.current = true;
        editor.commands.blur();
      }
    } catch (e) {}
  }, [isGenerating, editorReady]);

  // Determinate fake progress while generating.
  // - Starts at 0 when generation begins.
  // - Slowly increments up to a cap (never reaches 100% while generating).
  // - Jumps to 100% when generation ends, then hides.
  useEffect(() => {
    const clearTimers = () => {
      try {
        if (generationProgressIntervalRef.current) {
          clearInterval(generationProgressIntervalRef.current);
          generationProgressIntervalRef.current = null;
        }
      } catch (e) {}
      try {
        if (generationProgressHideTimeoutRef.current) {
          clearTimeout(generationProgressHideTimeoutRef.current);
          generationProgressHideTimeoutRef.current = null;
        }
      } catch (e) {}
    };

    // Always show the top progress bar while generating.
    // Note: `suppressGlobalGenerating` is used to suppress other UI overlays,
    // but should not hide the progress bar itself.
    const shouldShow = isGenerating;

    if (shouldShow) {
      clearTimers();
      setShowGenerationProgress(true);
      setGenerationProgress(0);

      const CAP = 94;
      generationProgressIntervalRef.current = setInterval(() => {
        setGenerationProgress((prev) => {
          const p = Number.isFinite(prev) ? prev : 0;
          if (p >= CAP) return CAP;

          const remaining = CAP - p;
          // Slower, more "human" ramp: bigger steps early, tapering down near the cap.
          let inc = remaining / 40; // ~2.35% early, ~0.5% mid, ~0.12% near the end
          inc = Math.max(0.18, Math.min(2.4, inc));
          inc = inc * (0.75 + Math.random() * 0.35);
          const next = p + inc;
          return Math.min(CAP, next);
        });
      }, 360);

      return () => clearTimers();
    }

    // Generation ended (or is suppressed): finish to 100% then hide.
    clearTimers();
    if (showGenerationProgress) {
      setGenerationProgress(100);
      generationProgressHideTimeoutRef.current = setTimeout(() => {
        setShowGenerationProgress(false);
        setGenerationProgress(0);
      }, 450);
    }

    return () => clearTimers();
  }, [isGenerating, showGenerationProgress]);
  
  const stylePresets = [
    'In the style of P.G. Wodehouse',
    'Very Descriptive',
    'Minimalist Writing Style',
    'Persuasive Writing',
    'In the style of Ernest Hemingway'
  ];

  // Determine storyId from route
  const storyId = router.query?.story || router.query?.storyId;

  // Perform route-based redirect after mount to keep render pure.
  useEffect(() => {
    if (!router.isReady) return;
    const sid = router.query?.story || router.query?.storyId;
    if (!sid) {
      try { router.replace('/plot'); } catch (e) { console.warn('Redirect to plot page failed:', e); }
    }
  }, [router.isReady, router.query?.story, router.query?.storyId]);

  // If router is ready and no storyId, render nothing here (pure render). The redirect
  // will be performed in an effect after mount to avoid calling router.replace during render.
  if (router.isReady && !storyId) {
    return null;
  }

  // Hydration is internal only. If we haven't hydrated yet and there's no storyId,
  // silently render nothing. If a `storyId` exists, the editor must render immediately.
  if (!hydrated && !(storyId)) {
    return null;
  }

  // Chapter Settings panel content (mobile full-screen, desktop drawer overlay)
  const chapterWordCount = (() => {
    try {
      const ownerOk = editorContentOwnerIndexRef.current === selectedChapterIndex;
      const html = ownerOk ? (debouncedContent || latestContentRef.current || '') : (chapter?.storyText || '');
      const plain = htmlToPlainText(html);
      return countWords(plain);
    } catch (e) {
      return 0;
    }
  })();

  const chapterSettingsContent = (
    <div className="chapter-settings-mode flex flex-col w-full h-full">
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
        <div className="editor-prose-font text-lg font-semibold">Chapter Settings</div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setShowChapterSettings(false);
              if (!isTouchDevice && wasEditorFocusedRef.current) {
                requestAnimationFrame(() => { try { editorRef.current?.commands.focus(); } catch (e) {} });
              }
            }}
            className="editor-prose-font text-zinc-400 hover:text-white px-3 py-1 rounded-md"
            aria-label="Close chapter settings"
          >
            ✕
          </button>
        </div>
      </div>

      <div className={`flex-1 overflow-auto p-6 ${isDesktop ? '' : 'no-scrollbar'}`}>
        <div className="space-y-6">
          <div>
            <div className="flex items-baseline justify-between mb-2">
              <label className="editor-prose-font block text-sm font-medium text-white">Chapter Title</label>
              <div className="editor-prose-font text-xs font-medium text-zinc-400 text-right">
                Word count: {chapterWordCount}
              </div>
            </div>
            <input
              className="w-full bg-zinc-800 text-white px-4 py-2 rounded-lg border border-zinc-700 focus:border-[#e43662] focus:outline-none transition text-sm"
              value={chapter.title}
              onChange={(e) => updateChapter({ title: e.target.value })}
              placeholder="Enter chapter title"
            />
          </div>

          <div>
            <label className="editor-prose-font block text-sm font-medium text-white mb-2">Chapter Description</label>
            <textarea
              className="w-full bg-zinc-800 text-white px-4 py-2 rounded-lg border border-zinc-700 focus:border-[#e43662] focus:outline-none resize-none transition text-sm"
              rows={2}
              value={chapter.description}
              onChange={(e) => updateChapter({ description: e.target.value })}
              placeholder="Enter chapter description"
            />
          </div>

          <div>
            <label className="editor-prose-font block text-sm font-medium text-white mb-2">Chapter location</label>
            <input
              className="w-full bg-zinc-800 text-white px-4 py-2 rounded-lg border border-zinc-700 focus:border-[#e43662] focus:outline-none transition text-sm"
              value={chapter.location}
              onChange={(e) => updateChapter({ location: e.target.value })}
              placeholder="Describe your location..."
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="editor-prose-font block text-sm font-medium text-white">Background information</label>
              <label className="editor-prose-font flex items-center gap-2 text-sm font-medium text-white">
                <span>Auto-update background info</span>
                <input
                  type="checkbox"
                  className="w-4 h-4 rounded bg-zinc-800 border-zinc-600"
                />
              </label>
            </div>

            {/* Manage Characters moved below the Characters list to appear inline */}
            <p className="editor-prose-font text-xs text-white mb-3">
              Here you can add background information to help the AI learn more about your world.
            </p>
            <textarea
              className="w-full bg-zinc-800 text-white px-4 py-3 rounded-lg border border-zinc-700 focus:border-[#e43662] focus:outline-none resize-none transition text-sm"
              rows={3}
              value={chapter.background}
              onChange={(e) => updateChapter({ background: e.target.value })}
              placeholder="Add background information..."
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-3">
              <label className="editor-prose-font block text-sm font-medium text-white">Characters in this Chapter</label>
              <button
                onClick={() => setShowCharacterEditor((s) => !s)}
                className="p-2 hover:bg-zinc-700 rounded-lg transition"
                title="Edit Characters"
              >
                <svg className="w-4 h-4 text-white hover:text-[#e43662]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                </svg>
              </button>
            </div>

            {globalCharacters.length > 0 ? (
              <div className="flex flex-wrap gap-2 mb-4">
                {(function() {
                  const chapterCharacters = globalCharacters || [];
                  const presentIds = Array.isArray(chapter.presentCharacterIds)
                    ? chapter.presentCharacterIds
                    : chapterCharacters.map((c) => c.id);
                  return chapterCharacters.map((char, idx) => {
                    const isPresent = presentIds.includes(char.id);
                    return (
                      <button
                        key={char.id || char.name || idx}
                        type="button"
                        aria-pressed={isPresent}
                        onClick={() => {
                          setChapters((prevChapters) => {
                            return prevChapters.map((ch, cidx) => {
                              if (cidx !== selectedChapterIndex) return ch;

                              const baseIds = Array.isArray(ch.presentCharacterIds)
                                ? [...ch.presentCharacterIds]
                                : (globalCharacters || []).map((c) => c.id);

                              const currentlyPresent = baseIds.includes(char.id);
                              const nextIds = currentlyPresent
                                ? baseIds.filter((id) => id !== char.id)
                                : Array.from(new Set([...baseIds, char.id]));

                              return { ...ch, presentCharacterIds: nextIds };
                            });
                          });
                        }}
                        className={
                          `editor-prose-font inline-flex items-center gap-2 px-4 py-2 rounded-lg border transition text-sm font-medium ` +
                          (isPresent
                            ? 'bg-[#e43662] text-white border-[#e43662]/70 hover:brightness-110'
                            : 'bg-zinc-800 text-white border-zinc-700 hover:bg-zinc-700')
                        }
                        title={isPresent ? 'Remove from chapter' : 'Add to chapter'}
                      >
                        <span className="truncate max-w-[240px]">{char.name}</span>
                        {isPresent ? (
                          <Minus size={16} strokeWidth={3} />
                        ) : (
                          <Plus size={16} strokeWidth={3} />
                        )}
                      </button>
                    );
                  });
                })()}
              </div>
            ) : (
              <div className="editor-prose-font text-sm text-white mb-4 p-4 bg-zinc-800/50 rounded-lg text-center">
                No characters yet. Click the pencil icon to add characters.
              </div>
            )}
            {showCharacterEditor && (
              <div className="space-y-3 mb-6">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="editor-prose-font text-2xl font-bold">Manage Characters</h2>
                  <button
                    onClick={() => setShowCharacterEditor(false)}
                    className="editor-prose-font text-white hover:text-white text-2xl"
                  >
                    ×
                  </button>
                </div>

                {/* Character List (inline) */}
                <div className="space-y-3 mb-6">
                  {globalCharacters.map((char, idx) => {
                    const isExpanded = expandedCharacter === idx;
                    return (
                      <div key={idx} className="bg-zinc-900 border border-zinc-700 rounded-lg overflow-hidden">
                        <div className="flex items-center justify-between p-3">
                          <button
                            onClick={() => setExpandedCharacter(isExpanded ? null : idx)}
                            className="flex-1 text-left text-white hover:text-[#e43662] transition"
                          >
                            {char.name || 'Unnamed Character'}
                          </button>
                          {/* permanent deletion disabled in Chapter Settings; use Library to delete characters */}
                        </div>

                        {isExpanded && (
                          <div className="px-3 pb-3 space-y-3 border-t border-zinc-700 pt-3">
                            <div>
                              <label className="editor-prose-font block text-xs font-medium text-white mb-1">Name</label>
                              <input
                                className="w-full bg-zinc-800 text-white px-3 py-2 rounded border border-zinc-700 focus:border-[#e43662] focus:outline-none text-sm"
                                value={char.name}
                                onChange={(e) => {
                                  const updated = [...globalCharacters];
                                  updated[idx].name = e.target.value;
                                  setGlobalCharacters(updated);
                                  schedulePersist(updated);
                                }}
                              />
                            </div>
                            <div>
                              <label className="editor-prose-font block text-xs font-medium text-white mb-1">Description</label>
                              <textarea
                                className="w-full bg-zinc-800 text-white px-3 py-2 rounded border border-zinc-700 focus:border-[#e43662] focus:outline-none resize-none overflow-hidden text-sm"
                                data-autoresize="true"
                                onInput={(e) => autoResizeTextarea(e.currentTarget)}
                                rows={6}
                                value={char.description}
                                onChange={(e) => {
                                  const nextDesc = String(e.target.value || '');
                                  const id = globalCharacters[idx]?.id;
                                  if (!id) return;

                                  const wc = countWords(nextDesc);
                                  if (wc > MAX_CHARACTER_DESCRIPTION_WORDS) {
                                    // Hard lock: reject update and revert to last valid (no flicker).
                                    return;
                                  }

                                  lastValidDescriptionRef.current[id] = nextDesc;
                                  const updated = [...globalCharacters];
                                  updated[idx].description = nextDesc;
                                  setGlobalCharacters(updated);
                                  schedulePersist(updated);

                                  autoResizeTextarea(e.currentTarget);
                                }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {globalCharacters.length === 0 && (
                    <div className="editor-prose-font text-white text-center py-8">No characters yet. Create one below.</div>
                  )}
                </div>

                {/* Add New Character */}
                <div className="p-4 bg-zinc-900 rounded-lg border border-zinc-700">
                  <label className="editor-prose-font block text-sm font-medium text-white mb-3">Create New Character</label>
                  <div className="space-y-3">
                    <input
                      className="w-full bg-zinc-800 text-white px-4 py-2 rounded-lg border border-zinc-700 focus:border-[#e43662] focus:outline-none text-sm"
                      placeholder="Character name"
                      value={newCharName}
                      onChange={(e) => setNewCharName(e.target.value)}
                    />
                    <textarea
                      className="w-full bg-zinc-800 text-white px-4 py-2 rounded-lg border border-zinc-700 focus:border-[#e43662] focus:outline-none resize-none overflow-hidden text-sm"
                      data-autoresize="true"
                      onInput={(e) => autoResizeTextarea(e.currentTarget)}
                      rows={4}
                      placeholder="Character description"
                      value={newCharDesc}
                      onChange={(e) => {
                        const nextDesc = String(e.target.value || '');
                        if (countWords(nextDesc) > MAX_CHARACTER_DESCRIPTION_WORDS) {
                          // Hard lock: revert immediately to last valid value.
                          setNewCharDesc(lastValidNewCharDescRef.current);
                          return;
                        }
                        lastValidNewCharDescRef.current = nextDesc;
                        setNewCharDesc(nextDesc);

                        autoResizeTextarea(e.currentTarget);
                      }}
                    />
                    <button
                      className="px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-md transition text-sm"
                      onClick={() => {
                        if (!newCharName.trim()) return;
                        if (countWords(newCharDesc || '') > MAX_CHARACTER_DESCRIPTION_WORDS) return;
                        const newCharacter = {
                          id: (newCharName.trim().toLowerCase().replace(/\s+/g, '-') + '-' + Date.now()),
                          name: newCharName.trim(),
                          description: newCharDesc.trim(),
                          present: true,
                        };
                        lastValidDescriptionRef.current[newCharacter.id] = newCharacter.description;
                        const next = [...globalCharacters, newCharacter];
                        setGlobalCharacters(next);
                        setNewCharName('');
                        setNewCharDesc('');
                        lastValidNewCharDescRef.current = '';
                        schedulePersist(next);

                        const updatedChapters = chapters.map((ch) => {
                          // (removed: chapter.characters mutation, only globalCharacters is updated)
                          return ch;
                        });
                        setChapters(updatedChapters);
                      }}
                    >
                      ➕ Add Character
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="editor-prose-font block text-sm font-medium text-white mb-3">Writing style</label>
            <div className="flex gap-2 mb-3">
              {['Default', 'Explicit', 'Custom'].map((style) => (
                <button
                  key={style}
                  className={`editor-prose-font px-6 py-2 rounded-full text-sm font-medium transition border ${
                    chapter.writingStyle === style
                      ? 'bg-[#e43662] text-white border-[#e43662]/70'
                      : 'bg-zinc-800 text-white hover:bg-zinc-700 border-zinc-700 hover:border-zinc-500'
                  }`}
                  onClick={() => updateChapter({ writingStyle: style })}
                >
                  {style}
                </button>
              ))}
            </div>

            {chapter.writingStyle === 'Custom' && (
              <>
                <div className="mb-3">
                  <label className="editor-prose-font block text-xs font-medium text-white mb-2">Add a custom writing style</label>
                  <input
                    className="w-full bg-zinc-800 text-white px-3 py-2 rounded border border-zinc-700 focus:border-[#e43662] focus:outline-none text-sm"
                    placeholder=""
                    value={storyCustomStyle}
                    onChange={(e) => {
                      try { storyCustomStyleTouchedRef.current = true; } catch (err) {}
                      setStoryCustomStyle(e.target.value);
                      try { markUnsaved(); } catch (err) {}
                    }}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  {stylePresets.map((preset) => (
                    <button
                      key={preset}
                      onClick={() => {
                        try { storyCustomStyleTouchedRef.current = true; } catch (err) {}
                        setStoryCustomStyle(preset);
                        try { markUnsaved(); } catch (err) {}
                      }}
                      className="editor-prose-font px-3 py-1.5 bg-zinc-700 hover:bg-zinc-600 text-white rounded-full text-xs transition border border-zinc-600 hover:border-zinc-500"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </>
            )}

          </div>
        </div>
      </div>
    </div>
  );

  const chapterSettingsOverlay = (
    <AnimatePresence>
      {showChapterSettings && (
        <motion.div
          key="chapter-settings-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
          className="fixed inset-0 z-[200]"
        >
          {isDesktop ? (
            <>
              <motion.div
                key="chapter-settings-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
                className="absolute inset-0 bg-black/50"
              />
              <motion.div
                key="chapter-settings-drawer"
                initial={{ x: -48, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: -48, opacity: 0 }}
                transition={{ duration: 0.22, ease: 'easeOut' }}
                className="absolute left-0 top-0 h-full w-[520px] max-w-[92vw] bg-zinc-900 text-white border-r border-zinc-800"
              >
                {chapterSettingsContent}
              </motion.div>
            </>
          ) : (
            <motion.div
              key="chapter-settings-mobile"
              initial={{ opacity: 0, y: 36 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 36 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
              className="absolute inset-0 bg-zinc-900 text-white"
            >
              {chapterSettingsContent}
            </motion.div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );

  // Show the "dreaming" indicator only while an upstream AI request is in-flight.
  // Never show it during the ghost/typewriter animation.
  const shouldShowDreaming = isGenerating && !isTypewriting;

  return (
    <div className="h-[100dvh] min-h-screen overflow-y-auto overscroll-contain bg-[#24242C] text-white max-sm:overflow-hidden max-sm:flex max-sm:flex-col">
      {chapterSettingsOverlay}
      {showGenerationProgress && (
        <div className="fixed top-0 left-0 w-full h-1 bg-transparent z-[100] overflow-hidden">
          <div
            className="h-full bg-[#e43662] transition-[width] duration-300 ease-out"
            style={{ width: `${Math.max(0, Math.min(100, generationProgress))}%` }}
          />
        </div>
      )}

      {/* Global header removed to keep editor immersive. Navigation moved to toolbar. */}

      <div className="max-w-4xl mx-auto max-sm:max-w-none max-sm:mx-0 max-sm:flex-1 max-sm:min-h-0 max-sm:flex max-sm:flex-col max-sm:overflow-hidden">
        {/* Logo */}
        <div className="w-full flex justify-center pt-1 pb-0 max-sm:pt-2 max-sm:-mb-1.5">
          <Link href="/" aria-label="Back to home" className="inline-flex items-center justify-center">
            <img src="/logo/storygenlogo.png" alt="DreamPress" className="h-12 max-sm:h-14 w-auto cursor-pointer" />
          </Link>
        </div>

        {/* Chapter Header with Dropdown */}
        <div className="-mt-1 sm:mt-2">
          <ChapterHeader
            showSaveStatus={showSaveStatus}
            saveStatus={saveStatus}
            setSelectedChapterIndex={setSelectedChapterIndex}
            selectedChapterIndex={selectedChapterIndex}
            chapters={chapters}
            showChapterDropdown={showChapterDropdown}
            setShowChapterDropdown={setShowChapterDropdown}
            lastGenerateMetrics={lastGenerateMetrics}
            summarizeOpenRouterMetrics={summarizeOpenRouterMetrics}
            formatInt={formatInt}
            moveChapter={moveChapter}
            addChapter={addChapter}
            setShowConfirmDelete={setShowConfirmDelete}
          />
        </div>

        {/* Character Limit Warning */}
        {isNearLimit && !dismissedCharLimitWarning && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            className="mx-6 mt-4 p-4 pr-14 bg-red-900/20 border border-red-500/30 rounded-lg flex flex-col sm:flex-row sm:items-start gap-3 relative"
          >
            <button
              type="button"
              onClick={() => setDismissedCharLimitWarning(true)}
              className="absolute right-2 top-2 p-2 -m-1 text-red-300/90 hover:text-red-200 transition"
              aria-label="Dismiss character limit warning"
              title="Dismiss"
            >
              <X size={16} />
            </button>
            <svg className="w-5 h-5 text-red-400 flex-shrink-0 mt-0.5" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
            </svg>
            <div className="flex-1">
              <div className="font-medium text-red-400">Near suggested limit {formatInt(characterCount)}/{formatInt(characterLimit)} characters</div>
              <div className="text-sm text-zinc-400 mt-1">
                This is only a suggestion — you can keep typing, but very long chapters may reduce coherence.
              </div>
            </div>
            <div className="flex items-start gap-2 sm:ml-auto">
              <button
                onClick={addChapter}
                className="px-4 py-2 bg-red-600/20 hover:bg-red-600/30 text-red-300 rounded-lg text-sm font-medium transition whitespace-nowrap"
              >
                Add new chapter
              </button>
            </div>
          </motion.div>
        )}

        {/* Editor Area - Fixed height, never resizes */}
        <EditorViewport
          editorViewportRef={editorViewportRef}
          startedChapters={startedChapters}
          selectedChapterIndex={selectedChapterIndex}
          setStartedChapters={setStartedChapters}
          editorReady={editorReady}
          editorRef={editorRef}
          isTypewriting={isTypewriting}
          typewriterText={typewriterText}
          ghostRef={ghostRef}
          mobileEditorScrollbar={mobileEditorScrollbar}
          mobileEditorScrollbarTrackRef={mobileEditorScrollbarTrackRef}
          onMobileEditorScrollbarPointerDown={onMobileEditorScrollbarPointerDown}
          onMobileEditorScrollbarPointerMove={onMobileEditorScrollbarPointerMove}
          endMobileEditorScrollbarDrag={endMobileEditorScrollbarDrag}
        />

        {/* Bottom UI Stack - CTAs, Director, Choices (outside fixed editor) */}
            {(showDirector || hasUnsyncedEditsByChapter[selectedChapterIndex] || visibleStoryChoices.length > 0 || hasCachedStoryChoicesForSelectedChapter || (chapter && primaryCTADismissedById[chapter.id] !== true) || isGenerating) && (
              <div className="w-full shrink-0 bg-zinc-900 flex flex-col gap-2 max-sm:gap-0.5 px-3 max-sm:px-2 md:px-6 max-sm:pt-0 max-sm:pb-2 overflow-visible">
                {/* Director Mode */}
                {showDirector && (
                  <DirectorPanel
                    generatingDirector={generatingDirector}
                    directorSuggestions={directorSuggestions}
                    handleDirectorSuggestionClick={handleDirectorSuggestionClick}
                    chapter={chapter}
                    updateChapter={updateChapter}
                    handleCustomDirectorInput={handleCustomDirectorInput}
                  />
                )}

                {shouldShowDreaming && (
                  <div className="px-0 mb-0.5 relative">
                    <div className="text-right">
                      <div className="text-sm text-white italic opacity-80">
                        dreaming
                        <span className="ml-1 inline-flex items-center" aria-hidden>
                          <span className="dreaming-dot">.</span>
                          <span className="dreaming-dot delay-1">.</span>
                          <span className="dreaming-dot delay-2">.</span>
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Story Changed UI + Choices + CTA (only when director is inactive) */}
                {!showDirector && insertionPhase === 'idle' && (
                  <>
                    {/* Empty-state Primary CTA (when no choices, no unsynced edits, not dismissed) */}
                    {visibleStoryChoices.length === 0 && !updatingChoices && !hasUnsyncedEditsByChapter[selectedChapterIndex] && (hasCachedStoryChoicesForSelectedChapter || (chapter && primaryCTADismissedById[chapter.id] !== true)) && (
                      <div className="px-0 mb-0.5">
                        {(function() {
                          const isChapterOne = selectedChapterIndex === 0;
                          const isLaterChapter = selectedChapterIndex >= 1;
                          const committed = !!hasCommittedChapterByIndex[selectedChapterIndex];
                          
                          const showContinue = committed;
                          const showStart = !committed && isChapterOne;
                          const showBegin = !committed && isLaterChapter;

                          if (!showContinue && !showStart && !showBegin) return null;

                          const handleCTA = async () => {
                            if (!isTouchDevice && wasEditorFocusedRef.current) {
                              requestAnimationFrame(() => { try { editorRef.current?.commands.focus('end'); } catch (e) {} });
                            }
                            if (chapter) setPrimaryCTADismissedById((prev) => ({ ...prev, [chapter.id]: true }));
                            try {
                              setChapterStartedById((prev) => ({ ...prev, [selectedChapterIndex]: true }));
                              setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));
                            } catch (e) {}

                            // If cached choices exist for this chapter, explicitly hydrate and reveal them.
                            // (Still no render fallback; UI remains state-driven.)
                            try {
                              const cached = cachedStoryChoicesForSelectedChapter;
                              if (Array.isArray(cached) && cached.length > 0) {
                                try { storyChoicesSourceRef.current = 'cache'; } catch (e) {}
                                setStoryChoices(cached);
                                setStoryChoicesForIndex(selectedChapterIndex);
                                return;
                              }
                            } catch (e) {}
                            try { await handleGeneratePaths(latestContentRef.current); } catch (e) { console.error('CTA generation failed', e); }
                          };

                          return (
                            <button
                              className="group w-full flex items-center justify-between px-4 py-3 bg-zinc-700/50 hover:bg-zinc-700 rounded-full transition text-sm text-white"
                              style={{ fontFamily: "'Pangram', system-ui, -apple-system, sans-serif", fontWeight: 500 }}
                              onClick={handleCTA}
                            >
                              <span className="text-left">
                                {showContinue ? 'Continue this story?' : showStart ? 'Start your story?' : 'Begin this chapter?'}
                              </span>
                              <span className="ml-4">
                                <span className="w-10 h-10 rounded-full bg-[#e43662] shadow-[0_0_12px_rgba(228,54,98,0.6)] grid place-items-center hover:brightness-110 transition md:group-hover:shadow-[0_0_20px_rgba(228,54,98,0.9)] md:group-hover:ring-2 md:group-hover:ring-[#e43662]/35">
                                  <MousePointerClick size={18} strokeWidth={2.5} className="block text-white" />
                                </span>
                              </span>
                            </button>
                          );
                        })()}
                      </div>
                    )}

                    {/* Story changed CTA section - only mount when there are unsynced edits */}
                    {hasUnsyncedEditsByChapter[selectedChapterIndex] === true && !updatingChoices && (
                      <>
                        <div className="story-changed-warning relative z-10 px-0 mb-0.5 flex justify-end overflow-visible">
                          <div className="text-left w-full md:max-w-md max-sm:w-auto overflow-visible">
                            <div
                              role="button"
                              tabIndex={0}
                              onClick={async () => {
                                try {
                                  if (chapter) setPrimaryCTADismissedById((prev) => ({ ...prev, [chapter.id]: true }));
                                  setStoryChangeAcknowledgedById((prev) => ({ ...prev, [selectedChapterIndex]: true }));
                                  setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
                                  setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));
                                } catch (e) {}
                                await handleGeneratePaths(latestContentRef.current);
                              }}
                              onKeyDown={async (e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  try {
                                    if (chapter) setPrimaryCTADismissedById((prev) => ({ ...prev, [chapter.id]: true }));
                                    setStoryChangeAcknowledgedById((prev) => ({ ...prev, [selectedChapterIndex]: true }));
                                    setHasUnsyncedEditsByChapter((prev) => ({ ...prev, [selectedChapterIndex]: false }));
                                    setHasCommittedChapterByIndex((prev) => ({ ...prev, [selectedChapterIndex]: true }));
                                  } catch (e) {}
                                  await handleGeneratePaths(latestContentRef.current);
                                }
                              }}
                              className="group inline-flex items-center gap-2 max-sm:gap-1.5 px-3 max-sm:px-2.5 py-2 bg-transparent hover:bg-zinc-800/40 rounded-xl transition text-sm text-white cursor-pointer border-2 border-[#e43662]/50 hover:border-[#e43662]/80 overflow-visible"
                              style={{ fontFamily: "'Pangram', system-ui, -apple-system, sans-serif", fontWeight: 500 }}
                            >
                              <span className="text-left whitespace-nowrap">Your story has changes. Update choices?</span>
                              <span className="shrink-0 leading-none overflow-visible">
                                <span className="w-6 h-6 shrink-0 rounded-full bg-[#e43662] hover:brightness-110 grid place-items-center leading-none transition md:group-hover:shadow-[0_0_16px_rgba(228,54,98,0.9)] md:group-hover:ring-2 md:group-hover:ring-[#e43662]/35">
                                  <MousePointerClick size={13} strokeWidth={2.5} className="block text-white" />
                                </span>
                              </span>
                            </div>
                          </div>
                        </div>

                      </>
                    )}

                    {/* Choice cards section - only mount when there are choices and NO unsynced edits */}
                    {visibleStoryChoices.length > 0 && !updatingChoices && (
                      <ChoiceCards
                        visibleStoryChoices={visibleStoryChoices}
                        updatingChoices={updatingChoices}
                        handleInsertGeneratedText={handleInsertGeneratedText}
                        isTypewriting={isTypewriting}
                        isApplyingContentRef={isApplyingContentRef}
                        truncateByWords={truncateByWords}
                        isMobile={isMobile}
                        loading={loading}
                        generateBranchChoices={generateBranchChoices}
                        latestContentRef={latestContentRef}
                      />
                    )}

                  </>
                )}
              </div>
            )}

        {/* Toolbar - Follows CTAs naturally */}
        <Toolbar
          handleSave={handleSave}
          saving={saving}
          setShowChapterSettings={setShowChapterSettings}
          router={router}
          setShowToneModal={setShowToneModal}
          showDirector={showDirector}
          setShowDirector={setShowDirector}
          setShowBackups={setShowBackups}
          concludingChapter={concludingChapter}
          onToggleConcludingChapter={onToggleConcludingChapter}
          visibleStoryChoices={visibleStoryChoices}
          updatingChoices={updatingChoices}
          loading={loading}
          isTypewriting={isTypewriting}
          isApplyingContentRef={isApplyingContentRef}
          generateBranchChoices={generateBranchChoices}
          latestContentRef={latestContentRef}
        />

      {/* Modals */}

      {/* Generation Error Modal (choices) */}
      {generationOverlay && (
        String(generationOverlay.title || '').startsWith('Concluding chapter:') ? (
          <AnimatePresence>
            <motion.div
              key="generation-banner"
              initial={{ y: -72, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -72, opacity: 0 }}
              transition={{ duration: 0.26 }}
              className="fixed left-0 right-0 top-4 z-[120] flex items-start justify-center pointer-events-none"
            >
              <div className="pointer-events-auto bg-zinc-900 border border-white/10 rounded-md px-4 py-2 shadow-md">
                <div className="editor-prose-font text-sm text-white" style={{ fontWeight: 600 }}>
                  {String(generationOverlay.title || '')}
                </div>
              </div>
            </motion.div>
          </AnimatePresence>
        ) : (
          <div className="fixed inset-0 bg-black/60 z-[120] flex items-center justify-center p-4">
            <div className="relative w-full max-w-md bg-zinc-900 border border-white/10 rounded-xl p-4">
              <button
                type="button"
                aria-label="Close"
                onClick={() => {
                  try { setGenerationOverlay(null); } catch (e) {}
                }}
                className="absolute right-3 top-3 w-8 h-8 rounded-full bg-zinc-700/40 hover:bg-zinc-700 flex items-center justify-center transition"
              >
                <X size={18} strokeWidth={2} className="text-zinc-200" />
              </button>

              <div className="editor-prose-font text-base text-white pr-10" style={{ fontWeight: 600 }}>
                {String(generationOverlay.title || 'Generation failed')}
              </div>
              <div className="editor-prose-font text-sm text-zinc-200 mt-1 leading-snug">
                {String(generationOverlay.message || '')}
              </div>
            </div>
          </div>
        )
      )}
      
      {/* Character Editor Modal removed (now rendered inline inside Chapter Settings) */}

      {/* Backups Modal */}
      {showBackups && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[100] p-4">
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-zinc-800 rounded-xl p-6 max-w-2xl w-full max-h-[80vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-bold">Version History</h2>
              <button
                onClick={() => setShowBackups(false)}
                className="text-zinc-400 hover:text-white text-2xl flex-shrink-0"
                aria-label="Close backups panel"
              >
                ×
              </button>
            </div>
            <div className="space-y-3">
              {chapter.backups.map((backup, idx) => (
                <div key={idx} className="p-4 bg-zinc-900 rounded-lg border border-zinc-700">
                  <div className="text-sm text-zinc-400 mb-2">
                    {new Date(backup.timestamp).toLocaleString()}
                  </div>
                  <div className="text-zinc-300 line-clamp-3 mb-3">{backup.text.replace(/<[^>]*>/g, '')}</div>
                  <button
                    onClick={() => {
                      if (editorRef.current) {
                          try { isApplyingContentRef.current = true; } catch (e) {}
                          try { isProgrammaticUpdateRef.current = true; } catch (e) {}
                          try { updateEditorStability(); } catch (e) {}
                          try { editorRef.current.commands.setContent(backup.text); } catch (e) {}
                          queueMicrotaskSafe(() => {
                            try { isProgrammaticUpdateRef.current = false; } catch (e) {}
                            try { isApplyingContentRef.current = false; } catch (e) {}
                            try { captureLastGenerationAnchor(selectedChapterIndex); } catch (e) {}
                            try { updateEditorStability(); } catch (e) {}
                          });
                          latestContentRef.current = backup.text;
                          try { hasAppliedInitialContentRef.current = true; } catch (e) {}
                          // Restore backup into editor and persist via debounced persistence — do not directly write storyText
                          try { typingChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
                          try { debouncedChapterIndexRef.current = selectedChapterIndex; } catch (e) {}
                          try { debouncedChapterIdRef.current = chaptersRef.current?.[selectedChapterIndex]?.id ?? null; } catch (e) {}
                          setDebouncedContent(backup.text);
                          setHasStoryChanged(false); // Clear dirty state when restoring
                          setShowBackups(false);
                        }
                    }}
                    className="text-[#e43662] hover:opacity-80 text-sm font-medium"
                  >
                    Restore this version
                  </button>
                </div>
              ))}
              {chapter.backups.length === 0 && (
                <div className="text-zinc-400 text-center py-8">No backup versions yet</div>
              )}
            </div>
          </motion.div>
        </div>
      )}

      

      {/* Confirm Delete Chapter Modal */}
      {showConfirmDelete && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[100] p-4">
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-zinc-800 rounded-xl p-6 max-w-md w-full"
          >
            <h2 className="text-2xl font-bold mb-4">Delete Chapter</h2>
            <p className="text-zinc-300 mb-6">
              Are you sure you want to delete "{chapter.title}"? This action cannot be undone.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowConfirmDelete(false)}
                className="flex-1 bg-zinc-700 hover:bg-zinc-600 text-white px-4 py-3 rounded-lg transition font-medium"
              >
                Cancel
              </button>
              <button
                onClick={deleteChapter}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white px-4 py-3 rounded-lg transition font-medium"
              >
                Delete
              </button>
            </div>
          </motion.div>
        </div>
      )}

      {/* Confirm Delete Character Modal */}
      {showConfirmDeleteChar && charToDelete !== null && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[100] p-4">
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-zinc-800 rounded-xl p-6 max-w-md w-full"
          >
            <h2 className="text-2xl font-bold mb-4">Delete Character</h2>
            <p className="text-zinc-300 mb-6">
              Are you sure you want to delete "{globalCharacters[charToDelete]?.name || 'this character'}"?
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  setShowConfirmDeleteChar(false);
                  setCharToDelete(null);
                }}
                className="flex-1 bg-zinc-700 hover:bg-zinc-600 text-white px-4 py-3 rounded-lg transition font-medium"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  const charName = globalCharacters[charToDelete]?.name;
                  const updated = globalCharacters.filter((_, i) => i !== charToDelete);
                  setGlobalCharacters(updated);
                  schedulePersist(updated);
                  if (expandedCharacter === charToDelete) setExpandedCharacter(null);
                  setShowConfirmDeleteChar(false);
                  setCharToDelete(null);
                }}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white px-4 py-3 rounded-lg transition font-medium"
              >
                Delete
              </button>
            </div>
          </motion.div>
        </div>
      )}

      {/* Tone Modal - Fixed Overlay */}
      {showToneModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-[100] p-4">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className="bg-zinc-800 rounded-xl p-6 max-w-md w-full max-h-[80vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h3 className="text-xl font-bold mb-1">Set Tone</h3>
                <p className="text-sm text-zinc-400">Choose a tone for this chapter</p>
              </div>
              <button
                onClick={() => setShowToneModal(false)}
                className="text-zinc-400 hover:text-white text-2xl flex-shrink-0"
                aria-label="Close tone panel"
              >
                ×
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 mb-4">
              {['Dramatic', 'Humorous', 'Dark', 'Romantic', 'Mysterious', 'Action-Packed'].map((tone) => (
                <button
                  key={tone}
                  onClick={() => {
                    updateChapter({ tone });
                    setShowToneModal(false);
                  }}
                  className={`px-3 py-2 text-sm rounded-lg transition ${
                      chapter.tone === tone
                        ? 'bg-[#e43662] text-white'
                        : 'bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
                    }`}
                >
                  {tone}
                </button>
              ))}
            </div>

            <div className="mb-4">
              <label className="block text-zinc-300 text-sm mb-2">Custom Tone</label>
              <input
                className="w-full bg-zinc-900 text-white p-2 rounded-lg border border-zinc-700 focus:border-[#e43662] focus:outline-none text-sm"
                placeholder="Enter custom tone..."
                value={chapter.tone && !['Dramatic', 'Humorous', 'Dark', 'Romantic', 'Mysterious', 'Action-Packed'].includes(chapter.tone) ? chapter.tone : ''}
                onChange={(e) => updateChapter({ tone: e.target.value })}
              />
            </div>

            <button
              onClick={() => setShowToneModal(false)}
              className="w-full bg-[#e43662] hover:brightness-110 text-white px-4 py-2 rounded-lg transition font-semibold text-sm"
            >
              Done
            </button>
          </motion.div>
        </div>
      )}

      <style jsx global>{`
        /* Allow the editor inner viewport to control scrolling only when content overflows */
        .ProseMirror {
          min-height: 0 !important;
        }

        /* Editor UI typography: apply Stratos to UI elements only */
        .editor-ui {
          font-family: 'stratos-regular', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial;
          letter-spacing: 0.01em;
          /* Make the editor shell visually blend into the page on desktop */
          background: transparent !important;
          border: none !important;
          box-shadow: none !important;
          padding: 0; /* padding moved to outer container */
        }

        /* Subtle focus surface for mobile and when editor is focused */
        .editor-ui:focus-within {
          background: rgba(63,63,70,0.45);
          border-radius: 12px;
          border: 1px solid rgba(228,54,98,0.08);
          backdrop-filter: blur(6px) saturate(1.05);
        }

        /* TipTap editor typography — locked */
        .editor-ui .ProseMirror {
          font-family: "Stratos", system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
        }

        /* Slightly increase tracking for small UI labels and make headings medium weight */
        .editor-ui label,
        .editor-ui .text-xs,
        .editor-ui .text-sm {
          letter-spacing: 0.02em;
        }

        .editor-ui h1,
        .editor-ui h2,
        .editor-ui h3,
        .editor-ui .chapter-title {
          font-weight: 600;
        }

        /* Mobile: provide a gentle padded surface when focused for touch friendliness */
        @media (max-width: 640px) {
          .editor-ui:focus-within {
            background: rgba(17,24,39,0.75);
            border: 1px solid rgba(255,255,255,0.04);
          }
          .editor-ui {
            border-radius: 12px;
            padding: 0.75rem; /* small inner padding on mobile to avoid edge collisions */
          }
        }

        /* Dreaming dots animation (used by inline loading indicator) */
        .dreaming-dot { display:inline-block; opacity:0; animation:dp 1s infinite; margin-left:0.06rem; }
        .dreaming-dot.delay-1 { animation-delay:0.15s; }
        .dreaming-dot.delay-2 { animation-delay:0.3s; }
        @keyframes dp { 0% { opacity: 0; } 50% { opacity: 0.9; } 100% { opacity: 0; } }

        /* Mobile-only: hide horizontal scrollbar for choice cards while keeping horizontal scrolling. */
        @media (max-width: 640px) {
          .choice-cards-scroll::-webkit-scrollbar { display: none; }
          .choice-cards-scroll { -ms-overflow-style: none; scrollbar-width: none; }
        }
      `}</style>
      </div>
    </div>
  );
}
