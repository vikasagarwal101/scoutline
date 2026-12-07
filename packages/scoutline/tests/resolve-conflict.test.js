/**
 * General conflicting-claims resolution (public request version 2), driven
 * through the real lean engine over synthetic evidence.
 *
 * Request version 1 retired the specialist license controls: the pair-bound
 * `correctionOf` proof, `mirrors` collapsing, canonical-origin dispute sides
 * and the per-alternative entity/release scope partition. The rows below keep
 * what still applies — URL admission, bounded text, exact-key screening,
 * pre-runtime refusal, raw-URL lead seeding, advisory batch ordering,
 * refused-result confidentiality, receiver preservation and cancellation —
 * and pin the v2 proof rule: one claim supported and every other claim
 * positively refuted, each on the final retained evidence, with every
 * declared source read and assessed.
 *
 * Offline only: no real HTTP may leave this process.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as resolver from '../dist/lib/resolve-conflict.js';
import { ValidationError } from '../dist/lib/errors.js';

const { resolveConflict, selectAlternative, bindClaimVerdict } = resolver;

globalThis.fetch = () => { throw new Error('HTTP refused'); };

const FEDERATION = 'https://worldathletics.example.test/road-running/marathon';
const FEDERATION_ALIAS = 'https://worldathletics.example.test:443/road-running/marathon';
const OLYMPIC = 'https://olympics.example.test/athletics/marathon';
const PACKAGING = 'https://releases.example.test/exampleapp/2.4.0/packaging';
const SUMMARY = 'https://blog.example.test/marathon-summary';
const ROUNDED_SUMMARY = 'A marathon is roughly 42 km.';
const CRITERION = 'Prefer the reference that defines the standard.';

const TOPICS = {
  marathon: {
    question: 'What is the exact standard marathon distance?',
    scope: { measurement: 'standard race distance' },
    winner: { id: 'standard', claim: 'The standard distance is exactly 42.195 km.' },
    loser: { id: 'rounded', claim: 'The standard distance is exactly 42 km.' },
    proof: FEDERATION,
  },
  license: {
    question: 'Which license applies to ExampleApp 2.4.0?',
    scope: { project: 'ExampleApp', version: '2.4.0' },
    winner: { id: 'mit', claim: 'ExampleApp 2.4.0 is licensed under MIT.' },
    loser: { id: 'gpl', claim: 'ExampleApp 2.4.0 is licensed under GPL-3.0.' },
    proof: PACKAGING,
  },
};
const { marathon } = TOPICS;

/** Synthetic world: search returns `searchResults`, reads serve `docs`, and
 *  the judge marks a page `supports` or `refutes` a claim when
 *  `sides[url][claimId]` says so, or of unknown relevance (`unknown`) or
 *  relevant but neutral (any other word). An unlisted page is irrelevant. */
function world({ sides = {}, docs = {}, searchResults = [], failReads = [], judge } = {}) {
  const table = {
    [FEDERATION]: { standard: 'supports', rounded: 'refutes', miles: 'refutes' },
    [PACKAGING]: { mit: 'supports', gpl: 'refutes' },
    ...sides,
  };
  const contents = new Map([
    [FEDERATION, 'The official marathon distance is exactly 42.195 km.'],
    [PACKAGING, 'License: MIT applies to ExampleApp 2.4.0.'],
    [SUMMARY, ROUNDED_SUMMARY],
    [OLYMPIC, 'Olympics summary: the marathon is about 42 km.'],
    ...Object.entries(docs),
  ]);
  const calls = { search: [], read: [], judge: [] };
  const deps = {
    now: Date.now,
    search: async (query) => {
      calls.search.push(query);
      return typeof searchResults === 'function' ? searchResults(calls.search.length) : searchResults;
    },
    read: async (url) => {
      calls.read.push(url);
      if (failReads.includes(url)) throw new Error(`offline read failure: ${url}`);
      const content = contents.get(url);
      if (content === undefined) throw new Error(`unexpected read: ${url}`);
      return content;
    },
    judge: judge === undefined ? async (input) => {
      calls.judge.push(input);
      return {
        documents: input.documents.map((d) => {
          const side = table[d.url]?.[input.fieldId];
          if (side === 'unknown') return { evidenceId: d.evidenceId, relevant: null, supportsClaim: false, refutesClaim: false };
          return { evidenceId: d.evidenceId, relevant: side !== undefined, supportsClaim: side === 'supports', refutesClaim: side === 'refutes' };
        }),
      };
    } : judge,
  };
  return { calls, deps };
}

const request = (topic, extra = {}) => ({
  schemaVersion: 2, question: topic.question, scope: topic.scope, alternatives: [topic.winner, topic.loser], ...extra,
});
const withSource = (claim, url, title) => ({ ...claim, source: title === undefined ? { url } : { url, title } });
const byId = (resolution) => Object.fromEntries(resolution.alternatives.map((a) => [a.id, a]));
const cited = (alternative) => [...alternative.evidence.supporting, ...alternative.evidence.refuting];
const dispatchCount = (w) => [w.calls.search.length, w.calls.read.length, w.calls.judge.length];

// ---------------------------------------------------------------------------
// Selection on final evidence
// ---------------------------------------------------------------------------

