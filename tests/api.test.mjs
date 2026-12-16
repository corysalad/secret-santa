import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/db.js';
import { buildApp, DEFAULT_MAX_EXCLUSIONS } from '../src/app.js';
import { ICONS } from '../src/icons.js';

function createTestServer(options = {}) {
  const { sessionSecret = 'test-secret', env = {} } = options;
  const db = createDatabase(':memory:');
  const app = buildApp({
    db,
    sessionSecret,
    env,
    logger: false
  });
  return {
    app,
    db,
    async close() {
      await app.close();
      db.close();
    }
  };
}

async function req(app, url, method = 'GET', body = null, token = null, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (body !== null && !headers['content-type']) {
    headers['content-type'] = 'application/json';
  }
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const response = await app.inject({
    method,
    url,
    headers,
    payload: body !== null ? JSON.stringify(body) : undefined
  });
  const data = response.json();
  return { status: response.statusCode, data };
}

test('full Secret Santa lifecycle with admin draw, private wishlists, and mutual exclusions', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());
  const { app } = server;
  const ids = ICONS.map((c) => c.id);

  // 1. Create room
  const createRes = await req(app, '/api/rooms', 'POST', {
    name: 'Holiday Test',
    budget: '$25'
  });
  assert.equal(createRes.status, 201);
  const code = createRes.data.room.code;

  // 2. Join 4 participants — first user becomes admin automatically
  const marco = await req(app, `/api/rooms/${code}/join`, 'POST', {
    name: 'Marco',
    pin: '1111',
    character_id: ids[0],
    wishlist: 'Wool socks and hot cocoa'
  });
  assert.equal(marco.status, 201);
  assert.equal(marco.data.participant.is_admin, true);
  assert.equal(marco.data.participant.wishlist, 'Wool socks and hot cocoa');

  const giulia = await req(app, `/api/rooms/${code}/join`, 'POST', {
    name: 'Giulia',
    pin: '2222',
    character_id: ids[1],
    wishlist: 'Scented candle'
  });
  assert.equal(giulia.status, 201);
  assert.equal(giulia.data.participant.is_admin, false);

  const luca = await req(app, `/api/rooms/${code}/join`, 'POST', {
    name: 'Luca',
    pin: '3333',
    character_id: ids[2],
    wishlist: 'Board game'
  });
  assert.equal(luca.status, 201);

  const sofia = await req(app, `/api/rooms/${code}/join`, 'POST', {
    name: 'Sofia',
    pin: '4444',
    character_id: ids[3],
    wishlist: 'Coffee beans'
  });
  assert.equal(sofia.status, 201);

  // Add exclusions: Marco excludes Giulia, Giulia excludes Marco, Luca excludes Sofia, Sofia excludes Luca
  await req(app, `/api/rooms/${code}/exclusions/${giulia.data.participant.id}`, 'POST', null, marco.data.token);
  await req(app, `/api/rooms/${code}/exclusions/${marco.data.participant.id}`, 'POST', null, giulia.data.token);
  await req(app, `/api/rooms/${code}/exclusions/${sofia.data.participant.id}`, 'POST', null, luca.data.token);
  await req(app, `/api/rooms/${code}/exclusions/${luca.data.participant.id}`, 'POST', null, sofia.data.token);

  // Check public room state: no sensitive fields, no wishlists, and no other users' exclusions leak!
  const roomStateUnauth = await req(app, `/api/rooms/${code}`);
  assert.equal(roomStateUnauth.data.lock_status.can_lock, true);
  assert.equal(roomStateUnauth.data.max_exclusions, DEFAULT_MAX_EXCLUSIONS);
  assert.equal(roomStateUnauth.data.me, null);
  for (const p of roomStateUnauth.data.participants) {
    assert.equal(p.pin_hash, undefined);
    assert.equal(p.assigned_to_id, undefined);
    assert.equal(p.wishlist, undefined, 'Wishlists must stay private in public participant list');
    assert.equal(p.excluded_ids, undefined, 'Other users exclusions must not leak publicly');
  }

  // Non-admin authenticated room state returns ONLY their own wishlist/exclusions in `me`
  const roomStateGiulia = await req(app, `/api/rooms/${code}`, 'GET', null, giulia.data.token);
  assert.equal(roomStateGiulia.data.me.wishlist, 'Scented candle');
  assert.deepEqual(roomStateGiulia.data.me.excluded_ids, [marco.data.participant.id]);
  for (const p of roomStateGiulia.data.participants) {
    assert.equal(p.wishlist, undefined);
    assert.equal(p.excluded_ids, undefined, 'Non-admins must not see other users exclusions');
  }

  // Admin authenticated room state returns admin's own wishlist in `me` and excluded_ids for inspect view
  const roomStateMarco = await req(app, `/api/rooms/${code}`, 'GET', null, marco.data.token);
  assert.equal(roomStateMarco.data.me.wishlist, 'Wool socks and hot cocoa');
  assert.deepEqual(roomStateMarco.data.me.excluded_ids, [giulia.data.participant.id]);
  for (const p of roomStateMarco.data.participants) {
    assert.equal(p.wishlist, undefined);
    assert.ok(Array.isArray(p.excluded_ids));
  }

  // Non-admin CANNOT draw
  const nonAdminDraw = await req(app, `/api/rooms/${code}/draw`, 'POST', null, giulia.data.token);
  assert.equal(nonAdminDraw.status, 403);

  // Returning user login works with participant_id + PIN only (no username required)
  const loginBadPin = await req(app, `/api/rooms/${code}/login`, 'POST', {
    participant_id: luca.data.participant.id,
    pin: '9999'
  });
  assert.equal(loginBadPin.status, 401);

  const loginOk = await req(app, `/api/rooms/${code}/login`, 'POST', {
    participant_id: luca.data.participant.id,
    pin: '3333'
  });
  assert.equal(loginOk.status, 200);
  assert.equal(loginOk.data.participant.name, 'Luca');
  assert.equal(loginOk.data.participant.wishlist, 'Board game');

  // 3. Admin draws Secret Santas
  const drawRes = await req(app, `/api/rooms/${code}/draw`, 'POST', null, marco.data.token, {
    'content-type': 'application/json'
  });
  assert.equal(drawRes.status, 200);
  assert.ok(drawRes.data.recipient);
  assert.ok(typeof drawRes.data.recipient.wishlist === 'string');

  // 4. Verify all 4 draws satisfy exclusions, bijectivity, and reveal private wishlists
  const wishlistsById = new Map([
    [marco.data.participant.id, 'Wool socks and hot cocoa'],
    [giulia.data.participant.id, 'Scented candle'],
    [luca.data.participant.id, 'Board game'],
    [sofia.data.participant.id, 'Coffee beans']
  ]);
  const users = [
    { name: 'Marco', id: marco.data.participant.id, token: marco.data.token, excludedId: giulia.data.participant.id },
    { name: 'Giulia', id: giulia.data.participant.id, token: giulia.data.token, excludedId: marco.data.participant.id },
    { name: 'Luca', id: luca.data.participant.id, token: loginOk.data.token, excludedId: sofia.data.participant.id },
    { name: 'Sofia', id: sofia.data.participant.id, token: sofia.data.token, excludedId: luca.data.participant.id }
  ];

  const drawnIds = new Set();
  for (const u of users) {
    const myDraw = await req(app, `/api/rooms/${code}/my-draw`, 'GET', null, u.token);
    assert.equal(myDraw.status, 200);
    const rec = myDraw.data.recipient;
    assert.ok(rec, `${u.name} must have a recipient`);
    assert.notEqual(rec.id, u.id, `${u.name} cannot draw themselves`);
    assert.notEqual(rec.id, u.excludedId, `${u.name} cannot draw an excluded participant`);
    assert.equal(rec.wishlist, wishlistsById.get(rec.id), 'Recipient private wishlist should be visible to their Secret Santa');
    drawnIds.add(rec.id);
  }
  assert.equal(drawnIds.size, 4, 'All 4 participants must be drawn');
});

