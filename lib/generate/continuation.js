// lib/generate/continuation.js
// Pure creative continuation generator.
//
// This module generates short continuation prose starting at the cursor.
// It does NOT perform sentence finishing/repair; that orchestration lives in finisher.js.

import { findPlaceholderTemplateIssue } from '../../utils/placeholderGuard.js';
import { CURSOR_STATES, resolveCursorState } from './cursorPolicy.js';

function stableHash32(input) {
  // Small deterministic 32-bit hash (FNV-1a-ish).
  const s = String(input ?? '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // Convert to signed 32-bit.
  return h | 0;
}

function clampNumber(n, min, max) {
  const x = Number(n);
  if (!Number.isFinite(x)) return min;
  return Math.max(min, Math.min(max, x));
}

function envBool(name, defaultValue = false) {
  const raw = process.env ? process.env[name] : undefined;
  if (raw == null || raw === '') return !!defaultValue;
  const v = String(raw).trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
  return !!defaultValue;
}

function escapeRegex(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCharacterAliasIndex(ctx) {
  const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
  const canonNames = chars
    .map((c) => String(c?.name || '').trim())
    .filter(Boolean);

  // Add first-name aliases when they are unique across the cast.
  const firstNameCounts = new Map();
  const firstNames = canonNames
    .map((n) => String(n).split(/\s+/).filter(Boolean)[0] || '')
    .map((n) => n.trim())
    .filter((n) => n.length >= 3);
  for (const fn of firstNames) firstNameCounts.set(fn.toLowerCase(), (firstNameCounts.get(fn.toLowerCase()) || 0) + 1);

  const index = canonNames.map((canon) => {
    const aliases = new Set();
    aliases.add(canon);
    const first = String(canon).split(/\s+/).filter(Boolean)[0] || '';
    if (first && first.length >= 3 && (firstNameCounts.get(first.toLowerCase()) || 0) === 1) {
      aliases.add(first);
    }
    return { canon, aliases: [...aliases] };
  });

  return index;
}

function inferAllowedSceneCharactersFromTail(tailText, ctx) {
  const tail = String(tailText || '');
  const idx = buildCharacterAliasIndex(ctx);
  const allowed = new Set();
  if (!tail.trim() || idx.length === 0) return allowed;

  for (const entry of idx) {
    const { canon, aliases } = entry;
    for (const a of aliases) {
      const name = String(a || '').trim();
      if (!name) continue;
      // Word-boundary match; allow apostrophe possessives.
      const re = new RegExp(`\\b${escapeRegex(name)}(?:\\b|['’])`, 'i');
      if (re.test(tail)) {
        allowed.add(canon);
        break;
      }
    }
  }
  return allowed;
}

function mentionedCharactersInText(candidateText, ctx) {
  const text = String(candidateText || '');
  const idx = buildCharacterAliasIndex(ctx);
  const mentioned = new Set();
  if (!text.trim() || idx.length === 0) return mentioned;

  for (const entry of idx) {
    const { canon, aliases } = entry;
    for (const a of aliases) {
      const name = String(a || '').trim();
      if (!name) continue;
      const re = new RegExp(`\\b${escapeRegex(name)}(?:\\b|['’])`, 'i');
      if (re.test(text)) {
        mentioned.add(canon);
        break;
      }
    }
  }
  return mentioned;
}

function hasExplicitTransitionCue(text) {
  const s = String(text || '').toLowerCase();
  if (!s) return false;
  // Conservative cues that indicate a continuation is intentionally shifting time/location/POV.
  if (/\b(meanwhile|later|afterward|afterwards|an\s+hour\s+later|the\s+next\s+day|that\s+night|the\s+following\s+morning)\b/.test(s)) return true;
  if (/\b(back\s+at|back\s+in)\b/.test(s)) return true;
  if (/\b(across\s+(?:campus|town|the\s+room)|outside|down\s+the\s+hall)\b/.test(s)) return true;
  if (/\b(phone\s+(?:buzzed|rang|vibrated)|his\s+phone|her\s+phone|their\s+phone|a\s+text|a\s+message)\b/.test(s)) return true;
  if (/\b(door(?:bell)?\s+(?:rang|buzzed)|someone\s+(?:knocked|arrived)|the\s+door\s+opened)\b/.test(s)) return true;
  return false;
}

function endsWithSceneBreakMarker(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;
  const lastLine = (s.split(/\n/).reverse().find((line) => String(line || '').trim()) || '').trim();
  return /^(?:\*{3,}|-{3,})$/.test(lastLine);
}

function tempFromSeed({ seed, minTemp, maxTemp, steps, tag }) {
  const min = Number.isFinite(Number(minTemp)) ? Number(minTemp) : 0.8;
  const max = Number.isFinite(Number(maxTemp)) ? Number(maxTemp) : Math.max(min, 1.0);
  const s = Math.max(2, Math.floor(Number(steps) || 9));
  const h = Math.abs(stableHash32(`${String(seed ?? '')}|${String(tag ?? '')}|temp`));
  const idx = h % s; // 0..s-1
  const t = s <= 1 ? 0 : idx / (s - 1);
  return min + (max - min) * t;
}

function buildContinuationCursorContext(text, ctx = null, deps = {}) {
  const left = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  const detectInsideDialogueAtCursor = deps.detectInsideDialogueAtCursor;
  const isCursorCompleteText = deps.isCursorCompleteText;

  if (!left) {
    return {
      text: left,
      startedInsideOpenDialogue: false,
      insideDialogue: false,
      isMidWord: false,
      isComplete: true,
      state: CURSOR_STATES.COMPLETE,
    };
  }

  const startedInsideOpenDialogue = typeof detectInsideDialogueAtCursor === 'function'
    ? detectInsideDialogueAtCursor(left)
    : false;
  const cursorCharsIndicateMidWord =
    /[A-Za-z0-9]/.test(String(ctx?.cursorPrevChar || '')) && /[A-Za-z0-9]/.test(String(ctx?.cursorNextChar || ''));
  const isMidWord = ctx?.isMidWord === true || cursorCharsIndicateMidWord;
  const isComplete = typeof isCursorCompleteText === 'function' ? isCursorCompleteText(left) : false;
  const state = resolveCursorState({
    isComplete,
    isMidWord,
    bareSpeakerAtCursor: null,
    danglingDialogueAttribution: false,
    resumingDialogueAfterAttribution: false,
    insideDialogue: startedInsideOpenDialogue,
  });

  return {
    text: left,
    startedInsideOpenDialogue,
    insideDialogue: startedInsideOpenDialogue,
    isMidWord,
    isComplete,
    state,
  };
}

export async function generateContinuation({ textSoFar, ctx, debug = false, deps, maxSentences = 4 } = {}) {
  const d = deps && typeof deps === 'object' ? deps : {};

  const {
    MODELS,
    envInt,
    envFloat,
    detectInsideDialogueAtCursor,
    countParagraphsSoft,
    words,
    shouldApplyHouseProseRules,
    hermesCreativeSystem,
    buildContextBlock,
    buildSealedPrompt,
    tailWindow,
    compactTail,
    generateTexts,
    normalizeInlineWhitespacePreserveLeading,
    validateNoMarkdownOrRoleplay,
    looksLikePromptLeakOrCard,
    hasThirdPersonPovViolation,
    validateOrRepairEndsCleanly,
    startsWithSameLastWord,
    startsByRepeatingTailWords,
    countSentencesSoft,
    briefOneLine,
    normalizeForWordCompare,
    firstSentence,
    lastSentence,
    truncateToMaxSentences,
    normalizeCursorInsertion,
    repairDialogueResumeAfterAttribution,
    ensureSentenceStartCapitalization,
    isCursorCompleteText,
  } = d;

  const req = (name, v) => {
    if (!v) throw new Error(`generateContinuation missing dependency: ${name}`);
    return v;
  };

  req('MODELS', MODELS);
  req('envInt', envInt);
  req('envFloat', envFloat);
  req('detectInsideDialogueAtCursor', detectInsideDialogueAtCursor);
  req('countParagraphsSoft', countParagraphsSoft);
  req('words', words);
  req('shouldApplyHouseProseRules', shouldApplyHouseProseRules);
  req('hermesCreativeSystem', hermesCreativeSystem);
  req('buildContextBlock', buildContextBlock);
  req('buildSealedPrompt', buildSealedPrompt);
  req('tailWindow', tailWindow);
  req('compactTail', compactTail);
  req('generateTexts', generateTexts);
  req('normalizeInlineWhitespacePreserveLeading', normalizeInlineWhitespacePreserveLeading);
  req('validateNoMarkdownOrRoleplay', validateNoMarkdownOrRoleplay);
  req('looksLikePromptLeakOrCard', looksLikePromptLeakOrCard);
  req('hasThirdPersonPovViolation', hasThirdPersonPovViolation);
  req('validateOrRepairEndsCleanly', validateOrRepairEndsCleanly);
  req('startsWithSameLastWord', startsWithSameLastWord);
  req('startsByRepeatingTailWords', startsByRepeatingTailWords);
  req('countSentencesSoft', countSentencesSoft);
  req('briefOneLine', briefOneLine);
  req('normalizeForWordCompare', normalizeForWordCompare);
  req('firstSentence', firstSentence);
  req('lastSentence', lastSentence);
  req('truncateToMaxSentences', truncateToMaxSentences);
  req('normalizeCursorInsertion', normalizeCursorInsertion);
  req('repairDialogueResumeAfterAttribution', repairDialogueResumeAfterAttribution);
  req('ensureSentenceStartCapitalization', ensureSentenceStartCapitalization);
  req('isCursorCompleteText', isCursorCompleteText);

  const hardMaxSentences = clampNumber(maxSentences, 1, 6);
  const lengthRule = (() => {
    if (hardMaxSentences <= 1) return 'Write 1 sentence (hard max 1).';
    if (hardMaxSentences === 2) return 'Write 1–2 sentences (hard max 2).';
    return `Write 2–${hardMaxSentences} sentences (hard max ${hardMaxSentences}).`;
  })();

  const autoParagraphBreakAfterSentences = (text, afterSentences = 3) => {
    let s = String(text || '');
    if (!s.trim()) return s;

    // Canonicalize blank lines so the editor reliably sees real paragraph breaks.
    // (TipTap insertion splits on consecutive newlines; "\n \n" would otherwise collapse.)
    s = s.replace(/\r\n/g, '\n');
    s = s.replace(/\n[\t \u00A0]*\n/g, '\n\n');
    s = s.replace(/\n{3,}/g, '\n\n');

    const quoteDepthAt = (t, initialDepth = 0) => {
      const str = String(t || '');
      let depth = Math.max(0, Math.floor(Number(initialDepth) || 0));
      let ok = true;
      for (const ch of str) {
        if (ch === '“') {
          depth += 1;
          continue;
        }
        if (ch === '”') {
          if (depth > 0) depth -= 1;
          else ok = false;
          continue;
        }
        if (ch === '"') {
          depth = depth ? depth - 1 : depth + 1;
          continue;
        }
      }
      return { ok, depth };
    };

    // Avoid inserting a paragraph break inside an open quote. This prevents
    // “dialogue with no closing quote” at the end of the first paragraph when
    // the closing quote appears later in the continuation.
    const initialQuoteDepth = startedInsideOpenDialogue ? 1 : 0;
    const target = Math.max(1, Math.floor(Number(afterSentences) || 1));

    const trySplitOnce = (segment, targetSentences, initialDepth) => {
      const seg = String(segment || '');
      if (!seg.trim()) return null;

      const n = Math.max(1, Math.floor(Number(targetSentences) || 1));
      const maxTry = 6;

      const sentenceCountsToTry = [];
      for (let k = n; k >= 1; k--) sentenceCountsToTry.push(k);
      for (let k = n + 1; k <= maxTry; k++) sentenceCountsToTry.push(k);

      for (const k of sentenceCountsToTry) {
        const head = truncateToMaxSentences(seg, k);
        if (!head) continue;

        const restRaw = seg.slice(head.length);
        const rest = restRaw.replace(/^[\s\u200B\u200C\u200D]+/, '');
        if (!rest.trim()) continue;

        const q = quoteDepthAt(head, initialDepth);
        if (!q.ok || q.depth !== 0) continue;

        return { head, rest };
      }

      return null;
    };

    // Enforce paragraph breaks per paragraph: if any paragraph exceeds the
    // target sentence count, insert a safe blank line at a sentence boundary.
    const paras = s.split(/\n\s*\n/);
    const outParas = [];
    let depth = initialQuoteDepth;

    for (const p of paras) {
      let seg = String(p || '');
      if (!seg.trim()) continue;

      let safety = 0;
      while (countSentencesSoft(seg) > target && safety++ < 4) {
        const split = trySplitOnce(seg, target, depth);
        if (!split) break;
        outParas.push(split.head);
        seg = split.rest;
        depth = 0;
      }

      outParas.push(seg);

      const qEnd = quoteDepthAt(seg, depth);
      depth = qEnd.ok ? qEnd.depth : depth;
    }

    const joined = outParas.join('\n\n');
    return joined.trim() ? joined : s;
  };

  const hasOpenQuoteAcrossParagraphBreaks = (text, initialDepth = 0) => {
    const s = String(text || '');
    if (!/\n\s*\n/.test(s)) return false;

    const paras = s.split(/\n\s*\n/);
    let depth = Math.max(0, Math.floor(Number(initialDepth) || 0));

    for (let i = 0; i < paras.length - 1; i++) {
      const p = String(paras[i] || '');
      // Scan paragraph to update quote depth.
      for (const ch of p) {
        if (ch === '“') {
          depth += 1;
          continue;
        }
        if (ch === '”') {
          if (depth > 0) depth -= 1;
          continue;
        }
        if (ch === '"') {
          depth = depth ? depth - 1 : depth + 1;
          continue;
        }
      }

      if (depth !== 0) return true;
    }

    return false;
  };

  const cursor = buildContinuationCursorContext(textSoFar, ctx, {
    detectInsideDialogueAtCursor,
    isCursorCompleteText,
  });
  const startedInsideOpenDialogue = cursor.startedInsideOpenDialogue;
  const isEmptySoFar = !String(textSoFar || '').trim();
  const sceneBreakMode = endsWithSceneBreakMarker(textSoFar);
  const cursorNeedsRepairAtStart = !isEmptySoFar && cursor.state !== CURSOR_STATES.COMPLETE;

  const rawMode = ctx?.rawOutput === true;

  // Scene-cast enforcement (generic): infer which known characters are present in the recent text,
  // then reject continuations that name other cast members unless they explicitly transition.
  // Disabled for empty/chapter-opening continuations.
  const sceneCastEnforced = !sceneBreakMode && envBool('CONTINUATION_ENFORCE_SCENE_CAST', true);
  const sceneCastAllowTransitions = envBool('CONTINUATION_SCENE_CAST_ALLOW_TRANSITIONS', true);
  const sceneCastWindowChars = envInt('CONTINUATION_SCENE_CAST_WINDOW_CHARS', 5200, { min: 1200, max: 20000 });
  const sceneTailForCast = (!isEmptySoFar && sceneCastEnforced)
    ? tailWindow(textSoFar, sceneCastWindowChars)
    : '';
  const hasExplicitPresentList = ctx?.presentCharactersProvided === true;
  const explicitPresentNames = (() => {
    try {
      if (!hasExplicitPresentList) return new Set();
      const list = Array.isArray(ctx?.presentCharacters) ? ctx.presentCharacters : [];
      return new Set(list.map((c) => String(c?.name || '').trim()).filter(Boolean));
    } catch {
      return new Set();
    }
  })();
  const allowedSceneCharacters = (!isEmptySoFar && sceneCastEnforced)
    ? (hasExplicitPresentList ? explicitPresentNames : inferAllowedSceneCharactersFromTail(sceneTailForCast, ctx))
    : new Set();
  const sceneCastInstruction = (() => {
    if (isEmptySoFar || !sceneCastEnforced) return '';
    const allowed = [...allowedSceneCharacters].filter(Boolean).slice(0, 10);
    if (allowed.length > 0) {
      const prefix = hasExplicitPresentList ? 'Scene cast (explicit):' : 'Scene cast (inferred from recent text):';
      return `${prefix} Only name these characters: ${allowed.join(', ')}. Do not name other listed characters unless you include an explicit transition beat on-page (phone/message/arrival or clear POV/location jump).`;
    }
    if (hasExplicitPresentList) {
      return 'Scene cast (explicit): No characters are established as physically present right now. Avoid introducing or naming any character unless you explicitly write their entrance or remote communication.';
    }
    return '';
  })();


  const openingPhaseParagraphs = envInt('OPENING_PHASE_PARAGRAPHS', 1, { min: 0, max: 6 });
  const paragraphsSoFar = countParagraphsSoft(textSoFar);
  const openingPhaseByParagraphs = openingPhaseParagraphs > 0 && paragraphsSoFar > 0 && paragraphsSoFar <= openingPhaseParagraphs;
  const openingPhaseWords = envInt('OPENING_PHASE_WORDS', 180, { min: 0, max: 1200 });
  const wordsSoFar = words(textSoFar).length;
  const openingPhaseByWords = openingPhaseWords > 0 && wordsSoFar > 0 && wordsSoFar <= openingPhaseWords;
  const openingPhase = openingPhaseByParagraphs || openingPhaseByWords;
  const concludingChapter = ctx?.concludingChapter === true;

  const applyHouseProseRules = shouldApplyHouseProseRules(ctx);


  const system = hermesCreativeSystem({ isAdultContent: ctx.isAdultContent });
  const contextBlock = buildContextBlock(ctx);
  const placeholderAllowText = `${String(textSoFar || '')}\n${String(contextBlock || '')}`;

  // Raw/debug mode: single upstream call, no filtering, no retries, no truncation.
  // Intended only for inspecting model behavior.
  if (rawMode) {
    const instructionLines = [
      sceneCastInstruction,
      startedInsideOpenDialogue
        ? 'You are inside an open quote in TEXT SO FAR. Continue the SAME speaker first. Quote closure is optional.'
        : 'Continue from the cursor.',
      'Raw mode: do not force a clean cutoff; return whatever you write.',
      'Return plain text only.',
    ].filter(Boolean);

    const user = buildSealedPrompt({
      contextBlock,
      instructionLines,
      textLabel: 'TEXT SO FAR',
      text: tailWindow(textSoFar, envInt('CONTINUATION_CONTEXT_WINDOW_CHARS', 5200, { min: 1200, max: 20000 })),
    });

    const max_tokens = envInt('CONTINUATION_RAW_MAX_TOKENS', 520, { min: 64, max: 2000 });
    const timeoutMs = envInt('UPSTREAM_TIMEOUT_MS', 45000, { min: 5000, max: 120000 });
    const resp = await generateTexts({
      model: MODELS.CREATIVE,
      system,
      user,
      temperature: envFloat('CONTINUATION_RAW_TEMP', 0.9, { min: 0.0, max: 1.2 }),
      top_p: 0.99,
      max_tokens,
      n: 1,
      timeoutMs,
      meta: { tag: 'continuation-raw', route: String(ctx?.requestTag || ''), mode: 'generateContinuation:raw' },
      allowNCandidateFallbackCalls: false,
    });
    if (!resp.ok) return { ok: false, status: resp.status, error: resp.error };

    const rawText = String(resp.texts?.[0] || '').trimEnd();
    return {
      ok: true,
      status: 200,
      text: rawText,
      modelUsed: MODELS.CREATIVE,
      requestMetrics: resp.requestMetrics || null,
      ...(debug
        ? {
            debug: {
              rawOutput: true,
              startedInsideOpenDialogue,
              rawCandidate: rawText,
              tail: compactTail(textSoFar, 240),
            },
          }
        : {}),
    };
  }

  // Opening pacing should apply regardless of writing style (including Custom).
  // Custom style can affect voice/prose, but we still want to prevent immediate
  // action spikes or “jumping to the peak” in the first beat.
  const openingPacingRule = (openingPhase || isEmptySoFar)
    ? [
        'OPENING PACING (all styles): Ease in before any major action, confrontation, or twist.',
        'Begin with grounded micro-beats: a small action, a physical reaction, a concrete observation, or an internal decision.',
        'Do not jump straight to the climax; earn escalation step-by-step on-page.',
        'Do not introduce a sudden new major character or scene jump in this short continuation unless TEXT SO FAR already forces it.',
      ].join(' ')
    : '';

  const baselineProseRule = applyHouseProseRules
    ? (
        (openingPhase || isEmptySoFar)
          ? [
              'OPENING PACING (Default style): Ease in before any major action.',
              'Begin with grounded micro-beats: a small action, a physical reaction, a concrete observation, or an internal decision.',
              'Allow up to two concrete sensory/setting details if they anchor the scene; avoid generic ambience clichés unless already established.',
              'Do not introduce a sudden confrontation, twist, or new major character in this short continuation unless TEXT SO FAR already forces it.',
              'Keep language plain and specific; avoid metaphor stacks and adjective strings.',
            ].join(' ')
          : [
              'Default style pacing: Prefer concrete interaction over slow scenic table-setting.',
              'Avoid summary restatements; move the beat forward with a micro-action or micro-reaction.',
              'Keep language plain and specific; avoid metaphor stacks and adjective strings.',
            ].join(' ')
      )
    : '';

  const concludingChapterRule = concludingChapter
    ? [
        'CONCLUDE CHAPTER MODE: Guide the scene toward closure rather than expansion.',
        'Prioritize wrap-up beats: a settling action, a final line, a small decision, a closing image, or a temporary emotional landing.',
        'Do NOT introduce new major beats, fresh mysteries, new named characters, location jumps, or escalation that obviously belongs to the next chapter.',
        'Resolve or soften the immediate tension on-page and end with a sense of chapter-end pause.',
      ].join(' ')
    : '';

  const baseInstructionLines = [
    'Continue the story naturally from the cursor.',
    sceneBreakMode
      ? 'SCENE BREAK: TEXT SO FAR ends with a scene-break marker (*** or ---). Treat it as an intentional time/scene transition. Do not repeat the marker. Begin after the break with a fresh paragraph.'
      : '',
    'Scene grounding rule: Make the physical setting concrete (not just “the room”). If the context block includes a specific Location/Scene, honor it; otherwise choose a specific plausible location type (e.g., bedroom, lecture hall, office, café, corridor, car interior) and imply it via 1–2 concrete objects/architecture cues within the first 1–2 sentences. Do not label it; just write prose.',
    'Do not repeat the last line or restate the setting as a summary.',
    'Character rule: The Characters list is a reference/world bible, not a cue to introduce everyone. Only bring in a new named character if you first establish an explicit transition beat on-page (e.g., a phone call/message, someone arrives at the door, or a clear POV/location jump). Otherwise, keep the beat with characters already present in TEXT SO FAR.',
    sceneCastInstruction,
    sceneBreakMode
      ? 'Continuity rule: The scene-break marker is the explicit transition beat. You may move to the next moment, but keep POV/story logic coherent and avoid jumping all the way to an unexplained outcome.'
      : 'Continuity rule: Keep time/place/POV continuous. Do not skip ahead to outcomes (music roaring, the party in full swing, chaos already happening) unless you first establish an explicit on-page transition beat (e.g., “an hour later,” “by dusk,” “when the doorbell started,” “his phone buzzed,” “someone arrived”) and then earn the escalation step-by-step.',
    'Physical continuity rule: Do not jump over obvious small actions between beats. If TEXT SO FAR ends as characters leave, approach a vehicle, reach a door, grab an item, sit/stand, or prepare to move, begin with the immediate bridging action before showing the result (for example: stepping outside, crossing to the bike, mounting up, starting the engine).',
    startedInsideOpenDialogue
      ? 'Dialogue rule: You are inside an open quote in TEXT SO FAR. Continue the same speaker first and close the quote before you stop.'
      : 'Dialogue rule: If you open dialogue quotes (" or “), close them before you stop. Do not end the response inside dialogue.',
    concludingChapterRule,
    openingPacingRule,
    applyHouseProseRules && !(openingPhase || isEmptySoFar)
      ? 'Start with a concrete beat (micro-action or micro-reaction).'
      : '',
    baselineProseRule,
    'Use short paragraphs separated by blank lines. Insert a paragraph break at least every 2–3 sentences or when the beat shifts.',
    isEmptySoFar
      ? 'Chapter opening: Start in-scene and keep the pacing grounded. Begin with a small, concrete beat rather than a sudden action spike.'
      : '',
    (applyHouseProseRules && openingPhase && !isEmptySoFar)
      ? `Opening phase: Keep pacing grounded. Prefer micro-reaction and concrete spatial beats before any major action. Avoid generic ambience clichés (buzzing lights/humming vents/dripping pipes) unless already established in TEXT SO FAR.`
      : '',
    concludingChapter ? `Write 1-${Math.min(3, hardMaxSentences)} sentences.` : lengthRule,
    `Hard length rule: Do not exceed ${hardMaxSentences} sentences.`,
    'Return plain text only.',
  ].filter(Boolean);

  const retryLengthRule = `On retry: previous attempt was too long. Maximum ${hardMaxSentences} sentences total; stop immediately after the ${hardMaxSentences}${hardMaxSentences === 1 ? 'st' : hardMaxSentences === 2 ? 'nd' : hardMaxSentences === 3 ? 'rd' : 'th'} sentence terminator.`;

  const baseUser = buildSealedPrompt({
    contextBlock,
    instructionLines: baseInstructionLines,
    textLabel: 'TEXT SO FAR',
    text: tailWindow(textSoFar, envInt('CREATIVE_CONTEXT_WINDOW_CHARS', 4800, { min: 1800, max: 16000 })),
  });

  const baseMaxTokens = envInt('CREATIVE_CONTINUATION_MAX_TOKENS', 420, { min: 220, max: 1600 });
  const maxTokens = baseMaxTokens;

  // Temperature: variable but clamped to 0.5–1.0.
  // Deterministic jitter avoids “fixed temp” behaviour while keeping runs repeatable
  // for the same input.
  // Creative temperature is dynamic (seeded across steps) but clamped.
  // Default range: 0.3–0.9 (midpoint 0.6).
  const tempMin = envFloat('CREATIVE_TEMP_MIN', 0.3, { min: 0.3, max: 0.9 });
  const tempMax = envFloat('CREATIVE_TEMP_MAX', 0.9, { min: tempMin, max: 0.9 });
  const tempSteps = envInt('CREATIVE_TEMP_STEPS', 9, { min: 2, max: 50 });
  const tempSeed = [
    String(ctx?.requestTag || ''),
    String(ctx?.title || ''),
    String(ctx?.tone || ''),
    // Keep it small-ish but sensitive to cursor state.
    String(textSoFar || '').slice(-900),
  ].filter(Boolean).join('|');
  const temperatureBase = tempFromSeed({ seed: tempSeed, minTemp: tempMin, maxTemp: tempMax, steps: tempSteps, tag: 'creative' });
  const temperature = clampNumber(temperatureBase, tempMin, tempMax);
  const continuationTempAdaptiveEnabled = envBool('CREATIVE_CONTINUATION_TEMP_ADAPTIVE', true);
  const continuationTempAdaptiveStep = envFloat('CREATIVE_CONTINUATION_TEMP_ADAPTIVE_STEP', 0.14, { min: 0, max: 0.35 });
  const tempMid = (tempMin + tempMax) / 2;
  const tempAdaptiveDir = temperature < tempMid ? 1 : -1;
  const baseN = envInt('CREATIVE_N', 2, { min: 1, max: 8 });
  const retryN = envInt('CREATIVE_N_RETRY', 3, { min: 1, max: 8 });
  const povThirdPerson = ctx?.povThirdPerson === true;

  // When debug=1, capture upstream OpenRouter raw message.content (before any
  // local sanitize/normalize) so we can compare raw vs trimmed/sanitized later.
  const openrouterRawDebug = debug ? [] : null;

  const debugInfo = debug
    ? {
        cursorState: cursor.state,
        startedInsideOpenDialogue,
        tail: compactTail(textSoFar, 200),
        max_tokens: maxTokens,
        baseTemperature: temperature,
        attempts: [],
      }
    : null;

  if (debugInfo && openrouterRawDebug) {
    debugInfo.raw = { openrouter: openrouterRawDebug };
  }

  let priorAttempt0 = '';
  let bestTooLong = '';
  let bestEffortContinuation = '';
  let bestEffortReason = '';
  let lastModelUsed = null;
  let lastRequestMetrics = null;

  const rememberBestEffortContinuation = (candidateText, reason) => {
    if (bestEffortContinuation) return;
    let cand = normalizeInlineWhitespacePreserveLeading(String(candidateText || ''), { startedInsideOpenDialogue });
    if (!cand.trim()) return;
    if (looksLikePromptLeakOrCard(cand)) return;
    try {
      if (cursorNeedsRepairAtStart) {
        cand = normalizeCursorInsertion(textSoFar, cand, {
          isMidWord: ctx?.isMidWord === true,
          midWordFragment: String(ctx?.midWordFragment || ''),
        });
        cand = repairDialogueResumeAfterAttribution(textSoFar, cand);
        cand = ensureSentenceStartCapitalization(textSoFar, cand);
      }

      if (countSentencesSoft(cand) > hardMaxSentences) {
        cand = truncateToMaxSentences(cand, hardMaxSentences);
      }

      let v = validateOrRepairEndsCleanly(cand, {
        startedInsideOpenDialogue,
        allowLeftOpenQuotes: startedInsideOpenDialogue ? false : undefined,
      });
      if (!v.ok && cand.trim()) {
        const punctFixed = cand.replace(/[\s,;:\u2013\u2014-]+$/g, '').trimEnd();
        v = validateOrRepairEndsCleanly(`${punctFixed}.`, {
          startedInsideOpenDialogue,
          allowLeftOpenQuotes: startedInsideOpenDialogue ? false : undefined,
        });
      }
      if (v.ok) cand = v.text;
    } catch {}

    if (!String(cand || '').trim()) return;
    const placeholderIssue = findPlaceholderTemplateIssue(cand, { allowText: placeholderAllowText });
    if (placeholderIssue) return;

    bestEffortContinuation = cand;
    bestEffortReason = String(reason || 'guard-fallback');
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const user = (attempt > 0)
      ? buildSealedPrompt({
          contextBlock,
          instructionLines: [
            ...baseInstructionLines,
            // Always restate length limit on retry to avoid “all candidates rejected”.
            retryLengthRule,
          ],
          textLabel: 'TEXT SO FAR',
          text: tailWindow(textSoFar, envInt('CREATIVE_CONTEXT_WINDOW_CHARS', 4800, { min: 1800, max: 16000 })),
        })
      : baseUser;

    // Retry temperature nudges:
    // - Keep runs repeatable for the same input (seeded base).
    // - On retry, push away from the base basin (below-mid -> higher, above-mid -> lower)
    //   to reduce “same vibe, same failure” repeats.
    const retryBias = (continuationTempAdaptiveEnabled && attempt > 0)
      ? (tempAdaptiveDir * continuationTempAdaptiveStep)
      : 0;

    // Keep a small upward drift too (historical behaviour), still clamped to [min,max].
    const tempUsed = clampNumber(temperature + retryBias + attempt * 0.03, tempMin, tempMax);
    const nUsed = attempt === 0 ? baseN : retryN;
    const topPUsed = 0.99;
    const gen = await generateTexts({
      model: MODELS.CREATIVE,
      system,
      user,
      temperature: tempUsed,
      top_p: topPUsed,
      max_tokens: maxTokens,
      n: nUsed,
      timeoutMs: envInt('UPSTREAM_TIMEOUT_MS', 45000, { min: 5000, max: 120000 }),
      meta: {
        tag: 'continuation',
        route: String(ctx?.requestTag || ''),
        mode: 'generateContinuation',
        debug: debug === true,
        rawOutput: ctx?.rawOutput === true,
        ...(openrouterRawDebug ? { debugSink: openrouterRawDebug } : {}),
      },
    });

    lastModelUsed = gen.modelUsed || lastModelUsed;
    lastRequestMetrics = gen.requestMetrics || lastRequestMetrics;

    if (!gen.ok) return { ok: false, status: gen.status, error: gen.error };
    const pool = (Array.isArray(gen.texts) ? gen.texts : [])
      // IMPORTANT: preserve leading whitespace for cursor insertions.
      .map((t) => normalizeInlineWhitespacePreserveLeading(String(t || ''), { startedInsideOpenDialogue }))
      .filter(Boolean);

    if (attempt === 0) priorAttempt0 = String(pool[0] || '').trim() ? pool[0] : '';
    if (pool.length > 0) rememberBestEffortContinuation(pool[0], 'pool-first');

    const prevLast = typeof lastSentence === 'function' ? lastSentence(textSoFar, 900) : '';
    let acceptedCandidate = '';

    const contRejects = debugInfo ? [] : null;
    const recordContReject = (reason, cand, extra = null) => {
      if (!contRejects) return;
      const entry = {
        reason: String(reason || 'UNKNOWN'),
        text: String(cand || ''),
        textBrief: briefOneLine(String(cand || ''), 220),
      };
      if (extra && typeof extra === 'object') {
        for (const [k, v] of Object.entries(extra)) {
          if (v == null) continue;
          entry[k] = v;
        }
      }
      contRejects.push(entry);
      if (contRejects.length > 120) contRejects.splice(0, contRejects.length - 120);
    };

    for (const candRaw of pool) {
      let cand = candRaw;
      rememberBestEffortContinuation(candRaw, 'pool-candidate');

      if (cursorNeedsRepairAtStart) {
        cand = normalizeCursorInsertion(textSoFar, cand, {
          isMidWord: ctx?.isMidWord === true,
          midWordFragment: String(ctx?.midWordFragment || ''),
        });
        cand = repairDialogueResumeAfterAttribution(textSoFar, cand);
        cand = ensureSentenceStartCapitalization(textSoFar, cand);

        if (!String(cand || '').trim()) {
          recordContReject('splice-empty', candRaw);
          continue;
        }

        if (/^\s*[,;:!?]+/.test(cand)) {
          recordContReject('leading-orphan-punct', cand);
          continue;
        }
      }

      const vFmt = validateNoMarkdownOrRoleplay(cand);
      if (!vFmt.ok) {
        recordContReject(vFmt.reason || 'format', cand);
        continue;
      }

      if (looksLikePromptLeakOrCard(cand)) {
        recordContReject('prompt-leak', cand);
        continue;
      }

      if (!words(cand).length) {
        recordContReject('empty', cand);
        continue;
      }

      // Hard POV drift guard for third-person stories (ignore dialogue via quote stripping).
      if (povThirdPerson && !startedInsideOpenDialogue && hasThirdPersonPovViolation(cand)) {
        recordContReject('pov-drift', cand);
        continue;
      }

      // Reject direct restatements of the last sentence in TEXT SO FAR.
      // This is an acceptance filter (no post-processing).
      if (prevLast) {
        const candFirst = typeof firstSentence === 'function' ? firstSentence(cand, 420) : '';
        if (candFirst) {
          if (normalizeForWordCompare(candFirst) === normalizeForWordCompare(prevLast)) {
            recordContReject('restates-prev-last', cand);
            continue;
          }
        }
      }

      if (isEmptySoFar && /^\s*[\"“”]/.test(cand)) {
        recordContReject('chapter-opening-dialogue', cand);
        continue;
      }

      const vEnd = validateOrRepairEndsCleanly(cand, {
        startedInsideOpenDialogue,
        allowLeftOpenQuotes: startedInsideOpenDialogue ? false : undefined,
      });
      if (!vEnd.ok) {
        recordContReject(vEnd.reason || 'bad-ending', cand);
        continue;
      }

      if (vEnd.repaired) cand = vEnd.text;

      // Avoid multi-paragraph dialogue that leaves quotes open across blank lines.
      // It reads like “missing closing quotes” in the editor and also confuses
      // cursor-state heuristics.
      if (hasOpenQuoteAcrossParagraphBreaks(cand, startedInsideOpenDialogue ? 1 : 0)) {
        recordContReject('quote-across-paragraph', cand);
        continue;
      }

      if (startsWithSameLastWord(cand, textSoFar)) {
        recordContReject('splice-dup-last-word', cand);
        continue;
      }
      if (startsByRepeatingTailWords(cand, textSoFar, 4)) {
        recordContReject('tail-echo', cand);
        continue;
      }

      if (cursorNeedsRepairAtStart && !isCursorCompleteText(`${textSoFar}${cand}`)) {
        recordContReject('cursor-incomplete-after-splice', cand);
        continue;
      }

      if (!isEmptySoFar && sceneCastEnforced && (hasExplicitPresentList || allowedSceneCharacters.size > 0)) {
        try {
          const mentioned = mentionedCharactersInText(cand, ctx);
          if (mentioned.size > 0) {
            const disallowed = [...mentioned].filter((n) => !allowedSceneCharacters.has(n));
            if (disallowed.length > 0) {
              const okByTransition = sceneCastAllowTransitions && hasExplicitTransitionCue(cand);
              if (!okByTransition) {
                recordContReject('character-not-in-scene', cand, {
                  disallowedCharacters: disallowed.slice(0, 6),
                  allowedSceneCharacters: [...allowedSceneCharacters].slice(0, 10),
                });
                continue;
              }
            }
          }
        } catch (e) {}
      }

      const sCount = countSentencesSoft(cand);

      // If the model writes too long, we keep a truncated fallback; validate that the
      // truncated form does not contain obvious template placeholders.
      if (sCount > hardMaxSentences) {
        let truncatedOk = '';
        try {
          const t = truncateToMaxSentences(cand, hardMaxSentences);
          if (t) {
            const v = validateOrRepairEndsCleanly(t, { startedInsideOpenDialogue });
            if (v && v.ok) truncatedOk = v.text;
          }
        } catch {}

        if (truncatedOk) {
          const placeholderIssue = findPlaceholderTemplateIssue(truncatedOk, { allowText: placeholderAllowText });
          if (!placeholderIssue) {
            if (!bestTooLong) bestTooLong = truncatedOk;
          }
        }
        continue;
      }

      const placeholderIssue = findPlaceholderTemplateIssue(cand, { allowText: placeholderAllowText });
      if (placeholderIssue) {
        recordContReject('placeholder', cand, { placeholder: placeholderIssue.code, match: placeholderIssue.match });
        continue;
      }

      acceptedCandidate = cand;
      break;
    }

    if (debugInfo) {
      const rejectsByReason = contRejects
        ? contRejects.reduce((acc, r) => {
            const k = String(r?.reason || 'UNKNOWN');
            acc[k] = (acc[k] || 0) + 1;
            return acc;
          }, {})
        : null;
      const attemptDebug = {
        attempt,
        temperature: tempUsed,
        temperatureBias: retryBias,
        top_p: 0.99,
        n: nUsed,
        pool: pool.length,
        acceptedPool: acceptedCandidate ? 1 : 0,
        rejectsByReason,
        rejectedDetailed: contRejects ? contRejects.slice(0, 40) : [],
        model: gen.modelUsed,
        ok: true,
        accepted: false,
      };
      if (acceptedCandidate) attemptDebug.top = [{ text: acceptedCandidate }];
      debugInfo.attempts.push(attemptDebug);
    }

    if (acceptedCandidate) {
      const outRaw = acceptedCandidate;
      const out = autoParagraphBreakAfterSentences(outRaw, 3);
      if (attempt === 0) priorAttempt0 = out;

      if (debugInfo) {
        const last = debugInfo.attempts[debugInfo.attempts.length - 1];
        if (last) last.accepted = true;
        debugInfo.text = out;
      }

      return {
        ok: true,
        status: 200,
        text: out,
        modelUsed: gen.modelUsed,
        ...(gen.requestMetrics ? { requestMetrics: gen.requestMetrics } : {}),
        ...(debugInfo ? { debug: debugInfo } : {}),
      };
    }

    // If nothing survived, keep a seed candidate for the next attempt.
    if (attempt === 0 && !priorAttempt0 && pool.length > 0) priorAttempt0 = pool[0];
  }

  // Last-resort fallback: if the only thing we couldn't satisfy was length,
  // trim a clean candidate down to <= hardMaxSentences rather than returning empty UI.
  // Keep the lower bound aligned with the active length policy.
  if (bestTooLong) {
    const minFallbackSentences = hardMaxSentences <= 1 ? 1 : (hardMaxSentences === 2 ? 1 : 2);
    for (let k = hardMaxSentences; k >= minFallbackSentences; k--) {
      const t = truncateToMaxSentences(bestTooLong, k);
      if (!t) continue;
      const v = validateOrRepairEndsCleanly(t, { startedInsideOpenDialogue });
      if (v.ok) {
        const tFixed = v.text;
        const placeholderIssue = findPlaceholderTemplateIssue(tFixed, { allowText: placeholderAllowText });
        if (placeholderIssue) continue;
        return {
          ok: true,
          status: 200,
          text: autoParagraphBreakAfterSentences(tFixed, 3),
          modelUsed: lastModelUsed || MODELS.CREATIVE,
          ...(lastRequestMetrics ? { requestMetrics: lastRequestMetrics } : {}),
          ...(debugInfo
            ? { debug: { ...(debugInfo || {}), fallback: { reason: 'TRUNCATED_TOO_LONG', maxSentences: k } } }
            : {}),
        };
      }
    }
  }

  if (bestEffortContinuation) {
    return {
      ok: true,
      status: 200,
      text: autoParagraphBreakAfterSentences(bestEffortContinuation, 3),
      modelUsed: lastModelUsed || MODELS.CREATIVE,
      ...(lastRequestMetrics ? { requestMetrics: lastRequestMetrics } : {}),
      ...(debugInfo
        ? { debug: { ...(debugInfo || {}), fallback: { reason: bestEffortReason || 'guard-fallback' } } }
        : {}),
    };
  }

  return {
    ok: true,
    status: 200,
    text: '',
    modelUsed: lastModelUsed || MODELS.CREATIVE,
    ...(lastRequestMetrics ? { requestMetrics: lastRequestMetrics } : {}),
    ...(debugInfo
      ? { debug: { ...(debugInfo || {}), fallback: { reason: 'empty-upstream-output' } } }
      : {}),
  };
}