for (const [label, topic, hinted, searchResults] of [
  ['marathon claims with a source hint', marathon, true, []],
  ['license claims found by search', TOPICS.license, false, [{ url: PACKAGING, title: 'Packaging' }]],
]) {
  test(`${label}: one source supporting one claim and refuting the other selects the supported claim`, async () => {
    const alternatives = hinted
      ? [withSource(topic.winner, topic.proof, 'reference'), withSource(topic.loser, topic.proof)]
      : [topic.winner, topic.loser];
    const w = world({ searchResults });
    const never = () => { throw new Error('the classifier path must not consult a value extractor'); };
    const { resolution, engineResult, cancelled } = await resolveConflict(
      request(topic, { alternatives, evidence: { criteria: [CRITERION] } }),
      { ...w.deps, extract: never, candidateJudge: never },
    );
    assert.equal(cancelled, false);
    assert.equal(resolution.schemaVersion, 2);
    assert.equal(resolution.status, 'resolved');
    assert.equal(resolution.selectedId, topic.winner.id);
    assert.equal(resolution.question, topic.question);
    assert.deepEqual(resolution.scope, topic.scope);
    assert.deepEqual(resolution.alternatives.map(({ id, claim, source }) => (source === undefined ? { id, claim } : { id, claim, source })), alternatives);
    const proof = engineResult.evidence.find((e) => e.url === topic.proof).evidenceId;
    const ids = byId(resolution);
    assert.deepEqual([ids[topic.winner.id].verdict, ids[topic.winner.id].evidence], ['supported', { supporting: [proof], refuting: [] }]);
    assert.deepEqual([ids[topic.loser.id].verdict, ids[topic.loser.id].evidence], ['refuted', { supporting: [], refuting: [proof] }]);
    assert.deepEqual(resolution.gaps, []);
    assert.deepEqual([engineResult.usage.searches, engineResult.usage.readsRetained, engineResult.usage.judgeCalls], [5, 1, 2]);
    // The caller's scope and criteria reach the judge unchanged for every claim.
    assert.equal(w.calls.judge.length, 2);
    for (const judged of w.calls.judge) {
      assert.deepEqual(judged.scope, topic.scope);
      assert.ok(judged.criteria.includes(CRITERION));
    }
  });
}

test('reversed alternative order preserves the caller list and still selects the supported claim', async () => {
  const w = world({ searchResults: [{ url: FEDERATION }] });
  const { resolution } = await resolveConflict(request(marathon, { alternatives: [marathon.loser, marathon.winner] }), w.deps);
  assert.deepEqual(resolution.alternatives.map((a) => a.id), ['rounded', 'standard']);
  assert.equal(resolution.selectedId, 'standard');
});

test('three claims resolve when both others are refuted; a fourth is refused before acquisition', async () => {
  const alternatives = [withSource(marathon.winner, FEDERATION), marathon.loser, { id: 'miles', claim: 'The standard distance is exactly 26.2 miles.' }];
  const w = world();
  const { resolution, engineResult } = await resolveConflict(request(marathon, { alternatives }), w.deps);
  assert.equal(resolution.status, 'resolved');
  assert.equal(resolution.selectedId, 'standard');
  assert.deepEqual(resolution.alternatives.map((a) => a.verdict), ['supported', 'refuted', 'refuted']);
  assert.equal(engineResult.usage.searches, 7);

  const refused = world();
  await assert.rejects(
    () => resolveConflict(request(marathon, { alternatives: [...alternatives, { id: 'fourth', claim: 'A fourth claim.' }] }), refused.deps),
    (error) => error instanceof ValidationError && /2 to 3 claims/.test(error.message),
  );
  assert.deepEqual(dispatchCount(refused), [0, 0, 0]);
});

// ---------------------------------------------------------------------------
// Honest partials: nothing is selected without the whole rule
// ---------------------------------------------------------------------------

test('a competing claim left unassessed by a spent judge budget blocks the selection', async () => {
  const w = world();
  const { resolution } = await resolveConflict(request(marathon, {
    alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser],
    limits: { maxJudgeAttempts: 1 },
  }), w.deps);
  const ids = byId(resolution);
  assert.equal(ids.standard.verdict, 'supported');
  assert.deepEqual([ids.rounded.verdict, ids.rounded.reason, ids.rounded.evidence], ['unresolved', 'judge_budget_exhausted', { supporting: [], refuting: [] }]);
  assert.equal(resolution.status, 'unresolved');
  assert.equal(resolution.selectedId, undefined);
  assert.deepEqual(resolution.gaps, [
    { requirement: 'claim:rounded', reason: 'judge_budget_exhausted' },
    { requirement: 'selection', reason: 'rounded is unresolved, not refuted' },
  ]);
});

