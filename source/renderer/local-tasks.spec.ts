import test from 'ava';
import {claimDue, type LocalTask, settleTask} from '@/renderer/local-tasks';

const plan: LocalTask = {
	id: '123',
	projectId: 'project',
	root: '/project',
	text: 'Review tests',
	due: 100,
	interval: 60000,
	status: 'approved',
};
const project = {
	id: 'project',
	canonicalRoot: '/project',
	trusted: true,
	availability: 'available' as const,
};

test('scheduled runs require an approved, available and unchanged project (CHAT-22)', t => {
	for (const changed of [
		[],
		[{...project, trusted: false}],
		[{...project, canonicalRoot: '/another'}],
		[{...project, availability: 'missing' as const}],
	]) {
		t.is(claimDue([plan], changed, {}, 100)[0].status, 'paused');
	}
	t.is(claimDue([plan], [project], {}, 99)[0], plan);
	t.is(
		claimDue([{...plan, status: 'paused'}], [project], {}, 101)[0].status,
		'paused',
	);
});
test('queued tasks do not overlap, catch up repeatedly or retry a failed turn', t => {
	const jobs = [plan, {...plan, id: 'next'}];
	const busy = claimDue(
		jobs,
		[project],
		{project: {status: 'needs-approval', sequence: 1}},
		100,
	);
	t.deepEqual(busy, jobs);
	const claimed = claimDue(jobs, [project], {}, 100);
	t.is(claimed[0].status, 'running');
	t.is(claimed[1].status, 'approved');
	t.deepEqual(claimDue(claimed, [project], {}, 200), claimed);
	const next = settleTask(claimed[0], true, 150000);
	t.is(next.due, 210000);
	t.is(next.status, 'approved');
	t.is(settleTask(claimed[0], false, 150000).status, 'failed');
	t.is(
		settleTask({...claimed[0], interval: 0}, true, 1000).status,
		'completed',
	);
});
