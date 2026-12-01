const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function releaseDecision({version, exists}) {
	if (!VERSION.test(version))
		throw new Error(`"${version}" is not a valid version`);
	const tag = `v${version}`;
	const prerelease = version.includes('-');
	if (version === '0.0.0')
		return {
			release: false,
			prerelease,
			tag,
			reason: 'the version has never been versioned by a changeset release',
		};
	if (exists)
		return {
			release: false,
			prerelease,
			tag,
			reason: `${tag} already has a release`,
		};
	return {
		release: true,
		prerelease,
		tag,
		reason: `${tag} has no release yet`,
	};
}

export function checksumFile(entries) {
	for (const {name, sha256} of entries) {
		if (!SHA256.test(sha256))
			throw new Error(`${name} has no valid SHA-256 digest`);
		if (!SAFE_NAME.test(name))
			throw new Error(`"${name}" is not a plain file name`);
	}
	return [...entries]
		.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
		.map(({name, sha256}) => `${sha256}  ${name}\n`)
		.join('');
}

export function extractChangelog(changelog, version) {
	const lines = changelog.split('\n');
	const start = lines.findIndex(line => line.trim() === `# ${version}`);
	const body = [];
	if (start !== -1) {
		for (const line of lines.slice(start + 1)) {
			if (/^#{1,2} \d/.test(line)) break;
			body.push(line);
		}
	}
	const text = body.join('\n').trim();
	if (!text) throw new Error(`no changelog entry for ${version}`);
	return text;
}

export function releaseNotes({version, prerelease, changelog}) {
	const parts = [];
	if (prerelease)
		parts.push(
			'> **Pre-v0.1.** Nanocoder Desktop is being built in the open. Stability is not promised, and anything here can change.',
		);
	parts.push(
		[
			'## Before you install',
			'',
			'These installers are not signed or notarised yet, so macOS and Windows will warn before they open. Check each download against `SHA256SUMS.txt`, and its build provenance with `gh attestation verify <file> --repo Nano-Collective/nanocoder-desktop`, before you run it.',
		].join('\n'),
	);
	parts.push(`## Changes in ${version}\n\n${changelog}`);
	return `${parts.join('\n\n')}\n`;
}

function jobBlock(workflow, name) {
	const lines = workflow.split(/\r?\n/);
	const start = lines.findIndex(line => line === `  ${name}:`);
	if (start === -1) return undefined;
	const end = lines.findIndex(
		(line, index) => index > start && /^ {2}\S/.test(line),
	);
	return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

function runs(text, script) {
	for (const prefix of ['pnpm ', 'pnpm run ']) {
		const needle = prefix + script;
		for (
			let at = text.indexOf(needle);
			at !== -1;
			at = text.indexOf(needle, at + 1)
		) {
			const next = text[at + needle.length];
			if (next === undefined || !/[\w:-]/.test(next)) return true;
		}
	}
	return false;
}

// An advisory published after the Version PR merges must not stop that release, so the audit
// runs in its own workflow instead of the gate.
export function releaseGateProblems(workflow, scripts) {
	const problems = [];
	const gate = jobBlock(workflow, 'gate');
	if (gate === undefined) return ['the release workflow has no gate job'];
	if (runs(gate, 'test:all'))
		problems.push(
			'the release gate runs pnpm test:all, which includes the audit',
		);
	if (runs(gate, 'test:audit'))
		problems.push('the release gate runs pnpm test:audit');
	if (!runs(gate, 'test:release'))
		problems.push('the release gate must run pnpm test:release');
	const release = scripts['test:release'] ?? '';
	if (runs(release, 'test:audit') || runs(release, 'test:all'))
		problems.push('test:release must not run the audit');
	const all = scripts['test:all'] ?? '';
	if (!runs(all, 'test:release') || !runs(all, 'test:audit'))
		problems.push('test:all must run test:release and test:audit');
	return problems;
}

export function auditWorkflowProblems(workflow) {
	const problems = [];
	if (!/^ {2}schedule:\s*\n\s+- cron:/m.test(workflow))
		problems.push('the audit workflow must run on a schedule');
	if (!runs(workflow, 'test:audit'))
		problems.push('the audit workflow must run pnpm test:audit');
	if (!/if: failure\(\)[\s\S]*gh issue (create|comment)/.test(workflow))
		problems.push('the audit workflow must open an issue when the audit fails');
	if (!/^ {2}issues: write$/m.test(workflow))
		problems.push('the audit workflow needs issues: write');
	return problems;
}
