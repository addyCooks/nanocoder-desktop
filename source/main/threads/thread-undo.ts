import {randomUUID} from 'node:crypto';
import {IpcFailure} from '@/main/ipc/handle-request';
import type {SupervisorClock} from '@/main/nanocoder/clock';
import type {ThreadInfo, ThreadRequest, ThreadUndoOffer} from '@/shared/ipc';

export const THREAD_UNDO_MS = 5000;

type ThreadChange =
	| {kind: 'remove'}
	| {kind: 'archive' | 'unarchive'; previous: ThreadInfo['archiveState']}
	| {
			kind: 'rename';
			previousTitle: string;
			manuallySet: boolean;
			title: string;
	  };

export function createThreadUndo(
	clock: SupervisorClock,
	storage: {
		nextRemovalExpiry(): number | undefined;
		purgeExpiredRemovals(now: number): void;
	},
) {
	const entries = new Map<
		string,
		{offer: ThreadUndoOffer; change: ThreadChange}
	>();
	let cancel: (() => void) | undefined;
	const tick = () => {
		const now = clock.now();
		for (const [id, entry] of entries)
			if (entry.offer.expiresAt <= now) entries.delete(id);
		try {
			storage.purgeExpiredRemovals(now);
			schedule();
		} catch {
			// A transient store failure leaves the tombstone hidden; retry the purge.
			cancel = clock.setTimeout(tick, 1000);
		}
	};
	const schedule = () => {
		cancel?.();
		let deadline = storage.nextRemovalExpiry() ?? Infinity;
		for (const entry of entries.values())
			deadline = Math.min(deadline, entry.offer.expiresAt);
		cancel = Number.isFinite(deadline)
			? clock.setTimeout(
					tick,
					Math.min(2_147_483_647, Math.max(0, deadline - clock.now())),
				)
			: undefined;
	};
	schedule();
	return {
		record(
			target: ThreadRequest,
			change: ThreadChange,
			expiresAt = clock.now() + THREAD_UNDO_MS,
		) {
			const {projectId, threadId} = target;
			const offer = {
				projectId,
				threadId,
				token: randomUUID(),
				expiresAt,
				kind: change.kind,
			};
			entries.set(threadId, {offer, change});
			schedule();
			return offer;
		},
		get(request: ThreadRequest & {token: string}) {
			const entry = entries.get(request.threadId);
			if (
				!entry ||
				entry.offer.projectId !== request.projectId ||
				entry.offer.token !== request.token ||
				entry.offer.expiresAt <= clock.now()
			) {
				throw new IpcFailure('DENIED', 'This Undo is no longer available');
			}
			return entry;
		},
		forget(threadId: string) {
			if (entries.delete(threadId)) schedule();
		},
		dispose() {
			cancel?.();
			entries.clear();
		},
	};
}
