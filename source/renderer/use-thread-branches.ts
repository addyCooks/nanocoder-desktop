import {useMemo, useState} from 'react';

export function useThreadBranches(projectId: string | null) {
	const key = 'thread-branches:' + projectId;
	const saved = useMemo(() => {
		try {
			const pairs: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
			if (Array.isArray(pairs))
				return new Map<string, string>(
					pairs.filter(
						pair =>
							Array.isArray(pair) &&
							pair.length === 2 &&
							pair.every(value => typeof value === 'string'),
					),
				);
		} catch {}
		return new Map<string, string>();
	}, [key]);
	const [current, update] = useState({key, parents: saved});
	const parents = current.key === key ? current.parents : saved;
	return {
		parents,
		link: (child: string, parent: string) => {
			if (!projectId || child === parent) return;
			const next = new Map(parents);
			next.set(child, parents.get(parent) ?? parent);
			update({key, parents: next});
			try {
				localStorage.setItem(key, JSON.stringify([...next]));
			} catch {}
		},
	};
}
