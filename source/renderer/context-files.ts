import type {FileEntry} from '@/shared/files';

export const skillsPath = '.nanocoder/skills';
export function contextFiles(path: string, entries: FileEntry[]) {
	return entries
		.filter(({name, kind, unreadable, link}) => {
			if (
				unreadable ||
				link !== 'none' ||
				/[\\/]/.test(name) ||
				['.', '..', ''].includes(name)
			)
				return false;
			if (kind === 'directory') return path === skillsPath;
			if (kind !== 'file') return false;
			return path === ''
				? ['AGENTS.md', '.mcp.json'].includes(name)
				: /\.md$/i.test(name) || name === 'skill.yaml';
		})
		.map(entry => entry.name);
}