test('contradictory evidence disputes a claim and cites each side by role', async () => {
  const w = world({ sides: { [OLYMPIC]: { standard: 'refutes', rounded: 'supports' } }, searchResults: [{ url: FEDERATION }, { url: OLYMPIC }] });
  const { resolution, engineResult } = await resolveConflict(request(marathon), w.deps);
  const side = (url) => engineResult.evidence.find((e) => e.url === url).evidenceId;
  assert.equal(resolution.status, 'disputed');
  assert.equal(resolution.selectedId, undefined);
  assert.deepEqual(byId(resolution).standard.evidence, { supporting: [side(FEDERATION)], refuting: [side(OLYMPIC)] });
  assert.deepEqual(byId(resolution).rounded.evidence, { supporting: [side(OLYMPIC)], refuting: [side(FEDERATION)] });
  assert.deepEqual(resolution.gaps, [{ requirement: 'selection', reason: 'no alternative is supported by accepted evidence' }]);
});

test('a disputed competitor blocks selection when every source is covered', async () => {
  // Exactly one claim is supported and nothing is unread or unassessed, so
  // only the requirement that every other claim be positively refuted
  // withholds the selection.
  const w = world({ sides: { [OLYMPIC]: { rounded: 'supports' } }, searchResults: [{ url: FEDERATION }, { url: OLYMPIC }] });
  const { resolution } = await resolveConflict(request(marathon, {
    alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser, { id: 'miles', claim: 'The standard distance is exactly 26.2 miles.' }],
  }), w.deps);
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.sourceAssessment ?? null]), [['supported', 'assessed'], ['disputed', null], ['refuted', null]]);
  assert.equal(resolution.status, 'disputed');
  assert.equal(resolution.selectedId, undefined);
  assert.deepEqual(resolution.gaps, [{ requirement: 'selection', reason: 'rounded is disputed, not refuted' }]);
});

test('two supported claims are both reported and leave the selection absent', async () => {
  const w = world({ sides: { [FEDERATION]: { standard: 'supports' }, [OLYMPIC]: { rounded: 'supports' } }, searchResults: [{ url: FEDERATION }, { url: OLYMPIC }] });
  const { resolution } = await resolveConflict(request(marathon), w.deps);
  assert.deepEqual(resolution.alternatives.map((a) => a.verdict), ['supported', 'supported']);
  assert.equal(resolution.status, 'unresolved');
  assert.equal(resolution.selectedId, undefined);
  assert.deepEqual(resolution.gaps, [{ requirement: 'selection', reason: '2 alternatives are supported; no unique selection' }]);
});

test('two refuted claims leave no selection', async () => {
  const w = world({ sides: { [FEDERATION]: { standard: 'refutes', rounded: 'refutes' } } });
  const { resolution } = await resolveConflict(request(marathon, {
    alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser],
  }), w.deps);
  assert.deepEqual(resolution.alternatives.map((a) => a.verdict), ['refuted', 'refuted']);
  assert.equal(resolution.status, 'unresolved');
  assert.equal(resolution.selectedId, undefined);
  assert.deepEqual(resolution.gaps, [{ requirement: 'selection', reason: 'no alternative is supported by accepted evidence' }]);
});

test('a declared source cut by the read budget is recorded as unread; a source with a known assessment adds no gap', async () => {
  const alternatives = [withSource(marathon.winner, FEDERATION), withSource(marathon.loser, SUMMARY, 'summary')];
  const limited = world();
  const { resolution } = await resolveConflict(request(marathon, { alternatives, limits: { maxUniqueReads: 1 } }), limited.deps);
  assert.deepEqual(limited.calls.read, [FEDERATION]);
  // The engine withholds acceptance while a lead stays unread.
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.sourceAssessment]), [
    ['unresolved', 'assessed'], ['unresolved', 'unread'],
  ]);
  assert.equal(resolution.status, 'unresolved');
  assert.equal(resolution.selectedId, undefined);
  // Only the unread source owes a source gap: the read and assessed one owes
  // none, because its own claim's field gap already says what is missing.
  assert.deepEqual(resolution.gaps, [
    { requirement: 'claim:standard', reason: 'counterevidence_not_acquired' },
    { requirement: 'claim:rounded', reason: 'counterevidence_not_acquired' },
    { requirement: 'source:rounded', reason: 'the declared source was not retained before acquisition stopped' },
    { requirement: 'selection', reason: 'no alternative is supported by accepted evidence' },
  ]);
});

test('a declared source that was not retained blocks selection and records its own gap; the same request resolves once it is read', async () => {
  const alternatives = [withSource(marathon.winner, FEDERATION), withSource(marathon.loser, SUMMARY)];
  for (const [options, reason] of [
    [{ failReads: [SUMMARY] }, 'the declared source could not be read'],
    [{ docs: { [SUMMARY]: 'x'.repeat(16_385) } }, 'the declared source exceeded the per-document evidence ceiling'],
  ]) {
    const w = world(options);
    const { resolution } = await resolveConflict(request(marathon, { alternatives }), w.deps);
    assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.sourceAssessment]), [['supported', 'assessed'], ['refuted', 'unread']]);
    assert.equal(resolution.status, 'unresolved');
    assert.equal(resolution.selectedId, undefined);
    assert.deepEqual(resolution.gaps, [
      { requirement: 'source:rounded', reason },
      { requirement: 'selection', reason: 'a declared source was not read, assessed or known to apply' },
    ]);
  }

  // Control: the identical request resolves once the source is readable. An
  // irrelevant source is recorded and never counts as refutation.
  const complete = world();
  const { resolution } = await resolveConflict(request(marathon, { alternatives }), complete.deps);
  assert.deepEqual(complete.calls.read, [FEDERATION, SUMMARY]);
  assert.equal(resolution.status, 'resolved');
  assert.equal(resolution.selectedId, 'standard');
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.sourceAssessment]), [['supported', 'assessed'], ['refuted', 'irrelevant']]);
  assert.deepEqual(byId(resolution).rounded.evidence, { supporting: [], refuting: [resolution.engine.evidenceIds[0]] });
});

