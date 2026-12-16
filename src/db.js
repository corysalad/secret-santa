import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { verifyDrawIntegrity } from './solver.js';

const SCHEMA_PATH = fileURLToPath(new URL('../schema.sql', import.meta.url));
const SCHEMA_SQL = fs.readFileSync(SCHEMA_PATH, 'utf8');

const MIGRATIONS = [
  {
    version: 1,
    up(sqlite) {
      const cols = sqlite.prepare('PRAGMA table_info(participants)').all();
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has('is_admin')) {
        sqlite.exec('ALTER TABLE participants ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;');
        sqlite.exec(`
          UPDATE participants
          SET is_admin = 1
          WHERE id IN (
            SELECT MIN(id) FROM participants GROUP BY room_code
          );
        `);
      }
      if (!colNames.has('reset_token_hash')) {
        sqlite.exec('ALTER TABLE participants ADD COLUMN reset_token_hash TEXT;');
      }
      if (!colNames.has('reset_expires_at')) {
        sqlite.exec('ALTER TABLE participants ADD COLUMN reset_expires_at TEXT;');
      }
      if (!colNames.has('wishlist_nudged_at')) {
        sqlite.exec('ALTER TABLE participants ADD COLUMN wishlist_nudged_at TEXT;');
      }

      // Migrate any legacy partner_id links into the exclusions table
      sqlite.exec(`
        INSERT OR IGNORE INTO exclusions (room_code, participant_id, excluded_id)
        SELECT room_code, id, partner_id FROM participants WHERE partner_id IS NOT NULL;
        INSERT OR IGNORE INTO exclusions (room_code, participant_id, excluded_id)
        SELECT room_code, partner_id, id FROM participants WHERE partner_id IS NOT NULL;
      `);
    }
  },
  {
    version: 2,
    up(sqlite) {
      const roomCols = new Set(
        sqlite.prepare('PRAGMA table_info(rooms)').all().map((c) => c.name)
      );
      if (!roomCols.has('min_participants')) {
        sqlite.exec('ALTER TABLE rooms ADD COLUMN min_participants INTEGER NOT NULL DEFAULT 3;');
      }
      if (!roomCols.has('max_exclusions')) {
        sqlite.exec('ALTER TABLE rooms ADD COLUMN max_exclusions INTEGER NOT NULL DEFAULT 3;');
      }
    }
  }
];

function runMigrations(sqlite) {
  let currentVersion = Number(sqlite.prepare('PRAGMA user_version').get().user_version || 0);
  for (const migration of MIGRATIONS) {
    if (migration.version <= currentVersion) continue;
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      migration.up(sqlite);
      sqlite.exec(`PRAGMA user_version = ${migration.version};`);
      sqlite.exec('COMMIT');
      currentVersion = migration.version;
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
  }
}

