import '../../utils/instrumentFetchServer.js';

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const { genre, idea, title, characters } = req.body;

  if (!genre || !idea || !title) {
    return res.status(400).json({ error: "Missing genre, idea, or title." });
  }

  const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY;
  if (!OPENROUTER_KEY) {
    return res.status(500).json({ error: "Missing OpenRouter API key" });
  }

  // 🔥 UPDATED PROMPT — THIS IS THE ONLY CHANGE
  // Build a characters section if provided
  let charactersSection = "";
  try {
    if (Array.isArray(characters) && characters.length > 0) {
      const list = characters
        .map((c) => `- ${String(c.name || '').trim()}: ${String(c.description || '').trim()}`)
        .join('\n');
      charactersSection = `Characters:\n${list}\n\n`;
    }
  } catch (e) {
    charactersSection = "";
  }

  const prompt = `Create a detailed 10-chapter outline for a ${genre.toLowerCase()} story.

Title: "${title}"
Idea: "${idea}"
${charactersSection}

IMPORTANT GUIDELINES:
- Build the entire plot and all chapter summaries directly from the provided Idea above. Do not use any other story premise or example.
- Incorporate the listed Characters into the chapters where appropriate, using their names and descriptions to influence character arcs and relationships.
- For each chapter, return an object with these fields:
  - "title": a short, unique, and evocative title (do NOT use "Chapter X").
  - "summary": a 3-5 sentence summary focusing on plot beats, stakes, and character development, all based on the provided Idea.
  - "location": a string in the format: Place, Year — vivid, concrete description of the setting. The description must be specific to the chapter and help the reader visualize the scene. For example: "Secret Cafe, 2023 — The cafe is a bustling spot in a busy area of town, filled with the aroma of fresh coffee and the hum of conversation."
- Each chapter's location must include both a place and time (if relevant), followed by a short, concrete, and sensory-rich description of the setting.
- The year specified in each chapter's location establishes the time period—ensure language, technology, and social context align with that era.
- Provide varied, specific locations that reflect time, culture, and plot progression. Avoid vagueness.
- Vary structure and tone across different generations: the same prompt called multiple times should produce noticeably different outlines.
- Emphasize how characters' relationships, goals, and secrets evolve; do NOT add scene seeds or example scenes inside summaries — summaries should focus on plot beats, stakes, and character development only.
- Avoid repeating generic archetype language; use sensory, concrete detail.

Return ONLY valid JSON in this exact format (10 chapter objects, no extra text, markdown, or commentary):
[
  {"title": "A Descriptive Chapter Title", "summary": "Three to five sentence summary focusing on plot beats, stakes, and character development.", "location": "Place, Year — vivid, concrete description of the setting."},
  ... (10 chapter objects)
]
`;

  // Retry logic: up to 3 attempts
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${OPENROUTER_KEY}`,
        },
        body: JSON.stringify({
          model: "nousresearch/hermes-4-70b",
          messages: [{ role: "user", content: prompt }],
          temperature: 1.0,
          top_p: 0.99,
          max_tokens: 2500,
        }),
      });

      const rawText = await response.text();

      if (!response.ok) {
        console.error(`OpenRouter error (attempt ${attempt}):`, rawText);
        lastError = new Error("Failed to generate chapters.");
        continue;
      }

      let content;

      try {
        const parsed = JSON.parse(rawText);
        content = parsed.choices?.[0]?.message?.content || "";
      } catch {
        content = rawText;
      }

      console.log(`Raw chapter content from model (attempt ${attempt}):`, content);

      // 🔥 CLEAN ALL MODEL JUNK
      const cleaned = content
        .replace(/```json/g, "")
        .replace(/```/g, "")
        .replace(/\[B_INST\]/g, "")
        .replace(/\[\/B_INST\]/g, "")
        .replace(/\[\/OUTST\]/g, "")
        .replace(/\[OUTST\]/g, "")
        .replace(/^<s>/, "")
        .replace(/"title"\s*:\s*"title"\s*:/g, '"title":')
        .trim();

      // 🔒 EXTRACT THE FIRST JSON ARRAY ONLY
      const arrayMatch = cleaned.match(/\[[\s\S]*?\]/);

      if (!arrayMatch) {
        console.error(`No JSON array found in model output (attempt ${attempt}).`);
        lastError = new Error("No valid chapter array found.");
        continue;
      }

      const jsonArrayString = arrayMatch[0];

      const chapters = JSON.parse(jsonArrayString);

      if (!Array.isArray(chapters) || chapters.length === 0) {
        console.warn(`Model returned no chapters (attempt ${attempt}).`);
        lastError = new Error("No chapters returned.");
        continue;
      }

      // Normalize chapters to ensure at least title and summary exist
      const raw = (Array.isArray(chapters) ? chapters : []).slice(0, 10).map((c, i) => ({
        title: (c.title || c.name || `Chapter ${i + 1}`).toString(),
        summary: (c.summary || c.description || "").toString(),
        location: (c.location || c.setting || "").toString(),
      }));

      // If any chapter is missing a location, attempt to infer one from the chapter summary
      // and enrich short model-provided locations with a brief scene/atmosphere descriptor.
      const inferred = raw.map((c) => {
        let loc = (c.location || '').trim();
        const srcText = (c.summary || '') || idea || '';
        if (!loc) {
          loc = extractLocationFromText(c.summary) || extractLocationFromText(idea) || '';
        }

        // If we have either a model location or an inferred one, try to enrich it
        // with a short atmospheric descriptor extracted from the chapter summary/idea.
        if (loc) {
          const needsEnrich = !/[—\-]/.test(loc) && loc.split(/,|\s/).length <= 3 && loc.length < 60;
          if (needsEnrich) {
            const yearMatch = srcText.match(/(\b\d{3,4}s\b|\b\d{3,4}\b|\b\d{1,2}(st|nd|rd|th) century\b)/i);
            const year = yearMatch ? yearMatch[0] : '';

            const firstClause = (srcText && srcText.split(/\.|;|\n/)[0]) ? srcText.split(/\.|;|\n/)[0].trim() : '';
            const shortDesc = firstClause.split('\n')[0].trim().split(' ').slice(0,16).join(' ');

            // Infer a short atmosphere phrase (e.g., 'quiet corner café', 'bustling market')
            const atmosphere = inferAtmosphere(srcText);

            let finalDesc = shortDesc;
            if (atmosphere) {
              // If the shortDesc already mentions the atmosphere, don't duplicate
              if (!new RegExp(atmosphere.split(' ')[0], 'i').test(shortDesc)) {
                finalDesc = `${atmosphere}${finalDesc ? ` — ${finalDesc}` : ''}`;
              }
            }

            // Trim to a reasonable length
            finalDesc = finalDesc.split(' ').slice(0,18).join(' ').replace(/\s+/g, ' ').trim();

            if (year || finalDesc) {
              loc = `${loc}${year ? `, ${year}` : ''}${finalDesc ? ` — ${finalDesc}` : ''}`;
            }
          }
        } else {
          // No loc at all: try to fabricate one from summary/idea with atmosphere
          const fabric = extractLocationFromText(srcText) || '';
          const atmosphere = inferAtmosphere(srcText);
          if (fabric || atmosphere) {
            const firstClause = (srcText && srcText.split(/\.|;|\n/)[0]) ? srcText.split(/\.|;|\n/)[0].trim() : '';
            const shortDesc = firstClause.split('\n')[0].trim().split(' ').slice(0,16).join(' ');
            const finalDesc = atmosphere ? `${atmosphere}${shortDesc ? ` — ${shortDesc}` : ''}` : shortDesc;
            loc = `${fabric || ''}${finalDesc ? (fabric ? ` — ${finalDesc}` : finalDesc) : ''}`.trim();
          }
        }

        return { ...c, location: loc };
      });

      const normalized = inferred;

      return res.status(200).json({
        fullOutline: {
          genre,
          summary: `${genre} story`,
          chapters: normalized,
        }
      });
    } catch (err) {
      console.error(`Error during chapter generation (attempt ${attempt}):`, err);
      lastError = err;
      continue;
    }
  }
  // If we reach here, all attempts failed
  return res.status(500).json({
    error: lastError?.message || "Unknown server error after 3 attempts"
  });
}

// Infer a short atmosphere/scene phrase from chapter text (e.g., "quiet corner café").
function inferAtmosphere(text) {
  if (!text || typeof text !== 'string') return '';
  const t = text.toLowerCase();

  const patterns = [
    { re: /\b(cafe|café|coffeehouse|coffeeshop)\b/, v: 'cozy corner café' },
    { re: /\b(market|bazaar|stalls|spice)\b/, v: 'bustling market stalls' },
    { re: /\b(archive|library|university)\b/, v: 'dusty archive' },
    { re: /\b(laboratory|lab|factory)\b/, v: 'sterile laboratory' },
    { re: /\b(tavern|inn|bar)\b/, v: 'smoky tavern' },
    { re: /\b(port|dock|harbor)\b/, v: 'salt-swept harbor' },
    { re: /\b(alley|corner|street)\b/, v: 'narrow, shadowed alleyway' },
    { re: /\b(quiet|silent|still|lonely|empty|deserted)\b/, v: 'quiet, almost empty space' },
    { re: /\b(crowd|crowded|bustling|noisy)\b/, v: 'bustling, noisy scene' },
    { re: /\b(royal|palace|lecture|society|gilded)\b/, v: 'gilded lecture hall' }
  ];

  for (const p of patterns) {
    try {
      if (p.re.test(t)) return p.v;
    } catch (e) {}
  }

  return '';
}

// Simple heuristic to extract a plausible location from free text.
function extractLocationFromText(text) {
  if (!text || typeof text !== 'string') return '';
  const t = text;

  // Helper: pull a short descriptor from the start of the text (first clause)
  const descriptorFromText = (src) => {
    if (!src) return '';
    const first = src.split(/\.|;|\n/)[0] || '';
    // keep first 12-16 words
    const words = first.trim().split(/\s+/).slice(0, 16).join(' ');
    return words.replace(/\s+/g, ' ').trim();
  };

  // Look for explicit place names or keywords
  const placeCandidates = [
    'Royal Society', 'Jeddah', 'Arabia', 'Mecca', 'Cairo', 'Baghdad', 'Yemen', 'Riyadh', 'Istanbul', 'Damascus',
    'market', 'archive', 'university', 'library', 'inn', 'tavern', 'coffeeshop', 'coffeehouse', 'factory', 'laboratory'
  ];
  for (const p of placeCandidates) {
    const re = new RegExp(`\\b${p}\\b`, 'i');
    if (re.test(t)) {
      // try to find a year/century nearby
      const yearMatch = t.match(/(\b\d{3,4}s\b|\b\d{3,4}\b|\b\d{1,2}(st|nd|rd|th) century\b)/i);
      const year = yearMatch ? yearMatch[0] : '';
      const desc = descriptorFromText(t);
      return `${p}${year ? `, ${year}` : ''}${desc ? ` — ${desc}` : ''}`.trim();
    }
  }

  // Look for century or year indicators (e.g., 1600s, 17th century, 2147)
  const century = t.match(/(\b\d{3,4}s\b|\b\d{3,4}\b|\b\d{1,2}(st|nd|rd|th) century\b)/i);
  if (century) {
    const year = (century[0] || '').trim();
    const desc = descriptorFromText(t);
    return `${year}${desc ? ` — ${desc}` : ''}`;
  }

  // Try to pull a short phrase that looks like a location: 'in the X', 'at the Y'
  const locMatch = t.match(/(?:in|at|on|near|outside|inside) the?\s+([A-Z][A-Za-z0-9\s'\-]{3,60})/);
  if (locMatch) {
    const place = locMatch[1].trim();
    const yearMatch = t.match(/(\b\d{3,4}s\b|\b\d{3,4}\b)/i);
    const year = yearMatch ? yearMatch[0] : '';
    const desc = descriptorFromText(t);
    return `${place}${year ? `, ${year}` : ''}${desc ? ` — ${desc}` : ''}`;
  }

  // As a last resort, if the idea mentions a region, return a short fallback
  const regionMatch = t.match(/\b(Arabia|Middle East|Europe|Asia|Africa)\b/i);
  if (regionMatch) return `${regionMatch[0]}${''}`;

  return '';
}
