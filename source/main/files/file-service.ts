import {constants, type Dirent, type Stats} from 'node:fs';
import {type FileHandle, lstat, open, opendir, stat} from 'node:fs/promises';
import path from 'node:path';
import {decodeText} from '@/main/files/encoding';
import {FILE_LIMITS} from '@/main/files/limits';
import {authorisedRoot} from '@/main/files/project-access';
import {
	contains,
	openVerified,
	openVerifiedForWrite,
	type ResolvedPath,
	relativeSegments,
	resolveInside,
	windowsRefusesName,
} from '@/main/files/safe-path';
import {IpcFailure} from '@/main/ipc/handle-request';
import {canonicalPath} from '@/main/paths';
import type {
	FileEntry,
	FileListing,
	FilePreview,
	FileSearchEntry,
	FileSearchResult,
	FileSearchTruncationReason,
	ImageMime,
	PreviewReason,
	TextEncoding,
} from '@/shared/files';
import type {ProjectInfo} from '@/shared/ipc';
import type {ReviewMark} from '@/shared/review';

// One locale for every platform, so the order never differs between machines.
const collator = new Intl.Collator('en', {
	numeric: true,
	sensitivity: 'accent',
});
const compare = (a: string, b: string) =>
	collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
const isSkippedSearchSegment = (segment: string): boolean => {
	const lower = segment.toLowerCase();
	return lower === '.git' || lower === 'node_modules';
};
const sameIdentity = (a: Stats, b: Stats): boolean => {
	if (!a.ino || !b.ino) return true;
	return a.dev === b.dev && a.ino === b.ino;
};

export interface SearchLimits {
	queryChars: number;
	results: number;
	directoryEntries: number;
	directoryScanEntries: number;
	visitedEntries: number;
	visitedDirectories: number;
	maxDepth: number;
	milliseconds: number;
}

export interface FileServiceOptions {
	project(projectId: string): ProjectInfo | undefined;
	// Git marks for the entries of one directory, when Git is available (FILE-03).
	marks?(
		project: ProjectInfo,
		directory: string,
	): Promise<ReadonlyMap<string, ReviewMark>> | ReadonlyMap<string, ReviewMark>;
	// A directory of this project was listed: start (or keep) watching it.
	opened?(projectId: string, root: string): void;
	watch?(projectId: string): 'active' | 'limited';
	now?(): number;
	// Platform-specific path rules and directory enumeration strategy. Tests use
	// this to exercise the non-Linux path-based fallback on every platform.
	platform?: NodeJS.Platform;
	// Overrides for unit testing search bounds without huge fixtures or sleeps.
	searchLimits?: Partial<SearchLimits>;
}

export interface Located {
	root: string;
	project: ProjectInfo;
	resolved: ResolvedPath;
}

// Git's own folder is never browsed: not listed, not previewed.
export function refuseGitFolder(segments: readonly string[]): void {
	if (segments.some(segment => segment.toLowerCase() === '.git'))
		throw new IpcFailure('DENIED', 'The .git folder is not browsable');
}

export class FileService {
	constructor(private readonly options: FileServiceOptions) {}

	async locate(projectId: string, input: string): Promise<Located> {
		const project = this.options.project(projectId);
		const root = await authorisedRoot(project);
		refuseGitFolder(relativeSegments(input, this.options.platform));
		const resolved = await resolveInside(root, input);
		// A link can lead into .git without naming it.
		refuseGitFolder(
			path.relative(root, resolved.real).split(path.sep).filter(Boolean),
		);
		return {root, project: project as ProjectInfo, resolved};
	}

