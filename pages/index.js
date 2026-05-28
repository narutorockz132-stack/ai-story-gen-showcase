const focusAreas = [
  'Cursor-aware sentence finishing',
  'Choice-card generation and dedupe',
  'Director-style expansion prompts',
  'Dialogue boundary and quote repair',
  'Smoke-test driven AI debugging',
];

const codeAreas = [
  { label: 'Generation engine', path: 'lib/generate/' },
  { label: 'Choice API', path: 'pages/api/generate.js' },
  { label: 'Director API', path: 'pages/api/director.js' },
  { label: 'Editor integration hooks', path: 'lib/editor/' },
];

export default function ShowcaseHome() {
  return (
    <main className="min-h-screen bg-neutral-950 text-neutral-100">
      <section className="mx-auto flex min-h-screen w-full max-w-5xl flex-col justify-center px-6 py-16">
        <p className="mb-4 text-sm font-semibold uppercase tracking-[0.24em] text-rose-300">
          AI co-writing prototype
        </p>
        <h1 className="max-w-3xl text-4xl font-semibold leading-tight sm:text-6xl">
          Cursor-aware story generation, choice cards, and model-output repair.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-8 text-neutral-300">
          This showcase focuses on the AI workflow behind a personal story editor: prompt routing,
          sentence finishing, continuation repair, dialogue cleanup, retries, and the client hooks
          that turn model output into usable writing choices.
        </p>

        <div className="mt-10 grid gap-4 sm:grid-cols-2">
          {focusAreas.map((item) => (
            <div key={item} className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-4">
              <p className="text-sm text-neutral-200">{item}</p>
            </div>
          ))}
        </div>

        <div className="mt-10 rounded-lg border border-neutral-800 bg-neutral-900 p-5">
          <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-neutral-400">
            Start here
          </h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {codeAreas.map((item) => (
              <div key={item.path} className="rounded border border-neutral-800 bg-neutral-950 px-4 py-3">
                <p className="font-medium text-neutral-100">{item.label}</p>
                <code className="mt-1 block text-sm text-rose-300">{item.path}</code>
              </div>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
