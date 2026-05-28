const USERNAME_MIN_LENGTH = 3;
const USERNAME_MAX_LENGTH = 20;

const ADJECTIVES = [
  'brave',
  'calm',
  'clever',
  'cosmic',
  'dreamy',
  'eager',
  'ember',
  'frosty',
  'gentle',
  'glowing',
  'hidden',
  'jolly',
  'lucky',
  'mellow',
  'misty',
  'noble',
  'quiet',
  'rapid',
  'silver',
  'sunny',
  'swift',
  'velvet',
  'wild',
  'wise',
];

const NOUNS = [
  'comet',
  'dream',
  'dragon',
  'echo',
  'falcon',
  'forest',
  'fox',
  'moon',
  'nebula',
  'otter',
  'panda',
  'phoenix',
  'raven',
  'river',
  'shadow',
  'spark',
  'star',
  'storm',
  'tiger',
  'voyager',
  'wanderer',
  'whale',
  'wolf',
];

function randomInt(maxExclusive) {
  const max = Number(maxExclusive);
  if (!Number.isFinite(max) || max <= 0) return 0;

  try {
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      c.getRandomValues(buf);
      return buf[0] % max;
    }
  } catch (e) {
    // fall through
  }

  return Math.floor(Math.random() * max);
}

export function normalizeUsername(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, USERNAME_MAX_LENGTH);

  return cleaned;
}

export function validateUsername(raw) {
  const username = normalizeUsername(raw);

  if (username.length < USERNAME_MIN_LENGTH) {
    return { ok: false, username, message: `Username must be at least ${USERNAME_MIN_LENGTH} characters.` };
  }

  if (username.length > USERNAME_MAX_LENGTH) {
    return { ok: false, username, message: `Username must be at most ${USERNAME_MAX_LENGTH} characters.` };
  }

  if (!/^[a-z0-9_]+$/.test(username)) {
    return { ok: false, username, message: 'Username can only contain letters, numbers, and underscores.' };
  }

  return { ok: true, username, message: '' };
}

export function generateRandomUsername() {
  const adjective = ADJECTIVES[randomInt(ADJECTIVES.length)] || 'dreamy';
  const noun = NOUNS[randomInt(NOUNS.length)] || 'fox';
  const digits = String(1000 + randomInt(9000));

  const candidate = `${adjective}_${noun}_${digits}`;
  return normalizeUsername(candidate);
}

export function getAvatarLetters({ username, email } = {}) {
  const source = String(username || email || '').trim();
  const letters = source.replace(/[^a-z0-9]/gi, '').slice(0, 2);
  return (letters || '??').toUpperCase();
}

export async function getOrCreateProfile(supabase, user, { maxAttempts = 8 } = {}) {
  const userId = user?.id;
  if (!userId) return { profile: null, error: null };

  const selectRes = await supabase
    .from('profiles')
    .select('id, username, created_at, updated_at')
    .eq('id', userId)
    .maybeSingle();

  if (selectRes.error) {
    return { profile: null, error: selectRes.error };
  }

  if (selectRes.data?.username) {
    return { profile: selectRes.data, error: null };
  }

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = generateRandomUsername();

    const insertRes = await supabase
      .from('profiles')
      .insert({ id: userId, username: candidate })
      .select('id, username, created_at, updated_at')
      .limit(1);

    if (!insertRes.error) {
      const row = Array.isArray(insertRes.data) ? insertRes.data[0] : insertRes.data;
      return { profile: row ?? { id: userId, username: candidate }, error: null };
    }

    // Unique violation (username collision or profile already created elsewhere)
    if (String(insertRes.error.code || '') === '23505') {
      const afterRes = await supabase
        .from('profiles')
        .select('id, username, created_at, updated_at')
        .eq('id', userId)
        .maybeSingle();

      if (!afterRes.error && afterRes.data?.username) {
        return { profile: afterRes.data, error: null };
      }

      continue;
    }

    return { profile: null, error: insertRes.error };
  }

  return {
    profile: null,
    error: new Error('Could not generate an available username. Please try again.'),
  };
}

export async function updateProfileUsername(supabase, user, nextUsernameRaw) {
  const userId = user?.id;
  if (!userId) return { profile: null, error: new Error('Not signed in.') };

  const validation = validateUsername(nextUsernameRaw);
  if (!validation.ok) {
    return { profile: null, error: new Error(validation.message), normalized: validation.username };
  }

  const nextUsername = validation.username;

  const updateRes = await supabase
    .from('profiles')
    .update({ username: nextUsername })
    .eq('id', userId)
    .select('id, username, created_at, updated_at')
    .maybeSingle();

  if (updateRes.error) {
    if (String(updateRes.error.code || '') === '23505') {
      return {
        profile: null,
        error: new Error('That username is already taken.'),
        normalized: nextUsername,
      };
    }

    return { profile: null, error: updateRes.error, normalized: nextUsername };
  }

  if (!updateRes.data) {
    return { profile: null, error: new Error('Profile not found.'), normalized: nextUsername };
  }

  return { profile: updateRes.data, error: null, normalized: nextUsername };
}