	// For a path that may no longer exist, such as a comment on a deleted file:
	// the project must be trusted and unchanged, the path must be valid and not
	// in .git, and the deepest part that still exists must stay inside the root.
	async checkPath(projectId: string, input: string): Promise<void> {
		const root = await authorisedRoot(this.options.project(projectId));
		const segments = relativeSegments(input, this.options.platform);
		refuseGitFolder(segments);
		for (let length = segments.length; length >= 0; length--) {
			try {
				const found = await resolveInside(
					root,
					segments.slice(0, length).join('/'),
				);
				refuseGitFolder(
					path.relative(root, found.real).split(path.sep).filter(Boolean),
				);
				return;
			} catch (error) {
				if (error instanceof IpcFailure && error.code === 'NOT_FOUND') continue;
				throw error;
			}
		}
	}

	async list(request: {projectId: string; path: string}): Promise<FileListing> {
		const {root, project, resolved} = await this.locate(
			request.projectId,
			request.path,
		);
		this.options.opened?.(request.projectId, root);
		const now = this.options.now ?? Date.now;
		const started = now();
		const directory = await opendir(resolved.real).catch(
			(error: NodeJS.ErrnoException) => {
				if (error.code === 'ENOTDIR')
					throw new IpcFailure('VALIDATION', 'That path is not a folder');
				if (error.code === 'EACCES' || error.code === 'EPERM')
					throw new IpcFailure('DENIED', 'That folder cannot be read');
				throw new IpcFailure('UNAVAILABLE', 'That folder could not be listed');
			},
		);
		const names: Dirent[] = [];
		let scanned = 0;
		let incomplete = false;
		for await (const entry of directory) {
			if (entry.name.toLowerCase() === '.git') continue;
			if (++scanned > FILE_LIMITS.scanEntries) {
				incomplete = true;
				break;
			}
			names.push(entry);
			if (now() - started > FILE_LIMITS.listMilliseconds)
				throw new IpcFailure('LIMIT', 'That folder took too long to list');
		}
		if (incomplete) await directory.close().catch(() => undefined);
		names.sort(
			(a, b) =>
				Number(b.isDirectory()) - Number(a.isDirectory()) ||
				compare(a.name, b.name),
		);
		const kept = names.slice(0, FILE_LIMITS.listEntries);
		const marks = await Promise.resolve(
			this.options.marks?.(project, resolved.relative),
		).catch(() => undefined);
		const entries: FileEntry[] = [];
		for (let index = 0; index < kept.length; index += 64) {
			const chunk = kept.slice(index, index + 64);
			entries.push(
				...(await Promise.all(
					chunk.map(item =>
						classify(root, resolved.real, item, marks, this.options.platform),
					),
				)),
			);
		}
		entries.sort(
			(a, b) =>
				Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
				compare(a.name, b.name),
		);
		return {
			path: resolved.relative,
			entries,
			notShown: Math.max(0, names.length - kept.length),
			incomplete,
			watch: this.options.watch?.(request.projectId) ?? 'active',
		};
	}

