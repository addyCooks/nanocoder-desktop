import test from 'ava';
import {Dictation, dictationSchema, SpeechFrames} from '@/main/ipc/dictation';

test('dictation only accepts a session ID and known commands', t => {
	const id = crypto.randomUUID();
	t.true(dictationSchema.safeParse({id, action: 'start'}).success);
	for (const request of [
		{id, action: 'start', path: '/tmp/file'},
		{id, action: 'record'},
		{id: '', action: 'finish'},
	])
		t.false(dictationSchema.safeParse(request).success);
});

test('only the original recording can finish or cancel, and a second start fails', async t => {
	let cancelled = false;
	const session = new Dictation();
	const id = crypto.randomUUID();
	const start = () =>
		session.start(id, async signal => {
			signal.onabort = () => {
				cancelled = true;
			};
			return async () => 'Hello';
		});
	await start();
	await t.throwsAsync(start);
	await t.throwsAsync(() => session.finish(crypto.randomUUID()));
	session.cancel(crypto.randomUUID());
	t.false(cancelled);
	t.is(await session.finish(id), 'Hello');
	await start();
	session.cancel(id);
	t.true(cancelled);
	await t.throwsAsync(() => session.finish(id));
});

test('cancelling during startup or transcription discards late results', async t => {
	const session = new Dictation();
	const id = crypto.randomUUID();
	const pending = session.start(id, async () => async () => 'late');
	session.cancel(id);
	await t.throwsAsync(() => pending);
	await session.start(id, async () => async () => 'late');
	const result = session.finish(id);
	session.cancel(id);
	await t.throwsAsync(() => result);
});

test('native dictation frames handle splits, repeated hypotheses and final results', t => {
	const received: string[] = [];
	const decoder = new SpeechFrames(text => received.push(text));
	decoder.push('part');
	decoder.push('ial:"New"\npartial:"New York"\nfinal:"New York."\n');
	t.deepEqual(received, ['New', 'New York']);
	t.is(decoder.finalText(), 'New York.');
	t.throws(() => decoder.push('partial:"junk"\n'));
	t.throws(() => new SpeechFrames(() => {}).push('partial:{}\n'));
	t.throws(() => new SpeechFrames(() => {}).push('a'.repeat(100000)));
});
