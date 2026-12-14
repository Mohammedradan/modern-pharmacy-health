import test from 'node:test';
import assert from 'node:assert/strict';
import { collectReleaseEvidence, formatReleaseEvidence } from '../release-evidence.mjs';

function fakeExec({ shas = {}, runs = {}, failures = {} } = {}) {
  const calls = [];
  const fail = (message, stderr) => {
    const error = new Error(message);
    error.stderr = stderr;
    throw error;
  };
  const exec = async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'git') {
      const ref = args[args.length - 1].replace(/\^\{commit\}$/, '');
      if (failures[ref]) fail('exit 128', failures[ref]);
      const sha = shas[ref];
      if (!sha) fail('exit 128', `fatal: ambiguous argument '${ref}'`);
      return `${sha}\n`;
    }
    if (command === 'gh' && args[0] === 'repo') {
      return '{"nameWithOwner":"example/repo"}\n';
    }
    if (command === 'gh') {
      const shaArg = args.find(arg => arg.startsWith('head_sha='));
      const sha = shaArg?.slice('head_sha='.length);
      if (failures[sha]) fail('exit 1', failures[sha]);
      return JSON.stringify(runs[sha] ?? []);
    }
    throw new Error(`unexpected command: ${command}`);
  };
  return { exec, calls };
}

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

test('collects workflow runs per commit and formats a paste-ready markdown block', async () => {
  const { exec, calls } = fakeExec({
    shas: { HEAD: SHA_A, 'v1.0.0': SHA_B },
    runs: {
      [SHA_A]: [
        { name: 'Phase 2 platform validation', status: 'completed', conclusion: 'success',
          url: 'https://github.com/example/repo/actions/runs/1', headSha: SHA_A,
          createdAt: '2026-12-14T10:00:00Z' },
        { name: 'Android CI build', status: 'completed', conclusion: 'success',
          url: 'https://github.com/example/repo/actions/runs/2', headSha: SHA_A,
          createdAt: '2026-12-14T10:05:00Z' },
        { name: 'Stray run from another commit', status: 'completed', conclusion: 'success',
          url: 'https://github.com/example/repo/actions/runs/9', headSha: SHA_B,
          createdAt: '2026-12-14T09:00:00Z' }
      ],
      [SHA_B]: [
        { name: 'Phase 2 platform validation', status: 'in_progress', conclusion: null,
          url: 'https://github.com/example/repo/actions/runs/3', headSha: SHA_B,
          createdAt: '2026-12-14T11:00:00Z' }
      ]
    }
  });

  const evidence = await collectReleaseEvidence({ commits: ['HEAD', 'v1.0.0'], exec });
  assert.equal(evidence.length, 2);
  assert.equal(evidence[0].sha, SHA_A);
  assert.equal(evidence[0].runs.length, 2);
  assert.equal(evidence[1].sha, SHA_B);

  const markdown = formatReleaseEvidence(evidence);
  assert.match(markdown, /outside the repository/);
  assert.match(markdown, new RegExp(`## \`\\${SHA_A.slice(0, 12)}\``));
  assert.match(markdown, /\| Phase 2 platform validation \| success \|/);
  assert.match(markdown, /actions\/runs\/2/);
  assert.match(markdown, /\| Android CI build \| success \|/);
  assert.match(markdown, /\| Phase 2 platform validation \| in_progress \|/);
  assert.ok(!markdown.includes(SHA_A), 'full shas stay in the data, short shas in headings');

  assert.deepEqual(calls[0], ['gh', 'repo', 'view', '--json', 'nameWithOwner']);
  assert.deepEqual(calls[1], ['git', 'rev-parse', '--verify', 'HEAD^{commit}']);
  assert.deepEqual(calls[2].slice(0, 3), ['gh', 'api', '--method']);
  assert.equal(calls[2][3], 'GET');
  assert.equal(calls[2][4], 'repos/example/repo/actions/runs');
  assert.ok(calls[2].includes(`head_sha=${SHA_A}`));
  assert.ok(calls[2].includes('per_page=100'));
  assert.ok(!markdown.includes('Stray run from another commit'),
    'runs from other commits must be filtered out even if the API returns them');
});

test('flags a commit with no workflow runs instead of silently omitting it', async () => {
  const { exec } = fakeExec({ shas: { HEAD: SHA_A }, runs: { [SHA_A]: [] } });
  const evidence = await collectReleaseEvidence({ commits: ['HEAD'], exec });
  const markdown = formatReleaseEvidence(evidence);
  assert.match(markdown, /No workflow runs found for this commit/);
  assert.match(markdown, /PR head sha/);
  assert.match(markdown, new RegExp(`## \`\\${SHA_A.slice(0, 12)}\``));
});

test('surfaces unresolvable commits and gh failures as clear errors', async () => {
  const { exec } = fakeExec({
    shas: { HEAD: SHA_A },
    failures: { 'bad-ref': "fatal: ambiguous argument 'bad-ref'" }
  });
  await assert.rejects(
    () => collectReleaseEvidence({ commits: ['bad-ref'], exec }),
    /Cannot resolve commit "bad-ref".*ambiguous argument/s
  );

  const ghFailure = fakeExec({
    shas: { HEAD: SHA_A },
    failures: { [SHA_A]: 'HTTP 403: rate limit exceeded' }
  });
  await assert.rejects(
    () => collectReleaseEvidence({ commits: ['HEAD'], exec: ghFailure.exec }),
    /gh api workflow-runs query failed.*rate limit exceeded/s
  );

  await assert.rejects(
    () => collectReleaseEvidence({ commits: [], exec }),
    /non-empty array/
  );
  await assert.rejects(
    () => collectReleaseEvidence({
      commits: ['HEAD'],
      exec: async command => (command === 'gh' ? '{"nameWithOwner":"example/repo"}' : 'not-a-sha')
    }),
    /not a commit sha/
  );
});
