import test from 'ava';
import {
	providerSetupRequest,
	providerSetupResult,
} from '@/shared/provider-setup';

test('CHAT-10 provider setup limits secrets and endpoint overrides at the bridge', t => {
	const request = (answers: Record<string, string>, scope = 'user') =>
		providerSetupRequest.safeParse({
			action: 'save',
			template: 'custom',
			scope,
			answers,
		}).success;
	t.true(
		request(
			{apiKey: 'temporary-key', baseUrl: 'http://localhost:9000/v1'},
			'session',
		),
	);
	t.true(request({baseUrl: 'https://example.org/v1', sdkProvider: 'google'}));
	for (const answers of [
		{apiKey: 'temporary-key'},
		{baseUrl: 'https://user:pass@example.org/'},
		{baseUrl: 'http://example.org/'},
		{baseUrl: 'https://example.org/?key=secret'},
		{extra: 'unexpected'},
		{providerName: 'test\nname'},
		{sdkProvider: 'unknown'},
	] as Record<string, string>[])
		t.false(request(answers));
});

test('CHAT-10 discovery results must contain only model IDs and expected metadata', t => {
	t.true(
		providerSetupResult.safeParse({models: ['organisation/example:v1']})
			.success,
	);
	for (const reply of [
		{models: ['bad id']},
		{models: ['test'], apiKey: 'unexpected'},
		{models: Array(2001).fill('test')},
	])
		t.false(providerSetupResult.safeParse(reply).success);
});

test('CHAT-10 only known verification failures can reach the wizard', t => {
	t.true(
		providerSetupResult.safeParse({verificationError: 'credentials'}).success,
	);
	for (const reply of [
		{verificationError: 'raw upstream message'},
		{verificationError: 'credentials', details: 'secret'},
		{verificationError: 'credentials', added: 'test', models: ['test']},
	])
		t.false(providerSetupResult.safeParse(reply).success);
	t.false(
		providerSetupRequest.safeParse({
			action: 'save',
			template: 'custom',
			scope: 'session',
			answers: {apiKey: 'test'},
			verifyKey: true,
		}).success,
	);
});