export function createDatabase(dbPath = path.resolve('santa.db')) {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA foreign_keys = ON;');
  if (!isMemory) {
    sqlite.exec('PRAGMA journal_mode = WAL;');
    sqlite.exec('PRAGMA busy_timeout = 5000;');
  }
  sqlite.exec(SCHEMA_SQL);
  runMigrations(sqlite);

  const stmts = {
    getSetting: sqlite.prepare('SELECT value FROM settings WHERE key = ?'),
    setSetting: sqlite.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)'),
    insertRoom: sqlite.prepare(
      'INSERT INTO rooms (code, name, budget, min_participants, max_exclusions) VALUES (?, ?, ?, ?, ?)'
    ),
    getRoom: sqlite.prepare(
      'SELECT code, name, budget, min_participants, max_exclusions, status, created_at, drawn_at FROM rooms WHERE code = ?'
    ),
    updateRoomSettings: sqlite.prepare(
      "UPDATE rooms SET min_participants = ?, max_exclusions = ? WHERE code = ? AND status = 'open'"
    ),
    getRoomCode: sqlite.prepare('SELECT code FROM rooms WHERE code = ?'),
    getRoomStatus: sqlite.prepare('SELECT status FROM rooms WHERE code = ?'),
    countParticipantsInRoom: sqlite.prepare(
      'SELECT COUNT(*) AS count FROM participants WHERE room_code = ?'
    ),
    listParticipantsPublic: sqlite.prepare(
      'SELECT id, name, character_id, is_admin FROM participants WHERE room_code = ? ORDER BY id ASC'
    ),
    getParticipantById: sqlite.prepare('SELECT * FROM participants WHERE id = ? AND room_code = ?'),
    getParticipantIdInRoom: sqlite.prepare('SELECT id FROM participants WHERE id = ? AND room_code = ?'),
    getParticipantByName: sqlite.prepare(
      'SELECT * FROM participants WHERE room_code = ? AND LOWER(name) = LOWER(?)'
    ),
    insertParticipant: sqlite.prepare(
      `INSERT INTO participants (room_code, name, pin_hash, character_id, wishlist, is_admin)
       VALUES (?, ?, ?, ?, ?, ?)`
    ),
    updateParticipant: sqlite.prepare(
      `UPDATE participants
       SET character_id = ?, wishlist = ?,
           wishlist_nudged_at = CASE WHEN TRIM(?) != '' THEN NULL ELSE wishlist_nudged_at END
       WHERE id = ? AND room_code = ?`
    ),
    nudgeWishlist: sqlite.prepare(
      "UPDATE participants SET wishlist_nudged_at = datetime('now') WHERE id = ? AND room_code = ?"
    ),
    assignRecipient: sqlite.prepare(
      'UPDATE participants SET assigned_to_id = ? WHERE id = ? AND room_code = ?'
    ),
    listParticipantsForDrawCheck: sqlite.prepare(
      'SELECT id, assigned_to_id FROM participants WHERE room_code = ? ORDER BY id ASC'
    ),
    markRoomDrawn: sqlite.prepare(
      "UPDATE rooms SET status = 'drawn', drawn_at = datetime('now') WHERE code = ? AND status = 'open'"
    ),
    getAssignedToId: sqlite.prepare('SELECT assigned_to_id FROM participants WHERE id = ? AND room_code = ?'),
    getRecipient: sqlite.prepare(
      'SELECT id, name, character_id, wishlist, wishlist_nudged_at FROM participants WHERE id = ? AND room_code = ?'
    ),
    listRoomExclusions: sqlite.prepare(
      'SELECT participant_id, excluded_id FROM exclusions WHERE room_code = ? ORDER BY excluded_id ASC'
    ),
    listParticipantExclusions: sqlite.prepare(
      'SELECT excluded_id FROM exclusions WHERE room_code = ? AND participant_id = ? ORDER BY excluded_id ASC'
    ),
    countParticipantExclusions: sqlite.prepare(
      'SELECT COUNT(*) AS count FROM exclusions WHERE room_code = ? AND participant_id = ?'
    ),
    hasExclusion: sqlite.prepare(
      'SELECT 1 FROM exclusions WHERE room_code = ? AND participant_id = ? AND excluded_id = ?'
    ),
    insertExclusion: sqlite.prepare(
      'INSERT OR IGNORE INTO exclusions (room_code, participant_id, excluded_id) VALUES (?, ?, ?)'
    ),
    deleteExclusion: sqlite.prepare(
      'DELETE FROM exclusions WHERE room_code = ? AND participant_id = ? AND excluded_id = ?'
    ),
    deleteAllExclusionsForParticipant: sqlite.prepare(
      'DELETE FROM exclusions WHERE room_code = ? AND (participant_id = ? OR excluded_id = ?)'
    ),
    deleteParticipant: sqlite.prepare(
      'DELETE FROM participants WHERE id = ? AND room_code = ?'
    ),
    setResetToken: sqlite.prepare(
      'UPDATE participants SET reset_token_hash = ?, reset_expires_at = ? WHERE id = ? AND room_code = ?'
    ),
    getByValidResetToken: sqlite.prepare(
      "SELECT * FROM participants WHERE room_code = ? AND reset_token_hash = ? AND reset_expires_at > datetime('now')"
    ),
    consumeResetToken: sqlite.prepare(
      `UPDATE participants
       SET pin_hash = ?, reset_token_hash = NULL, reset_expires_at = NULL
       WHERE id = ? AND room_code = ? AND reset_token_hash = ? AND reset_expires_at > datetime('now')`
    )
  };

  return {
    path: dbPath,

    getOrCreateSessionSecret() {
      const existing = stmts.getSetting.get('session_secret');
      if (existing?.value) return existing.value;
      const value = crypto.randomBytes(32).toString('hex');
      stmts.setSetting.run('session_secret', value);
      return value;
    },

    getSchemaVersion() {
      return Number(sqlite.prepare('PRAGMA user_version').get().user_version || 0);
    },

    roomExists(code) {
      return Boolean(stmts.getRoomCode.get(code));
    },

    createRoom({ code, name, budget, minParticipants = 3, maxExclusions = 3 }) {
      stmts.insertRoom.run(code, name, budget, minParticipants, maxExclusions);
      return stmts.getRoom.get(code) ?? null;
    },

    updateRoomSettings(code, { minParticipants, maxExclusions }) {
      const info = stmts.updateRoomSettings.run(minParticipants, maxExclusions, code);
      if (Number(info.changes) === 0) return null;
      return stmts.getRoom.get(code) ?? null;
    },

    getRoom(code) {
      return stmts.getRoom.get(code) ?? null;
    },

    listParticipants(roomCode) {
      const rows = stmts.listParticipantsPublic.all(roomCode);
      const exRows = stmts.listRoomExclusions.all(roomCode);
      const byParticipant = new Map();
      for (const ex of exRows) {
        let list = byParticipant.get(ex.participant_id);
        if (!list) {
          list = [];
          byParticipant.set(ex.participant_id, list);
        }
        list.push(ex.excluded_id);
      }
      return rows.map((row) => ({
        ...row,
        excluded_ids: byParticipant.get(row.id) || []
      }));
    },

    getParticipantExclusions(roomCode, participantId) {
      return stmts.listParticipantExclusions.all(roomCode, participantId).map((r) => r.excluded_id);
    },

    getParticipantById(id, roomCode) {
      const row = stmts.getParticipantById.get(id, roomCode);
      if (!row) return null;
      return {
        ...row,
        excluded_ids: this.getParticipantExclusions(roomCode, row.id)
      };
    },

    participantExists(id, roomCode) {
      return Boolean(stmts.getParticipantIdInRoom.get(id, roomCode));
    },

    getParticipantByName(roomCode, name) {
      const row = stmts.getParticipantByName.get(roomCode, name);
      if (!row) return null;
      return {
        ...row,
        excluded_ids: this.getParticipantExclusions(roomCode, row.id)
      };
    },

    createParticipant({ roomCode, name, pinHash, characterId, wishlist }) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const { count } = stmts.countParticipantsInRoom.get(roomCode);
        const isAdmin = Number(count) === 0 ? 1 : 0;
        const info = stmts.insertParticipant.run(
          roomCode,
          name,
          pinHash,
          characterId,
          wishlist,
          isAdmin
        );
        const id = Number(info.lastInsertRowid);
        const created = stmts.getParticipantById.get(id, roomCode);
        sqlite.exec('COMMIT');
        return created ? { ...created, excluded_ids: [] } : null;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },

    updateParticipant({ id, roomCode, characterId, wishlist }) {
      stmts.updateParticipant.run(characterId, wishlist, wishlist, id, roomCode);
      return this.getParticipantById(id, roomCode);
    },

    nudgeWishlist(recipientId, roomCode) {
      stmts.nudgeWishlist.run(recipientId, roomCode);
      const row = stmts.getRecipient.get(recipientId, roomCode);
      return row?.wishlist_nudged_at ?? null;
    },

    addExclusion(roomCode, participantId, excludedId, maxExclusions = 3) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        if (stmts.hasExclusion.get(roomCode, participantId, excludedId)) {
          sqlite.exec('COMMIT');
          return { ok: true, excluded_ids: this.getParticipantExclusions(roomCode, participantId) };
        }
        const myCount = Number(stmts.countParticipantExclusions.get(roomCode, participantId).count);
        if (myCount >= maxExclusions) {
          sqlite.exec('ROLLBACK');
          return { ok: false, reason: 'self_limit' };
        }
        stmts.insertExclusion.run(roomCode, participantId, excludedId);
        sqlite.exec('COMMIT');
        return { ok: true, excluded_ids: this.getParticipantExclusions(roomCode, participantId) };
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },

    removeExclusion(roomCode, participantId, excludedId) {
      stmts.deleteExclusion.run(roomCode, participantId, excludedId);
      return this.getParticipantExclusions(roomCode, participantId);
    },

    saveDraw(roomCode, assignment, minParticipants = 3) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const current = stmts.getRoomStatus.get(roomCode);
        if (!current || current.status !== 'open') {
          sqlite.exec('ROLLBACK');
          return false;
        }

        for (const [giverId, receiverId] of assignment.entries()) {
          stmts.assignRecipient.run(receiverId, giverId, roomCode);
        }

        // Independent post-write verification against live DB state before committing:
        // guarantees every participant gives once, receives once, nobody gets themselves,
        // no exclusion is violated, and no concurrent join slipped in without a match.
        const savedRows = stmts.listParticipantsForDrawCheck.all(roomCode);
        const exRows = stmts.listRoomExclusions.all(roomCode);
        const exByParticipant = new Map();
        for (const ex of exRows) {
          let list = exByParticipant.get(ex.participant_id);
          if (!list) {
            list = [];
            exByParticipant.set(ex.participant_id, list);
          }
          list.push(ex.excluded_id);
        }
        verifyDrawIntegrity(
          savedRows.map((r) => ({
            id: r.id,
            assigned_to_id: r.assigned_to_id,
            excluded_ids: exByParticipant.get(r.id) || []
          })),
          minParticipants
        );

        stmts.markRoomDrawn.run(roomCode);
        sqlite.exec('COMMIT');
        return true;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },

    getAssignedToId(participantId, roomCode) {
      const row = stmts.getAssignedToId.get(participantId, roomCode);
      return row?.assigned_to_id ?? null;
    },

    getRecipient(recipientId, roomCode) {
      return stmts.getRecipient.get(recipientId, roomCode) ?? null;
    },

    deleteParticipant(id, roomCode) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        stmts.deleteAllExclusionsForParticipant.run(roomCode, id, id);
        const info = stmts.deleteParticipant.run(id, roomCode);
        sqlite.exec('COMMIT');
        return Number(info.changes) > 0;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },

    setResetToken(id, roomCode, tokenHash, expiresAt) {
      const info = stmts.setResetToken.run(tokenHash, expiresAt, id, roomCode);
      return Number(info.changes) > 0;
    },

    getParticipantByResetToken(roomCode, tokenHash) {
      const row = stmts.getByValidResetToken.get(roomCode, tokenHash);
      if (!row) return null;
      return {
        ...row,
        excluded_ids: this.getParticipantExclusions(roomCode, row.id)
      };
    },

    consumeResetToken(roomCode, tokenHash, newPinHash) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const participant = stmts.getByValidResetToken.get(roomCode, tokenHash);
        if (!participant) {
          sqlite.exec('ROLLBACK');
          return null;
        }
        const info = stmts.consumeResetToken.run(newPinHash, participant.id, roomCode, tokenHash);
        if (Number(info.changes) === 0) {
          sqlite.exec('ROLLBACK');
          return null;
        }
        const updated = stmts.getParticipantById.get(participant.id, roomCode);
        sqlite.exec('COMMIT');
        return updated
          ? { ...updated, excluded_ids: this.getParticipantExclusions(roomCode, updated.id) }
          : null;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },

    close() {
      sqlite.close();
    }
  };
}
