import type {DesktopApi} from '@/shared/desktop-api';
import type {
	ProjectConfigSelect,
	ProjectControls,
	StartModels,
	StartSelection,
} from '@/shared/ipc';

export interface StartModelsState {
	projectId: string | null;
	threadId: string | null;
	controls: ProjectControls | null;
	loading: boolean;
	error: string | null;
}

type Bridge = Pick<DesktopApi, 'listStartModels'>;

const names = (values: string[]) => values.map(value => ({name: value, value}));

function toControls(
	projectId: string,
	threadId: string,
	list: StartModels,
	chosen: StartSelection | undefined,
): ProjectControls {
	if (list.providerSetup && !list.providers.length)
		return {
			projectId,
			providerSetup: true,
			revision: '',
			modelScope: 'thread',
			threadId,
			modelGate: {enabled: false, reason: 'Add a provider to send a message.'},
			configOptions: [],
		};
	const model =
		chosen?.model && list.models.includes(chosen.model)
			? chosen.model
			: list.model;
	return {
		projectId,
		...(list.providerSetup ? {providerSetup: true} : {}),
		...(list.canAddProvider ? {canAddProvider: true} : {}),
		revision: '',
		modelScope: 'thread',
		threadId,
		modelGate: {enabled: true, reason: null},
		configOptions: [
			{
				id: 'provider',
				name: 'provider',
				currentValue: list.provider,
				options: names(list.providers),
			},
			{
				id: 'model',
				name: 'model',
				currentValue: model,
				options: names(list.models),
			},
		],
	};
}

export function createStartModelsController(options: {
	bridge: Bridge;
	onChange(state: StartModelsState): void;
}) {
	let state: StartModelsState = {
		projectId: null,
		threadId: null,
		controls: null,
		loading: false,
		error: null,
	};
	let disposed = false;
	let generation = 0;
	const held = new Map<string, StartSelection>();
	const update = (patch: Partial<StartModelsState>) => {
		state = {...state, ...patch};
		options.onChange(structuredClone(state));
	};
	const key = (projectId: string, threadId: string) =>
		`${projectId}\n${threadId}`;
	const load = async (
		projectId: string,
		threadId: string,
		provider?: string,
		requestedModel?: string,
	): Promise<StartModels | null> => {
		const scope = ++generation;
		update({loading: true, error: null});
		try {
			const result = await options.bridge.listStartModels({
				projectId,
				...(provider ? {provider} : {}),
			});
			if (disposed || scope !== generation) return null;
			if (
				!result.ok ||
				result.value.projectId !== projectId ||
				(provider !== undefined && result.value.provider !== provider) ||
				(requestedModel !== undefined &&
					!result.value.models.includes(requestedModel))
			) {
				update({
					error: result.ok ? 'models are unavailable' : result.error.message,
				});
				return null;
			}
			const at = key(projectId, threadId);
			const previous = held.get(at);
			const list = result.value;
			if (provider !== undefined)
				held.set(at, {
					provider: list.provider,
					model:
						requestedModel ??
						(previous?.provider === list.provider &&
						previous.model &&
						list.models.includes(previous.model)
							? previous.model
							: list.model),
				});
			update({controls: toControls(projectId, threadId, list, held.get(at))});
			return result.value;
		} catch {
			if (!disposed && scope === generation)
				update({error: 'models are unavailable'});
			return null;
		} finally {
			if (!disposed && scope === generation) update({loading: false});
		}
	};
	return {
		getState: () => structuredClone(state),
		select: async (projectId: string | null, threadId: string | null) => {
			if (disposed) return;
			if (!projectId || !threadId) {
				generation++;
				update({
					projectId: null,
					threadId: null,
					controls: null,
					loading: false,
					error: null,
				});
				return;
			}
			if (projectId === state.projectId && threadId === state.threadId) return;
			update({projectId, threadId, controls: null});
			await load(
				projectId,
				threadId,
				held.get(key(projectId, threadId))?.provider,
			);
		},
		reload: async (added?: string, model?: string) => {
			const {projectId, threadId} = state;
			if (!projectId || !threadId) return null;
			const at = key(projectId, threadId);
			const result = await load(
				projectId,
				threadId,
				added ?? held.get(at)?.provider,
				model,
			);
			return result ? (held.get(at)?.model ?? result.model) : null;
		},
		setConfig: async (
			id: ProjectConfigSelect['id'],
			value: string,
		): Promise<boolean> => {
			const {projectId, threadId, controls} = state;
			if (disposed || !projectId || !threadId || !controls || state.loading)
				return false;
			const offered = controls.configOptions.find(option => option.id === id);
			if (!offered?.options.some(option => option.value === value))
				return false;
			const at = key(projectId, threadId);
			if (id === 'provider') {
				if (offered.currentValue === value) return false;

				return !!(await load(projectId, threadId, value));
			}
			if (id !== 'model') return false;
			const provider = controls.configOptions.find(
				option => option.id === 'provider',
			)?.currentValue;
			held.set(at, {...(provider ? {provider} : {}), model: value});
			update({
				controls: toControls(
					projectId,
					threadId,
					listFrom(controls, value),
					held.get(at),
				),
			});
			return true;
		},
		startFor: (threadId: string): StartSelection | undefined =>
			state.projectId ? held.get(key(state.projectId, threadId)) : undefined,
		forget: (threadId: string) => {
			if (state.projectId) held.delete(key(state.projectId, threadId));
		},
		dispose() {
			disposed = true;
			generation++;
			held.clear();
		},
	};
}

function listFrom(controls: ProjectControls, model: string): StartModels {
	const provider = controls.configOptions.find(o => o.id === 'provider');
	const models = controls.configOptions.find(o => o.id === 'model');
	return {
		projectId: controls.projectId,
		...(controls.providerSetup ? {providerSetup: true} : {}),
		...(controls.canAddProvider ? {canAddProvider: true} : {}),
		providers: provider?.options.map(o => o.value) ?? [],
		provider: provider?.currentValue ?? '',
		model,
		models: models?.options.map(o => o.value) ?? [],
	};
}
