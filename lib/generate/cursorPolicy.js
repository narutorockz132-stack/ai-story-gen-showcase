export const CURSOR_STATES = Object.freeze({
  COMPLETE: 'COMPLETE',
  MID_WORD: 'MID_WORD',
  MID_SENTENCE: 'MID_SENTENCE',
  MID_DIALOGUE: 'MID_DIALOGUE',
  NEEDS_ATTRIBUTION: 'NEEDS_ATTRIBUTION',
  RESUME_DIALOGUE_AFTER_TAG: 'RESUME_DIALOGUE_AFTER_TAG',
});

export function resolveCursorState({
  isComplete = false,
  isMidWord = false,
  resumingDialogueAfterAttribution = false,
  bareSpeakerAtCursor = null,
  danglingDialogueAttribution = false,
  insideDialogue = false,
} = {}) {
  if (isComplete) return CURSOR_STATES.COMPLETE;
  if (isMidWord) return CURSOR_STATES.MID_WORD;
  if (resumingDialogueAfterAttribution) return CURSOR_STATES.RESUME_DIALOGUE_AFTER_TAG;
  if (bareSpeakerAtCursor || danglingDialogueAttribution) return CURSOR_STATES.NEEDS_ATTRIBUTION;
  if (insideDialogue) return CURSOR_STATES.MID_DIALOGUE;
  return CURSOR_STATES.MID_SENTENCE;
}

export function getFinisherPolicy({
  purpose = '',
  startedInsideOpenDialogue = false,
  hasEmptyOpenDialogue = false,
  trailingOpenDialogueDash = false,
  bareSpeakerAtCursor = null,
  danglingDialogueAttribution = false,
  resumingDialogueAfterAttribution = false,
} = {}) {
  const normalizedPurpose = String(purpose || '').trim();
  const isChoiceFinisher = normalizedPurpose === 'choice-finisher';
  const requireClosedDialogueQuote = startedInsideOpenDialogue && isChoiceFinisher;
  const allowLeftOpenDialogue = startedInsideOpenDialogue && !requireClosedDialogueQuote;
  const needsAttribution = !bareSpeakerAtCursor && danglingDialogueAttribution === true;

  return {
    purpose: normalizedPurpose,
    isChoiceFinisher,
    requireClosedDialogueQuote,
    allowLeftOpenDialogue,
    hasEmptyOpenDialogue: hasEmptyOpenDialogue === true,
    trailingOpenDialogueDash: trailingOpenDialogueDash === true,
    hasBareSpeakerAtCursor: !!bareSpeakerAtCursor,
    bareSpeakerAtCursor,
    needsAttribution,
    resumingDialogueAfterAttribution: resumingDialogueAfterAttribution === true,
  };
}