import {randomUUID} from 'node:crypto';
import {IpcFailure} from '@/main/ipc/handle-request';
import {
	type ClaimFollowUpResult,
	type ComposerRequests,
	type ComposerThreadState,
	type FollowUpClaimToken,
	MAX_COMPOSER_BYTES,
	MAX_COMPOSER_THREADS,
	MAX_FOLLOW_UP_LENGTH,
} from '@/shared/composer';

export interface ComposerStateOptions {
	hasThread(projectId: string, threadId: string): boolean;
	isThreadMutable(projectId: string, threadId: string): boolean;
	activeTurnId(projectId: string, threadId: string): string | null;
	isProjectBusy(projectId: string, excludeThreadId: string): boolean;
}

export interface FollowUpReservation {
	readonly projectId: string;
	readonly threadId: string;
	readonly token: string;
}

export interface ComposerStateService {
	get(request: ComposerRequests['get']): ComposerThreadState;
	queueFollowUp(
		request: ComposerRequests['queueFollowUp'],
	): ComposerThreadState;
	clearFollowUp(
		request: ComposerRequests['clearFollowUp'],
	): ComposerThreadState;
	holdFollowUp(request: ComposerRequests['holdFollowUp']): ComposerThreadState;
	claimFollowUp(
		request: ComposerRequests['claimFollowUp'],
	): ClaimFollowUpResult;
	canConsumeClaim(
		projectId: string,
		threadId: string,
		claim: FollowUpClaimToken,
		text: string,
		admittingTurnId?: string,
	): boolean;
	reserveFollowUpClaim(
		projectId: string,
		threadId: string,
		claim: FollowUpClaimToken,
		text: string,
		admittingTurnId?: string,
	): {reservation: FollowUpReservation} | null;
	commitFollowUpReservation(reservation: FollowUpReservation): void;
	releaseFollowUpReservation(reservation: FollowUpReservation): void;
	onTurnStarted(projectId: string, threadId: string, turnId: string): void;
	onTurnEndedNatural(projectId: string, threadId: string, turnId: string): void;
	// Without a turn id, every armed follow-up of the thread is held.
	onTurnInterrupted(projectId: string, threadId: string, turnId?: string): void;
	onTurnCancellationRequested(
		projectId: string,
		threadId: string,
		turnId: string | null,
	): void;
	onTurnSettled(turnId: string): void;
	holdOtherThreads(projectId: string, threadId: string): void;
	holdProject(projectId: string): void;
	holdAll(): void;
	clearThread(projectId: string, threadId: string): void;
	clearProject(projectId: string): void;
	dispose(): void;
}

interface FollowUpEntry {
	token: string;
	text: string;
	bytes: number;
	status: 'armed' | 'held';
	turnId: string | null;
	completedTurnId: string | null;
	claimMode: FollowUpClaimToken['mode'] | null;
}

// Memory only: the text is never written to disk or to a log.
interface ThreadEntry {
	projectId: string;
	followUp: FollowUpEntry | null;
	reservedFollowUp: {token: string; entry: FollowUpEntry} | null;
	bytes: number;
}

function keyOf(projectId: string, threadId: string): string {
	return `${projectId}\u0000${threadId}`;
}

function viewOf(entry: ThreadEntry | undefined): ComposerThreadState {
	const followUp = entry?.followUp;
	return {
		followUp: followUp ? {text: followUp.text, status: followUp.status} : null,
	};
}

