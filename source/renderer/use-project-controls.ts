import {useEffect, useRef, useState} from 'react';
import {
	createProjectControlsController,
	type ProjectControlsState,
} from '@/renderer/project-controls';
import type {DefaultMode, ProjectConfigSelect} from '@/shared/ipc';

export function useProjectControls(
	projectId: string | null,
	controlReason: string | null,
	ready: boolean,
	threadId?: string,
) {
	const [state, setState] = useState<ProjectControlsState | null>(null);
	const model = useRef<ReturnType<
		typeof createProjectControlsController
	> | null>(null);
	const reason = useRef(controlReason);
	reason.current = controlReason;
	useEffect(() => {
		const current = createProjectControlsController({
			bridge: window.desktop,
			threadId,
			onChange: setState,
			controlReason: () => reason.current,
		});
		model.current = current;
		setState(current.getState());
		void current.selectProject(projectId);
		return () => {
			current.dispose();
			if (model.current === current) model.current = null;
		};
	}, [threadId, projectId]);
	useEffect(() => {
		const current = model.current;
		if (!current) return;
		const snapshot = current.getState();
		if (
			ready &&
			!controlReason &&
			snapshot.projectId === projectId &&
			!snapshot.loading &&
			!snapshot.controls?.modelGate.enabled
		)
			void current.reload();
	}, [projectId, controlReason, ready]);
	const scoped = state?.projectId === projectId ? state : null;
	return {
		reload: () => model.current?.reload(),
		controls: scoped?.controls ?? null,
		pending: scoped?.pending ?? false,
		loading: scoped?.loading ?? projectId !== null,
		error: scoped?.error ?? null,
		setConfig: (id: ProjectConfigSelect['id'], value: string) =>
			model.current?.setConfig(id, value) ?? Promise.resolve(false),
		setDefault: (mode: DefaultMode) =>
			model.current?.setDefault(mode) ?? Promise.resolve(null),
	};
}
