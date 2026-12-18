import {createHash} from 'node:crypto';
import {FILE_LIMITS} from '@/main/files/limits';
import {IpcFailure} from '@/main/ipc/handle-request';
import type {TimelineEntry, TimelineRead} from '@/main/nanocoder/timeline';
import type {
	CheckpointFile,
	CheckpointRequest,
	CheckpointResult,
} from '@/shared/checkpoints';

export function checkpointFiles(entries: TimelineEntry[]): CheckpointResult {
	const files: CheckpointFile[] = [];
	for (const entry of entries.slice().sort((a, b) => b.seq - a.seq)) {
		const created = new Set(entry.createdFiles);
		for (const path of entry.filesChanged) {
			if (created.has(path)) continue;
			if (files.length === 200) return {kind: 'list', files, limited: true};
			files.push({checkpointId: entry.id, path, seq: entry.seq});
		}
	}
	return {kind: 'list', files, limited: false};
}

export async function resolveCheckpoint(
	request: Exclude<CheckpointRequest, {action: 'list'}>,
	entries: TimelineEntry[],
	read: (id: string, path: string) => Promise<TimelineRead>,
	preview: () => Promise<{
		kind: string;
		text?: string;
		size?: number;
		modified?: number;
	}>,
) {
	const {path, checkpointId} = request;
	const entry = entries.find(row => row.id === checkpointId);
	if (
		!entry ||
		!entry.filesChanged.includes(path) ||
		entry.createdFiles.includes(path)
	)
		throw new IpcFailure(
			'DENIED',
			'This checkpoint has no earlier version of the file.',
		);
	const current = await preview();
	if (
		current.kind !== 'text' ||
		current.text === undefined ||
		current.modified === undefined ||
		current.size === undefined
	)
		throw new IpcFailure('DENIED', 'Only existing text files can be restored.');
	const before = await read(checkpointId, path);
	if (
		before.kind !== 'text' ||
		Buffer.byteLength(before.content) > FILE_LIMITS.previewBytes ||
		before.content.includes('\0')
	)
		throw new IpcFailure('DENIED', 'No supported text snapshot is available.');
	const expected = {size: current.size, modified: current.modified};
	const digest = createHash('sha256')
		.update(
			JSON.stringify([
				request.projectId,
				request.threadId,
				checkpointId,
				path,
				expected,
				current.text,
				before.content,
			]),
		)
		.digest('hex');
	if (request.action === 'restore' && request.digest !== digest)
		throw new IpcFailure(
			'DENIED',
			'The file or checkpoint changed. Preview it again.',
		);
	return {current: current.text, before: before.content, digest, expected};
}