test('exclusions are 1-way, support up to 3 excludes per person, and lock after draw', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());
  const { app } = server;

  const room = await req(app, '/api/rooms', 'POST', { name: 'Family Group' });
  const code = room.data.room.code;

  const p = [];
  for (const name of ['Mom', 'Dad', 'Kid1', 'Kid2', 'Aunt', 'Uncle']) {
    const joined = await req(app, `/api/rooms/${code}/join`, 'POST', { name, pin: '1234' });
    assert.equal(joined.status, 201);
    p.push(joined.data);
  }
  const [mom, dad, kid1, kid2, aunt, uncle] = p;

  // Mom excludes Dad, Kid1, Kid2 (3 excludes — max allowed)
  for (const member of [dad, kid1, kid2]) {
    const res = await req(
      app,
      `/api/rooms/${code}/exclusions/${member.participant.id}`,
      'POST',
      null,
      mom.token
    );
    assert.equal(res.status, 200);
  }

  // Verify 1-way (as admin): Mom excludes Dad/Kid1/Kid2, while Dad still has 0 exclusions
  let state = await req(app, `/api/rooms/${code}`, 'GET', null, mom.token);
  const getP = (id) => state.data.participants.find((x) => x.id === id);
  assert.deepEqual(getP(mom.participant.id).excluded_ids, [
    dad.participant.id,
    kid1.participant.id,
    kid2.participant.id
  ]);
  assert.deepEqual(getP(dad.participant.id).excluded_ids, []);

  // 4th exclude for Mom is rejected (max 3)
  const fourth = await req(
    app,
    `/api/rooms/${code}/exclusions/${aunt.participant.id}`,
    'POST',
    null,
    mom.token
  );
  assert.equal(fourth.status, 400);

  // Aunt CAN independently exclude Mom even though Mom already has 3 outbound exclusions
  const auntToMom = await req(
    app,
    `/api/rooms/${code}/exclusions/${mom.participant.id}`,
    'POST',
    null,
    aunt.token
  );
  assert.equal(auntToMom.status, 200);
  state = await req(app, `/api/rooms/${code}`, 'GET', null, mom.token);
  assert.deepEqual(getP(aunt.participant.id).excluded_ids, [mom.participant.id]);

  // Mom removes exclusion for Dad
  const unlink = await req(
    app,
    `/api/rooms/${code}/exclusions/${dad.participant.id}`,
    'DELETE',
    null,
    mom.token
  );
  assert.equal(unlink.status, 200);
  state = await req(app, `/api/rooms/${code}`, 'GET', null, mom.token);
  assert.equal(getP(mom.participant.id).excluded_ids.includes(dad.participant.id), false);

  // Admin can remove another participant's exclusion while open
  const nonAdminRemoveOther = await req(
    app,
    `/api/rooms/${code}/participants/${aunt.participant.id}/exclusions/${mom.participant.id}`,
    'DELETE',
    null,
    dad.token
  );
  assert.equal(nonAdminRemoveOther.status, 403);

  const adminRemoveOther = await req(
    app,
    `/api/rooms/${code}/participants/${aunt.participant.id}/exclusions/${mom.participant.id}`,
    'DELETE',
    null,
    mom.token
  );
  assert.equal(adminRemoveOther.status, 200);
  assert.deepEqual(adminRemoveOther.data.excluded_ids, []);

  // Draw, then verify exclusions cannot be changed after Secret Santas are drawn
  const draw = await req(app, `/api/rooms/${code}/draw`, 'POST', null, mom.token);
  assert.equal(draw.status, 200);

  const adminRemoveAfterDraw = await req(
    app,
    `/api/rooms/${code}/participants/${mom.participant.id}/exclusions/${kid1.participant.id}`,
    'DELETE',
    null,
    mom.token
  );
  assert.equal(adminRemoveAfterDraw.status, 409);

  const postDrawEx = await req(
    app,
    `/api/rooms/${code}/exclusions/${uncle.participant.id}`,
    'POST',
    null,
    aunt.token
  );
  assert.equal(postDrawEx.status, 409);
});

