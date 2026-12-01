import {readFileSync} from 'node:fs';
import test from 'ava';
import {
	auditWorkflowProblems,
	checksumFile,
	extractChangelog,
	releaseDecision,
	releaseGateProblems,
	releaseNotes,
} from './release.mjs';

test('REL-09 a version that was never bumped is not released', t => {
	const decision = releaseDecision({version: '0.0.0', exists: false});
	t.false(decision.release);
	t.regex(decision.reason, /never been versioned/);
});

test('REL-09 a version that already has a release is not released again', t => {
	const decision = releaseDecision({
		version: '0.1.0-alpha.0',
		exists: true,
	});
	t.false(decision.release);
	t.regex(decision.reason, /already/);
});

test('REL-09 a new alpha version is released as a prerelease with a v tag', t => {
	t.deepEqual(releaseDecision({version: '0.1.0-alpha.0', exists: false}), {
		release: true,
		prerelease: true,
		tag: 'v0.1.0-alpha.0',
		reason: 'v0.1.0-alpha.0 has no release yet',
	});
});

test('REL-09 a stable version is not marked as a prerelease', t => {
	const decision = releaseDecision({version: '1.0.0', exists: false});
	t.true(decision.release);
	t.false(decision.prerelease);
});

test('REL-09 a version that is not plain semver is refused, never passed to a shell', t => {
	for (const version of ['', 'v1.0.0', '1.0', '1.0.0; rm -rf /', '$(id)']) {
		t.throws(() => releaseDecision({version, exists: false}), {
			message: /not a valid version/,
		});
	}
});

test('REL-12 checksums use the sha256sum layout, sorted by name', t => {
	const text = checksumFile([
		{name: 'b.dmg', sha256: 'b'.repeat(64)},
		{name: 'a.exe', sha256: 'a'.repeat(64)},
	]);
	t.is(text, `${'a'.repeat(64)}  a.exe\n${'b'.repeat(64)}  b.dmg\n`);
});

test('REL-12 a checksum that is not 64 hex characters is refused', t => {
	t.throws(() => checksumFile([{name: 'a.exe', sha256: 'xyz'}]), {
		message: /SHA-256/,
	});
});

test('REL-12 a file name that could break the checksum layout is refused', t => {
	for (const name of ['a\nb.exe', 'a b/../c.exe', '../a.exe', '']) {
		t.throws(
			() => checksumFile([{name, sha256: 'a'.repeat(64)}]),
			undefined,
			name,
		);
	}
});

const changelog = [
	'# 0.1.0-alpha.1',
	'',
	'- second change',
	'',
	'# 0.1.0-alpha.0',
	'',
	'- first change',
	'- another change',
	'',
].join('\n');

test('REL-09 the changelog section for one version is extracted, and only that one', t => {
	t.is(
		extractChangelog(changelog, '0.1.0-alpha.0'),
		'- first change\n- another change',
	);
	t.is(extractChangelog(changelog, '0.1.0-alpha.1'), '- second change');
});

test('REL-09 a version missing from the changelog is an error, not an empty release', t => {
	t.throws(() => extractChangelog(changelog, '0.2.0'), {
		message: /no changelog entry/,
	});
	t.throws(() => extractChangelog('# 0.1.0-alpha.0\n\n', '0.1.0-alpha.0'), {
		message: /no changelog entry/,
	});
});

test('REL-09 a version is matched whole, not as a prefix of a longer one', t => {
	const text = '# 0.1.0-alpha.10\n\n- ten\n\n# 0.1.0-alpha.1\n\n- one\n';
	t.is(extractChangelog(text, '0.1.0-alpha.1'), '- one');
});

test('REL-10 prerelease notes state pre-v0.1 status and that the build is unsigned', t => {
	const notes = releaseNotes({
		version: '0.1.0-alpha.0',
		prerelease: true,
		changelog: '- first change',
	});
	t.regex(notes, /pre-v0\.1/i);
	t.regex(notes, /stability is not promised/i);
	t.regex(notes, /not signed/);
	t.regex(notes, /SHA256SUMS\.txt/);
	t.regex(
		notes,
		/gh attestation verify <file> --repo Nano-Collective\/nanocoder-desktop/,
	);
	t.regex(notes, /- first change/);
	t.false(notes.includes(String.fromCharCode(0x2014)));
});

