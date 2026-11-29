import {statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {FILE_LIMITS} from '@/main/files/limits';
import {
	contains,
	relativeFromAbsolute,
	relativeSegments,
} from '@/main/files/safe-path';
import {canonicalPathSync} from '@/main/paths';
import type {ProjectFileLocation} from '@/shared/ipc';

const MAX_LINE = 10_000_000;
const LINE_HASH = /^#L?(\d+)$/u;

export interface LocationResolverOptions {
	platform?: NodeJS.Platform;
	isRegularFile?: (realPath: string) => boolean;
}

const defaultIsRegularFile = (realPath: string): boolean => {
	try {
		return statSync(realPath).isFile();
	} catch {
		return false;
	}
};

function hasGitSegment(segments: readonly string[]): boolean {
	return segments.some(segment => segment.toLowerCase() === '.git');
}

function validLineNumber(line: unknown): number | undefined {
	if (typeof line !== 'number') return undefined;
	if (!Number.isSafeInteger(line) || line < 1 || line > MAX_LINE)
		return undefined;
	return line;
}

function canonicalRoot(
	projectRoot: string,
	platform: NodeJS.Platform,
): string | undefined {
	if (
		typeof projectRoot !== 'string' ||
		!projectRoot ||
		projectRoot.includes('\u0000')
	)
		return undefined;
	const flavour = platform === 'win32' ? path.win32 : path.posix;
	if (!flavour.isAbsolute(projectRoot)) return undefined;
	try {
		const real = canonicalPathSync(projectRoot);
		return real === projectRoot ? real : undefined;
	} catch {
		return undefined;
	}
}

function hasDotSegment(raw: string, platform: NodeJS.Platform): boolean {
	const splitter = platform === 'win32' ? /[\\/]/u : /\//u;
	return raw
		.split(splitter)
		.some(segment => segment === '.' || segment === '..');
}

function resolveCandidate(
	root: string,
	reported: string,
	line: number | undefined,
	options: LocationResolverOptions = {},
): ProjectFileLocation | undefined {
	const platform = options.platform ?? process.platform;
	const isRegularFile = options.isRegularFile ?? defaultIsRegularFile;
	if (
		typeof reported !== 'string' ||
		!reported ||
		reported.includes('\u0000') ||
		Buffer.byteLength(reported, 'utf8') > FILE_LIMITS.pathBytes ||
		hasDotSegment(reported, platform)
	)
		return undefined;

	const flavour = platform === 'win32' ? path.win32 : path.posix;
	let segments: string[];
	try {
		const relative = flavour.isAbsolute(reported)
			? relativeFromAbsolute(root, reported, platform)
			: platform === 'win32'
				? reported.replaceAll('\\', '/')
				: reported;
		segments = relativeSegments(relative, platform);
	} catch {
		return undefined;
	}
	if (!segments.length || hasGitSegment(segments)) return undefined;

	const joined = path.join(root, ...segments);
	let real: string;
	try {
		real = canonicalPathSync(joined);
	} catch {
		return undefined;
	}
	if (!contains(root, real)) return undefined;

	const realSegments = path
		.relative(root, real)
		.split(path.sep)
		.filter(Boolean);
	if (!realSegments.length || hasGitSegment(realSegments)) return undefined;
	const canonicalRelative = realSegments.join('/');
	try {
		relativeSegments(canonicalRelative, platform);
	} catch {
		return undefined;
	}
	if (!isRegularFile(real)) return undefined;

	const safeLine = validLineNumber(line);
	return safeLine !== undefined
		? {path: canonicalRelative, line: safeLine}
		: {path: canonicalRelative};
}

// Resolves a reported tool location path against the project's canonical root.
// Outside-root, symlink-escape, .git, directory, non-file and malformed paths return undefined.
export function resolveProjectLocation(
	projectRoot: string | undefined,
	reportedPath: string,
	line?: number | null,
	options: LocationResolverOptions = {},
): ProjectFileLocation | undefined {
	if (!projectRoot) return undefined;
	const platform = options.platform ?? process.platform;
	const root = canonicalRoot(projectRoot, platform);
	if (!root) return undefined;
	return resolveCandidate(root, reportedPath, line ?? undefined, options);
}

// Resolves a file:// plan URI against the project's canonical root.
// Non-file schemes, foreign hosts, credentials, queries, malformed URIs and unsafe targets return undefined.
export function resolveProjectPlanUri(
	projectRoot: string | undefined,
	uri: string,
	options: LocationResolverOptions = {},
): ProjectFileLocation | undefined {
	if (
		!projectRoot ||
		typeof uri !== 'string' ||
		!uri ||
		/[\u0000\t\n\r\\]/u.test(uri) ||
		!/^file:\/\//iu.test(uri)
	)
		return undefined;
	const withoutScheme = uri.slice('file://'.length);
	const rawBeforeQueryOrHash = withoutScheme.split(/[?#]/u, 1)[0] ?? '';
	const firstSlash = rawBeforeQueryOrHash.indexOf('/');
	if (firstSlash < 0) return undefined;
	for (const segment of rawBeforeQueryOrHash.slice(firstSlash).split('/')) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			return undefined;
		}
		if (
			decoded === '.' ||
			decoded === '..' ||
			/[\u0000\t\n\r/\\]/u.test(decoded)
		)
			return undefined;
	}
	const platform = options.platform ?? process.platform;
	const root = canonicalRoot(projectRoot, platform);
	if (!root) return undefined;

	let parsed: URL;
	try {
		parsed = new URL(uri);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== 'file:') return undefined;
	if (parsed.username || parsed.password || parsed.search) return undefined;
	const host = parsed.hostname.toLowerCase();
	if (host !== '' && host !== 'localhost') return undefined;

	let line: number | undefined;
	if (parsed.hash) {
		const match = LINE_HASH.exec(parsed.hash);
		if (!match) return undefined;
		line = validLineNumber(Number(match[1]));
		if (line === undefined) return undefined;
	}

	const clean = new URL(parsed.href);
	clean.hash = '';
	if (host === 'localhost') clean.hostname = '';

	let filePath: string;
	try {
		filePath = fileURLToPath(clean);
	} catch {
		return undefined;
	}
	return resolveCandidate(root, filePath, line, options);
}