test('PIN hashing uses per-row random salt and derives nothing from username or PIN', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());

  const room = await req(server.app, '/api/rooms', 'POST', { name: 'Hash Test' });
  const code = room.data.room.code;

  const a = await req(server.app, `/api/rooms/${code}/join`, 'POST', { name: 'Alice', pin: '1234' });
  const b = await req(server.app, `/api/rooms/${code}/join`, 'POST', { name: 'Bob', pin: '1234' });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);

  const rowA = server.db.getParticipantById(a.data.participant.id, code);
  const rowB = server.db.getParticipantById(b.data.participant.id, code);

  assert.match(rowA.pin_hash, /^[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.match(rowB.pin_hash, /^[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.notEqual(rowA.pin_hash, rowB.pin_hash, 'Identical PINs must produce distinct salted hashes');
  assert.ok(!rowA.pin_hash.includes('Alice') && !rowA.pin_hash.includes('1234'));
});

test('supports custom room codes with validation and uniqueness checks', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());

  const created = await req(server.app, '/api/rooms', 'POST', {
    name: 'Custom Room',
    code: 'winter_2026-crew'
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.room.code, 'WINTER_2026-CREW');

  const fetched = await req(server.app, '/api/rooms/winter_2026-crew');
  assert.equal(fetched.status, 200);
  assert.equal(fetched.data.room.name, 'Custom Room');

  const duplicate = await req(server.app, '/api/rooms', 'POST', {
    name: 'Duplicate Room',
    code: 'WINTER_2026-CREW'
  });
  assert.equal(duplicate.status, 409);

  for (const badCode of ['ab', 'a'.repeat(21), 'bad code', 'bad!code']) {
    const res = await req(server.app, '/api/rooms', 'POST', {
      name: 'Invalid Room',
      code: badCode
    });
    assert.equal(res.status, 400, `Expected 400 for invalid code "${badCode}"`);
  }
});

test('DISABLE_NEW_ROOMS blocks creating rooms while existing rooms still work', async (t) => {
  const db = createDatabase(':memory:');
  const openApp = buildApp({ db, sessionSecret: 'test-secret', env: {}, logger: false });
  const created = await req(openApp, '/api/rooms', 'POST', { name: 'Existing Group', code: 'FAMILY26' });
  assert.equal(created.status, 201);
  await openApp.close();

  const lockedApp = buildApp({
    db,
    sessionSecret: 'test-secret',
    env: { DISABLE_NEW_ROOMS: 'true' },
    logger: false
  });
  t.after(async () => {
    await lockedApp.close();
    db.close();
  });

  const cfg = await req(lockedApp, '/api/config');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.data.allowNewRooms, false);

  const blocked = await req(lockedApp, '/api/rooms', 'POST', { name: 'Another Room' });
  assert.equal(blocked.status, 403);

  const existing = await req(lockedApp, '/api/rooms/FAMILY26');
  assert.equal(existing.status, 200);
  assert.equal(existing.data.room.name, 'Existing Group');

  const joined = await req(lockedApp, '/api/rooms/FAMILY26/join', 'POST', { name: 'Alex', pin: '1234' });
  assert.equal(joined.status, 201);
});