test('REL-10 a stable release does not carry the pre-v0.1 notice', t => {
	const notes = releaseNotes({
		version: '1.0.0',
		prerelease: false,
		changelog: '- change',
	});
	t.notRegex(notes, /pre-v0\.1/i);
});

const scripts = {
	'test:release': 'pnpm test:format && pnpm test:ava',
	'test:audit': 'pnpm audit --audit-level=high',
	'test:all': 'pnpm test:release && pnpm test:audit',
};
const gate = run =>
	[
		'jobs:',
		'  gate:',
		'    steps:',
		'      - run: pnpm install --frozen-lockfile',
		`      - run: ${run}`,
		'  build:',
		'    steps:',
		'      - run: pnpm test:all',
	].join('\n');

test('REL-09 the release gate leaves the audit out, so an advisory published after the Version PR cannot stop a release', t => {
	t.deepEqual(releaseGateProblems(gate('pnpm test:release'), scripts), []);
	t.deepEqual(releaseGateProblems(gate('pnpm test:all'), scripts), [
		'the release gate runs pnpm test:all, which includes the audit',
		'the release gate must run pnpm test:release',
	]);
	t.deepEqual(releaseGateProblems(gate('pnpm test:audit'), scripts), [
		'the release gate runs pnpm test:audit',
		'the release gate must run pnpm test:release',
	]);
	t.deepEqual(
		releaseGateProblems(gate('pnpm test:release'), {
			...scripts,
			'test:release': 'pnpm test:ava && pnpm test:audit',
		}),
		['test:release must not run the audit'],
	);
	t.deepEqual(
		releaseGateProblems(gate('pnpm test:release'), {
			...scripts,
			'test:all': 'pnpm test:release',
		}),
		['test:all must run test:release and test:audit'],
	);
	t.deepEqual(releaseGateProblems('jobs:\n  build:\n', scripts), [
		'the release workflow has no gate job',
	]);
});

test('REL-09 the audit still runs on main and on a schedule, and a failure opens an issue', t => {
	const workflow = [
		'on:',
		'  push:',
		'    branches: [main]',
		'  schedule:',
		"    - cron: '0 6 * * *'",
		'permissions:',
		'  issues: write',
		'jobs:',
		'  audit:',
		'    steps:',
		'      - run: pnpm test:audit',
		'      - if: failure()',
		'        run: gh issue create --title x --body-file audit.md',
	].join('\n');
	t.deepEqual(auditWorkflowProblems(workflow), []);
	t.deepEqual(
		auditWorkflowProblems(workflow.replace("    - cron: '0 6 * * *'", '')),
		['the audit workflow must run on a schedule'],
	);
	t.deepEqual(
		auditWorkflowProblems(workflow.replace('pnpm test:audit', 'pnpm test:ava')),
		['the audit workflow must run pnpm test:audit'],
	);
	t.deepEqual(
		auditWorkflowProblems(
			workflow.replace(
				'gh issue create --title x --body-file audit.md',
				'true',
			),
		),
		['the audit workflow must open an issue when the audit fails'],
	);
	t.deepEqual(auditWorkflowProblems(workflow.replace('  issues: write', '')), [
		'the audit workflow needs issues: write',
	]);
});

test('REL-09 the repository keeps the audit out of the release gate and in its own workflow', t => {
	const {scripts} = JSON.parse(readFileSync('package.json', 'utf8'));
	t.deepEqual(
		releaseGateProblems(
			readFileSync('.github/workflows/release.yml', 'utf8'),
			scripts,
		),
		[],
	);
	t.deepEqual(
		auditWorkflowProblems(readFileSync('.github/workflows/audit.yml', 'utf8')),
		[],
	);
});

test('REL-12 the publish job attests every installer before the release is created', t => {
	const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
	const publish = workflow.slice(workflow.indexOf('\n  publish:'));
	t.regex(publish, /\n {6}id-token: write\n/);
	t.regex(publish, /\n {6}attestations: write\n/);
	const attest = publish.indexOf('uses: actions/attest-build-provenance@');
	t.true(attest > publish.indexOf('release.mjs checksums'));
	t.true(attest < publish.indexOf('gh release create'));
	t.regex(
		publish.slice(attest),
		/^[^\n]*\n {8}with:\n {10}subject-path: installers\/\*\n/,
	);
});
