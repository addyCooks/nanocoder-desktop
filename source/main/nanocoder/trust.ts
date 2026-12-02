import {launchNanocoder, waitForExit} from '@/main/nanocoder/launch';
import type {NanocoderRuntime} from '@/shared/ipc';

const TRUST_TIMEOUT_MS = 60_000;
const MAX_STATUS_BYTES = 64 * 1024;

export type TrustReason = 'not-trusted' | 'changed' | 'needs-re-approval';

// What `nanocoder trust --status --json` reported: the summary and fingerprint the user is shown.
export interface ReviewedTrust {
	status: 'trusted' | TrustReason;
	summary: string | null;
	fingerprint: string;
}

export interface TrustRefusal {
	reason: TrustReason;
	summary: string;
	reviewed?: ReviewedTrust;
}

const REASONS: Record<string, TrustReason> = {
	'is not trusted': 'not-trusted',
	'changed since you trusted it': 'changed',
	'needs re-approval after the upgrade': 'needs-re-approval',
};

const STATUSES = ['trusted', 'not-trusted', 'changed', 'needs-re-approval'];

// Older builds exit with code 1 for every startup failure, so the wording is the signal (nanocoder#1899).
const REFUSAL =
	/^(Directory .+? (is not trusted|changed since you trusted it|needs re-approval after the upgrade))\./;

export function trustRefusal(message: string): TrustRefusal | undefined {
	const match = REFUSAL.exec(message);
	return match
		? {reason: REASONS[match[2]], summary: `${match[1]}.`}
		: undefined;
}

interface TrustLaunch {
	runtime: Pick<NanocoderRuntime, 'nodePath' | 'cliPath'>;
	root: string;
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
	signal?: AbortSignal;
}

async function runTrustLaunch(
	options: TrustLaunch,
	args: string[],
	trustDirectory: boolean,
): Promise<{code: number | null; stdout: string | undefined}> {
	options.signal?.throwIfAborted();
	const child = launchNanocoder(
		options.runtime,
		args,
		options.root,
		options.env,
		{trustDirectory},
	);
	const exited = waitForExit(child);
	child.stdin.on('error', () => {});
	child.stdin.end();
	// Undefined once the output outgrows what a trust report can be.
	let stdout: string | undefined = '';
	child.stdout.on('data', chunk => {
		if (stdout === undefined) return;
		stdout += String(chunk);
		if (stdout.length > MAX_STATUS_BYTES) stdout = undefined;
	});
	child.stderr.resume();
	const abort = () => child.kill();
	const forceAbort = () => {
		child.kill('SIGKILL');
		child.stdout.destroy();
		child.stderr.destroy();
	};
	options.signal?.addEventListener('abort', abort, {once: true});
	const timer = setTimeout(abort, options.timeoutMs ?? TRUST_TIMEOUT_MS);
	const kill = setTimeout(
		forceAbort,
		(options.timeoutMs ?? TRUST_TIMEOUT_MS) + 5_000,
	);
	// An aborted trust launch must not retain its normal one-minute timeout.
	options.signal?.addEventListener('abort', forceAbort, {once: true});
	const exit = await exited;
	clearTimeout(timer);
	clearTimeout(kill);
	options.signal?.removeEventListener('abort', abort);
	options.signal?.removeEventListener('abort', forceAbort);
	options.signal?.throwIfAborted();
	return {code: exit.code, stdout};
}

// Its exit status is not checked: the launch that follows reports any problem.
export async function trustDirectory(options: TrustLaunch): Promise<void> {
	await runTrustLaunch(options, ['--acp'], true);
}

// Reads the folder's trust without loading anything it defines. Undefined when the answer is unusable.
export async function trustStatus(
	options: TrustLaunch,
): Promise<ReviewedTrust | undefined> {
	const {code, stdout} = await runTrustLaunch(
		options,
		['trust', '--status', '--json'],
		false,
	);
	if (code !== 0 || stdout === undefined) return undefined;
	try {
		const report: unknown = JSON.parse(stdout);
		if (typeof report !== 'object' || report === null) return undefined;
		const {status, summary, fingerprint} = report as Record<string, unknown>;
		if (
			typeof status !== 'string' ||
			!STATUSES.includes(status) ||
			(summary !== null && typeof summary !== 'string') ||
			typeof fingerprint !== 'string' ||
			fingerprint === ''
		)
			return undefined;
		return {status: status as ReviewedTrust['status'], summary, fingerprint};
	} catch {
		return undefined;
	}
}

// Saves the folder only if it still has the fingerprint the user was shown.
export async function grantTrust(
	options: TrustLaunch,
	fingerprint: string,
): Promise<boolean> {
	const {code} = await runTrustLaunch(
		options,
		['trust', '--grant', fingerprint],
		false,
	);
	return code === 0;
}
