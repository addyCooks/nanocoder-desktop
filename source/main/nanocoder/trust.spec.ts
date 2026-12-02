import {existsSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import test from 'ava';
import {
	fakeProject,
	fakeRuntime,
	removeFakeProjects,
} from '@/main/nanocoder/fixtures/fake-project';
import {
	grantTrust,
	trustDirectory,
	trustRefusal,
	trustStatus,
} from '@/main/nanocoder/trust';

const tail =
	' Pass --trust-directory to bypass the disclaimer for this run only, or set NANOCODER_TRUST_DIRECTORY=1 to trust this directory permanently.';

test.after.always(removeFakeProjects);

test("reads each of Nanocoder's trust refusals", t => {
	t.deepEqual(trustRefusal(`Directory ~/a b.c is not trusted.${tail}`), {
		reason: 'not-trusted',
		summary: 'Directory ~/a b.c is not trusted.',
	});
	t.deepEqual(
		trustRefusal(`Directory C:\\work changed since you trusted it.${tail}`),
		{
			reason: 'changed',
			summary: 'Directory C:\\work changed since you trusted it.',
		},
	);
	t.deepEqual(
		trustRefusal(`Directory /p needs re-approval after the upgrade.${tail}`),
		{
			reason: 'needs-re-approval',
			summary: 'Directory /p needs re-approval after the upgrade.',
		},
	);
});

test('does not mistake other startup failures for a trust refusal', t => {
	t.is(
		trustRefusal(
			'ACP initialization failed: No providers configured. Run nanocoder interactively to set them up.',
		),
		undefined,
	);
	t.is(trustRefusal('Directory listing is not trusted'), undefined);
});

test('the trust launch lets Nanocoder save the folder, then ends', async t => {
	const root = fakeProject('untrusted');
	await trustDirectory({runtime: fakeRuntime, root});
	t.true(existsSync(path.join(root, '.fake-trusted')));
});

test('the trust launch stops a Nanocoder that does not exit', async t => {
	await trustDirectory({
		runtime: fakeRuntime,
		root: fakeProject('hang'),
		timeoutMs: 200,
	});
	t.pass();
});

test('aborting a trust launch waits for its child to exit and rejects the grant', async t => {
	const abort = new AbortController();
	const pending = trustDirectory({
		runtime: fakeRuntime,
		root: fakeProject('ignore-shutdown'),
		signal: abort.signal,
	});
	abort.abort(new Error('fake quit'));
	await t.throwsAsync(pending, {message: 'fake quit'});
});

test('an already-cancelled start never launches or records trust', async t => {
	const root = fakeProject('untrusted');
	const abort = new AbortController();
	abort.abort(new Error('fake quit'));
	await t.throwsAsync(
		trustDirectory({runtime: fakeRuntime, root, signal: abort.signal}),
		{message: 'fake quit'},
	);
	t.false(existsSync(path.join(root, '.fake-trusted')));
});

test("reads Nanocoder's trust report without starting it in the folder", async t => {
	const root = fakeProject('untrusted');
	t.deepEqual(await trustStatus({runtime: fakeRuntime, root}), {
		status: 'not-trusted',
		summary: 'It will run 1 MCP server (fake-server).',
		fingerprint: 'fingerprint-1',
	});
	t.false(existsSync(path.join(root, '.fake-trusted')));
});

test('an unreadable trust report is reported as no answer, so the trust launch can take over', async t => {
	const root = fakeProject('untrusted');
	writeFileSync(path.join(root, '.fake-trust-status-broken'), '');
	t.is(await trustStatus({runtime: fakeRuntime, root}), undefined);
});

test('saves trust only for the fingerprint that was shown', async t => {
	const root = fakeProject('untrusted');
	writeFileSync(path.join(root, '.fake-fingerprint'), 'fingerprint-2');
	t.false(await grantTrust({runtime: fakeRuntime, root}, 'fingerprint-1'));
	t.false(existsSync(path.join(root, '.fake-trusted')));
	t.true(await grantTrust({runtime: fakeRuntime, root}, 'fingerprint-2'));
	t.true(existsSync(path.join(root, '.fake-trusted')));
});

test('an already-cancelled start never reads or saves trust', async t => {
	const root = fakeProject('untrusted');
	const abort = new AbortController();
	abort.abort(new Error('fake quit'));
	const options = {runtime: fakeRuntime, root, signal: abort.signal};
	await t.throwsAsync(trustStatus(options), {message: 'fake quit'});
	await t.throwsAsync(grantTrust(options, 'fingerprint-1'), {
		message: 'fake quit',
	});
	t.false(existsSync(path.join(root, '.fake-trust-calls')));
});
