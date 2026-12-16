// Checks A Running Secret Santa Site End To End. Usage:
//   node scripts/smoke-test.mjs <url>          Reads the config only (changes nothing)
//   node scripts/smoke-test.mjs <url> --full   Also makes a throwaway "Smoke Test" room, joins 4 people and draws
const [base, flag] = process.argv.slice(2);
if (!base) {
  console.error('Usage: node scripts/smoke-test.mjs <url> [--full]');
  process.exit(1);
}
const url = base.replace(/\/+$/, '');

async function call(path, method = 'GET', body, token) {
  const res = await fetch(url + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} returned ${res.status}: ${data.error || 'no details'}`);
  return data;
}

try {
  const page = await fetch(url + '/');
  if (!page.ok) throw new Error(`The home page returned ${page.status}.`);
  const cfg = await call('/api/config');
  console.log(`✅ Site is up: "${cfg.text.siteName}" with ${cfg.characters.length} holiday icons.`);

  if (flag === '--full') {
    const ids = cfg.characters.map((c) => c.id);
    const { room } = await call('/api/rooms', 'POST', { name: 'Smoke Test', budget: '' });
    const join = (name, extra) =>
      call(`/api/rooms/${room.code}/join`, 'POST', {
        name,
        pin: '1234',
        character_id: ids[0],
        wishlist: `${name}'s secret wish`,
        ...extra
      });
    const a = await join('Tester A');
    if (!a.participant.is_admin) throw new Error('First participant should be room admin.');
    const b = await join('Tester B');
    if (b.participant.is_admin) throw new Error('Second participant should not be room admin.');
    await call(`/api/rooms/${room.code}/exclusions/${b.participant.id}`, 'POST', null, a.token);
    await call(`/api/rooms/${room.code}/exclusions/${a.participant.id}`, 'POST', null, b.token);
    const c = await join('Tester C');
    const d = await join('Tester D');

    const publicRoom = await call(`/api/rooms/${room.code}`);
    if (publicRoom.participants.some((p) => p.wishlist !== undefined)) {
      throw new Error('Public room response leaked participant wishlists.');
    }

    // Returning user login via participant_id + PIN
    const loginC = await call(`/api/rooms/${room.code}/login`, 'POST', {
      participant_id: c.participant.id,
      pin: '1234'
    });

    // Admin locks the draw
    await call(`/api/rooms/${room.code}/draw`, 'POST', null, a.token);

    const people = [a, b, { participant: loginC.participant, token: loginC.token }, d];
    const partners = { [a.participant.id]: b.participant.id, [b.participant.id]: a.participant.id };
    const drawn = new Set();
    for (const p of people) {
      const { recipient } = await call(`/api/rooms/${room.code}/my-draw`, 'GET', null, p.token);
      if (!recipient) throw new Error(`${p.participant.name} has no match.`);
      if (recipient.id === p.participant.id) throw new Error(`${p.participant.name} drew themselves.`);
      if (recipient.id === partners[p.participant.id]) throw new Error(`${p.participant.name} drew their partner.`);
      if (!recipient.wishlist) throw new Error(`Expected private wishlist for ${recipient.name}.`);
      drawn.add(recipient.id);
    }
    if (drawn.size !== people.length) throw new Error('Someone was drawn twice.');
    console.log(`✅ Full flow works: room ${room.code}, admin lock, private wishlists, PIN-only returning login, valid draw.`);
  }
} catch (err) {
  const reason = err.message === 'fetch failed' ? `Couldn't reach ${url} (${err.cause?.code || 'network error'}).` : err.message;
  console.error(`❌ ${reason}`);
  process.exit(1);
}
