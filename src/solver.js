/**
 * Constrained Secret Santa derangement solver.
 *
 * Rules:
 * 1. Nobody can draw themselves (giver !== receiver).
 * 2. If participant A designates participant B as their partner, B is excluded
 *    from drawing A (and symmetrically A is excluded from drawing B, so partners
 *    never draw each other).
 * 3. Every participant gives exactly 1 gift and receives exactly 1 gift.
 */

function shuffle(arr, rng = Math.random) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Build an exclusion map: giverId -> Set of excluded receiverIds.
 * Enforces self-exclusion and bidirectional partner exclusion.
 */
export function buildExclusions(participants) {
  const excluded = new Map();
  for (const p of participants) {
    excluded.set(p.id, new Set([p.id]));
  }

  for (const p of participants) {
    if (p.partner_id != null && excluded.has(p.partner_id)) {
      // Legacy partner_id support: partner cannot draw p, and p cannot draw partner
      excluded.get(p.partner_id).add(p.id);
      excluded.get(p.id).add(p.partner_id);
    }
    if (Array.isArray(p.excluded_ids)) {
      for (const exId of p.excluded_ids) {
        if (exId != null && excluded.has(exId)) {
          // 1-way exclusion: p will not draw exId
          excluded.get(p.id).add(exId);
        }
      }
    }
  }

  return excluded;
}

/**
 * Finds a minimal subset of participants whose combined allowed recipients are
 * smaller than the subset itself (Hall's Marriage Theorem witness).
 * These are the exact participants causing an impossible draw.
 */
function findHallBottleneck(participants, excluded) {
  const n = participants.length;
  const ids = participants.map((p) => p.id);
  const adj = ids.map((giverId) => {
    const excl = excluded.get(giverId);
    const edges = [];
    for (let j = 0; j < n; j++) {
      if (!excl.has(ids[j])) edges.push(j);
    }
    return edges;
  });

  // Maximum bipartite matching via Kuhn's augmenting paths
  const matchR = new Array(n).fill(-1);
  const matchL = new Array(n).fill(-1);

  function tryAugment(u, seen) {
    for (const v of adj[u]) {
      if (seen[v]) continue;
      seen[v] = true;
      if (matchR[v] === -1 || tryAugment(matchR[v], seen)) {
        matchR[v] = u;
        matchL[u] = v;
        return true;
      }
    }
    return false;
  }

  for (let u = 0; u < n; u++) {
    tryAugment(u, new Array(n).fill(false));
  }

  // Alternating BFS from all unmatched givers finds the exact Hall violator set S
  const visitedL = new Array(n).fill(false);
  const visitedR = new Array(n).fill(false);
  const queue = [];

  for (let u = 0; u < n; u++) {
    if (matchL[u] === -1) {
      visitedL[u] = true;
      queue.push(u);
    }
  }

  while (queue.length > 0) {
    const u = queue.shift();
    for (const v of adj[u]) {
      if (visitedR[v]) continue;
      visitedR[v] = true;
      const nextU = matchR[v];
      if (nextU !== -1 && !visitedL[nextU]) {
        visitedL[nextU] = true;
        queue.push(nextU);
      }
    }
  }

  // Return names of participants in the bottleneck who actually have exclusions
  // (ordered by most exclusions first; falls back to all in visitedL if needed)
  const inSet = participants
    .map((p, idx) => ({
      p,
      idx,
      exclCount: excluded.get(p.id).size - 1 // subtract self
    }))
    .filter(({ idx }) => visitedL[idx]);

  const withExclusions = inSet.filter((x) => x.exclCount > 0);
  const culprits = withExclusions.length > 0 ? withExclusions : inSet;

  return culprits
    .sort((a, b) => b.exclCount - a.exclCount || a.idx - b.idx)
    .map(({ p }) => p.name || String(p.id));
}

/**
 * Solve for a valid 1-to-1 Secret Santa assignment.
 * Uses Minimum Remaining Values (MRV) ordering + randomized backtracking.
 *
 * @param {Array<{id: number|string, partner_id?: number|string|null}>} participants
 * @param {() => number} [rng]
 * @returns {Map<number|string, number|string>} giverId -> receiverId
 */
