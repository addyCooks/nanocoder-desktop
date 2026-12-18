import test from 'ava';
import {iconCandidate} from '@/main/browser/favicon';

test('BRW-04 tab icons cannot bridge public and local pages or open privileged URLs', t => {
	const page = 'https://example.org/';
	for (const icon of [
		'file:///secret',
		'app://workspace',
		'javascript:alert(1)',
		'https://a:b@example.org/i',
		'http://127.0.0.1:3000/i',
		'data:text/html,test',
		'data:image/png;base64,' + 'A'.repeat(140000),
	]) {
		t.false(iconCandidate(page, icon));
	}
	t.false(iconCandidate('http://localhost/', page));
	t.true(iconCandidate(page, 'https://static.example.org/icon.ico'));
	t.true(iconCandidate('http://localhost/', 'http://localhost/logo.png'));
});