export function createComposerStateService(
	options: ComposerStateOptions,
): ComposerStateService {
	const entries = new Map<string, ThreadEntry>();
	const cancellingTurns = new Set<string>();
	let storedBytes = 0;

	const pruneIfEmpty = (key: string) => {
		const entry = entries.get(key);
		if (entry && entry.followUp === null && entry.reservedFollowUp === null) {
			storedBytes -= entry.bytes;
			entries.delete(key);
		}
	};
	const removeThread = (key: string) => {
		const entry = entries.get(key);
		if (!entry) return;
		storedBytes -= entry.bytes;
		entries.delete(key);
	};
	const ensureCapacity = (
		key: string,
		deltaBytes: number,
		threadLimitMessage: string,
		byteLimitMessage: string,
	) => {
		if (!entries.has(key) && entries.size >= MAX_COMPOSER_THREADS)
			throw new IpcFailure('LIMIT', threadLimitMessage);
		if (storedBytes + deltaBytes > MAX_COMPOSER_BYTES)
			throw new IpcFailure('LIMIT', byteLimitMessage);
	};
	const getOrCreate = (key: string, projectId: string): ThreadEntry => {
		let entry = entries.get(key);
		if (!entry) {
			entry = {
				projectId,
				followUp: null,
				reservedFollowUp: null,
				bytes: 0,
			};
			entries.set(key, entry);
		}
		return entry;
	};
	const hold = (followUp: FollowUpEntry) => {
		followUp.status = 'held';
		followUp.token = randomUUID();
		followUp.claimMode = null;
		followUp.turnId = null;
		followUp.completedTurnId = null;
	};
	const holdArmedFollowUp = (
		projectId: string,
		threadId: string,
		turnId?: string,
	) => {
		const followUp = entries.get(keyOf(projectId, threadId))?.followUp;
		if (
			followUp?.status === 'armed' &&
			(turnId === undefined || followUp.turnId === turnId)
		)
			hold(followUp);
	};
	const requireThread = (projectId: string, threadId: string) => {
		if (!options.hasThread(projectId, threadId))
			throw new IpcFailure('NOT_FOUND', 'Thread not found');
	};
	const requireMutableThread = (projectId: string, threadId: string) => {
		requireThread(projectId, threadId);
		if (!options.isThreadMutable(projectId, threadId))
			throw new IpcFailure('DENIED', 'This thread is view-only');
	};
	// A claim waits for this thread's turn and any other turn in the project.
	const isBusy = (
		projectId: string,
		threadId: string,
		admittingTurnId?: string,
	) => {
		const active = options.activeTurnId(projectId, threadId);
		return (
			(active !== null && active !== admittingTurnId) ||
			options.isProjectBusy(projectId, threadId)
		);
	};
	const isReleasable = (
		followUp: FollowUpEntry,
		mode: FollowUpClaimToken['mode'],
	) =>
		mode === 'manual' ||
		(followUp.status === 'armed' &&
			followUp.completedTurnId !== null &&
			followUp.completedTurnId === followUp.turnId);

	const matchingFollowUp = (
		projectId: string,
		threadId: string,
		claim: FollowUpClaimToken,
		text: string,
		admittingTurnId?: string,
	): {key: string; entry: ThreadEntry; followUp: FollowUpEntry} | null => {
		const key = keyOf(projectId, threadId);
		const entry = entries.get(key);
		const followUp = entry?.followUp;
		if (
			!entry ||
			!followUp ||
			followUp.token !== claim.token ||
			followUp.claimMode !== claim.mode ||
			followUp.text !== text ||
			!options.isThreadMutable(projectId, threadId) ||
			isBusy(projectId, threadId, admittingTurnId) ||
			!isReleasable(followUp, claim.mode)
		)
			return null;
		return {key, entry, followUp};
	};

	return {
		get({projectId, threadId}) {
			return viewOf(entries.get(keyOf(projectId, threadId)));
		},
		queueFollowUp({projectId, threadId, turnId: observedTurn, text: draft}) {
			requireMutableThread(projectId, threadId);
			const text = draft.trim();
			if (text.length === 0)
				throw new IpcFailure('VALIDATION', 'The follow-up is empty');
			// A longer follow-up is refused, never cut down.
			if (text.length > MAX_FOLLOW_UP_LENGTH)
				throw new IpcFailure('LIMIT', 'The follow-up is too long');
			if (options.isProjectBusy(projectId, threadId))
				throw new IpcFailure(
					'BUSY',
					'Another thread in this project is running',
				);
			const key = keyOf(projectId, threadId);
			const existing = entries.get(key);
			const previous = existing?.followUp ?? null;
			const textBytes = Buffer.byteLength(text);
			const delta = textBytes - (previous?.bytes ?? 0);
			ensureCapacity(
				key,
				delta,
				'Too many threads have a follow-up',
				'Too much follow-up text is held',
			);
			const turnId = options.activeTurnId(projectId, threadId);
			if (turnId !== null && turnId !== observedTurn)
				throw new IpcFailure(
					'BUSY',
					'The running turn changed. Review your draft.',
				);
			const armedTurnId =
				turnId !== null && !cancellingTurns.has(turnId) ? turnId : null;
			const entry = getOrCreate(key, projectId);
			entry.followUp = {
				token: randomUUID(),
				text,
				bytes: textBytes,
				status: armedTurnId === null ? 'held' : 'armed',
				turnId: armedTurnId,
				completedTurnId: null,
				claimMode: null,
			};
			entry.bytes += delta;
			storedBytes += delta;
			return viewOf(entry);
		},
		clearFollowUp({projectId, threadId}) {
			const key = keyOf(projectId, threadId);
			const entry = entries.get(key);
			if (entry?.followUp) {
				entry.bytes -= entry.followUp.bytes;
				storedBytes -= entry.followUp.bytes;
				entry.followUp = null;
				pruneIfEmpty(key);
			}
			return viewOf(entries.get(key));
		},
		holdFollowUp({projectId, threadId, claimToken}) {
			const entry = entries.get(keyOf(projectId, threadId));
			if (
				entry?.followUp?.status === 'armed' &&
				(claimToken === undefined || entry.followUp.token === claimToken)
			)
				hold(entry.followUp);
			return viewOf(entry);
		},
		claimFollowUp({projectId, threadId, mode}) {
			requireThread(projectId, threadId);
			const entry = entries.get(keyOf(projectId, threadId));
			const followUp = entry?.followUp ?? null;
			if (
				!followUp ||
				!options.isThreadMutable(projectId, threadId) ||
				isBusy(projectId, threadId) ||
				!isReleasable(followUp, mode)
			)
				return {claimed: false, state: viewOf(entry)};
			if (followUp.claimMode !== mode) followUp.token = randomUUID();
			followUp.claimMode = mode;
			return {
				claimed: true,
				text: followUp.text,
				claimToken: followUp.token,
				state: viewOf(entry),
			};
		},
		canConsumeClaim(projectId, threadId, claim, text, admittingTurnId) {
			return (
				matchingFollowUp(projectId, threadId, claim, text, admittingTurnId) !==
				null
			);
		},
		reserveFollowUpClaim(projectId, threadId, claim, text, admittingTurnId) {
			const matched = matchingFollowUp(
				projectId,
				threadId,
				claim,
				text,
				admittingTurnId,
			);
			if (!matched || matched.entry.reservedFollowUp !== null) return null;
			const token = randomUUID();
			matched.entry.reservedFollowUp = {token, entry: matched.followUp};
			matched.entry.followUp = null;
			return {
				reservation: {projectId, threadId, token},
			};
		},
		commitFollowUpReservation(reservation) {
			const key = keyOf(reservation.projectId, reservation.threadId);
			const entry = entries.get(key);
			if (!entry || entry.reservedFollowUp?.token !== reservation.token) return;
			entry.bytes -= entry.reservedFollowUp.entry.bytes;
			storedBytes -= entry.reservedFollowUp.entry.bytes;
			entry.reservedFollowUp = null;
			pruneIfEmpty(key);
		},
		releaseFollowUpReservation(reservation) {
			const key = keyOf(reservation.projectId, reservation.threadId);
			const entry = entries.get(key);
			if (!entry || entry.reservedFollowUp?.token !== reservation.token) return;
			const released = entry.reservedFollowUp.entry;
			entry.reservedFollowUp = null;
			if (entry.followUp === null) {
				hold(released);
				entry.followUp = released;
			} else {
				entry.bytes -= released.bytes;
				storedBytes -= released.bytes;
				pruneIfEmpty(key);
			}
		},
		onTurnStarted(projectId, threadId, turnId) {
			const followUp = entries.get(keyOf(projectId, threadId))?.followUp;
			if (followUp && followUp.status === 'armed' && followUp.turnId !== turnId)
				hold(followUp);
		},
		onTurnEndedNatural(projectId, threadId, turnId) {
			const followUp = entries.get(keyOf(projectId, threadId))?.followUp;
			if (followUp && followUp.turnId === turnId)
				followUp.completedTurnId = turnId;
		},
		onTurnInterrupted: holdArmedFollowUp,
		onTurnCancellationRequested(projectId, threadId, turnId) {
			if (turnId !== null) cancellingTurns.add(turnId);
			holdArmedFollowUp(projectId, threadId);
		},
		onTurnSettled(turnId) {
			cancellingTurns.delete(turnId);
		},
		holdOtherThreads(projectId, threadId) {
			const selected = keyOf(projectId, threadId);
			for (const [key, entry] of entries)
				if (
					key !== selected &&
					entry.projectId === projectId &&
					entry.followUp?.status === 'armed'
				)
					hold(entry.followUp);
		},
		holdProject(projectId) {
			for (const entry of entries.values())
				if (entry.projectId === projectId && entry.followUp?.status === 'armed')
					hold(entry.followUp);
		},
		holdAll() {
			for (const entry of entries.values())
				if (entry.followUp?.status === 'armed') hold(entry.followUp);
		},
		clearThread(projectId, threadId) {
			removeThread(keyOf(projectId, threadId));
		},
		clearProject(projectId) {
			for (const [key, entry] of entries)
				if (entry.projectId === projectId) removeThread(key);
		},
		dispose() {
			entries.clear();
			cancellingTurns.clear();
			storedBytes = 0;
		},
	};
}
