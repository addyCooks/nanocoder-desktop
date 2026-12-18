import {z} from 'zod';
import type {ComposerStateService} from '@/main/composer/composer-state';
import {IpcFailure} from '@/main/ipc/handle-request';
import type {registerHandler as registerIpcHandler} from '@/main/ipc/register';
import {
	COMPOSER_CHANNELS,
	type ComposerRequests,
	type ComposerResults,
	MAX_CITATION_COMMENT_LENGTH,
	MAX_CITATION_QUOTE_LENGTH,
	MAX_CITATIONS,
	MAX_FOLLOW_UP_LENGTH,
	MAX_STASH_LENGTH,
} from '@/shared/composer';

export function registerComposerHandlers(
	registerHandler: typeof registerIpcHandler,
	allowedOrigins: readonly string[],
	service?: ComposerStateService,
): void {
	const thread = {projectId: z.uuid(), threadId: z.uuid()};
	const schemas: {
		[K in keyof ComposerRequests]: z.ZodType<ComposerRequests[K]>;
	} = {
		setDraftPresence: z.strictObject({present: z.boolean()}),
		get: z.strictObject(thread),
		queueFollowUp: z.strictObject({
			...thread,
			turnId: z.uuid(),
			text: z.string().trim().min(1).max(MAX_FOLLOW_UP_LENGTH),
		}),
		clearFollowUp: z.strictObject(thread),
		holdFollowUp: z.strictObject({...thread, claimToken: z.uuid().optional()}),
		claimFollowUp: z.strictObject({
			...thread,
			mode: z.enum(['auto', 'manual']),
		}),
		// A stash keeps its exact characters, so the text is not trimmed here.
		stashDraft: z.strictObject({
			...thread,
			text: z.string().min(1).max(MAX_STASH_LENGTH),
		}),
		claimStash: z.strictObject({...thread, stashId: z.uuid().optional()}),
		consumeStash: z.strictObject({
			...thread,
			stashId: z.uuid(),
			claimToken: z.uuid(),
		}),
		setCitations: z.strictObject({
			...thread,
			citations: z
				.array(
					z.strictObject({
						id: z.uuid(),
						quote: z.string().min(1).max(MAX_CITATION_QUOTE_LENGTH),
						comment: z.string().max(MAX_CITATION_COMMENT_LENGTH),
					}),
				)
				.max(MAX_CITATIONS),
		}),
	};
	const handle = <K extends keyof ComposerRequests>(
		key: K,
		call: (
			active: ComposerStateService,
			request: ComposerRequests[K],
		) => ComposerResults[K],
	) =>
		registerHandler(
			COMPOSER_CHANNELS[key],
			schemas[key],
			(request): ComposerResults[K] => {
				if (!service)
					throw new IpcFailure('UNAVAILABLE', 'The composer is unavailable');
				try {
					return call(service, request);
				} catch (error) {
					// Only the service's own refusals reach the renderer.
					if (error instanceof IpcFailure) throw error;
					throw new IpcFailure(
						'UNAVAILABLE',
						'The composer request could not finish',
					);
				}
			},
			allowedOrigins,
		);
	handle('setDraftPresence', (active, request) =>
		active.setDraftPresence(request),
	);
	handle('get', (active, request) => active.get(request));
	handle('queueFollowUp', (active, request) => active.queueFollowUp(request));
	handle('clearFollowUp', (active, request) => active.clearFollowUp(request));
	handle('holdFollowUp', (active, request) => active.holdFollowUp(request));
	handle('claimFollowUp', (active, request) => active.claimFollowUp(request));
	handle('stashDraft', (active, request) => active.stashDraft(request));
	handle('claimStash', (active, request) => active.claimStash(request));
	handle('consumeStash', (active, request) => active.consumeStash(request));
	handle('setCitations', (active, request) => active.setCitations(request));
}
