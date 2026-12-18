import test from 'ava';
import {resolveCheckpoint} from '@/main/files/checkpoints';
import {checkpointSchema} from '@/shared/checkpoints';

const ids = {projectId: crypto.randomUUID(), threadId: crypto.randomUUID()};
const entry = {
	id: 'cp',
	seq: 1,
	filesChanged: ['file.ts'],
	createdFiles: [],
	truncateToMessageIndex: 0,
};
const request = {
	...ids,
	action: 'preview' as const,
	checkpointId: 'cp',
	path: 'file.ts',
};
test('DEC-57 only an existing, matched checkpoint file can be previewed', async t => {
	t.false(checkpointSchema.safeParse({...request, content: 'payload'}).success);
	const preview = async () => ({
		kind: 'text' as const,
		text: 'new',
		size: 3,
		modified: 2,
	});
	const read = async () => ({kind: 'text' as const, content: 'old'});
	const result = await resolveCheckpoint(request, [entry], read, preview);
	t.is(result.before, 'old');
	t.is(result.current, 'new');
	await t.throwsAsync(() =>
		resolveCheckpoint({...request, path: 'other'}, [entry], read, preview),
	);
	await t.throwsAsync(() =>
		resolveCheckpoint(
			request,
			[{...entry, createdFiles: ['file.ts']}],
			read,
			preview,
		),
	);
	await t.throwsAsync(() =>
		resolveCheckpoint(
			{...request, action: 'restore', digest: 'x'},
			[entry],
			read,
			preview,
		),
	);
});
