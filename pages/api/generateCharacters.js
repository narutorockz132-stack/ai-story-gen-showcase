import '../../utils/instrumentFetchServer.js';
import { getSupabaseClientForApiRoute } from '../../lib/supabaseServer';
import { safeTrimToWords } from "../../utils/wordUtils";

const MAX_CHARACTER_DESCRIPTION_WORDS = 150;

function enforceDescriptionMaxWords(raw) {
  const normalized = String(raw || "").replace(/\s+/g, " ").trim();
  const trimmed = safeTrimToWords(normalized, MAX_CHARACTER_DESCRIPTION_WORDS).replace(/\s+/g, " ").trim();
  if (!trimmed) return trimmed;

  // Prefer ending on a complete sentence if possible after trimming.
  if (/[.?!]["')\]]?\s*$/.test(trimmed)) return trimmed;
  const lastPunct = Math.max(trimmed.lastIndexOf("."), trimmed.lastIndexOf("!"), trimmed.lastIndexOf("?"));
  if (lastPunct > 20) {
    let end = lastPunct + 1;
    while (end < trimmed.length && /["')\]]/.test(trimmed[end])) end++;
    return trimmed.slice(0, end).trim();
  }
  return trimmed;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const { title, idea, storyId } = req.body;

  if (!title || !idea) {
    console.warn("Missing title or idea:", { title, idea, storyId });
    return res.status(400).json({ error: "Missing title or idea" });
  }

  const { supabase, authMode } = getSupabaseClientForApiRoute(req);
  if (!supabase) {
    return res.status(500).json({
      error: 'Supabase server client not configured',
      hint: 'Set SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (and optionally SUPABASE_SERVICE_ROLE_KEY).',
    });
  }

  // Require an authenticated caller (prevents unauthenticated use of the server OpenRouter key).
  // Note: storyId may not exist yet in the validated-creation flow.
  if (authMode === 'anon' && process.env.NODE_ENV !== 'development') {
    return res.status(401).json({
      error: 'Missing auth token',
      hint: 'Call this endpoint with Authorization: Bearer <supabase access_token>.',
    });
  }

  try {
    if (authMode !== 'anon') {
      const { data, error: userErr } = await supabase.auth.getUser();
      if (userErr || !data?.user) {
        return res.status(401).json({ error: 'Invalid auth token' });
      }
    }
  } catch (e) {
    console.warn('Failed to validate caller auth for generateCharacters:', e);
    return res.status(401).json({ error: 'Invalid auth token' });
  }

  // Optional: if a storyId is provided, ensure the caller can see it under RLS.
  if (storyId) {
    try {
      const { data: story, error: storyErr } = await supabase
        .from('stories')
        .select('id')
        .eq('id', storyId)
        .maybeSingle();
      if (storyErr) {
        console.warn('Failed to validate storyId for character generation:', storyErr);
      } else if (!story) {
        return res.status(404).json({ error: 'Story not found or access denied' });
      }
    } catch (e) {
      console.warn('Error validating storyId for character generation:', e);
    }
  }

  const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY;
  if (!OPENROUTER_KEY) {
    return res.status(500).json({ error: "Missing OpenRouter API key" });
  }

  // Use Hermes for character generation (permanent Hermes)
  const PREFERRED_MODEL = 'nousresearch/hermes-4-405b';

  // ✨ IMPROVED: extract named and unnamed characters and relationships
  const extracted = extractCharactersFromIdea(idea);
  console.log('Extracted character info:', extracted);

  const totalCharacters = 3;
  
  // Build prompt
  let prompt;
  if (extracted.characters.length > 0) {
    const canonNames = extracted.characters
      .map(c => (c && c.name ? String(c.name).trim() : ''))
      .filter(Boolean);

    const charDescriptions = extracted.characters.map((c, i) => {
      const groupNote = c.relationshipGroup ? ` [Part of ${c.relationshipGroup}]` : '';
      if (c.name) {
        return `${i + 1}. ${c.name}${groupNote} - needs full description`;
      } else {
        return `${i + 1}. ${c.description}${groupNote}`;
      }
    }).join('\n');

    const numToGenerate = Math.max(0, totalCharacters - extracted.characters.length);

    // Build relationship instructions more explicitly
    let relationshipInstructions = '';
    if (extracted.relationships.length > 0) {
      relationshipInstructions = `\nCRITICAL RELATIONSHIP RULES:\n${extracted.relationships.map(r => `- ${r}`).join('\n')}\n- When generating a married/partnered couple, you MUST create TWO separate character entries (one for each person) with complementary names and descriptions that clearly indicate they are together.\n- Example: If generating a woman and her husband, create "Character 1: Emma Rodriguez (married)" and "Character 2: Marcus Rodriguez (Emma's husband)" - they should share a last name or have descriptions that reference each other.\n- DO NOT merge couple characters into one entry.\n- DO NOT duplicate the same character twice with different names.\n`;
    }

    prompt = `You are a creative writing assistant. Based on the story titled "${title}" with idea: "${idea}"

  CANON NAMES (MUST FOLLOW):
  ${canonNames.length > 0 ? canonNames.map(n => `- ${n}`).join('\n') : '- (none)'}
  - You MUST use each canon name EXACTLY as written.
  - You MUST include every canon name as its own separate character entry.
  - You may NOT rename, merge, omit, or replace canon names.

The story mentions these characters:
${charDescriptions}
${relationshipInstructions}
Generate EXACTLY ${totalCharacters} fully developed characters:
- For named characters, create rich descriptions with: physical appearance, dominant personality trait, clear motivation/goal, and a meaningful flaw or secret (3-5 short sentences; 150 words or fewer total).
- For unnamed characters, first give them a fitting name, then create their description.
${numToGenerate > 0 ? `- Add ${numToGenerate} additional supporting character(s) that would fit naturally in this story.\n` : ''}
CRITICAL REQUIREMENTS:
- Each character must have a unique, memorable FULL NAME (first and last name)
- NO pronouns as names (not "They", "He", "She")
- NO place names as character names (not "London", "Paris", "New York", etc.)
- NO generic descriptions like "A character mentioned in the idea" - make them specific and vivid
- If characters are related (married, family, etc.), give them matching surnames
- 3-5 short sentences with concrete sensory details (150 words or fewer total)
- Each description must include: physical appearance, personality trait, motivation, and a flaw/secret
- Each description MUST be 150 words or fewer. Do NOT exceed 150 words.
- Write in complete sentences as a single paragraph. NO bullet lists, NO numbered lists, NO headings.

Format:
Name: [Full Name]
Description: [3-5 short sentences (single paragraph), 150 words or fewer, with physical appearance, personality, motivation, and flaw]

Generate all ${totalCharacters} characters now.`;
  } else {
    prompt = `You are a creative writing assistant. Based on the story titled "${title}" with idea: "${idea}"

Generate EXACTLY ${totalCharacters} distinct, original characters that would fit naturally in this story.

CRITICAL REQUIREMENTS:
- Each character must have a unique, memorable FULL NAME (first and last name)
- NO pronouns as names (not "They", "He", "She")
- NO place names as character names (not "London", "Paris", "New York", etc.)
- NO generic descriptions like "A character in the story" - make each character unique and vivid
- 3-5 short sentence descriptions that include: physical appearance, a dominant personality trait, a clear motivation/goal, and a meaningful flaw or secret (150 words or fewer total).
- Use specific, sensory language and concrete details. NO scene descriptions or stage directions.
- Try to produce different characters each time this endpoint is called for the same idea.
- Each description MUST be 150 words or fewer. Do NOT exceed 150 words.
- Write in complete sentences as a single paragraph. NO bullet lists, NO numbered lists, NO headings.

Format:
Name: [Full Name]
Description: [3-5 short sentences (single paragraph), 150 words or fewer, with physical appearance, personality, motivation, and flaw]

Generate all ${totalCharacters} characters now.`;
  }

  // Send to OpenRouter with fallback
  try {
    console.log('Sending prompt to OpenRouter (preferred model:', PREFERRED_MODEL, ')');
    const callApi = async (model) => {
      let resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${OPENROUTER_KEY}`,
        },
        body: JSON.stringify({
          model: model,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 500,
          temperature: 1.0,
          top_p: 0.99,
        }),
      });
      // Fallback to previous model if error
      if (!resp.ok) {
        resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${OPENROUTER_KEY}`,
          },
          body: JSON.stringify({
            model: process.env.OPENROUTER_MODEL || 'mistralai/mistral-7b-instruct:free',
            messages: [{ role: "user", content: prompt }],
            max_tokens: 500,
            temperature: 1.0,
            top_p: 0.99,
          }),
        });
      }
      return resp;
    };

    let response = await callApi(PREFERRED_MODEL);
    let rawText = await response.text();
    if (!response.ok) {
      console.error('Model call failed:', rawText.substring(0, 500));
      return res.status(response.status || 500).json({ error: 'Failed to generate characters', details: rawText.substring(0, 500) });
    }

    const json = JSON.parse(rawText);
    let content = json.choices?.[0]?.message?.content || '';
    content = content.replace(/^<s>/, '').trim();

    // Parse output
    const characterList = [];
    const regex = /Name:\s*(.+?)\s*\n\s*Description:\s*(.+?)(?=\nName:|\s*$)/gs;
    for (const match of content.matchAll(regex)) {
      const name = match[1]?.trim();
      const description = match[2]?.trim();
      if (name && description) characterList.push({ name, description });
    }

    // If parser found nothing, try the alternate regex that allows numbered lists
    if (characterList.length === 0) {
      const regex2 = /(?:\d+\.)?\s*Name:\s*(.+?)\s*\n\s*Description:\s*(.+?)(?=\n\d+\.|\nName:|\s*$)/gs;
      for (const match of content.matchAll(regex2)) {
        const name = match[1]?.trim();
        const description = match[2]?.trim();
        if (name && description) characterList.push({ name, description });
      }
    }

    // Sanitize descriptions
    const sanitized = characterList.map((c) => {
      let desc = String(c.description || '');
      desc = desc.replace(/\[\/?[A-Z_]+\]/g, '').trim();
      desc = desc
        .replace(/^\s*[-*•]+\s+/gm, '')
        .replace(/\n+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const sentences = desc.split(/(?<=[.?!])\s+/);
      const filtered = sentences.filter(s => {
        if (!s) return false;
        const low = s.trim().toLowerCase();
        if (low.includes('scene') || low.includes('scene seed')) return false;
        if (/^"?in a\b/.test(low)) return false;
        // Filter out generic placeholder descriptions
        if (low.includes('a character named') || low.includes('mentioned in the idea') || low.includes('a character in the story')) return false;
        return true;
      });
      const cleaned = filtered.join(' ').replace(/\s+/g, ' ').trim();
      return { name: c.name, description: enforceDescriptionMaxWords(cleaned || desc) };
    });

    // Filter out any remaining placeholder or place name characters
    const finalCharacters = sanitized.filter(c => {
      const nameLower = c.name.toLowerCase();
      const descLower = c.description.toLowerCase();
      const normalizedName = nameLower.replace(/[^a-z\s'-]/g, ' ').replace(/\s+/g, ' ').trim();
      const nameParts = normalizedName ? normalizedName.split(' ').filter(Boolean) : [];
      
      // Reject place names
      const PLACE_NAMES = ['london', 'paris', 'rome', 'berlin', 'madrid', 'tokyo', 'beijing', 'moscow', 'delhi', 'cairo', 'york', 'angeles', 'francisco'];
      if (PLACE_NAMES.some(place => nameLower.includes(place))) return false;

      // Reject obvious placeholder/generic names even if the model emits them directly.
      const GENERIC_NAME_PARTS = new Set([
        'this', 'that', 'these', 'those', 'someone', 'somebody', 'something',
        'person', 'people', 'character', 'figure', 'thing', 'one', 'ones',
        'who', 'whom', 'whose', 'what', 'which'
      ]);
      if (nameParts.length === 0) return false;
      if (nameParts.every((part) => GENERIC_NAME_PARTS.has(part))) return false;
      
      // Reject generic placeholder descriptions
      if (descLower.includes('a character named') || descLower.includes('mentioned in the idea') || descLower.includes('a character in the story')) return false;
      
      // Reject if description is too short (likely incomplete)
      if (c.description.length < 50) return false;
      
      return true;
    }).slice(0, 3);

    console.log('Final characters generated:', finalCharacters);
    return res.status(200).json({ characters: finalCharacters });
  } catch (err) {
    console.error('Character generation error:', err);
    return res.status(500).json({ error: 'Server error during character generation' });
  }
}

// Two-phase extraction: Phase 1 (Liberal) finds explicit proper names; Phase 2 (Optional) enriches
function extractCharactersFromIdea(text) {
  const characters = [];
  const relationships = [];
  if (!text || typeof text !== 'string') return { characters: [], relationships };

  // PHASE 1: Liberal Name Pass - Extract ONLY explicit proper names
  const explicitNames = extractExplicitNames(text);
  
  // Lock Phase 1 names into characters
  for (const name of explicitNames) {
    characters.push({ name });
  }

  // PHASE 2: Optional Enrichment (relationships) - Only runs if Phase 1 found names
  if (characters.length > 0) {
    const relPatterns = [
      { 
        regex: /(?:a|the)\s+(woman|man|girl|boy|person)\s+and\s+(?:her|his|their)\s+(husband|wife|partner|spouse|boyfriend|girlfriend)/gi, 
        handler: (r) => {
          const person1 = r[1].charAt(0).toUpperCase() + r[1].slice(1);
          const person2 = r[2].charAt(0).toUpperCase() + r[2].slice(1);
          
          const existing = characters.filter(c => c.name);
          
          if (existing.length >= 2) {
            relationships.push(`${existing[0].name} and ${existing[1].name} are married/partnered`);
          } else if (existing.length === 1) {
            characters.push({ description: `${person2} (partner of ${existing[0].name})` });
            relationships.push(`${existing[0].name} and their ${person2.toLowerCase()} are married/partnered`);
          } else {
            characters.push({ description: `${person1} (married/partnered)`, relationshipGroup: 'couple1' });
            characters.push({ description: `${person2} (married/partnered)`, relationshipGroup: 'couple1' });
            relationships.push(`The ${person1.toLowerCase()} and ${person2.toLowerCase()} are married/partnered`);
          }
        }
      },
      { 
        regex: /(?:a|the)\s+(mother|father|parent)\s+and\s+(?:her|his|their)\s+(son|daughter|child)/gi,
        handler: (r) => {
          const parent = r[1].charAt(0).toUpperCase() + r[1].slice(1);
          const child = r[2].charAt(0).toUpperCase() + r[2].slice(1);
          
          characters.push({ description: `${parent} (has a ${child.toLowerCase()})`, relationshipGroup: 'family1' });
          characters.push({ description: `${child} (child of the ${parent.toLowerCase()})`, relationshipGroup: 'family1' });
          relationships.push(`The ${parent.toLowerCase()} and ${child.toLowerCase()} are parent and child`);
        }
      },
    ];
    
    relPatterns.forEach(({ regex, handler }) => {
      regex.lastIndex = 0;
      let mm;
      while ((mm = regex.exec(text)) !== null) handler(mm);
    });
  }

  return { characters, relationships };
}

// PHASE 1: Liberal extraction of explicit proper names only (no roles, no professions)
function extractExplicitNames(text) {
  const names = [];
  if (!text) return names;

  // Sentence-initial verb/connector denylist (prevents "Set in..." etc from becoming names)
  const SENTENCE_INITIAL_VERBS = new Set([
    'set', 'based', 'following', 'during', 'after', 'before', 'when', 'while', 'as', 'once',
    'although', 'because', 'since', 'amid', 'within'
  ]);

  // Discourse markers / narrative connectors (hard denylist - never become character names)
  // Also includes demonstrative pronouns, common words that should never be character names
  const DISCOURSE_MARKERS = new Set([
    'however', 'meanwhile', 'suddenly', 'finally', 'eventually', 'therefore', 'instead', 
    'otherwise', 'moreover', 'consequently', 'earlier', 'later', 'before', 'after', 
    'then', 'now', 'furthermore', 'additionally', 'likewise', 'similarly', 'conversely',
    'nonetheless', 'rather', 'thus', 'hence', 'indeed', 'besides', 'otherwise', 'admittedly',
    // Demonstrative pronouns and common generic words
    'this', 'that', 'these', 'those', 'what', 'which', 'who', 'whom', 'whose', 'all', 'some', 'any', 'many', 'more', 'most', 'few', 'all',
    // Common generic terms often found in placeholders or descriptive text
    'someone', 'something', 'someone', 'figure', 'person', 'character', 'thing', 'one', 'ones'
  ]);

  // Pronoun denylist (case-insensitive)
  const PRONOUNS = new Set([
    'he', 'she', 'they', 'it', 'i', 'we', 'you',
    'him', 'her', 'them', 'us', 'me',
    'his', 'hers', 'their', 'theirs', 'its', 'my', 'our', 'your',
    'himself', 'herself', 'themselves', 'itself', 'myself', 'ourselves', 'yourself', 'yourselves'
  ]);

  // Abstract / Time / Non-Person words
  const ABSTRACT_WORDS = new Set([
    'today', 'tomorrow', 'yesterday',
    'morning', 'afternoon', 'evening', 'night',
    'week', 'month', 'year', 'season', 'spring', 'summer', 'autumn', 'fall', 'winter'
  ]);

  // Place denylist (small + high confidence)
  const PLACES = new Set([
    'london', 'paris', 'rome', 'berlin', 'madrid', 'tokyo', 'beijing', 'moscow', 'delhi', 'cairo',
    'america', 'england', 'france', 'germany', 'spain', 'italy', 'china', 'japan', 'russia', 'india',
    'europe', 'asia', 'africa', 'york', 'angeles', 'francisco', 'chicago', 'boston', 'seattle',
    'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'
  ]);

  // Narrative / concept nouns (abstract nouns that should never be character names)
  const NARRATIVE_NOUNS = new Set([
    'lines', 'feelings', 'war', 'love', 'law', 'power', 'loyalty', 'violence', 'justice', 
    'rivalry', 'conflict', 'secrets', 'blood', 'fate', 'destiny', 'chaos', 'order', 'truth',
    'lie', 'lies', 'betrayal', 'trust', 'honor', 'duty', 'sacrifice', 'revenge', 'passion',
    'desire', 'hope', 'despair', 'fear', 'courage', 'darkness', 'light', 'shadow', 'bond',
    'curse', 'blessing', 'omen', 'prophecy', 'mystery', 'danger'
  ]);

  // Location-context prepositions
  const LOCATION_PREPS = ['in', 'at', 'from', 'to', 'into', 'near', 'outside', 'inside', 'across'];

  // Extract capitalized words or name pairs (e.g. Daniel, Marcus Chen)
  const namePattern = /\b([A-Z][a-z]{2,30}(?:\s[A-Z][a-z]{2,30})?)\b/g;
  const seen = new Set();
  let m;

  while ((m = namePattern.exec(text)) !== null) {
    const word = m[1];
    const lower = word.toLowerCase();

    // Guard: reject sentence-initial verbs/connectors (e.g. "Set in...", "Based on...")
    // Runs BEFORE accepting or locking a name.
    const matchIndex = m.index;
    const before = text.slice(0, matchIndex);
    const isSentenceInitial = matchIndex === 0 || /[.!?]\s*$/.test(before);
    if (isSentenceInitial) {
      const firstToken = word.split(/\s+/)[0]?.toLowerCase();
      if (firstToken && SENTENCE_INITIAL_VERBS.has(firstToken)) {
        continue;
      }
    }

    // Locked canon name: a two-word capitalized name (First Last)
    // This bypasses location-context and abstract/narrative filters.
    const isLockedTwoWordName = word.includes(' ');

    // Skip if already added
    if (seen.has(lower)) continue;

    // HARD EXCLUSIONS (in order)

    // 0. Discourse markers (CRITICAL - block at entry point before any other analysis)
    // For multi-word matches, check if first or second word is a discourse marker
    const parts = word.split(/\s+/).map(p => p.toLowerCase());
    if (parts.some(part => DISCOURSE_MARKERS.has(part))) continue;

    // 1. Pronoun denylist
    if (PRONOUNS.has(lower)) continue;

    // 2. Abstract / Time / Non-person words
    if (!isLockedTwoWordName && ABSTRACT_WORDS.has(lower)) continue;

    // 3. Place denylist
    if (PLACES.has(lower)) continue;

    // 4. Location-context heuristic: reject if word appears within 1-3 tokens after location prep
    if (!isLockedTwoWordName && isLocationContext(text, word, LOCATION_PREPS)) continue;

    // 5. Narrative nouns denylist (abstract concepts, never character names)
    if (!isLockedTwoWordName && NARRATIVE_NOUNS.has(lower)) continue;

    // 6. Plural noun filter: reject single-word names ending in 's' (likely plurals, not proper names)
    if (!isLockedTwoWordName && !word.includes(' ') && lower.endsWith('s')) continue;

    // 7. Abstract verb-context filter (conservative): reject if followed by clearly abstract verb patterns
    // Only blocks patterns like "get blurred", "ensues", "emerges", "exists" - not normal human actions
    if (!isLockedTwoWordName && isAbstractVerbContext(text, word)) continue;

    // Accept this as an explicit character name
    seen.add(lower);
    names.push(word);
  }

  return names;
}

// Helper: Check if a word appears within 1-3 tokens after a location preposition
function isLocationContext(text, word, preps) {
  for (const prep of preps) {
    // Pattern: prep followed by 1-3 tokens, then the word
    const pattern = new RegExp(`\\b${prep}\\b\\s+(?:\\w+\\s+){0,3}\\b${word}\\b`, 'i');
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}

// Helper: Conservative check for abstract verb patterns following a word
// Only blocks clearly abstract constructions (e.g. "Lines get blurred")
// Does NOT block normal human actions (e.g. "Daniel gets arrested")
function isAbstractVerbContext(text, word) {
  // Abstract verb patterns that suggest the word is a concept, not a person
  // These are very specific to avoid false positives with normal actions
  const abstractPatterns = [
    `\\b${word}\\b\\s+(?:gets?|get)\\s+blurred`,
    `\\b${word}\\b\\s+(?:gets?|get)\\s+obscured`,
    `\\b${word}\\b\\s+ensues`,
    `\\b${word}\\b\\s+emerges`,
    `\\b${word}\\b\\s+exists`,
    `\\b${word}\\b\\s+evokes`,
    `\\b${word}\\b\\s+surrounds`
  ];

  for (const patternStr of abstractPatterns) {
    const pattern = new RegExp(patternStr, 'i');
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}