	async search(request: {
		projectId: string;
		query: string;
	}): Promise<FileSearchResult> {
		const limits: SearchLimits = {
			queryChars: FILE_LIMITS.searchQueryChars,
			results: FILE_LIMITS.searchResults,
			directoryEntries: FILE_LIMITS.listEntries,
			directoryScanEntries: FILE_LIMITS.scanEntries,
			visitedEntries: FILE_LIMITS.searchVisitedEntries,
			visitedDirectories: FILE_LIMITS.searchVisitedDirectories,
			maxDepth: FILE_LIMITS.searchMaxDepth,
			milliseconds: FILE_LIMITS.searchMilliseconds,
			...this.options.searchLimits,
		};
		if (typeof request.query !== 'string' || request.query.includes('\u0000'))
			throw new IpcFailure('VALIDATION', 'That search query is not valid');
		if (request.query.length > limits.queryChars)
			throw new IpcFailure('LIMIT', 'That search query is too long');

		const root = await authorisedRoot(this.options.project(request.projectId));
		const now = this.options.now ?? Date.now;
		const started = now();
		const platform = this.options.platform ?? process.platform;
		const needle = request.query.trim().toLocaleLowerCase();

		const queue: Array<{real: string; relative: string; depth: number}> = [
			{real: root, relative: '', depth: 0},
		];
		const visitedDirs = new Set<string>([root]);
		const seenPaths = new Set<string>();
		const reasons = new Set<FileSearchTruncationReason>();
		const entries: FileSearchEntry[] = [];
		let visitedEntries = 0;
		let visitedDirectories = 0;
		let stopAll = false;

		const recordFile = (rel: string, name: string): boolean => {
			if (needle && !rel.toLocaleLowerCase().includes(needle)) return false;
			if (seenPaths.has(rel)) return false;
			if (entries.length >= limits.results) {
				reasons.add('result-limit');
				return true;
			}
			seenPaths.add(rel);
			entries.push({path: rel, name});
			return false;
		};

		const enqueueDirectory = (real: string, depth: number): void => {
			if (!contains(root, real)) return;
			const parts = path.relative(root, real).split(path.sep).filter(Boolean);
			if (parts.some(isSkippedSearchSegment)) return;
			const rel = parts.join('/');
			if (Buffer.byteLength(rel, 'utf8') > FILE_LIMITS.pathBytes) return;
			const effectiveDepth = Math.max(depth, parts.length);
			if (effectiveDepth > limits.maxDepth) {
				reasons.add('depth-limit');
				return;
			}
			if (visitedDirs.has(real)) return;
			visitedDirs.add(real);
			queue.push({real, relative: rel, depth: effectiveDepth});
		};

		while (queue.length > 0 && !stopAll) {
			if (now() - started > limits.milliseconds) {
				reasons.add('time-limit');
				break;
			}
			if (visitedDirectories >= limits.visitedDirectories) {
				reasons.add('directory-cap');
				break;
			}
			visitedDirectories++;
			const current = queue.shift() as {
				real: string;
				relative: string;
				depth: number;
			};
			// Revalidate queued directories before enumerating them.
			const candidate = current.relative
				? path.join(root, ...current.relative.split('/'))
				: root;
			let verifiedReal: string;
			try {
				verifiedReal = await canonicalPath(candidate);
			} catch {
				continue;
			}
			if (!contains(root, verifiedReal)) continue;
			const verifiedParts = path
				.relative(root, verifiedReal)
				.split(path.sep)
				.filter(Boolean);
			if (verifiedParts.some(isSkippedSearchSegment)) continue;
			const verifiedDepth = Math.max(current.depth, verifiedParts.length);
			if (verifiedDepth > limits.maxDepth) {
				reasons.add('depth-limit');
				continue;
			}
			if (verifiedReal !== current.real && visitedDirs.has(verifiedReal))
				continue;
			visitedDirs.add(verifiedReal);
			let before: Stats;
			try {
				before = await lstat(verifiedReal);
			} catch {
				continue;
			}
			if (before.isSymbolicLink() || !before.isDirectory()) continue;
			const verifiedRel = verifiedParts.join('/');

			const raw: Dirent[] = [];
			let dirHandle: FileHandle | null = null;
			let directory: Awaited<ReturnType<typeof opendir>> | null = null;
			let timedOut = false;
			let valid = true;
			try {
				if (platform === 'linux') {
					// Bind opendir to the verified O_NOFOLLOW + O_DIRECTORY handle on Linux
					// and verify containment directly through /proc/self/fd before reading.
					dirHandle = await open(
						verifiedReal,
						constants.O_RDONLY |
							(constants.O_NOFOLLOW ?? 0) |
							(constants.O_DIRECTORY ?? 0),
					);
					const fdPath = `/proc/self/fd/${dirHandle.fd}`;
					const openedStat = await dirHandle.stat();
					const openedReal = await canonicalPath(fdPath);
					const openedParts = path
						.relative(root, openedReal)
						.split(path.sep)
						.filter(Boolean);
					if (
						!openedStat.isDirectory() ||
						!sameIdentity(before, openedStat) ||
						!contains(root, openedReal) ||
						openedParts.some(isSkippedSearchSegment)
					) {
						valid = false;
					} else if (openedParts.length > limits.maxDepth) {
						reasons.add('depth-limit');
						valid = false;
					} else {
						directory = await opendir(fdPath);
					}
				} else {
					directory = await opendir(verifiedReal);
					const postOpenReal = await canonicalPath(candidate);
					const postOpenStat = await lstat(verifiedReal);
					if (
						postOpenReal !== verifiedReal ||
						!contains(root, postOpenReal) ||
						postOpenStat.isSymbolicLink() ||
						!postOpenStat.isDirectory() ||
						!sameIdentity(before, postOpenStat)
					) {
						valid = false;
					}
				}
				if (valid && directory) {
					let scanned = 0;
					let closedEarly = false;
					try {
						for await (const item of directory) {
							if (now() - started > limits.milliseconds) {
								reasons.add('time-limit');
								timedOut = true;
								stopAll = true;
								closedEarly = true;
								break;
							}
							if (++visitedEntries > limits.visitedEntries) {
								reasons.add('entry-limit');
								stopAll = true;
								closedEarly = true;
								break;
							}
							if (isSkippedSearchSegment(item.name)) continue;
							if (++scanned > limits.directoryScanEntries) {
								reasons.add('directory-cap');
								closedEarly = true;
								break;
							}
							raw.push(item);
						}
					} catch {
						closedEarly = true;
					}
					if (closedEarly) await directory.close().catch(() => undefined);
					directory = null;
					if (platform !== 'linux') {
						const postReadReal = await canonicalPath(candidate);
						const postReadStat = await lstat(verifiedReal);
						if (
							postReadReal !== verifiedReal ||
							!contains(root, postReadReal) ||
							postReadStat.isSymbolicLink() ||
							!postReadStat.isDirectory() ||
							!sameIdentity(before, postReadStat)
						)
							valid = false;
					}
				}
			} catch {
				valid = false;
			} finally {
				if (directory) await directory.close().catch(() => undefined);
				if (dirHandle) await dirHandle.close().catch(() => undefined);
			}
			if (!valid) continue;
			if (timedOut) break;

			raw.sort(
				(a, b) =>
					Number(a.isDirectory()) - Number(b.isDirectory()) ||
					compare(a.name, b.name),
			);
			if (raw.length > limits.directoryEntries) reasons.add('directory-cap');
			const kept = raw.slice(0, limits.directoryEntries);

			for (const item of kept) {
				if (now() - started > limits.milliseconds) {
					reasons.add('time-limit');
					stopAll = true;
					break;
				}
				if (platform === 'win32' && windowsRefusesName(item.name)) continue;
				if (Buffer.byteLength(item.name, 'utf8') > FILE_LIMITS.segmentBytes)
					continue;
				const rel = verifiedRel ? `${verifiedRel}/${item.name}` : item.name;
				if (Buffer.byteLength(rel, 'utf8') > FILE_LIMITS.pathBytes) continue;
				const full = path.join(verifiedReal, item.name);
				let real = full;
				let info: Dirent | Stats = item;
				// Path-based enumeration supplies candidates only. Check each target's actual type and location.
				if (platform !== 'linux' || !(item.isFile() || item.isDirectory())) {
					try {
						real = await canonicalPath(full);
						if (!contains(root, real)) continue;
						const segments = path.relative(root, real).split(path.sep);
						if (segments.some(isSkippedSearchSegment)) continue;
						info = await lstat(real);
					} catch {
						continue;
					}
				}

				if (info.isDirectory()) {
					if (!stopAll) enqueueDirectory(real, verifiedDepth + 1);
				} else if (info.isFile() && recordFile(rel, item.name)) {
					stopAll = true;
					break;
				}
			}
		}

		if (needle) {
			const rank = (entry: FileSearchEntry): number => {
				const name = entry.name.toLocaleLowerCase();
				if (name === needle) return 0;
				if (name.startsWith(needle)) return 1;
				if (name.includes(needle)) return 2;
				return 3;
			};
			entries.sort((a, b) => rank(a) - rank(b) || compare(a.path, b.path));
		}

		return {
			entries,
			reasons: [...reasons],
		};
	}

