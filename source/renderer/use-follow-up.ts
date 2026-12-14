import {useCallback, useEffect, useRef, useState} from 'react';
import {
	createFollowUpController,
	type FollowUpClaim,
	type FollowUpViewState,
	type StashClaim,
} from '@/renderer/composer-queue';
import type {Citation, DraftStash} from '@/shared/composer';
import type {ThreadRequest} from '@/shared/ipc';

const emptyFollowUp: FollowUpViewState = {
	projectId: null,
	threadId: null,
	loaded: false,
	followUp: null,
	stashes: [],
	citations: [],
	pending: false,
	claiming: null,
	error: null,
};
const noStashes: DraftStash[] = [];
const noCitations: Citation[] = [];

export function useFollowUp(projectId: string | null, threadId: string | null) {
	const [state, setState] = useState<FollowUpViewState>(emptyFollowUp);
	const model = useRef<ReturnType<typeof createFollowUpController> | null>(
		null,
	);
	useEffect(() => {
		const current = createFollowUpController({
			bridge: window.desktop.composer,
			onChange: setState,
		});
		model.current = current;
		setState(current.getState());
		return () => {
			current.dispose();
			if (model.current === current) model.current = null;
		};
	}, []);
	useEffect(() => {
		void model.current?.select(projectId, threadId);
	}, [projectId, threadId]);
	const matches = state.projectId === projectId && state.threadId === threadId;
	const refresh = useCallback(
		() => model.current?.refresh() ?? Promise.resolve(),
		[],
	);
	const queue = useCallback(
		(text: string, turnId: string) =>
			model.current?.queue(text, turnId) ?? Promise.resolve(false),
		[],
	);
	const clear = useCallback(
		() => model.current?.clear() ?? Promise.resolve(false),
		[],
	);
	const hold = useCallback(
		(claimToken?: string) =>
			model.current?.hold(claimToken) ?? Promise.resolve(false),
		[],
	);
	const claimAuto = useCallback(
		(): Promise<FollowUpClaim> =>
			model.current?.claimAuto() ?? Promise.resolve({status: 'unavailable'}),
		[],
	);
	const claimManual = useCallback(
		(): Promise<FollowUpClaim> =>
			model.current?.claimManual() ?? Promise.resolve({status: 'unavailable'}),
		[],
	);
	const stashDraft = useCallback(
		(target: ThreadRequest, text: string) =>
			model.current?.stashDraft(target, text) ?? Promise.resolve(false),
		[],
	);
	const claimStash = useCallback(
		(target: ThreadRequest, stashId: string): Promise<StashClaim> =>
			model.current?.claimStash(target, stashId) ??
			Promise.resolve({status: 'unavailable'}),
		[],
	);
	const setCitations = useCallback(
		(target: ThreadRequest, citations: Citation[]) =>
			model.current?.setCitations(target, citations) ?? Promise.resolve(false),
		[],
	);
	const consumeStash = useCallback(
		(target: ThreadRequest, stashId: string, claimToken: string) =>
			model.current?.consumeStash(target, stashId, claimToken) ??
			Promise.resolve(false),
		[],
	);
	return {
		followUp: matches ? state.followUp : null,
		stashes: matches ? state.stashes : noStashes,
		citations: matches ? state.citations : noCitations,
		loaded: matches && state.loaded,
		pending: matches && state.pending,
		error: matches ? state.error : null,
		refresh,
		queue,
		clear,
		hold,
		claimAuto,
		claimManual,
		stashDraft,
		claimStash,
		consumeStash,
		setCitations,
	};
}