test('a declared source of unknown relevance is not coverage, even when the engine accepts both verdicts', async () => {
  const w = world({ sides: { [SUMMARY]: { standard: 'unknown', rounded: 'unknown' } } });
  const alternatives = [withSource(marathon.winner, FEDERATION), withSource(marathon.loser, SUMMARY)];
  const { resolution, engineResult } = await resolveConflict(request(marathon, { alternatives }), w.deps);
  assert.deepEqual([engineResult.requirements.standard.value, engineResult.requirements.rounded.value], ['supported', 'refuted']);
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.sourceAssessment]), [['supported', 'assessed'], ['refuted', 'unknown']]);
  assert.equal(resolution.status, 'unresolved');
  assert.equal(resolution.selectedId, undefined);
  assert.deepEqual(resolution.gaps, [
    { requirement: 'source:rounded', reason: 'the declared source was assessed but its relevance to this claim is unknown' },
    { requirement: 'selection', reason: 'a declared source was not read, assessed or known to apply' },
  ]);
});

test('a source assessment counts only from a judgment over the final evidence', async () => {
  // Both sources are read and judged, then a search surfaces one more page.
  // The spent judge budget leaves the earlier round stale, so it proves
  // nothing about the declared sources on the final evidence.
  const w = world({ searchResults: [{ url: OLYMPIC }] });
  const alternatives = [withSource(marathon.winner, FEDERATION), withSource(marathon.loser, SUMMARY)];
  const { resolution, engineResult } = await resolveConflict(request(marathon, { alternatives, limits: { maxJudgeAttempts: 1 } }), w.deps);
  assert.equal(engineResult.evidence.length, 3);
  assert.equal(w.calls.judge.length, 1);
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.sourceAssessment]), [['unresolved', 'unassessed'], ['unresolved', 'unassessed']]);
  assert.deepEqual(resolution.gaps.map(({ requirement }) => requirement), ['claim:standard', 'claim:rounded', 'source:standard', 'source:rounded', 'selection']);
  assert.deepEqual(resolution.gaps.filter(({ requirement }) => requirement.startsWith('source:')).map(({ reason }) => reason), [
    'the declared source was retained but not assessed for this claim', 'the declared source was retained but not assessed for this claim',
  ]);
});

test('a spent read budget leaves contrary coverage unacquired and reports an honest partial', async () => {
  const w = world({ searchResults: (count) => (count === 1 ? [{ url: FEDERATION }] : [{ url: OLYMPIC }]) });
  const { resolution, engineResult } = await resolveConflict(request(marathon, { limits: { maxUniqueReads: 1 } }), w.deps);
  assert.deepEqual(w.calls.read, [FEDERATION]);
  assert.equal(engineResult.usage.searches, 5);
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.reason]), [
    ['unresolved', 'counterevidence_not_acquired'], ['unresolved', 'counterevidence_not_acquired'],
  ]);
  assert.equal(resolution.status, 'unresolved');
  assert.equal(resolution.selectedId, undefined);
  assert.ok(resolution.alternatives.every((a) => cited(a).length === 0), 'an unaccepted judgment cites no evidence');
});

test('a lower search ceiling reaches the engine', async () => {
  const w = world();
  const { resolution } = await resolveConflict(request(marathon, {
    alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser], limits: { maxSearchAttempts: 1 },
  }), w.deps);
  assert.equal(w.calls.search.length, 1);
  assert.equal(resolution.engine.usage.searches, 1);
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.reason]), [
    ['unresolved', 'counterevidence_not_acquired'], ['unresolved', 'counterevidence_not_acquired'],
  ]);
});

test('without a semantic judge every claim stays unresolved with its reason', async () => {
  const w = world({ judge: null });
  const { resolution, engineResult } = await resolveConflict(request(marathon, {
    alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser],
  }), w.deps);
  assert.equal(engineResult.evidence.length, 1, 'evidence is still gathered');
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.reason]), [
    ['unresolved', 'no_semantic_judge'], ['unresolved', 'no_semantic_judge'],
  ]);
  assert.equal(resolution.status, 'unresolved');
  assert.equal(resolution.selectedId, undefined);
});

test('gap names stay unambiguous for claim ids that resemble them', async () => {
  // "selection" and "source:a" are valid claim ids: their gaps must not
  // collide with the selection gap or with another claim's source gap.
  const w = world({ judge: null });
  const { resolution } = await resolveConflict(request(marathon, { alternatives: [
    { id: 'selection', claim: 'The distance is exactly 42.195 km.' },
    { id: 'source:a', claim: 'The distance is exactly 42 km.', source: { url: FEDERATION } },
  ] }), w.deps);
  assert.deepEqual(resolution.alternatives.map(({ id }) => id), ['selection', 'source:a'], 'original ids are kept');
  assert.deepEqual(resolution.gaps.map(({ requirement }) => requirement), ['claim:selection', 'claim:source:a', 'source:source:a', 'selection']);
});

