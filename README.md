# AI Story Gen Showcase

A focused public showcase of the AI workflow behind a personal co-writing editor.

This repo is intentionally trimmed down from a private working app. It keeps the generation pipeline, API routes, and editor integration examples that best demonstrate practical AI-tooling work, while removing private app history, credentials, production data, auth/storage screens, brand assets, and personal fixtures.

## What this demonstrates

- Cursor-aware generation that can finish an incomplete word, sentence, or dialogue line.
- Choice-card generation with retry logic, dedupe, intent rotation, and malformed-output guards.
- Director-style suggestion and expansion endpoints for steering a scene without replacing the writer.
- Dialogue boundary repair, quote normalization, attribution handling, and safe client-side cleanup.
- Smoke-test driven debugging around real model failure modes.
- A practical AI collaboration workflow: observe bad output, isolate the parser/finisher state, add a regression case, patch narrowly, and retest.

## Code Map

- `lib/generate/finisher.js` - cursor repair, sentence finishing, splice validation, and continuation orchestration.
- `lib/generate/choices.js` - choice-card generation, prompt construction, retries, display text, and dedupe.
- `lib/generate/textUtils.js` - dialogue boundary cleanup and safe quote-spacing repairs.
- `lib/generate/cursorPolicy.js` - cursor state classification used by the finisher and choice pipeline.
- `pages/api/generate.js` - API route that coordinates repair, continuation, and choice requests.
- `pages/api/director.js` - director-mode suggestions and expansion endpoint.
- `lib/editor/useChoices.js` and `lib/editor/useDirector.js` - client integration examples.
- `components/editor/ChoiceCards.jsx` and `components/editor/DirectorPanel.jsx` - UI examples for generated choices and director controls.

## Tech Stack

- Next.js
- React
- OpenRouter/OpenAI-compatible chat completions
- Tailwind CSS
- Framer Motion
- Lucide React

## Local Setup

Install dependencies:

```bash
npm install
```

Copy the example environment file:

```bash
cp .env.local.example .env.local
```

Fill in your own local values:

```txt
OPENROUTER_API_KEY=...
```

Run the showcase:

```bash
npm run dev
```

## Notes

This repository does not include production secrets, private prompt data, generated debug outputs, Supabase project history, or the original private git history.
