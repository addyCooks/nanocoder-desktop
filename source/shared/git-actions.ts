import {z} from 'zod';
import type {IpcResult} from '@/shared/ipc';
import {MAX_DIFF_ROWS} from '@/shared/review';

export const GIT_ACTION_CHANNEL = 'review:git-action';
const projectId = z.uuid();
export const branchSchema = z
	.string()
	.min(1)
	.max(120)
	.regex(/^[a-zA-Z0-9_][a-zA-Z0-9._/-]*$/u)
	.refine(
		value =>
			!value.includes('..') &&
			value.toUpperCase() !== 'HEAD' &&
			value
				.split('/')
				.every(
					part =>
						part &&
						!part.startsWith('.') &&
						!part.endsWith('.') &&
						!part.toLowerCase().endsWith('.lock'),
				),
	);
const path = z
	.string()
	.min(1)
	.max(4096)
	.regex(/^[^\\\u0000-\u001f\u007f]+$/u)
	.refine(value =>
		value
			.split('/')
			.every(
				part =>
					part &&
					part !== '.' &&
					part !== '..' &&
					part.toLowerCase() !== '.git',
			),
	);
export const actionSchema = z.discriminatedUnion('action', [
	z.strictObject({
		projectId,
		action: z.enum(['list', 'pulls', 'compare', 'copyPush']),
	}),
	z.strictObject({
		projectId,
		action: z.literal('checks'),
		number: z.int().positive().max(2147483647),
	}),
	z.strictObject({projectId, action: z.enum(['stage', 'unstage']), path}),
	z
		.strictObject({
			projectId,
			action: z.enum(['stageSelection', 'unstageSelection']),
			path,
			selectionId: z.string().regex(/^[a-f0-9]{64}$/u),
			first: z.int().min(0).lt(MAX_DIFF_ROWS),
			last: z.int().min(0).lt(MAX_DIFF_ROWS),
		})
		.refine(({first, last}) => first <= last),
	z.strictObject({
		projectId,
		action: z.enum(['branch', 'switch', 'worktree']),
		branch: branchSchema,
	}),
	z.strictObject({
		projectId,
		action: z.literal('commit'),
		message: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.regex(/^[^\u0000-\u001f\u007f]+$/u),
	}),
]);
export type GitAction = z.infer<typeof actionSchema>;
export interface Worktree {
	path: string;
	branch: string | null;
}
export interface GitActionResult {
	message: string;
	worktrees?: Worktree[];
}
export type GitActionApi = (
	request: GitAction,
) => Promise<IpcResult<GitActionResult>>;