// ---------------------------------------------------------------------------
// Acquisition-boundary guards carried over from version 1
// ---------------------------------------------------------------------------

test('exact duplicate source URLs seed one fetch and keep every alternative', async () => {
  const alternatives = [withSource(marathon.winner, FEDERATION), withSource(marathon.loser, FEDERATION)];
  const w = world();
  const { resolution, engineResult } = await resolveConflict(request(marathon, { alternatives }), w.deps);
  assert.deepEqual(w.calls.read, [FEDERATION]);
  assert.equal(engineResult.evidence.length, 1);
  assert.equal(resolution.status, 'resolved');
  assert.deepEqual(resolution.alternatives.map(({ id, source }) => [id, source.url]), [['standard', FEDERATION], ['rounded', FEDERATION]]);
});

test('declared aliases are all seeded as raw URLs (distinct fetches are never collapsed)', async () => {
  const alternatives = [
    withSource(marathon.winner, FEDERATION),
    withSource(marathon.loser, FEDERATION_ALIAS),
    withSource({ id: 'miles', claim: 'The standard distance is exactly 26.2 miles.' }, OLYMPIC),
  ];
  // The alias shares a canonical identity with the federation page but
  // serves different bytes: it is its own fetch, never suppressed.
  const w = world({ docs: { [FEDERATION_ALIAS]: ROUNDED_SUMMARY, [OLYMPIC]: ROUNDED_SUMMARY } });
  const { resolution, engineResult } = await resolveConflict(request(marathon, { alternatives }), w.deps);
  assert.deepEqual([...w.calls.read].sort(), [FEDERATION, FEDERATION_ALIAS, OLYMPIC].sort());
  assert.equal(engineResult.evidence.length, 3);
  assert.deepEqual(resolution.alternatives.map((a) => [a.verdict, a.sourceAssessment]), [['supported', 'assessed'], ['refuted', 'irrelevant'], ['refuted', 'irrelevant']]);
  assert.equal(resolution.selectedId, 'standard');
});

test('a fresh-identity hit outranks an alias within the same batch under a tight budget', async () => {
  // One read slot is left when a batch returns the alias of the already-read
  // page first and a distinct opposing page second. The alias is ordered
  // behind, so the opposing record gets the slot and is judged.
  const w = world({
    sides: { [OLYMPIC]: { standard: 'refutes' } },
    docs: { [FEDERATION_ALIAS]: ROUNDED_SUMMARY },
    searchResults: [{ url: FEDERATION_ALIAS, title: 'alias first' }, { url: OLYMPIC, title: 'opposition second' }],
  });
  const { resolution } = await resolveConflict(request(marathon, {
    alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser], limits: { maxUniqueReads: 2 },
  }), w.deps);
  assert.ok(w.calls.read.includes(FEDERATION), 'the declared source was read');
  assert.ok(w.calls.read.includes(OLYMPIC), 'the fresh opposing identity received the slot');
  assert.ok(!w.calls.read.includes(FEDERATION_ALIAS), 'the alias was ordered behind and not read');
  assert.equal(byId(resolution).standard.verdict, 'disputed', 'the opposing record was acquired and judged');
  const receipt = resolution.notes.find((n) => n.startsWith('search-batch-advisory-order:'));
  assert.ok(receipt, 'the batch reorder is recorded as advisory ordering');
  assert.ok(!/assessed|covered|admitted/.test(receipt), 'the note makes no admission, assessment or coverage claim');
});

test('refused search results never leak the raw URL; a spent budget keeps alternatives and gaps', async () => {
  const w = world({ searchResults: [
    { url: 'https://user:secret-token@releases.example.test/notice', title: 'credential carrier' },
    { url: 'http://10.0.0.5/exampleapp/notice', title: 'local imposter' },
  ] });
  const { resolution } = await resolveConflict(request(marathon, {
    alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser], limits: { maxUniqueReads: 1, maxSearchAttempts: 1 },
  }), w.deps);
  assert.deepEqual(w.calls.read, [FEDERATION], 'only the declared source is read; no refused URL');
  assert.equal(resolution.notes.filter((n) => n.startsWith('search-result-refused:')).length, 2);
  assert.ok(resolution.notes.every((n) => !n.includes('secret-token') && !n.includes('user:')), 'no credential material echoed');
  assert.deepEqual(resolution.alternatives.map(({ id }) => id), ['standard', 'rounded']);
  assert.deepEqual(resolution.alternatives.map((a) => a.reason), ['counterevidence_not_acquired', 'counterevidence_not_acquired']);
  assert.equal(resolution.status, 'unresolved');
});

test('a pre-aborted caller signal vetoes the projection with zero acquisition', async () => {
  const w = world();
  const outcome = await resolveConflict(request(marathon), { ...w.deps, externalSignal: AbortSignal.abort() });
  assert.equal(outcome.cancelled, true);
  assert.equal(outcome.resolution, null);
  assert.ok(Object.values(outcome.engineResult.requirements).every((row) => row.reason === 'cancelled'));
  assert.deepEqual(dispatchCount(w), [0, 0, 0]);
});

