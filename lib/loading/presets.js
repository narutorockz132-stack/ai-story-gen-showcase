function createPreset(config) {
  return {
    eyebrow: '',
    title: 'Working the next beat',
    caption: 'This fills the dead time while the model catches up.',
    messages: [
      'Warming up the next scene',
      'Tuning the cadence',
      'Pulling threads into place',
    ],
    ...config,
  };
}

export const LOADING_PRESETS = {
  routeToTitle: createPreset({
    title: 'Shaping your title',
    caption: 'Turning the raw idea into a sharper opening move.',
    messages: [
      'Reading the core premise',
      'Testing stronger title rhythms',
      'Hunting for the cleanest hook',
    ],
  }),
  generatingTitle: createPreset({
    title: 'Shaping your title',
    caption: 'The model is trying a few title angles before it lands on one.',
    messages: [
      'Finding the right hook',
      'Balancing mood against clarity',
      'Polishing the lead phrase',
    ],
  }),
  routeToCharacters: createPreset({
    title: 'Designing unique characters',
    caption: 'Moving from premise into cast-building.',
    messages: [
      'Casting the first voices',
      'Sketching tensions and chemistry',
      'Making each role feel distinct',
    ],
  }),
  generatingCharacters: createPreset({
    title: 'Designing unique characters',
    caption: 'The cast is being assembled around the story you gave it.',
    messages: [
      'Drafting memorable personalities',
      'Layering motive and contradiction',
      'Separating the supporting voices',
    ],
  }),
  routeToPlot: createPreset({
    title: 'Mapping your story',
    caption: 'Locking the cast so the plot builder has something real to work with.',
    messages: [
      'Threading characters into conflict',
      'Marking the likely fault lines',
      'Setting up the next decision',
    ],
  }),
  generatingPlot: createPreset({
    title: 'Building the outline',
    caption: 'The plot model is laying down chapter beats and pressure points.',
    messages: [
      'Assembling chapter arcs',
      'Testing escalation and fallout',
      'Arranging the strongest sequence',
    ],
  }),
  routeToPlotEditor: createPreset({
    title: 'Opening the outline',
    caption: 'Pulling the generated structure into the editor view.',
    messages: [
      'Placing chapter anchors',
      'Preparing the outline cards',
      'Bringing structure into focus',
    ],
  }),
  loadingOutline: createPreset({
    title: 'Opening the outline',
    caption: 'Fetching the chapter plan and arranging it for editing.',
    messages: [
      'Loading chapter beats',
      'Checking the current order',
      'Preparing the next pass',
    ],
  }),
  routeToEditor: createPreset({
    title: 'Opening the writing desk',
    caption: 'Handing the outline off to the main writing workspace.',
    messages: [
      'Setting the first chapter on the desk',
      'Pulling in characters and context',
      'Preparing the editor state',
    ],
  }),
  loadingEditor: createPreset({
    title: 'Opening the writing desk',
    caption: 'Hydrating the story, chapter context, and editor state.',
    messages: [
      'Loading story memory',
      'Rebuilding chapter context',
      'Settling the writing surface',
    ],
  }),
  generatingChoices: createPreset({
    title: 'Finding the next moves',
    caption: 'The model is exploring continuations without losing the current voice.',
    messages: [
      'Branching the scene forward',
      'Filtering weak continuations',
      'Keeping the momentum coherent',
    ],
  }),
  generatingDirector: createPreset({
    title: 'Directing the scene',
    caption: 'Exploring alternate beats, reactions, and turns from the current cursor.',
    messages: [
      'Testing alternate beats',
      'Pushing on tension and tone',
      'Finding sharper scene moves',
    ],
  }),
};

export function getLoadingPreset(name, overrides = null) {
  const base = LOADING_PRESETS[name] || createPreset({});
  if (!overrides || typeof overrides !== 'object') return { ...base };
  return {
    ...base,
    ...overrides,
    messages: Array.isArray(overrides.messages) && overrides.messages.length > 0
      ? overrides.messages
      : base.messages,
  };
}