	async preview(request: {
		projectId: string;
		path: string;
	}): Promise<FilePreview> {
		let located: Located;
		try {
			located = await this.locate(request.projectId, request.path);
		} catch (error) {
			if (error instanceof IpcFailure && error.code === 'OUTSIDE_ROOT')
				return metadata(
					{
						path: request.path,
						name: request.path.split('/').at(-1) ?? '',
						size: 0,
						modified: 0,
					},
					'outside-project',
					'This link leads outside the project, so it is not opened.',
				);
			throw error;
		}
		return this.read(located.resolved);
	}

	async save(request: {
		projectId: string;
		path: string;
		text: string;
		expected: {size: number; modified: number};
	}): Promise<FilePreview> {
		const {resolved} = await this.locate(request.projectId, request.path);
		const current = await this.read(resolved);
		if (current.kind !== 'text')
			throw new IpcFailure('DENIED', 'Only a text file can be saved');
		if (
			current.size !== request.expected.size ||
			current.modified !== request.expected.modified
		)
			throw new IpcFailure(
				'DENIED',
				'The file changed on disk since it was opened. Reload it first.',
			);
		const bytes = encodeText(request.text, current.encoding);
		if (bytes.length > FILE_LIMITS.previewBytes)
			throw new IpcFailure(
				'LIMIT',
				`Files over ${FILE_LIMITS.previewBytes / 1_048_576} MiB cannot be saved here.`,
			);
		const handle = await openVerifiedForWrite(resolved.real);
		try {
			await handle.truncate(0);
			await handle.write(bytes, 0, bytes.length, 0);
		} finally {
			await handle.close();
		}
		return this.read(resolved);
	}