test('an abort after entered work vetoes the projection; retained evidence stays visible for audit', async () => {
  const w = world();
  const controller = new AbortController();
  const abortingRead = async (url, options) => {
    const content = await w.deps.read(url, options);
    if (w.calls.read.length === 1) controller.abort();
    return content;
  };
  const outcome = await resolveConflict(
    request(marathon, { alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser] }),
    { ...w.deps, read: abortingRead, externalSignal: controller.signal },
  );
  assert.equal(outcome.cancelled, true);
  assert.equal(outcome.resolution, null);
  assert.ok(outcome.engineResult.evidence.length >= 1, 'audit-only evidence retained before the abort');
  assert.ok(Object.values(outcome.engineResult.requirements).some((row) => row.reason === 'cancelled'));
});

test('class-instance deps keep their original receiver, including private fields', async () => {
  // A class whose now() reads a PRIVATE field throws TypeError when a
  // delegating proxy becomes the receiver: every forwarded member must be
  // invoked with the original object.
  const w = world();
  class Deps {
    #clock = Date.now();
    get externalSignal() { return undefined; }
    now() { return this.#clock; }
    get search() { return this.inner.search; }
    get read() { return this.inner.read; }
    get judge() { return this.inner.judge; }
    get extract() { return this.inner.extract; }
    get candidateJudge() { return this.inner.candidateJudge; }
    get extractorRevision() { return this.inner.extractorRevision; }
    constructor(inner) { this.inner = inner; }
  }
  const { resolution, engineResult } = await resolveConflict(
    request(marathon, { alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser] }),
    new Deps(w.deps),
  );
  assert.equal(engineResult.status, 'complete', 'engine ran with private-field class deps');
  assert.equal(resolution.status, 'resolved');
});

// ---------------------------------------------------------------------------
// Trust boundary: zero acquisition on failure
// ---------------------------------------------------------------------------

const claim = (id, extra = {}) => ({ id, claim: `Claim ${id}.`, ...extra });
const base = () => request(marathon, { alternatives: [withSource(marathon.winner, FEDERATION), marathon.loser] });
const BAD = [
  ['missing question', (r) => ({ ...r, question: undefined })],
  ['oversized question', (r) => ({ ...r, question: 'q'.repeat(600) })],
  ['one alternative', (r) => ({ ...r, alternatives: r.alternatives.slice(0, 1) })],
  ['alternatives not an array', (r) => ({ ...r, alternatives: { standard: '42.195 km' } })],
  ['unknown request key', (r) => ({ ...r, answer: '42.195 km' })],
  ['unknown evidence key', (r) => ({ ...r, evidence: { rules: [] } })],
  ['criteria not an array', (r) => ({ ...r, evidence: { criteria: CRITERION } })],
  ['empty criterion', (r) => ({ ...r, evidence: { criteria: [''] } })],
  ['scope not an object', (r) => ({ ...r, scope: 'marathon' })],
  ['empty scope key', (r) => ({ ...r, scope: { '': 'standard' } })],
  ['non-string scope value', (r) => ({ ...r, scope: { year: 2026 } })],
  ['reserved scope key', (r) => ({ ...r, scope: JSON.parse('{"__proto__":"standard"}') })],
  ['alternative not an object', (r) => ({ ...r, alternatives: ['standard', r.alternatives[1]] })],
  ['legacy value instead of claim', (r) => ({ ...r, alternatives: [claim('a', { value: '42.195 km' }), r.alternatives[1]] })],
  ['legacy alternative scope', (r) => ({ ...r, alternatives: [claim('a', { scope: { entity: 'marathon' } }), r.alternatives[1]] })],
  ['legacy correctionOf', (r) => ({ ...r, alternatives: [claim('a', { correctionOf: 'rounded' }), r.alternatives[1]] })],
  ['legacy mirrors', (r) => ({ ...r, alternatives: [claim('a', { mirrors: [] }), r.alternatives[1]] })],
  ['empty id', (r) => ({ ...r, alternatives: [claim(''), r.alternatives[1]] })],
  ['oversized id', (r) => ({ ...r, alternatives: [claim('x'.repeat(600)), r.alternatives[1]] })],
  ['duplicate ids', (r) => ({ ...r, alternatives: [claim('a'), claim('a')] })],
  ['missing claim text', (r) => ({ ...r, alternatives: [{ id: 'a', source: { url: FEDERATION } }, r.alternatives[1]] })],
  ['oversized claim text', (r) => ({ ...r, alternatives: [claim('a', { claim: 'c'.repeat(600) }), r.alternatives[1]] })],
  ['source not an object', (r) => ({ ...r, alternatives: [claim('a', { source: FEDERATION }), r.alternatives[1]] })],
  ['unknown source key', (r) => ({ ...r, alternatives: [claim('a', { source: { url: FEDERATION, publisher: 'x' } }), r.alternatives[1]] })],
  ['empty source title', (r) => ({ ...r, alternatives: [claim('a', { source: { url: FEDERATION, title: '' } }), r.alternatives[1]] })],
  ['non-http source', (r) => ({ ...r, alternatives: [claim('a', { source: { url: 'ftp://nope/example' } }), r.alternatives[1]] })],
  ['local host', (r) => ({ ...r, alternatives: [claim('a', { source: { url: 'http://localhost/notice' } }), r.alternatives[1]] })],
  ['private address', (r) => ({ ...r, alternatives: [claim('a', { source: { url: 'http://192.168.1.4/notice' } }), r.alternatives[1]] })],
  ['userinfo URL', (r) => ({ ...r, alternatives: [claim('a', { source: { url: 'https://user:secret-token@releases.example.test/notice' } }), r.alternatives[1]] })],
  ['unknown limit key', (r) => ({ ...r, limits: { evilKey: 1, maxUniqueReads: 1 } })],
  ['limit above the engine ceiling', (r) => ({ ...r, limits: { maxSearchAttempts: 8 } })],
  ['zero limit', (r) => ({ ...r, limits: { maxUniqueReads: 0 } })],
  ['fractional limit', (r) => ({ ...r, limits: { maxJudgeAttempts: 1.5 } })],
  ['negative limit', (r) => ({ ...r, limits: { maxUniqueReads: -1 } })],
  ['not-a-number limit', (r) => ({ ...r, limits: { maxUniqueReads: NaN } })],
  ['infinite limit', (r) => ({ ...r, limits: { maxUniqueReads: Infinity } })],
  ['numeric string limit', (r) => ({ ...r, limits: { maxUniqueReads: '2' } })],
];