test('admin can delete non-admin participants while open and exclusions are cleaned up', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());
  const { app } = server;

  const room = await req(app, '/api/rooms', 'POST', { name: 'Delete Test' });
  const code = room.data.room.code;

  const admin = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Admin', pin: '1111' });
  const bob = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Bob', pin: '2222' });
  const carol = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Carol', pin: '3333' });
  const dave = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Dave', pin: '4444' });

  await req(app, `/api/rooms/${code}/exclusions/${bob.data.participant.id}`, 'POST', null, carol.data.token);

  // Non-admin cannot delete
  const nonAdminDel = await req(
    app,
    `/api/rooms/${code}/participants/${dave.data.participant.id}`,
    'DELETE',
    null,
    bob.data.token
  );
  assert.equal(nonAdminDel.status, 403);

  // Admin cannot delete themselves
  const selfDel = await req(
    app,
    `/api/rooms/${code}/participants/${admin.data.participant.id}`,
    'DELETE',
    null,
    admin.data.token
  );
  assert.equal(selfDel.status, 400);

  // Admin deletes Bob -> Carol's exclusion referencing Bob is removed
  const delBob = await req(
    app,
    `/api/rooms/${code}/participants/${bob.data.participant.id}`,
    'DELETE',
    null,
    admin.data.token
  );
  assert.equal(delBob.status, 200);

  const afterDel = await req(app, `/api/rooms/${code}`, 'GET', null, admin.data.token);
  assert.equal(afterDel.data.participants.length, 3);
  const carolPublic = afterDel.data.participants.find((p) => p.id === carol.data.participant.id);
  assert.deepEqual(carolPublic.excluded_ids, []);

  // Draw, then verify deletion is blocked with 409
  const drawn = await req(app, `/api/rooms/${code}/draw`, 'POST', null, admin.data.token);
  assert.equal(drawn.status, 200);

  const delAfterDraw = await req(
    app,
    `/api/rooms/${code}/participants/${dave.data.participant.id}`,
    'DELETE',
    null,
    admin.data.token
  );
  assert.equal(delAfterDraw.status, 409);
});

