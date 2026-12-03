import {chmod, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'ava';
import {loadPromptKey, promptTag} from '@/main/store/prompt-authenticator';

test('identical text on different turns has no shared fingerprint in its stored tags', t => {
	const key = Buffer.alloc(32, 7);
	const scope = {
		projectId: 'project',
		threadId: 'thread',
		sessionId: 'session',
	};
	const first = promptTag(key, {...scope, turnId: 'first'}, 'same prompt');
	const second = promptTag(key, {...scope, turnId: 'second'}, 'same prompt');
	t.regex(first ?? '', /^[a-f0-9]{64}$/);
	t.regex(second ?? '', /^[a-f0-9]{64}$/);
	t.not(first?.slice(0, 32), second?.slice(0, 32));
});

function safeStorage() {
	const encrypted = Buffer.from('v11-fixture opaque output from the keyring');
	let saved: string | undefined;
	return {
		encrypted,
		isEncryptionAvailable: () => true,
		getSelectedStorageBackend: () => 'gnome_libsecret',
		encryptString(clear: string) {
			saved = clear;
			return encrypted;
		},
		decryptString(input: Buffer) {
			if (!saved || !input.equals(encrypted)) throw new Error('Invalid data');
			return saved;
		},
	};
}

test('a profile stores only keyring ciphertext and reuses its key after restart', async t => {
	const profile = await mkdtemp(path.join(tmpdir(), 'nd-prompt-key-'));
	t.teardown(() => rm(profile, {recursive: true, force: true}));
	const storage = safeStorage();
	const file = path.join(profile, 'prompt-recall.key');
	const key = await loadPromptKey(profile, storage);
	t.is(key?.byteLength, 32);
	t.deepEqual(await readFile(file), storage.encrypted);
	t.deepEqual(await loadPromptKey(profile, storage), key);
	if (process.platform !== 'win32') t.is((await stat(file)).mode & 0o077, 0);
});

test('refuses malformed encrypted keys without overwriting them', async t => {
	const profile = await mkdtemp(path.join(tmpdir(), 'nd-prompt-key-'));
	t.teardown(() => rm(profile, {recursive: true, force: true}));
	const file = path.join(profile, 'prompt-recall.key');
	const storage = safeStorage();
	const malformed = Buffer.from('v11' + 'x'.repeat(64));
	await writeFile(file, malformed, {mode: 0o600});
	t.is(await loadPromptKey(profile, storage), undefined);
	t.deepEqual(await readFile(file), malformed);
	if (process.platform !== 'win32') {
		await rm(file);
		await loadPromptKey(profile, storage);
		await chmod(file, 0o644);
		t.is(await loadPromptKey(profile, storage), undefined);
	}
});

for (const [backend, available] of [
	['basic_text', true],
	['unknown', true],
	['gnome_libsecret', false],
] as const) {
	test(`Linux refuses backend ${backend} when availability is ${available}`, async t => {
		const profile = await mkdtemp(path.join(tmpdir(), 'nd-prompt-key-'));
		t.teardown(() => rm(profile, {recursive: true, force: true}));
		const file = path.join(profile, 'prompt-recall.key');
		const storage = {
			...safeStorage(),
			getSelectedStorageBackend: () => backend,
			isEncryptionAvailable: () => available,
		};
		t.is(await loadPromptKey(profile, storage, 'linux'), undefined);
		await t.throwsAsync(stat(file), {code: 'ENOENT'});
		await writeFile(file, storage.encrypted, {mode: 0o600});
		t.is(await loadPromptKey(profile, storage, 'linux'), undefined);
		t.deepEqual(await readFile(file), storage.encrypted);
	});
}

test('a legacy plaintext key is discarded even when secure storage is unavailable', async t => {
	const profile = await mkdtemp(path.join(tmpdir(), 'nd-prompt-key-'));
	t.teardown(() => rm(profile, {recursive: true, force: true}));
	const file = path.join(profile, 'prompt-recall.key');
	await writeFile(file, Buffer.alloc(32, 7), {mode: 0o600});
	const storage = {...safeStorage(), isEncryptionAvailable: () => false};
	t.is(await loadPromptKey(profile, storage, 'linux'), undefined);
	await t.throwsAsync(stat(file), {code: 'ENOENT'});
});

test('Linux rejects fallback ciphertext even when the keyring is available', async t => {
	const profile = await mkdtemp(path.join(tmpdir(), 'nd-prompt-key-'));
	t.teardown(() => rm(profile, {recursive: true, force: true}));
	const file = path.join(profile, 'prompt-recall.key');
	const fallback = Buffer.from('v10' + 'x'.repeat(64));
	const storage = {
		...safeStorage(),
		encryptString: () => fallback,
		decryptString: () => 'a'.repeat(64),
	};
	t.is(await loadPromptKey(profile, storage, 'linux'), undefined);
	await t.throwsAsync(stat(file), {code: 'ENOENT'});

	await writeFile(file, fallback, {mode: 0o600});
	t.is(await loadPromptKey(profile, storage, 'linux'), undefined);
	t.deepEqual(await readFile(file), fallback);
});