test('malformed or inadmissible requests fail before any acquisition', async () => {
  const w = world();
  for (const [label, mutate] of BAD) {
    await assert.rejects(() => resolveConflict(mutate(base()), w.deps), (error) => {
      assert.ok(error instanceof ValidationError, label);
      assert.ok(!/secret-token/.test(error.message), `${label}: no credential material echoed`);
      return true;
    }, label);
  }
  assert.deepEqual(dispatchCount(w), [0, 0, 0]);
});

test('reserved ids are refused by name before a requirement map is keyed with them', async () => {
  // "__proto__" as a plain-object key would reach the prototype setter; the
  // resolver's own refusal must come first, not the compiler's.
  const w = world();
  for (const id of ['__proto__', 'constructor', 'prototype']) {
    await assert.rejects(
      () => resolveConflict({ ...base(), alternatives: [claim(id), base().alternatives[1]] }, w.deps),
      /alternative id is reserved/,
    );
  }
  assert.deepEqual(dispatchCount(w), [0, 0, 0]);
});

test('scope values and criteria take the engine validation only: no byte ceiling at this boundary', async () => {
  // The 512-byte ceiling names question, id, claim and source title. Scope
  // keys must be non-empty and scope values strings, which may be empty;
  // criteria must be non-empty strings. That is the shared compiler's rule,
  // and their length is not bounded here.
  const scopeValue = 's'.repeat(600);
  const criterion = 'c'.repeat(600);
  const scope = { ...marathon.scope, note: scopeValue, quiet: '' };
  const w = world({ searchResults: [{ url: FEDERATION }] });
  const { resolution } = await resolveConflict(request(marathon, { scope, evidence: { criteria: [criterion] } }), w.deps);
  assert.equal(resolution.status, 'resolved');
  assert.deepEqual(resolution.scope, scope);
  assert.ok(w.calls.judge.length >= 2);
  for (const judged of w.calls.judge) {
    assert.deepEqual(judged.scope, scope);
    assert.ok(judged.criteria.includes(criterion));
  }
});

test('an inadmissible derived contract is refused before the runtime factory runs', async () => {
  // The engine compiler owns scope, criteria and limit values; its refusal
  // must land before any runtime is composed.
  let factories = 0;
  for (const extra of [
    { limits: { maxSearchAttempts: 8 } },
    { scope: JSON.parse('{"__proto__":"standard"}') },
    { evidence: { criteria: [''] } },
  ]) {
    await assert.rejects(
      () => resolveConflict({ ...base(), ...extra }, async () => { factories += 1; return {}; }),
      ValidationError,
    );
  }
  assert.equal(factories, 0, 'no runtime was composed for a refused contract');
});

test('an unknown limit key is rejected by name before any value accessor runs', async () => {
  const w = world();
  const limits = { maxUniqueReads: 2 };
  let accessorRuns = 0;
  Object.defineProperty(limits, 'evilAccessor', { enumerable: true, get: () => { accessorRuns += 1; return 1; } });
  await assert.rejects(
    () => resolveConflict(request(marathon, { alternatives: base().alternatives, limits }), w.deps),
    (error) => {
      assert.ok(error instanceof ValidationError);
      assert.ok(error.message.includes('readBatchSize') && error.message.includes('deadlineMs'), 'the allowed keys are named');
      assert.ok(!error.message.includes('evilAccessor'), 'the untrusted key is never echoed');
      return true;
    },
  );
  assert.equal(accessorRuns, 0, 'an unknown-key value accessor never executed');
});

/** The published version 1 shape: an entity/release scope and alternative
 *  values, with the research question left implicit. */