	private async read(resolved: ResolvedPath): Promise<FilePreview> {
		const name = resolved.segments.at(-1) ?? '';
		const base = {path: resolved.relative, name, size: 0, modified: 0};
		let info: Awaited<ReturnType<typeof stat>>;
		try {
			info = await stat(resolved.real);
		} catch {
			return metadata(base, 'unreadable', 'The file could not be read.');
		}
		const known = {...base, size: info.size, modified: info.mtimeMs};
		if (!info.isFile())
			return metadata(known, 'not-a-file', 'This is not a regular file.');
		const image = IMAGE_EXTENSION.test(name);
		if (image && info.size > FILE_LIMITS.imagePreviewBytes)
			return metadata(
				known,
				'too-large',
				`Images over ${FILE_LIMITS.imagePreviewBytes / 1_048_576} MiB are not previewed.`,
			);
		const limit = image
			? FILE_LIMITS.imagePreviewBytes
			: FILE_LIMITS.previewBytes;
		if (info.size > limit)
			return metadata(
				known,
				'too-large',
				`Files over ${FILE_LIMITS.previewBytes / 1_048_576} MiB are not previewed.`,
			);
		let bytes: Buffer;
		try {
			const handle = await openVerified(resolved.real);
			try {
				const buffer = Buffer.alloc(limit + 1);
				const {bytesRead} = await handle.read(buffer, 0, buffer.length, 0);
				bytes = buffer.subarray(0, bytesRead);
			} finally {
				await handle.close();
			}
		} catch (error) {
			return metadata(
				known,
				'unreadable',
				error instanceof IpcFailure
					? error.message
					: 'The file could not be read. It may be locked by another program.',
			);
		}
		if (bytes.length > limit)
			return metadata(known, 'too-large', 'The file grew while it was read.');
		const mime = image ? sniffImage(bytes) : null;
		if (mime)
			return {...known, kind: 'image', mime, data: bytes.toString('base64')};
		if (bytes.length > FILE_LIMITS.previewBytes)
			return metadata(
				known,
				'too-large',
				`Files over ${FILE_LIMITS.previewBytes / 1_048_576} MiB are not previewed.`,
			);
		const decoded = decodeText(bytes);
		if (decoded.kind === 'binary')
			return metadata(known, 'binary', 'This file looks binary.');
		if (decoded.kind === 'unsupported')
			return metadata(known, 'unsupported-encoding', decoded.detail);
		return {
			...known,
			kind: 'text',
			text: decoded.text,
			encoding: decoded.encoding,
			highlight: bytes.length <= FILE_LIMITS.highlightBytes,
		};
	}
}

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;

