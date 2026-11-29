import test from 'ava';
import {createActivityNotifier} from '@/main/activity-notifier';
import type {ProjectActivityStatus} from '@/shared/ipc';

function fixture(options: {supported?: boolean; focused?: boolean} = {}) {
	const shown: Array<{title: string; body: string}> = [];
	const opened: string[] = [];
	let click: (() => void) | undefined;
	const notify = createActivityNotifier({
		supported: () => options.supported ?? true,
		windowFocused: () => options.focused ?? false,
		projectName: id => (id === 'a' ? 'web' : id === 'b' ? 'api' : undefined),
		show: (notification, onClick) => {
			shown.push(notification);
			click = onClick;
		},
		open: id => opened.push(id),
	});
	const change = (
		status: ProjectActivityStatus,
		projectId = 'b',
		previous: ProjectActivityStatus = 'running',
	) => notify({projectId, previous, status});
	return {shown, opened, change, click: () => click?.()};
}

test('CHAT-22 an unfocused window notifies for approval, completion and failure in both active and background projects', t => {
	const f = fixture();
	f.change('needs-approval', 'a');
	f.change('finished', 'a');
	f.change('failed', 'a');
	f.change('needs-approval', 'b');
	f.change('finished', 'b');
	f.change('failed', 'b');
	t.deepEqual(
		f.shown.map(item => item.body),
		[
			'web is waiting for your approval',
			'web has finished',
			'web stopped with an error',
			'api is waiting for your approval',
			'api has finished',
			'api stopped with an error',
		],
	);
	t.true(f.shown.every(item => item.title === 'Nanocoder'));
});

test('CHAT-22 running, idle, duplicate status changes, focused windows and unsupported platforms stay quiet', t => {
	const quiet = fixture();
	quiet.change('running', 'a');
	quiet.change('idle', 'a');
	quiet.change('needs-approval', 'a', 'needs-approval');
	quiet.change('finished', 'b', 'finished');
	t.deepEqual(quiet.shown, []);
	const focused = fixture({focused: true});
	focused.change('needs-approval', 'a');
	focused.change('finished', 'a');
	focused.change('failed', 'a');
	focused.change('needs-approval', 'b');
	t.deepEqual(focused.shown, []);
	const unsupported = fixture({supported: false});
	unsupported.change('needs-approval', 'a');
	unsupported.change('needs-approval', 'b');
	t.deepEqual(unsupported.shown, []);
});

test('CHAT-22 the text carries only the project name, never a command, file or message', t => {
	const f = fixture();
	f.change('needs-approval');
	t.regex(f.shown[0].body, /^api is waiting for your approval$/);
	const nameless = fixture();
	nameless.change('finished', 'unknown');
	t.is(nameless.shown[0].body, 'A project has finished');
});

test('CHAT-22 a long project name is shortened', t => {
	const shown: string[] = [];
	const notify = createActivityNotifier({
		supported: () => true,
		windowFocused: () => false,
		projectName: () => 'x'.repeat(200),
		show: notification => shown.push(notification.body),
		open: () => undefined,
	});
	notify({projectId: 'b', previous: 'running', status: 'finished'});
	t.true(shown[0].length < 100);
});

test('CHAT-22 clicking the notification opens that project', t => {
	const f = fixture();
	f.change('failed', 'b');
	f.click();
	f.change('finished', 'a');
	f.click();
	t.deepEqual(f.opened, ['b', 'a']);
});
