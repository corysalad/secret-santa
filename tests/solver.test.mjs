import test from 'node:test';
import assert from 'node:assert/strict';
import { solveSecretSanta, buildExclusions, verifyDrawIntegrity } from '../src/solver.js';

function verifyValidDraw(participants, assignment) {
  assert.equal(assignment.size, participants.length, 'Every participant must have an assignment');

  const receivers = new Set();
  const excluded = buildExclusions(participants);

  for (const p of participants) {
    const target = assignment.get(p.id);
    assert.ok(target !== undefined, `Participant ${p.id} must be assigned a receiver`);
    assert.notEqual(target, p.id, `Participant ${p.id} must not draw themselves`);
    assert.ok(
      !excluded.get(p.id).has(target),
      `Participant ${p.id} must not draw excluded partner ${target}`
    );
    assert.ok(!receivers.has(target), `Receiver ${target} was drawn more than once`);
    receivers.add(target);
  }
}

test('solves 3-person group with 1 partner pair', () => {
  const participants = [
    { id: 1, name: 'Alice', partner_id: 2 },
    { id: 2, name: 'Bob', partner_id: 1 },
    { id: 3, name: 'Carol', partner_id: null }
  ];
  // 1<->2 excluded: both Alice and Bob can only draw Carol (2 people for 1 spot).
  // Hall bottleneck should pinpoint Alice and Bob, NOT Carol!
  assert.throws(
    () => solveSecretSanta(participants),
    (err) => {
      assert.deepEqual(err.blockedNames, ['Alice', 'Bob']);
      assert.match(err.message, /• Alice/);
      assert.match(err.message, /• Bob/);
      assert.ok(!err.blockedNames.includes('Carol'));
      return true;
    }
  );
});

test('pinpoints the overly-restricted family cluster in a 5-person group', () => {
  const participants = [
    { id: 1, name: 'Mom', excluded_ids: [2, 3] },
    { id: 2, name: 'Dad', excluded_ids: [1, 3] },
    { id: 3, name: 'Kid', excluded_ids: [1, 2] },
    { id: 4, name: 'Aunt', excluded_ids: [] },
    { id: 5, name: 'Uncle', excluded_ids: [] }
  ];
  // Mom, Dad, Kid (3 people) can only draw Aunt or Uncle (2 people) -> impossible!
  assert.throws(
    () => solveSecretSanta(participants),
    (err) => {
      assert.deepEqual(new Set(err.blockedNames), new Set(['Mom', 'Dad', 'Kid']));
      assert.ok(!err.blockedNames.includes('Aunt'));
      assert.ok(!err.blockedNames.includes('Uncle'));
      return true;
    }
  );
});

test('solves 4-person group with 2 partner pairs', () => {
  const participants = [
    { id: 1, partner_id: 2 },
    { id: 2, partner_id: 1 },
    { id: 3, partner_id: 4 },
    { id: 4, partner_id: 3 }
  ];
  for (let i = 0; i < 30; i++) {
    const result = solveSecretSanta(participants);
    verifyValidDraw(participants, result);
  }
});

test('solves asymmetric partner designation (only A designates B)', () => {
  const participants = [
    { id: 1, partner_id: 2 },
    { id: 2, partner_id: null },
    { id: 3, partner_id: null },
    { id: 4, partner_id: null }
  ];
  for (let i = 0; i < 50; i++) {
    const result = solveSecretSanta(participants);
    verifyValidDraw(participants, result);
    // Neither 2->1 nor 1->2 should ever occur
    assert.notEqual(result.get(2), 1);
    assert.notEqual(result.get(1), 2);
  }
});

test('solves larger 10-person group with 4 couples and 2 solos', () => {
  const participants = [
    { id: 1, partner_id: 2 },
    { id: 2, partner_id: 1 },
    { id: 3, partner_id: 4 },
    { id: 4, partner_id: 3 },
    { id: 5, partner_id: 6 },
    { id: 6, partner_id: 5 },
    { id: 7, partner_id: 8 },
    { id: 8, partner_id: 7 },
    { id: 9, partner_id: null },
    { id: 10, partner_id: null }
  ];
  for (let i = 0; i < 50; i++) {
    const result = solveSecretSanta(participants);
    verifyValidDraw(participants, result);
  }
});

