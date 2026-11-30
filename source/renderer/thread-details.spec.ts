import test from 'ava';
import {previousAgentRuns} from '@/renderer/thread-details';

test('previous agents include reported history and finished runs in the selected transcript', t => {
	t.deepEqual(
		previousAgentRuns({
			permissions: [],
			items: [
				{kind: 'subagent', id: 'older', title: 'Explorer', state: 'running'},
				{kind: 'user', text: 'review the patch'},
				{
					kind: 'tool',
					id: 'historical',
					title: '',
					status: 'pending',
					delegation: {history: true, role: 'Reviewer'},
				},
				{kind: 'subagent', id: 'live', title: 'Builder', state: 'running'},
				{kind: 'subagent', id: 'done', title: 'Explorer', state: 'idle'},
				{kind: 'user', text: 'review again'},
				{
					kind: 'tool',
					id: 'historical',
					title: '',
					status: 'completed',
					delegation: {history: false, role: 'Reviewer'},
				},
				{kind: 'agent', text: 'Nanocoder reply'},
			],
		}),
		[
			{key: 'tool:historical:1', label: 'Reviewer'},
			{key: 'subagent:done:0', label: 'Explorer'},
			{key: 'tool:historical:0', label: 'Reviewer'},
		],
	);
});

test('an empty transcript has no previous agents', t => {
	t.deepEqual(previousAgentRuns({permissions: [], items: []}), []);
});
