import {
	Braces,
	Database,
	FileArchive,
	FileCode,
	FileImage,
	FileText,
	Folder,
	FolderOpen,
	GitBranch,
	LockKeyhole,
	Music,
	Package,
	Settings2,
	Terminal,
	Video,
} from 'lucide-react';

const badges = new Map([
	['ts', 'TS'],
	['mts', 'TS'],
	['cts', 'TS'],
	['tsx', 'TSX'],
	['js', 'JS'],
	['mjs', 'JS'],
	['cjs', 'JS'],
	['jsx', 'JSX'],
	['md', 'MD'],
	['mdx', 'MDX'],
	['markdown', 'MD'],
	['py', 'PY'],
	['rs', 'RS'],
	['go', 'Go'],
	['rb', 'RB'],
	['swift', 'Sw'],
	['java', 'J'],
	['kt', 'KT'],
	['c', 'C'],
	['cpp', 'C++'],
	['cs', 'C#'],
	['php', 'PHP'],
	['css', 'CSS'],
	['scss', 'S'],
	['html', '<>'],
	['vue', 'V'],
	['pdf', 'PDF'],
]);

function symbol(name: string, extension: string) {
	if (name.startsWith('.git')) return GitBranch;
	if (name === 'package.json' || name === 'cargo.toml') return Package;
	if (
		name.startsWith('.env') ||
		name.endsWith('.lock') ||
		name.includes('-lock.')
	)
		return LockKeyhole;
	if (/^(json|jsonc|jsonl)$/.test(extension)) return Braces;
	if (/^(png|gif|jpg|jpeg|webp|bmp|ico|svg|avif)$/.test(extension))
		return FileImage;
	if (/^(mp4|webm|mov|avi)$/.test(extension)) return Video;
	if (/^(mp3|wav|ogg|flac)$/.test(extension)) return Music;
	if (/^(zip|tar|gz|rar|7z)$/.test(extension)) return FileArchive;
	if (/^(sql|db|sqlite|csv)$/.test(extension)) return Database;
	if (/^(sh|bash|zsh|ps1|bat)$/.test(extension)) return Terminal;
	if (
		/^(yml|yaml|ini|toml|conf)$/.test(extension) ||
		name.startsWith('.') ||
		name === 'dockerfile'
	)
		return Settings2;
	if (/^(xml|lua|h|hpp|dart|svelte|scala|ex)$/.test(extension)) return FileCode;
	return FileText;
}

export function FileTypeIcon({
	path,
	directory = path.endsWith('/'),
	expanded = false,
}: {
	path: string;
	directory?: boolean;
	expanded?: boolean;
}) {
	if (directory) {
		const Glyph = expanded ? FolderOpen : Folder;
		return (
			<Glyph
				className="file-type"
				data-kind={expanded ? 'open' : 'folder'}
				size={16}
				aria-hidden="true"
			/>
		);
	}
	const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
	const extension = name.includes('.')
		? name.slice(name.lastIndexOf('.') + 1)
		: '';
	const label = badges.get(extension);
	if (label)
		return <span className="file-type" aria-hidden="true" data-label={label} />;
	const Glyph = symbol(name, extension);
	return <Glyph className="file-type" size={15} aria-hidden="true" />;
}