test('admin can generate a one-time PIN reset link that works even after Secret Santas are drawn', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());
  const { app } = server;

  const room = await req(app, '/api/rooms', 'POST', { name: 'Reset Test' });
  const code = room.data.room.code;

  const admin = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Admin', pin: '1111' });
  const bob = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Bob', pin: '2222' });
  await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Carol', pin: '3333' });

  const drawn = await req(app, `/api/rooms/${code}/draw`, 'POST', null, admin.data.token);
  assert.equal(drawn.status, 200);

  // Non-admin cannot create a reset link
  const nonAdminReset = await req(
    app,
    `/api/rooms/${code}/participants/${admin.data.participant.id}/reset-link`,
    'POST',
    null,
    bob.data.token
  );
  assert.equal(nonAdminReset.status, 403);

  // Admin generates a reset link for Bob
  const linkRes = await req(
    app,
    `/api/rooms/${code}/participants/${bob.data.participant.id}/reset-link`,
    'POST',
    null,
    admin.data.token
  );
  assert.equal(linkRes.status, 200);
  assert.ok(linkRes.data.token);

  const checkRes = await req(app, `/api/rooms/${code}/reset-pin?token=${linkRes.data.token}`);
  assert.equal(checkRes.status, 200);
  assert.equal(checkRes.data.participant.name, 'Bob');
  assert.equal(checkRes.data.participant.wishlist, undefined);

  const redeemRes = await req(app, `/api/rooms/${code}/reset-pin`, 'POST', {
    token: linkRes.data.token,
    pin: '9876'
  });
  assert.equal(redeemRes.status, 200);
  assert.equal(redeemRes.data.participant.name, 'Bob');
  assert.ok(redeemRes.data.token);

  // Token cannot be reused
  const reuseRes = await req(app, `/api/rooms/${code}/reset-pin`, 'POST', {
    token: linkRes.data.token,
    pin: '5555'
  });
  assert.equal(reuseRes.status, 404);

  // Old PIN fails, new PIN succeeds
  const oldPinLogin = await req(app, `/api/rooms/${code}/login`, 'POST', {
    participant_id: bob.data.participant.id,
    pin: '2222'
  });
  assert.equal(oldPinLogin.status, 401);

  const newPinLogin = await req(app, `/api/rooms/${code}/login`, 'POST', {
    participant_id: bob.data.participant.id,
    pin: '9876'
  });
  assert.equal(newPinLogin.status, 200);
});

test('Secret Santa can anonymously nudge a recipient with an empty wishlist, and saving clears it', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());
  const { app } = server;

  const room = await req(app, '/api/rooms', 'POST', { name: 'Nudge Test' });
  const code = room.data.room.code;

  const alice = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Alice', pin: '1111', wishlist: '' });
  const bob = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Bob', pin: '2222', wishlist: '' });
  const carol = await req(app, `/api/rooms/${code}/join`, 'POST', { name: 'Carol', pin: '3333', wishlist: '' });

  // Cannot nudge before draw
  const earlyNudge = await req(app, `/api/rooms/${code}/my-draw/nudge`, 'POST', null, alice.data.token);
  assert.equal(earlyNudge.status, 409);

  // Draw
  const draw = await req(app, `/api/rooms/${code}/draw`, 'POST', null, alice.data.token);
  assert.equal(draw.status, 200);
  const recipientId = draw.data.recipient.id;
  const recipientUser = [alice, bob, carol].find((u) => u.data.participant.id === recipientId);

  // Alice nudges her assigned recipient
  const nudge = await req(app, `/api/rooms/${code}/my-draw/nudge`, 'POST', null, alice.data.token);
  assert.equal(nudge.status, 200);
  assert.ok(nudge.data.wishlist_nudged_at);

  // Recipient sees wishlist_nudged_at on their own `me` object, but public list does not leak it
  const recRoom = await req(app, `/api/rooms/${code}`, 'GET', null, recipientUser.data.token);
  assert.ok(recRoom.data.me.wishlist_nudged_at);
  for (const p of recRoom.data.participants) {
    assert.equal(p.wishlist_nudged_at, undefined);
  }

  // Recipient saves a wishlist -> clears the nudge automatically
  const saved = await req(
    app,
    `/api/rooms/${code}/me`,
    'PATCH',
    { wishlist: 'Warm scarf and tea' },
    recipientUser.data.token
  );
  assert.equal(saved.status, 200);
  assert.equal(saved.data.participant.wishlist_nudged_at, null);

  // Nudging again after wishlist is filled returns 400
  const afterFill = await req(app, `/api/rooms/${code}/my-draw/nudge`, 'POST', null, alice.data.token);
  assert.equal(afterFill.status, 400);
});