export function solveSecretSanta(participants, rng = Math.random) {
  if (!Array.isArray(participants) || participants.length < 2) {
    throw new Error('At least 2 participants are required for a Secret Santa draw.');
  }

  const excluded = buildExclusions(participants);
  const allIds = participants.map((p) => p.id);

  // Build candidate lists per giver
  const candidates = new Map();
  const blockedNames = [];
  for (const p of participants) {
    const excl = excluded.get(p.id);
    const allowed = allIds.filter((id) => !excl.has(id));
    if (allowed.length === 0) {
      blockedNames.push(p.name || String(p.id));
    } else {
      candidates.set(p.id, shuffle(allowed, rng));
    }
  }

  if (blockedNames.length > 0) {
    const list = blockedNames.map((n) => `• ${n}`).join('\n');
    const err = new Error(
      `Impossible constraints — no valid people left to draw for:\n${list}`
    );
    err.blockedNames = blockedNames;
    throw err;
  }

  const assignment = new Map();
  const usedReceivers = new Set();

  // Order givers by fewest remaining candidates (MRV), breaking ties randomly
  const orderedGivers = shuffle(allIds, rng).sort(
    (a, b) => candidates.get(a).length - candidates.get(b).length
  );

  function backtrack(index) {
    if (index === orderedGivers.length) {
      return true;
    }

    // Dynamic MRV: pick the unassigned giver from index..end with fewest available receivers
    let bestIdx = index;
    let bestCount = Infinity;
    for (let i = index; i < orderedGivers.length; i++) {
      const g = orderedGivers[i];
      let avail = 0;
      for (const r of candidates.get(g)) {
        if (!usedReceivers.has(r)) avail++;
      }
      if (avail === 0) return false;
      if (avail < bestCount) {
        bestCount = avail;
        bestIdx = i;
      }
    }

    [orderedGivers[index], orderedGivers[bestIdx]] = [
      orderedGivers[bestIdx],
      orderedGivers[index]
    ];

    const giver = orderedGivers[index];
    const choices = shuffle(
      candidates.get(giver).filter((r) => !usedReceivers.has(r)),
      rng
    );

    for (const receiver of choices) {
      assignment.set(giver, receiver);
      usedReceivers.add(receiver);

      if (backtrack(index + 1)) {
        return true;
      }

      assignment.delete(giver);
      usedReceivers.delete(receiver);
    }

    return false;
  }

  if (!backtrack(0)) {
    const culpritNames = findHallBottleneck(participants, excluded);
    if (culpritNames.length > 0) {
      const list = culpritNames.map((n) => `• ${n}`).join('\n');
      const err = new Error(
        `Too many exclusions — not enough valid matches for this group (have someone below remove an exclusion, or add another participant):\n${list}`
      );
      err.blockedNames = culpritNames;
      throw err;
    }
    throw new Error(
      'No valid Secret Santa draw exists with the current exclusions. Try adding another participant or removing some exclusions.'
    );
  }

  return assignment;
}

/**
 * Independent post-draw integrity verifier.
 * Guarantees 100% of participants give to exactly 1 valid person, receive from
 * exactly 1 person, nobody draws themselves, and zero exclusions are violated.
 *
 * @param {Array<{id: number|string, assigned_to_id: number|string|null, excluded_ids?: Array<number|string>, partner_id?: number|string|null}>} participants
 * @throws {Error} if any invariant is violated
 */
export function verifyDrawIntegrity(participants, minParticipants = 3) {
  const required = Math.max(3, Number.isInteger(minParticipants) ? minParticipants : 3);
  if (!Array.isArray(participants) || participants.length < required) {
    throw new Error(`Draw verification failed: need at least ${required} participants.`);
  }

  const excluded = buildExclusions(participants);
  const validIds = new Set(participants.map((p) => p.id));
  const seenReceivers = new Set();

  for (const p of participants) {
    const targetId = p.assigned_to_id;
    if (targetId == null) {
      throw new Error(`Draw verification failed: participant ${p.id} has no assigned recipient.`);
    }
    if (!validIds.has(targetId)) {
      throw new Error(`Draw verification failed: participant ${p.id} assigned to unknown recipient ${targetId}.`);
    }
    if (targetId === p.id) {
      throw new Error(`Draw verification failed: participant ${p.id} was assigned to themselves.`);
    }
    if (excluded.get(p.id)?.has(targetId)) {
      throw new Error(`Draw verification failed: participant ${p.id} violated exclusion for ${targetId}.`);
    }
    if (seenReceivers.has(targetId)) {
      throw new Error(`Draw verification failed: recipient ${targetId} was assigned more than once.`);
    }
    seenReceivers.add(targetId);
  }

  if (seenReceivers.size !== participants.length) {
    throw new Error('Draw verification failed: not every participant was assigned a Secret Santa.');
  }

  return true;
}
