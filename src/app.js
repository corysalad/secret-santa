import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { getSiteConfig } from './config.js';
import { DEFAULT_ICON_ID } from './icons.js';
import { solveSecretSanta } from './solver.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const ROOM_CODE_PATTERN = /^[A-Z0-9_-]{3,20}$/i;
const RESET_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_EXCLUSIONS = 3;
export const DEFAULT_MIN_PARTICIPANTS = 3;

function parseStrictInt(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function parseMaxExclusions(value, fallback = DEFAULT_MAX_EXCLUSIONS) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = parseStrictInt(value);
  return parsed !== null && parsed >= 0 && parsed <= 100 ? parsed : fallback;
}

function parseMinParticipants(value, fallback = DEFAULT_MIN_PARTICIPANTS) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = parseStrictInt(value);
  return parsed !== null && parsed >= 3 && parsed <= 500 ? parsed : fallback;
}

function validateRoomSettingsInput(body, defaults) {
  let minParticipants = defaults.minParticipants;
  if (body.min_participants !== undefined && body.min_participants !== null && String(body.min_participants).trim() !== '') {
    const parsed = parseStrictInt(body.min_participants);
    if (parsed === null || parsed < 3 || parsed > 500) {
      return { error: 'Minimum participants must be a whole number between 3 and 500.' };
    }
    minParticipants = parsed;
  }

  let maxExclusions = defaults.maxExclusions;
  if (body.max_exclusions !== undefined && body.max_exclusions !== null && String(body.max_exclusions).trim() !== '') {
    const parsed = parseStrictInt(body.max_exclusions);
    if (parsed === null || parsed < 0 || parsed > 100) {
      return { error: 'Max exclusions must be a whole number between 0 and 100.' };
    }
    maxExclusions = parsed;
  }

  return { minParticipants, maxExclusions };
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function formatSqliteUtc(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function isTruthyEnv(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
}

// Per-row random salt + scrypt stored in pin_hash ("<saltHex>:<hashHex>").
// Nothing is derived from username, room code, or PIN.
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPin(pin, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(pin, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function signToken(payload, secret) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('hex');
  return `${data}.${sig}`;
}

function verifyToken(token, secret) {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(data).digest('hex');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function generateRoomCode(prefixes) {
  const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
  const num = Math.floor(10 + Math.random() * 90);
  return `${prefix}${num}`;
}

// Public participant view — intentionally excludes wishlist, excluded_ids, pin_hash, and assigned_to_id.
function sanitizePublicParticipant(row) {
  return {
    id: row.id,
    name: row.name,
    character_id: row.character_id,
    is_admin: Boolean(row.is_admin)
  };
}

// Admin participant view — adds excluded_ids so the room admin can inspect/manage exclusions.
function sanitizeAdminParticipant(row) {
  return {
    ...sanitizePublicParticipant(row),
    excluded_ids: Array.isArray(row.excluded_ids) ? row.excluded_ids : []
  };
}

// Private self view — returned only to the authenticated participant themselves.
function sanitizeSelfParticipant(row) {
  return {
    ...sanitizeAdminParticipant(row),
    wishlist: row.wishlist || '',
    wishlist_nudged_at: row.wishlist_nudged_at || null
  };
}

function evaluateLockability(participants, minParticipants = DEFAULT_MIN_PARTICIPANTS) {
  if (participants.length < minParticipants) {
    return {
      can_lock: false,
      reason: `Waiting for at least ${minParticipants} participants to draw Secret Santas (currently ${participants.length}).`,
      blocked_names: []
    };
  }

  try {
    solveSecretSanta(participants);
    return { can_lock: true, reason: null, blocked_names: [] };
  } catch (err) {
    return {
      can_lock: false,
      reason: err.message,
      blocked_names: Array.isArray(err.blockedNames) ? err.blockedNames : []
    };
  }
}

export function buildApp({
  db,
  sessionSecret,
  env = {},
  logger = true,
  publicDir = PUBLIC_DIR
} = {}) {
  if (!db) {
    throw new Error('buildApp requires a database instance.');
  }

  const app = Fastify({ logger });

  // Allow empty JSON bodies (e.g. POST /api/rooms/:code/draw with Content-Type: application/json)
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (!body || body.trim() === '') {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(body));
    } catch {
      const err = new Error('Invalid JSON body.');
      err.statusCode = 400;
      done(err);
    }
  });

  app.setErrorHandler((err, _request, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) {
      app.log.error(err);
      return reply.code(500).send({ error: 'Internal server error' });
    }
    return reply.code(status).send({ error: err.message });
  });

  app.get('/healthz', async () => ({ ok: true }));

  app.register(
    async function apiRoutes(api) {
      api.addHook('onSend', async (_request, reply, payload) => {
        reply.header('Cache-Control', 'no-store');
        return payload;
      });

      api.addHook('preHandler', async (_request, reply) => {
        if (!sessionSecret) {
          return reply.code(500).send({ error: 'Server is missing SESSION_SECRET. See the README.' });
        }
      });

      const site = getSiteConfig(env);
      const allowNewRooms = !isTruthyEnv(env.DISABLE_NEW_ROOMS);
      const defaultMaxExclusions = parseMaxExclusions(env.DEFAULT_MAX_EXCLUSIONS);
      const defaultMinParticipants = parseMinParticipants(env.DEFAULT_MIN_PARTICIPANTS);

      function getAuthenticatedParticipant(request, roomCode) {
        const authHeader = request.headers.authorization || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const payload = verifyToken(token, sessionSecret);
        if (!payload || payload.roomCode !== roomCode) {
          return null;
        }
        return db.getParticipantById(payload.participantId, roomCode);
      }

      function resolveRoom(request, reply) {
        const rawCode = request.params.code || '';
        if (!ROOM_CODE_PATTERN.test(rawCode)) {
          reply.code(404).send({ error: 'Not found' });
          return null;
        }
        const roomCode = rawCode.toUpperCase();
        const room = db.getRoom(roomCode);
        if (!room) {
          reply.code(404).send({ error: 'Secret Santa room not found. Check your room code!' });
          return null;
        }
        return { roomCode, room };
      }

      api.get('/config', async () => ({
        text: site.text,
        characters: site.icons,
        allowNewRooms,
        defaults: {
          minParticipants: defaultMinParticipants,
          maxExclusions: defaultMaxExclusions
        }
      }));

      api.get('/characters', async () => ({
        characters: site.icons
      }));

      api.post('/rooms', async (request, reply) => {
        if (!allowNewRooms) {
          return reply.code(403).send({ error: 'Creating new rooms is disabled on this server.' });
        }

        const body = request.body || {};
        const name = String(body.name || '').trim();
        const budget = String(body.budget || '').trim().slice(0, 60);
        const rawCode = String(body.code || '').trim();
        if (!name || name.length > 80) {
          return reply.code(400).send({ error: 'Please enter a group name (1-80 characters).' });
        }

        let code;
        if (rawCode) {
          if (!ROOM_CODE_PATTERN.test(rawCode)) {
            return reply.code(400).send({
              error: 'Room code must be 3-20 characters using only letters, numbers, hyphens, or underscores.'
            });
          }
          code = rawCode.toUpperCase();
          if (db.roomExists(code)) {
            return reply.code(409).send({
              error: 'That room code is already taken. Try a different one!'
            });
          }
        } else {
          code = generateRoomCode(site.roomCodeWords);
          for (let i = 0; i < 5; i++) {
            if (!db.roomExists(code)) break;
            code = generateRoomCode(site.roomCodeWords);
          }
        }

        let room;
        try {
          room = db.createRoom({
            code,
            name,
            budget,
            minParticipants: defaultMinParticipants,
            maxExclusions: defaultMaxExclusions
          });
        } catch (err) {
          if (String(err?.message || '').includes('UNIQUE')) {
            return reply.code(409).send({
              error: 'That room code is already taken. Try a different one!'
            });
          }
          throw err;
        }
        return reply.code(201).send({ room });
      });

      api.get('/rooms/:code', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const rawParticipants = db.listParticipants(roomCode);
        const me = getAuthenticatedParticipant(request, roomCode);
        const isAdmin = Boolean(me?.is_admin);
        const participants = rawParticipants.map(
          isAdmin ? sanitizeAdminParticipant : sanitizePublicParticipant
        );

        let lockStatus = { can_lock: false, reason: null, blocked_names: [] };
        if (room.status === 'open') {
          const fullStatus = evaluateLockability(rawParticipants, room.min_participants);
          lockStatus = isAdmin
            ? fullStatus
            : { can_lock: fullStatus.can_lock, reason: null, blocked_names: [] };
        }

        return {
          room,
          participants,
          lock_status: lockStatus,
          max_exclusions: room.max_exclusions,
          min_participants: room.min_participants,
          me: me ? sanitizeSelfParticipant(me) : null
        };
      });

      // PATCH /api/rooms/:code/settings (admin-only, while room is open)
      api.patch('/rooms/:code/settings', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in first.' });
        }
        if (!me.is_admin) {
          return reply.code(403).send({ error: 'Only the room admin can update room settings.' });
        }
        if (room.status !== 'open') {
          return reply
            .code(409)
            .send({ error: 'Room settings cannot be changed after Secret Santas have been drawn.' });
        }

        const body = request.body || {};
        const settings = validateRoomSettingsInput(body, {
          minParticipants: room.min_participants,
          maxExclusions: room.max_exclusions
        });
        if (settings.error) {
          return reply.code(400).send({ error: settings.error });
        }

        const updated = db.updateRoomSettings(roomCode, settings);
        if (!updated) {
          return reply
            .code(409)
            .send({ error: 'Room settings cannot be changed after Secret Santas have been drawn.' });
        }

        return { room: updated };
      });

      api.post('/rooms/:code/join', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        if (room.status !== 'open') {
          return reply
            .code(409)
            .send({ error: 'Secret Santas have already been drawn! No new signups allowed.' });
        }

        const body = request.body || {};
        const name = String(body.name || '').trim();
        const pin = String(body.pin || '').trim();
        const characterId = body.character_id || DEFAULT_ICON_ID;
        const wishlist = String(body.wishlist || '').trim().slice(0, 600);

        if (!name || name.length > 40) {
          return reply.code(400).send({ error: 'Name must be between 1 and 40 characters.' });
        }
        if (!pin || pin.length < 3 || pin.length > 20) {
          return reply.code(400).send({
            error: 'Please set a secret PIN/passcode (3-20 characters) so others cannot peek at your draw.'
          });
        }
        if (!site.iconMap[characterId]) {
          return reply.code(400).send({ error: 'Invalid icon selected.' });
        }

        const duplicateNameMsg =
          'That name is already taken in this room. Try adding a last initial (or use Returning User if you already signed up).';

        if (db.getParticipantByName(roomCode, name)) {
          return reply.code(409).send({ error: duplicateNameMsg });
        }

        const pinHash = hashPin(pin);
        let created;
        try {
          created = db.createParticipant({
            roomCode,
            name,
            pinHash,
            characterId,
            wishlist
          });
        } catch (err) {
          if (String(err?.message || '').includes('UNIQUE')) {
            return reply.code(409).send({ error: duplicateNameMsg });
          }
          throw err;
        }

        const token = signToken({ roomCode, participantId: created.id }, sessionSecret);
        return reply.code(201).send({ participant: sanitizeSelfParticipant(created), token });
      });

      api.post('/rooms/:code/login', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode } = found;
        const body = request.body || {};
        const rawId = body.participant_id !== undefined && body.participant_id !== null ? Number(body.participant_id) : null;
        const participantId = Number.isInteger(rawId) && rawId > 0 ? rawId : null;
        const name = String(body.name || '').trim();
        const pin = String(body.pin || '').trim();

        if ((!participantId && !name) || !pin) {
          return reply.code(400).send({ error: 'Please select your name and enter your PIN.' });
        }

        const participant = participantId
          ? db.getParticipantById(participantId, roomCode)
          : db.getParticipantByName(roomCode, name);

        if (!participant) {
          return reply.code(404).send({ error: 'Participant not found in this room.' });
        }

        if (!verifyPin(pin, participant.pin_hash)) {
          return reply.code(401).send({ error: site.text.wrongPin });
        }

        const token = signToken({ roomCode, participantId: participant.id }, sessionSecret);
        return { participant: sanitizeSelfParticipant(participant), token };
      });

      api.get('/rooms/:code/me', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const me = getAuthenticatedParticipant(request, found.roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in with your PIN.' });
        }
        return { participant: sanitizeSelfParticipant(me) };
      });

      api.patch('/rooms/:code/me', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in with your PIN.' });
        }

        const body = request.body || {};
        const nextCharacterId =
          body.character_id !== undefined ? body.character_id : me.character_id;
        if (!site.iconMap[nextCharacterId]) {
          return reply.code(400).send({ error: 'Invalid icon.' });
        }

        const nextWishlist =
          body.wishlist !== undefined ? String(body.wishlist).trim().slice(0, 600) : me.wishlist;

        const updated = db.updateParticipant({
          id: me.id,
          roomCode,
          characterId: nextCharacterId,
          wishlist: nextWishlist
        });

        return { participant: sanitizeSelfParticipant(updated) };
      });

      // POST /api/rooms/:code/exclusions/:id (add 1-way exclusion, up to the room's max_exclusions per participant)
      api.post('/rooms/:code/exclusions/:id', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in first.' });
        }
        if (room.status !== 'open') {
          return reply
            .code(409)
            .send({ error: 'Exclusions cannot be changed after Secret Santas have been drawn.' });
        }

        const targetId = Number(request.params.id);
        if (!Number.isInteger(targetId) || targetId <= 0) {
          return reply.code(400).send({ error: 'Invalid participant id.' });
        }
        if (targetId === me.id) {
          return reply.code(400).send({ error: 'You are already excluded from drawing yourself!' });
        }

        if (!db.participantExists(targetId, roomCode)) {
          return reply.code(404).send({ error: 'Participant not found in this room.' });
        }

        const roomMaxExclusions = room.max_exclusions;
        const result = db.addExclusion(roomCode, me.id, targetId, roomMaxExclusions);
        if (!result.ok) {
          return reply.code(400).send({
            error: `You can exclude at most ${roomMaxExclusions} ${roomMaxExclusions === 1 ? 'person' : 'people'}.`
          });
        }

        return { excluded_ids: result.excluded_ids };
      });

      // DELETE /api/rooms/:code/exclusions/:id (remove 1-way exclusion)
      api.delete('/rooms/:code/exclusions/:id', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in first.' });
        }
        if (room.status !== 'open') {
          return reply
            .code(409)
            .send({ error: 'Exclusions cannot be changed after Secret Santas have been drawn.' });
        }

        const targetId = Number(request.params.id);
        if (!Number.isInteger(targetId) || targetId <= 0) {
          return reply.code(400).send({ error: 'Invalid participant id.' });
        }

        const excludedIds = db.removeExclusion(roomCode, me.id, targetId);
        return { excluded_ids: excludedIds };
      });

      api.post('/rooms/:code/draw', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in as a participant first.' });
        }

        if (room.status === 'open') {
          if (!me.is_admin) {
            return reply
              .code(403)
              .send({ error: 'Only the room admin can draw Secret Santas.' });
          }

          const participants = db.listParticipants(roomCode);
          const lockStatus = evaluateLockability(participants, room.min_participants);
          if (!lockStatus.can_lock) {
            return reply.code(400).send({ error: lockStatus.reason });
          }

          let assignment;
          try {
            assignment = solveSecretSanta(participants);
          } catch (err) {
            return reply.code(400).send({ error: err.message });
          }

          db.saveDraw(roomCode, assignment, room.min_participants);
        }

        const assignedToId = db.getAssignedToId(me.id, roomCode);
        if (!assignedToId) {
          return reply
            .code(500)
            .send({ error: 'Draw failed to assign a recipient. Please try again.' });
        }

        const recipient = db.getRecipient(assignedToId, roomCode);
        return { recipient };
      });

      api.get('/rooms/:code/my-draw', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized.' });
        }

        if (room.status !== 'drawn' || !me.assigned_to_id) {
          return { recipient: null, status: room.status };
        }

        const recipient = db.getRecipient(me.assigned_to_id, roomCode);
        return { recipient, status: room.status };
      });

      // POST /api/rooms/:code/my-draw/nudge (anonymously nudge assigned recipient to add a wishlist)
      api.post('/rooms/:code/my-draw/nudge', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized.' });
        }
        if (room.status !== 'drawn' || !me.assigned_to_id) {
          return reply.code(409).send({ error: 'Secret Santas have not been drawn yet.' });
        }

        const recipient = db.getRecipient(me.assigned_to_id, roomCode);
        if (!recipient) {
          return reply.code(404).send({ error: 'Assigned recipient not found.' });
        }
        if ((recipient.wishlist || '').trim() !== '') {
          return reply.code(400).send({ error: `${recipient.name} already has a wishlist!` });
        }

        const nudgedAt = db.nudgeWishlist(recipient.id, roomCode);
        return { ok: true, wishlist_nudged_at: nudgedAt };
      });

      // DELETE /api/rooms/:code/participants/:id (admin-only, while room is open)
      api.delete('/rooms/:code/participants/:id', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in first.' });
        }
        if (!me.is_admin) {
          return reply.code(403).send({ error: 'Only the room admin can remove participants.' });
        }
        if (room.status !== 'open') {
          return reply
            .code(409)
            .send({ error: 'Participants cannot be removed after Secret Santas are drawn.' });
        }

        const targetId = Number(request.params.id);
        if (!Number.isInteger(targetId) || targetId <= 0) {
          return reply.code(400).send({ error: 'Invalid participant id.' });
        }
        if (targetId === me.id) {
          return reply.code(400).send({ error: 'The room admin cannot delete themselves.' });
        }

        const deleted = db.deleteParticipant(targetId, roomCode);
        if (!deleted) {
          return reply.code(404).send({ error: 'Participant not found in this room.' });
        }

        return { ok: true };
      });

      // DELETE /api/rooms/:code/participants/:id/exclusions/:excludedId (admin-only, while room is open)
      api.delete('/rooms/:code/participants/:id/exclusions/:excludedId', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode, room } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in first.' });
        }
        if (!me.is_admin) {
          return reply.code(403).send({ error: 'Only the room admin can remove other users\' exclusions.' });
        }
        if (room.status !== 'open') {
          return reply
            .code(409)
            .send({ error: 'Exclusions cannot be changed after Secret Santas have been drawn.' });
        }

        const participantId = Number(request.params.id);
        const excludedId = Number(request.params.excludedId);
        if (!Number.isInteger(participantId) || participantId <= 0 || !Number.isInteger(excludedId) || excludedId <= 0) {
          return reply.code(400).send({ error: 'Invalid participant id.' });
        }

        if (!db.participantExists(participantId, roomCode)) {
          return reply.code(404).send({ error: 'Participant not found in this room.' });
        }

        const excludedIds = db.removeExclusion(roomCode, participantId, excludedId);
        return { ok: true, excluded_ids: excludedIds };
      });

      // POST /api/rooms/:code/participants/:id/reset-link (admin-only one-time PIN reset link)
      api.post('/rooms/:code/participants/:id/reset-link', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode } = found;
        const me = getAuthenticatedParticipant(request, roomCode);
        if (!me) {
          return reply.code(401).send({ error: 'Unauthorized. Please log in first.' });
        }
        if (!me.is_admin) {
          return reply.code(403).send({ error: 'Only the room admin can create PIN reset links.' });
        }

        const targetId = Number(request.params.id);
        if (!Number.isInteger(targetId) || targetId <= 0) {
          return reply.code(400).send({ error: 'Invalid participant id.' });
        }

        const target = db.getParticipantById(targetId, roomCode);
        if (!target) {
          return reply.code(404).send({ error: 'Participant not found in this room.' });
        }

        const token = crypto.randomBytes(24).toString('base64url');
        const tokenHash = sha256Hex(token);
        const expiresDate = new Date(Date.now() + RESET_TOKEN_TTL_MS);
        db.setResetToken(target.id, roomCode, tokenHash, formatSqliteUtc(expiresDate));

        return {
          token,
          participant: sanitizePublicParticipant(target),
          expires_at: expiresDate.toISOString()
        };
      });

      // GET /api/rooms/:code/reset-pin?token=... (check reset link validity & participant name)
      api.get('/rooms/:code/reset-pin', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const token = String(request.query?.token || '').trim();
        if (!token) {
          return reply.code(400).send({ error: 'Missing reset token.' });
        }

        const participant = db.getParticipantByResetToken(found.roomCode, sha256Hex(token));
        if (!participant) {
          return reply.code(404).send({ error: 'This PIN reset link is invalid or has expired.' });
        }

        return { participant: sanitizePublicParticipant(participant) };
      });

      // POST /api/rooms/:code/reset-pin (redeem one-time token and set a new PIN)
      api.post('/rooms/:code/reset-pin', async (request, reply) => {
        const found = resolveRoom(request, reply);
        if (!found) return;

        const { roomCode } = found;
        const body = request.body || {};
        const token = String(body.token || '').trim();
        const pin = String(body.pin || '').trim();

        if (!token) {
          return reply.code(400).send({ error: 'Missing reset token.' });
        }
        if (!pin || pin.length < 3 || pin.length > 20) {
          return reply.code(400).send({
            error: 'Please set a secret PIN/passcode (3-20 characters).'
          });
        }

        const updated = db.consumeResetToken(roomCode, sha256Hex(token), hashPin(pin));
        if (!updated) {
          return reply.code(404).send({ error: 'This PIN reset link is invalid or has expired.' });
        }

        const sessionToken = signToken({ roomCode, participantId: updated.id }, sessionSecret);
        return { participant: sanitizeSelfParticipant(updated), token: sessionToken };
      });
    },
    { prefix: '/api' }
  );

  app.register(fastifyStatic, {
    root: path.resolve(publicDir),
    prefix: '/'
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Not found' });
    }
    return reply.sendFile('index.html');
  });

  return app;
}