test('per-room max_exclusions and min_participants initialize from env defaults and are editable only by admin', async (t) => {
  const server = createTestServer({ env: { DEFAULT_MAX_EXCLUSIONS: '4', DEFAULT_MIN_PARTICIPANTS: '4' } });
  t.after(() => server.close());
  const { app } = server;

  // /api/config exposes env defaults
  const cfg = await req(app, '/api/config');
  assert.deepEqual(cfg.data.defaults, { minParticipants: 4, maxExclusions: 4 });

  // Creating a room always uses server defaults (ignores client-supplied settings on create)
  const defaultRoom = await req(app, '/api/rooms', 'POST', {
    name: 'Defaults Test',
    code: 'LIMIT26',
    min_participants: 99,
    max_exclusions: 0
  });
  assert.equal(defaultRoom.status, 201);
  assert.equal(defaultRoom.data.room.max_exclusions, 4);
  assert.equal(defaultRoom.data.room.min_participants, 4);

  const a = await req(app, '/api/rooms/LIMIT26/join', 'POST', { name: 'A', pin: '1111' });
  const b = await req(app, '/api/rooms/LIMIT26/join', 'POST', { name: 'B', pin: '2222' });
  const c = await req(app, '/api/rooms/LIMIT26/join', 'POST', { name: 'C', pin: '3333' });

  // 3 participants is below room's min_participants=4
  const state3 = await req(app, '/api/rooms/LIMIT26', 'GET', null, a.data.token);
  assert.equal(state3.data.min_participants, 4);
  assert.equal(state3.data.lock_status.can_lock, false);
  assert.equal((await req(app, '/api/rooms/LIMIT26/draw', 'POST', null, a.data.token)).status, 400);

  const d = await req(app, '/api/rooms/LIMIT26/join', 'POST', { name: 'D', pin: '4444' });
  const e = await req(app, '/api/rooms/LIMIT26/join', 'POST', { name: 'E', pin: '5555' });

  // Add 2 exclusions while room limit is 4
  assert.equal((await req(app, `/api/rooms/LIMIT26/exclusions/${b.data.participant.id}`, 'POST', null, a.data.token)).status, 200);
  assert.equal((await req(app, `/api/rooms/LIMIT26/exclusions/${c.data.participant.id}`, 'POST', null, a.data.token)).status, 200);

  // Admin lowers room max_exclusions to 1 and min_participants to 3 (rejects < 3)
  const badPatch = await req(app, '/api/rooms/LIMIT26/settings', 'PATCH', { min_participants: 2 }, a.data.token);
  assert.equal(badPatch.status, 400);

  const patched = await req(
    app,
    '/api/rooms/LIMIT26/settings',
    'PATCH',
    { min_participants: 3, max_exclusions: 1 },
    a.data.token
  );
  assert.equal(patched.status, 200);
  assert.equal(patched.data.room.min_participants, 3);
  assert.equal(patched.data.room.max_exclusions, 1);

  // Existing 2 exclusions are preserved without error
  const roomState = await req(app, '/api/rooms/LIMIT26', 'GET', null, a.data.token);
  assert.equal(roomState.status, 200);
  assert.equal(roomState.data.max_exclusions, 1);
  assert.equal(roomState.data.min_participants, 3);
  assert.equal(roomState.data.me.excluded_ids.length, 2);

  // Adding a 3rd exclusion is blocked
  const blocked = await req(app, `/api/rooms/LIMIT26/exclusions/${d.data.participant.id}`, 'POST', null, a.data.token);
  assert.equal(blocked.status, 400);

  // Drawing works cleanly and respects all existing exclusions
  const draw = await req(app, '/api/rooms/LIMIT26/draw', 'POST', null, a.data.token);
  assert.equal(draw.status, 200);
  assert.notEqual(draw.data.recipient.id, b.data.participant.id);
  assert.notEqual(draw.data.recipient.id, c.data.participant.id);
  assert.ok([d.data.participant.id, e.data.participant.id].includes(draw.data.recipient.id));

  // Room settings cannot be changed after draw
  const afterDraw = await req(
    app,
    '/api/rooms/LIMIT26/settings',
    'PATCH',
    { max_exclusions: 5 },
    a.data.token
  );
  assert.equal(afterDraw.status, 409);

  // Env values below 3 still enforce the hard minimum of 3
  const lowServer = createTestServer({ env: { DEFAULT_MIN_PARTICIPANTS: '2' } });
  t.after(() => lowServer.close());
  await req(lowServer.app, '/api/rooms', 'POST', { name: 'Low Min', code: 'LOW26' });
  const x = await req(lowServer.app, '/api/rooms/LOW26/join', 'POST', { name: 'X', pin: '1111' });
  await req(lowServer.app, '/api/rooms/LOW26/join', 'POST', { name: 'Y', pin: '2222' });
  const lowState = await req(lowServer.app, '/api/rooms/LOW26', 'GET', null, x.data.token);
  assert.equal(lowState.data.min_participants, 3);
  assert.equal(lowState.data.lock_status.can_lock, false);
});