const V1_LICENSE = { schemaVersion: 1, scope: { entity: 'ExampleApp', release: '2.4.0' }, alternatives: [
  { id: 'notice', value: 'GPL-3.0', source: { url: PACKAGING }, scope: { entity: 'ExampleApp', release: '2.4.0' } },
  { id: 'correction', value: 'MIT', correctionOf: 'notice', source: { url: SUMMARY }, scope: { entity: 'ExampleApp', release: '2.4.0' } },
] };
const V1_MARATHON = { schemaVersion: 1, scope: { entity: 'marathon', release: 'standard' }, alternatives: [
  { id: 'standard', value: '42.195 km', source: { url: FEDERATION }, scope: { entity: 'marathon', release: 'standard' } },
  { id: 'rounded', value: '42 km', source: { url: OLYMPIC }, scope: { entity: 'marathon', release: 'standard' } },
] };

test('version 1 requests, with or without the license domain, are refused with migration help', async () => {
  const w = world();
  for (const legacy of [V1_LICENSE, V1_MARATHON, { ...V1_LICENSE, domain: 'software-release-license' }]) {
    await assert.rejects(() => resolveConflict(legacy, w.deps), (error) => {
      assert.ok(error instanceof ValidationError);
      assert.match(error.message, /schemaVersion must be 2/);
      for (const step of [/version 2/, /question/, /claim/, /scope/, /source/, /evidence\.criteria/, /correction/, /2 or 3/]) assert.match(error.help, step);
      return true;
    });
  }
  // A version 2 request that still carries a version 1 field is refused the same way.
  for (const legacy of [{ domain: 'software-release-license' }]) {
    await assert.rejects(() => resolveConflict({ ...base(), ...legacy }, w.deps), (error) => {
      assert.match(error.message, /unsupported/);
      assert.match(error.help, /version 2/);
      return true;
    });
  }
  assert.deepEqual(dispatchCount(w), [0, 0, 0]);
});

// ---------------------------------------------------------------------------
// The rule and the binding, pinned directly
// ---------------------------------------------------------------------------

test('selectAlternative requires one supported claim, every other refuted, and full source coverage', () => {
  const claim = (id, verdict, sourceCovered = true) => ({ id, verdict, sourceCovered });
  assert.equal(selectAlternative([claim('a', 'refuted'), claim('b', 'supported')]), 'b');
  assert.equal(selectAlternative([claim('a', 'supported'), claim('b', 'refuted')]), 'a');
  assert.equal(selectAlternative([claim('a', 'supported'), claim('b', 'refuted'), claim('c', 'refuted')]), 'a');
  // Refutation guard: an unassessed or disputed competitor is never skipped.
  for (const verdict of ['unresolved', 'disputed', 'supported']) {
    assert.equal(selectAlternative([claim('a', 'supported'), claim('b', verdict)]), undefined, verdict);
  }
  assert.equal(selectAlternative([claim('a', 'refuted'), claim('b', 'refuted')]), undefined);
  // Source-coverage guard: it applies to the winner and to a refuted competitor alike.
  assert.equal(selectAlternative([claim('a', 'supported', false), claim('b', 'refuted')]), undefined);
  assert.equal(selectAlternative([claim('a', 'supported'), claim('b', 'refuted', false)]), undefined);
});

test('bindClaimVerdict fails closed when an accepted row cannot be bound to the final evidence', () => {
  const record = (evidenceId) => ({ evidenceId, url: `https://e.test/${evidenceId}`, title: evidenceId, content: 'text', byteLength: 4, origins: [] });
  const evidence = [record('e1'), record('e2')];
  const refuted = (evidenceId) => ({ evidenceId, relevant: true, supportsClaim: false, refutesClaim: true });
  const irrelevant = (evidenceId) => ({ evidenceId, relevant: false, supportsClaim: false, refutesClaim: false });
  const bound = { status: 'satisfied', value: 'refuted', assessments: [[refuted('e1'), irrelevant('e2')]] };
  assert.deepEqual(bindClaimVerdict(bound, evidence), { verdict: 'refuted', supporting: [], refuting: ['e1'] });
  // Judged before the second record was retained: a stale round binds nothing.
  assert.deepEqual(bindClaimVerdict({ ...bound, assessments: [[refuted('e1')]] }, evidence), { verdict: 'unresolved', reason: 'verdict_unbound', supporting: [], refuting: [] });
  // An accepted value without a positive verdict of its role binds nothing.
  assert.equal(bindClaimVerdict({ ...bound, value: 'supported' }, evidence).reason, 'verdict_unbound');
  assert.equal(bindClaimVerdict({ ...bound, value: 'disputed' }, evidence).reason, 'verdict_unbound');
  // An engine stop passes its own reason through and cites no evidence.
  assert.deepEqual(bindClaimVerdict({ status: 'unresolved', reason: 'judge_budget_exhausted' }, evidence), { verdict: 'unresolved', reason: 'judge_budget_exhausted', supporting: [], refuting: [] });
  assert.deepEqual(bindClaimVerdict(undefined, evidence), { verdict: 'unresolved', reason: 'unassessed', supporting: [], refuting: [] });
});
