import type {StreamParser} from '@codemirror/language';
import type {Extension} from '@codemirror/state';

export type LanguageKey =
	| 'javascript'
	| 'typescript'
	| 'jsx'
	| 'tsx'
	| 'json'
	| 'markdown'
	| 'css'
	| 'html'
	| 'python'
	| 'yaml'
	| 'rust'
	| 'go'
	| 'cpp'
	| 'java'
	| 'sql'
	| 'ruby'
	| 'swift'
	| 'shell'
	| 'kotlin'
	| 'xml';

const EXTENSIONS: Record<string, LanguageKey> = {
	js: 'javascript',
	mjs: 'javascript',
	cjs: 'javascript',
	jsx: 'jsx',
	ts: 'typescript',
	mts: 'typescript',
	cts: 'typescript',
	tsx: 'tsx',
	json: 'json',
	jsonc: 'json',
	md: 'markdown',
	markdown: 'markdown',
	css: 'css',
	html: 'html',
	htm: 'html',
	py: 'python',
	pyi: 'python',
	pyw: 'python',
	rb: 'ruby',
	rake: 'ruby',
	gemspec: 'ruby',
	ru: 'ruby',
	sh: 'shell',
	bash: 'shell',
	zsh: 'shell',
	swift: 'swift',
	kt: 'kotlin',
	kts: 'kotlin',
	cxx: 'cpp',
	hxx: 'cpp',
	hh: 'cpp',
	inl: 'cpp',
	'c++': 'cpp',
	'h++': 'cpp',
	yml: 'yaml',
	yaml: 'yaml',
	rs: 'rust',
	go: 'go',
	c: 'cpp',
	h: 'cpp',
	cc: 'cpp',
	cpp: 'cpp',
	hpp: 'cpp',
	java: 'java',
	sql: 'sql',
	xml: 'xml',
	svg: 'xml',
};

// A language is chosen by file name only; the content is never sniffed.
export function languageKey(path: string): LanguageKey | null {
	const name = path.split('/').at(-1) ?? '';
	if (['Gemfile', 'Rakefile', 'Podfile', 'Vagrantfile'].includes(name))
		return 'ruby';
	if (['.bashrc', '.zshrc', '.bash_profile'].includes(name)) return 'shell';
	const dot = name.lastIndexOf('.');
	if (dot <= 0) return null;
	const ext = name.slice(dot + 1).toLowerCase();
	return Object.hasOwn(EXTENSIONS, ext) ? (EXTENSIONS[ext] ?? null) : null;
}

async function legacyLanguage<State>(parser: Promise<StreamParser<State>>) {
	const [{StreamLanguage}, mode] = await Promise.all([
		import('@codemirror/language'),
		parser,
	]);
	return StreamLanguage.define(mode);
}

// Each language is its own chunk, loaded only when a file of that kind opens.
export async function loadLanguage(key: LanguageKey): Promise<Extension> {
	switch (key) {
		case 'javascript':
			return (await import('@codemirror/lang-javascript')).javascript();
		case 'jsx':
			return (await import('@codemirror/lang-javascript')).javascript({
				jsx: true,
			});
		case 'typescript':
			return (await import('@codemirror/lang-javascript')).javascript({
				typescript: true,
			});
		case 'tsx':
			return (await import('@codemirror/lang-javascript')).javascript({
				typescript: true,
				jsx: true,
			});
		case 'json':
			return (await import('@codemirror/lang-json')).json();
		case 'markdown':
			return (await import('@codemirror/lang-markdown')).markdown();
		case 'css':
			return (await import('@codemirror/lang-css')).css();
		case 'html':
			return (await import('@codemirror/lang-html')).html();
		case 'python':
			return (await import('@codemirror/lang-python')).python();
		case 'yaml':
			return (await import('@codemirror/lang-yaml')).yaml();
		case 'rust':
			return (await import('@codemirror/lang-rust')).rust();
		case 'go':
			return (await import('@codemirror/lang-go')).go();
		case 'cpp':
			return (await import('@codemirror/lang-cpp')).cpp();
		case 'java':
			return (await import('@codemirror/lang-java')).java();
		case 'sql':
			return (await import('@codemirror/lang-sql')).sql();
		case 'ruby':
			return legacyLanguage(
				import('@codemirror/legacy-modes/mode/ruby').then(mode => mode.ruby),
			);
		case 'swift':
			return legacyLanguage(
				import('@codemirror/legacy-modes/mode/swift').then(mode => mode.swift),
			);
		case 'shell':
			return legacyLanguage(
				import('@codemirror/legacy-modes/mode/shell').then(mode => mode.shell),
			);
		case 'kotlin':
			return legacyLanguage(
				import('@codemirror/legacy-modes/mode/clike').then(mode => mode.kotlin),
			);
		case 'xml':
			return (await import('@codemirror/lang-xml')).xml();
	}
}