test('all admin endpoints reject unauthenticated, non-admin, and cross-room admin requests', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());
  const { app } = server;

  const roomA = await req(app, '/api/rooms', 'POST', { name: 'Room A', code: 'ROOMA' });
  const roomB = await req(app, '/api/rooms', 'POST', { name: 'Room B', code: 'ROOMB' });

  const adminA = await req(app, '/api/rooms/ROOMA/join', 'POST', { name: 'AdminA', pin: '1111' });
  const userA = await req(app, '/api/rooms/ROOMA/join', 'POST', { name: 'UserA', pin: '2222' });
  const userA2 = await req(app, '/api/rooms/ROOMA/join', 'POST', { name: 'UserA2', pin: '3333' });
  const adminB = await req(app, '/api/rooms/ROOMB/join', 'POST', { name: 'AdminB', pin: '4444' });

  await req(app, `/api/rooms/ROOMA/exclusions/${userA2.data.participant.id}`, 'POST', null, userA.data.token);

  const adminCalls = [
    ['PATCH', `/api/rooms/ROOMA/settings`, { min_participants: 4, max_exclusions: 2 }],
    ['POST', `/api/rooms/ROOMA/draw`, null],
    ['DELETE', `/api/rooms/ROOMA/participants/${userA2.data.participant.id}`, null],
    ['DELETE', `/api/rooms/ROOMA/participants/${userA.data.participant.id}/exclusions/${userA2.data.participant.id}`, null],
    ['POST', `/api/rooms/ROOMA/participants/${userA.data.participant.id}/reset-link`, null]
  ];

  for (const [method, url, body] of adminCalls) {
    const unauth = await req(app, url, method, body);
    assert.equal(unauth.status, 401, `Expected 401 for unauthenticated ${method} ${url}`);

    const nonAdmin = await req(app, url, method, body, userA.data.token);
    assert.equal(nonAdmin.status, 403, `Expected 403 for non-admin ${method} ${url}`);

    const crossRoomAdmin = await req(app, url, method, body, adminB.data.token);
    assert.equal(crossRoomAdmin.status, 401, `Expected 401 for cross-room admin ${method} ${url}`);
  }

  // Non-admin also cannot see bottleneck blocked_names or other users' exclusions on GET /rooms/:code
  await req(app, `/api/rooms/ROOMA/exclusions/${userA.data.participant.id}`, 'POST', null, userA2.data.token);
  const nonAdminRoom = await req(app, '/api/rooms/ROOMA', 'GET', null, userA.data.token);
  assert.deepEqual(nonAdminRoom.data.lock_status.blocked_names, []);
  assert.equal(nonAdminRoom.data.lock_status.reason, null);
  for (const p of nonAdminRoom.data.participants) {
    assert.equal(p.excluded_ids, undefined);
  }

  // Sanity check Room A admin CAN still see blocked_names & excluded_ids
  const adminRoom = await req(app, '/api/rooms/ROOMA', 'GET', null, adminA.data.token);
  assert.ok(adminRoom.data.lock_status.blocked_names.length > 0);
  assert.ok(Array.isArray(adminRoom.data.participants[1].excluded_ids));
});