// The type comes from the bytes, so a misnamed file is never handed to the
// image decoder as something else. SVG stays text: it is code.
export function sniffImage(bytes: Buffer): ImageMime | null {
	const ascii = (start: number, end: number) =>
		bytes.subarray(start, end).toString('latin1');
	if (bytes.length >= 8 && ascii(0, 8) === '\x89PNG\r\n\x1a\n')
		return 'image/png';
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
		return 'image/jpeg';
	if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
	if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
	if (ascii(0, 2) === 'BM' && bytes.length > 14) return 'image/bmp';
	if (bytes.length > 6 && bytes.readUInt32BE(0) === 0x00000100)
		return 'image/x-icon';
	if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12)))
		return 'image/avif';
	return null;
}

function encodeText(text: string, encoding: TextEncoding): Buffer {
	switch (encoding) {
		case 'utf-8':
			return Buffer.from(text, 'utf8');
		case 'utf-8-bom':
			return Buffer.concat([
				Buffer.from([0xef, 0xbb, 0xbf]),
				Buffer.from(text, 'utf8'),
			]);
		case 'utf-16le':
			return Buffer.concat([
				Buffer.from([0xff, 0xfe]),
				Buffer.from(text, 'utf16le'),
			]);
		case 'utf-16be':
			return Buffer.concat([
				Buffer.from([0xfe, 0xff]),
				Buffer.from(text, 'utf16le').swap16(),
			]);
	}
}

function metadata(
	base: {path: string; name: string; size: number; modified: number},
	reason: PreviewReason,
	detail: string,
): FilePreview {
	return {...base, kind: 'metadata', reason, detail};
}

async function classify(
	root: string,
	directory: string,
	item: Dirent,
	marks: ReadonlyMap<string, ReviewMark> | undefined,
	platform: NodeJS.Platform = process.platform,
): Promise<FileEntry> {
	const full = path.join(directory, item.name);
	const mark = marks?.get(item.name) ?? null;
	const entry: FileEntry = {
		name: item.name,
		kind: 'other',
		link: 'none',
		size: null,
		// Opening such a name is refused, so the tree says so instead of offering it.
		unreadable: platform === 'win32' && windowsRefusesName(item.name),
		ignored: mark === 'ignored',
		mark,
	};
	try {
		const info = await lstat(full);
		if (info.isSymbolicLink()) {
			const real = await canonicalPath(full);
			if (!contains(root, real)) {
				// Listed so the user can see it, but never followed (FILE-10).
				entry.link = 'outside';
				return entry;
			}
			entry.link = 'inside';
			const target = await stat(real);
			entry.kind = target.isDirectory()
				? 'directory'
				: target.isFile()
					? 'file'
					: 'other';
			entry.size = target.isFile() ? target.size : null;
			return entry;
		}
		entry.kind = info.isDirectory()
			? 'directory'
			: info.isFile()
				? 'file'
				: 'other';
		entry.size = info.isFile() ? info.size : null;
	} catch {
		entry.unreadable = true;
	}
	return entry;
}
