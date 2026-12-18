import {z} from 'zod';
import type {IpcResult} from '@/shared/ipc';

const thread = {projectId: z.uuid(), threadId: z.uuid()};
const file = {
	...thread,
	checkpointId: z.string().min(1).max(200),
	path: z.string().min(1).max(4096),
};
export const checkpointSchema = z.discriminatedUnion('action', [
	z.strictObject({...thread, action: z.literal('list')}),
	z.strictObject({...file, action: z.literal('preview')}),
	z.strictObject({
		...file,
		action: z.literal('restore'),
		digest: z.string().regex(/^[a-f0-9]{64}$/u),
	}),
]);
export type CheckpointRequest = z.infer<typeof checkpointSchema>;
export interface CheckpointFile {
	checkpointId: string;
	path: string;
	seq: number;
}
export type CheckpointResult =
	| {kind: 'list'; files: CheckpointFile[]; limited: boolean}
	| {kind: 'preview'; current: string; before: string; digest: string}
	| {kind: 'restore'; saved: boolean};
export type CheckpointApi = (
	request: CheckpointRequest,
) => Promise<IpcResult<CheckpointResult>>;
