import test from 'ava';
import {contextFiles} from '@/renderer/context-files';
import type {FileEntry} from '@/shared/files';

function entry(name: string, kind: FileEntry['kind'] = 'file'): FileEntry {
	return {
		name,
		kind,
		link: 'none',
		size: null,
		unreadable: false,
		ignored: false,
		mark: null,
	};
}
test('context browser lists only recognised project files and skill definitions (FILE-01)', t => {
	t.deepEqual(
		contextFiles('', [
			entry('AGENTS.md'),
			entry('.mcp.json'),
			entry('other.md'),
			entry('.env'),
		]),
		['AGENTS.md', '.mcp.json'],
	);
	t.deepEqual(
		contextFiles('.nanocoder/skills', [
			entry('review', 'directory'),
			entry('tools.md'),
			entry('notes.json'),
		]),
		['review', 'tools.md'],
	);
	t.deepEqual(
		contextFiles('.nanocoder/skills/review', [
			entry('SKILL.md'),
			entry('skill.yaml'),
			entry('notes.json'),
		]),
		['SKILL.md', 'skill.yaml'],
	);
});
test('context browser excludes unreadable files, links and nested paths (FILE-10)', t => {
	t.deepEqual(
		contextFiles('.nanocoder/skills', [
			{...entry('private.md'), unreadable: true},
			{...entry('link.md'), link: 'outside'},
			entry('../escape.md'),
			entry('a/b.md'),
			entry('..', 'directory'),
		]),
		[],
	);
});