test('config endpoint returns site text and all configured Christmas icons', async (t) => {
  const server = createTestServer({
    env: {
      SITE_NAME: 'Test Santa',
      REVEAL_KICKER: 'Holiday Test'
    }
  });
  t.after(() => server.close());

  const res = await req(server.app, '/api/config');
  assert.equal(res.status, 200);
  assert.equal(res.data.text.siteName, 'Test Santa');
  assert.equal(res.data.text.revealKicker, 'Holiday Test');
  assert.ok(ICONS.length >= 3);
  assert.equal(res.data.characters.length, ICONS.length);
  const uniqueIds = new Set(ICONS.map((i) => i.id));
  assert.equal(uniqueIds.size, ICONS.length);
});

test('join defaults to the first Christmas icon', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());

  const room = await req(server.app, '/api/rooms', 'POST', { name: 'Default Test' });
  const joined = await req(server.app, `/api/rooms/${room.data.room.code}/join`, 'POST', {
    name: 'Ana',
    pin: '1234'
  });
  assert.equal(joined.status, 201);
  assert.equal(joined.data.participant.character_id, ICONS[0].id);

  // Case-insensitive duplicate name returns 409 with helpful suggestion
  const dup = await req(server.app, `/api/rooms/${room.data.room.code}/join`, 'POST', {
    name: 'ana',
    pin: '5678'
  });
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /initial/i);
});

test('refuses to run without a session secret', async (t) => {
  const server = createTestServer({ sessionSecret: '' });
  t.after(() => server.close());

  const res = await req(server.app, '/api/config');
  assert.equal(res.status, 500);
});

test('serves healthcheck, static index, SPA fallback, and 404 for unknown API routes', async (t) => {
  const server = createTestServer();
  t.after(() => server.close());

  const health = await server.app.inject({ method: 'GET', url: '/healthz' });
  assert.equal(health.statusCode, 200);
  assert.deepEqual(health.json(), { ok: true });

  const home = await server.app.inject({ method: 'GET', url: '/' });
  assert.equal(home.statusCode, 200);
  assert.match(home.body, /Secret Santa/);

  const spa = await server.app.inject({ method: 'GET', url: '/SNOW42' });
  assert.equal(spa.statusCode, 200);
  assert.match(spa.body, /Secret Santa/);

  const missingApi = await server.app.inject({ method: 'GET', url: '/api/nope' });
  assert.equal(missingApi.statusCode, 404);
  assert.equal(missingApi.json().error, 'Not found');
});

test('persists generated session secret across database reopens on filesystem', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'secret-santa-test-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const dbPath = path.join(tmpDir, 'nested', 'santa.db');
  const db1 = createDatabase(dbPath);
  const firstSecret = db1.getOrCreateSessionSecret();
  assert.ok(firstSecret.length >= 64);
  db1.close();

  const db2 = createDatabase(dbPath);
  const secondSecret = db2.getOrCreateSessionSecret();
  db2.close();

  assert.equal(secondSecret, firstSecret);
});

test('versioned SQLite migrations upgrade pre-existing database in place without data loss', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'secret-santa-migrate-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const dbPath = path.join(tmpDir, 'legacy.db');

  // Seed an older pre-v2 database missing min_participants/max_exclusions on rooms
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE rooms (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      budget TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      drawn_at TEXT
    );
    CREATE TABLE participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_code TEXT NOT NULL,
      name TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      character_id TEXT NOT NULL,
      wishlist TEXT NOT NULL DEFAULT '',
      partner_id INTEGER,
      solo_confirmed INTEGER NOT NULL DEFAULT 0,
      assigned_to_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (room_code, name)
    );
    INSERT INTO rooms (code, name, budget) VALUES ('OLD25', 'Legacy Room', '$25');
    INSERT INTO participants (room_code, name, pin_hash, character_id) VALUES ('OLD25', 'Alice', 'hash', 'santa');
  `);
  legacy.close();

  // Opening with createDatabase runs v1 & v2 migrations atomically
  const migrated = createDatabase(dbPath);
  assert.equal(migrated.getSchemaVersion(), 2);

  const room = migrated.getRoom('OLD25');
  assert.equal(room.name, 'Legacy Room');
  assert.equal(room.min_participants, 3);
  assert.equal(room.max_exclusions, 3);

  const participants = migrated.listParticipants('OLD25');
  assert.equal(participants.length, 1);
  assert.equal(participants[0].is_admin, 1);
  migrated.close();

  // Reopening is idempotent
  const reopened = createDatabase(dbPath);
  assert.equal(reopened.getSchemaVersion(), 2);
  assert.equal(reopened.getRoom('OLD25').min_participants, 3);
  reopened.close();
});