test('rejects 2-person group with partner exclusion and lists blocked names', () => {
  const participants = [
    { id: 1, name: 'Alice', partner_id: 2 },
    { id: 2, name: 'Bob', partner_id: 1 }
  ];
  assert.throws(
    () => solveSecretSanta(participants),
    (err) => {
      assert.deepEqual(err.blockedNames, ['Alice', 'Bob']);
      assert.match(err.message, /• Alice/);
      assert.match(err.message, /• Bob/);
      return true;
    }
  );
});

test('solves two 4-person households with 3 mutual exclusions each (excluded_ids)', () => {
  const famA = [1, 2, 3, 4];
  const famB = [5, 6, 7, 8];
  const participants = [
    ...famA.map((id) => ({ id, excluded_ids: famA.filter((x) => x !== id) })),
    ...famB.map((id) => ({ id, excluded_ids: famB.filter((x) => x !== id) }))
  ];
  for (let i = 0; i < 30; i++) {
    const result = solveSecretSanta(participants);
    verifyValidDraw(participants, result);
  }
});

test('1-way exclusion allows B to draw A while blocking A from drawing B', () => {
  // 3 people: A excludes B (1-way only). Unique valid derangement: A->C, C->B, B->A!
  const participants = [
    { id: 1, name: 'Alice', excluded_ids: [2] },
    { id: 2, name: 'Bob', excluded_ids: [] },
    { id: 3, name: 'Carol', excluded_ids: [] }
  ];
  for (let i = 0; i < 20; i++) {
    const result = solveSecretSanta(participants);
    verifyValidDraw(participants, result);
    assert.equal(result.get(1), 3);
    assert.equal(result.get(3), 2);
    assert.equal(result.get(2), 1);
  }
});

test('1-way bottleneck when everyone excludes one person blames the excluders, not the target', () => {
  const participants = [
    { id: 1, name: 'Alice', excluded_ids: [4] },
    { id: 2, name: 'Bob', excluded_ids: [4] },
    { id: 3, name: 'Carol', excluded_ids: [4] },
    { id: 4, name: 'Dave', excluded_ids: [] }
  ];
  assert.throws(
    () => solveSecretSanta(participants),
    (err) => {
      assert.deepEqual(new Set(err.blockedNames), new Set(['Alice', 'Bob', 'Carol']));
      assert.ok(!err.blockedNames.includes('Dave'));
      return true;
    }
  );
});

test('verifyDrawIntegrity accepts valid draws and rejects missing, duplicate, self, or excluded assignments', () => {
  assert.equal(
    verifyDrawIntegrity([
      { id: 1, assigned_to_id: 2, excluded_ids: [3] },
      { id: 2, assigned_to_id: 3, excluded_ids: [] },
      { id: 3, assigned_to_id: 1, excluded_ids: [] }
    ]),
    true
  );

  // Missing assignment (someone left out)
  assert.throws(
    () =>
      verifyDrawIntegrity([
        { id: 1, assigned_to_id: 2, excluded_ids: [] },
        { id: 2, assigned_to_id: 1, excluded_ids: [] },
        { id: 3, assigned_to_id: null, excluded_ids: [] }
      ]),
    /no assigned recipient/
  );

  // Duplicate receiver (meaning someone gets 2 gifts and someone gets 0!)
  assert.throws(
    () =>
      verifyDrawIntegrity([
        { id: 1, assigned_to_id: 2, excluded_ids: [] },
        { id: 2, assigned_to_id: 1, excluded_ids: [] },
        { id: 3, assigned_to_id: 2, excluded_ids: [] }
      ]),
    /assigned more than once/
  );

  // Self draw
  assert.throws(
    () =>
      verifyDrawIntegrity([
        { id: 1, assigned_to_id: 1, excluded_ids: [] },
        { id: 2, assigned_to_id: 3, excluded_ids: [] },
        { id: 3, assigned_to_id: 2, excluded_ids: [] }
      ]),
    /assigned to themselves/
  );

  // Exclusion violation
  assert.throws(
    () =>
      verifyDrawIntegrity([
        { id: 1, assigned_to_id: 2, excluded_ids: [2] },
        { id: 2, assigned_to_id: 3, excluded_ids: [] },
        { id: 3, assigned_to_id: 1, excluded_ids: [] }
      ]),
    /violated exclusion/
  );
});
