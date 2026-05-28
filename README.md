# AI Story Gen Showcase

A Next.js story-writing editor built around AI-assisted generation, choice cards, director-style suggestions, and continuity-aware prose tools.

This public showcase copy was created from a private working repo with local credentials and private development history removed.

## What this demonstrates

- AI generation workflows using OpenRouter-compatible chat completions.
- A rich editor flow with chapter drafting, choice cards, autosave, and character/plot tools.
- Prompt and continuation engineering for long-form fiction, including cursor-aware sentence finishing.
- Guardrails for malformed model output, dialogue boundary repair, quote normalization, and retry logic.
- Supabase-backed authentication and story persistence.
- Practical debugging and smoke-test driven development around AI output quality.

## Tech stack

- Next.js
- React
- TipTap editor
- Supabase
- OpenRouter/OpenAI-compatible generation APIs
- Tailwind CSS

## Local setup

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
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
```

Run the app:

```bash
npm run dev
```

## Notes

This repository intentionally does not include production secrets, private prompt data, generated debug outputs, or the original private git history.
