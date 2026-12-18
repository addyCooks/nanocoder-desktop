import type {GitService, GitStatus} from '@/main/git/git-service';
import {IpcFailure} from '@/main/ipc/handle-request';
import type {GitAction} from '@/shared/git-actions';

type Selection = Extract<GitAction, {selectionId: string}>;

const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;
const note = '\\ No newline at end of file';

export async function selectedPatch(
	git: GitService,
	status: GitStatus,
	request: Selection,
) {
	const {projectId, path, selectionId, first, last} = request;
	const reverse = request.action === 'unstageSelection';
	const diff = await git.diff(projectId, path, reverse, status);
	if (
		diff.kind !== 'text' ||
		!diff.selectionId ||
		diff.selectionId !== selectionId
	)
		throw new IpcFailure(
			'DENIED',
			'The Git diff changed. Refresh and select the lines again.',
		);

	const lines = diff.diff.split('\n');
	const invalid = new IpcFailure(
		'VALIDATION',
		'Select changed lines in a single Git hunk.',
	);
	if (
		lines[0] !== 'diff --git a/' + path + ' b/' + path ||
		lines[2]?.replace(/\t$/u, '') !== '--- a/' + path ||
		lines[3]?.replace(/\t$/u, '') !== '+++ b/' + path ||
		first < 5 ||
		first > last ||
		last >= lines.length ||
		!/^[-+ ]/u.test(lines[first]) ||
		!/^[-+ ]/u.test(lines[last])
	)
		throw invalid;

	let start = first;
	while (start > 4 && !hunk.test(lines[start])) start--;
	const heading = hunk.exec(lines[start]);
	if (!heading) throw invalid;
	let end = start + 1;
	while (end < lines.length - 1 && !hunk.test(lines[end])) end++;
	if (last >= end) throw invalid;

	const body: string[] = [];
	const changes: string[] = [];
	let added = 0;
	let removed = 0;
	let context = 0;
	let block = '';
	let inside = false;
	let outside = false;
	let kept = false;
	for (let i = start + 1; i < end; i++) {
		const line = lines[i];
		if (line === note) {
			if (kept) body.push(line);
			continue;
		}
		const sign = line[0];
		if (sign === ' ') {
			block = '';
			inside = outside = false;
			body.push(line);
			context++;
			kept = true;
			continue;
		}
		if (sign !== '+' && sign !== '-') throw invalid;
		const selected = i >= first && i <= last;
		if (!block.includes(sign)) block += sign;
		inside ||= selected;
		outside ||= !selected;
		if (block.length === 2 && inside && outside)
			throw new IpcFailure(
				'VALIDATION',
				'Select both the removed and added lines of a replacement.',
			);

		// Unselected lines from the index become context. Omit the other side.
		kept = selected || sign === (reverse ? '+' : '-');
		if (selected) {
			body.push(line);
			changes.push(line);
			if (sign === '+') added++;
			else removed++;
		} else if (kept) {
			body.push(' ' + line.slice(1));
			context++;
		}
	}
	if (!changes.length) throw invalid;
	const oldCount = context + removed;
	const newCount = context + added;
	const base = Number(heading[reverse ? 3 : 1]);
	const baseCount = Number(heading[reverse ? 4 : 2] ?? 1);
	if (baseCount !== (reverse ? newCount : oldCount)) throw invalid;
	// Both sides start at the index position, even if earlier hunks changed length.
	const position = base + (baseCount ? 0 : 1);
	const range = (count: number) => position - (count ? 0 : 1) + ',' + count;
	const header = '@@ -' + range(oldCount) + ' +' + range(newCount) + ' @@';
	const patch = [lines[0], lines[2], lines[3], header, ...body, ''].join('\n');
	const preview = changes.join('\n');
	return {
		patch,
		detail:
			path +
			' (+' +
			added +
			' -' +
			removed +
			')\n' +
			header +
			'\n' +
			(preview.length > 3000
				? preview.slice(0, 3000) + '\n[preview shortened]'
				: preview),
	};
}
