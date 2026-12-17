import {
	defaultKeymap,
	history,
	historyKeymap,
	indentWithTab,
} from '@codemirror/commands';
import {
	bracketMatching,
	HighlightStyle,
	indentOnInput,
	syntaxHighlighting,
} from '@codemirror/language';
import {
	Compartment,
	EditorState,
	StateEffect,
	StateField,
	type Text,
	Transaction,
} from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	drawSelection,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
} from '@codemirror/view';
import {tags} from '@lezer/highlight';
import {languageKey, loadLanguage} from '@/renderer/code-languages';

const setTargetLine = StateEffect.define<number | null>();
const targetLineDecoration = Decoration.line({class: 'cm-target-line'});

export function clampLine(line: number, totalLines: number): number {
	const safeTotal = Math.max(1, totalLines);
	if (!Number.isSafeInteger(line) || line < 1) return 1;
	return Math.min(line, safeTotal);
}

const targetLineField = StateField.define<DecorationSet>({
	create() {
		return Decoration.none;
	},
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(setTargetLine)) {
				if (effect.value === null) return Decoration.none;
				const line = tr.state.doc.line(
					clampLine(effect.value, tr.state.doc.lines),
				);
				return Decoration.set([targetLineDecoration.range(line.from)]);
			}
		}
		return value;
	},
	provide: field => EditorView.decorations.from(field),
});

// Colours come from the design tokens, so both themes work without a second
// stylesheet (DESIGN.md owns the palette; nothing is chosen here).
const highlight = HighlightStyle.define([
	{
		tag: [tags.keyword, tags.modifier, tags.controlKeyword],
		color: 'var(--colors-primary)',
	},
	{
		tag: [tags.string, tags.regexp, tags.special(tags.string)],
		color: 'var(--colors-success)',
	},
	{
		tag: [tags.number, tags.bool, tags.null, tags.atom],
		color: 'var(--colors-warning)',
	},
	{
		tag: [tags.comment, tags.lineComment, tags.blockComment],
		color: 'var(--colors-on-surface-muted)',
	},
	{
		tag: [
			tags.typeName,
			tags.className,
			tags.namespace,
			tags.standard(tags.typeName),
		],
		color: 'var(--colors-warning)',
	},
	{
		tag: [tags.propertyName, tags.attributeName, tags.labelName],
		color: 'var(--colors-mention)',
	},
	{
		tag: [tags.operator, tags.meta, tags.processingInstruction],
		color: 'var(--colors-primary)',
	},
	{
		tag: [
			tags.function(tags.propertyName),
			tags.definition(tags.variableName),
			tags.function(tags.variableName),
		],
		color: 'var(--colors-success)',
	},
	{tag: [tags.heading], color: 'var(--colors-heading)', fontWeight: '600'},
	{tag: [tags.link, tags.url], color: 'var(--colors-mention)'},
	{tag: [tags.invalid], color: 'var(--colors-error)'},
]);

const theme = EditorView.theme({
	'&': {
		color: 'var(--colors-on-surface)',
		backgroundColor: 'transparent',
		fontSize: '12px',
		height: '100%',
	},
	'.cm-scroller': {
		fontFamily: 'var(--typography-code-sm-font-family, inherit)',
		lineHeight: '1.6',
		overflow: 'auto',
		scrollbarWidth: 'var(--scrollbar-width, auto)',
	},
	'.cm-content': {caretColor: 'var(--colors-on-surface)', padding: '6px 0'},
	'.cm-cursor, .cm-dropCursor': {borderLeftColor: 'var(--colors-on-surface)'},
	'.cm-gutters': {
		backgroundColor: 'transparent',
		color: 'var(--colors-on-surface-muted)',
		border: 'none',
	},
	'&.cm-focused': {outline: 'none'},
	'.cm-activeLine, .cm-activeLineGutter': {backgroundColor: 'transparent'},
	'&.cm-focused .cm-activeLine, &.cm-focused .cm-activeLineGutter': {
		backgroundColor: 'var(--colors-surface-elevated)',
	},
	'&.cm-focused .cm-activeLineGutter': {color: 'var(--colors-on-surface)'},
	'.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection':
		{backgroundColor: 'var(--colors-primary-soft)'},
	'.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
		backgroundColor: 'var(--colors-surface-elevated)',
		outline: '1px solid var(--colors-stroke)',
	},
	'.cm-target-line': {backgroundColor: 'var(--colors-primary-soft)'},
});

export interface CodeViewHandle {
	save(): void;
	setWrap(wrap: boolean): void;
	goToLine(line: number | undefined): void;
	// The text on disk changed: shown if nothing is unsaved, and the new base either way.
	setSaved(text: string): void;
	destroy(): void;
}

// FILE-13: the text is edited here, but only main writes it. It lives in a
// shadow root so CodeMirror's stylesheet is adopted rather than injected as a
// <style> element, which the app's Content Security Policy forbids.
export async function mountCodeView(
	host: HTMLElement,
	options: {
		text: string;
		path: string;
		highlight: boolean;
		label: string;
		line?: number;
		editable?: boolean;
		onDirty?(dirty: boolean): void;
		onSave?(text: string): void;
	},
): Promise<CodeViewHandle> {
	const shadow = host.shadowRoot ?? host.attachShadow({mode: 'open'});
	shadow.replaceChildren();
	const parent = document.createElement('div');
	parent.style.height = '100%';
	shadow.append(parent);
	const key = options.highlight ? languageKey(options.path) : null;
	const language = key ? await loadLanguage(key).catch(() => null) : null;
	const editable = options.editable ?? false;
	let saved: Text | null = null;
	let dirty = false;
	const report = (doc: Text) => {
		const next = saved !== null && !doc.eq(saved);
		if (next === dirty) return;
		dirty = next;
		options.onDirty?.(next);
	};
	const editing = editable
		? [
				history(),
				drawSelection(),
				highlightActiveLine(),
				highlightActiveLineGutter(),
				indentOnInput(),
				bracketMatching(),
				keymap.of([
					{
						key: 'Mod-s',
						preventDefault: true,
						run: view => {
							options.onSave?.(view.state.doc.toString());
							return true;
						},
					},
					...defaultKeymap,
					...historyKeymap,
					indentWithTab,
				]),
				EditorView.updateListener.of(update => {
					if (update.docChanged) report(update.state.doc);
				}),
			]
		: [EditorState.readOnly.of(true), EditorView.editable.of(false)];
	const wrapping = new Compartment();
	const view = new EditorView({
		parent,
		root: shadow,
		state: EditorState.create({
			doc: options.text,
			extensions: [
				lineNumbers(),
				wrapping.of([]),
				theme,
				targetLineField,
				...editing,
				EditorView.contentAttributes.of({
					tabindex: '0',
					'aria-readonly': editable ? 'false' : 'true',
					'aria-label': options.label,
					role: 'textbox',
					'aria-multiline': 'true',
				}),
				...(language ? [language, syntaxHighlighting(highlight)] : []),
			],
		}),
	});
	const goToLine = (line: number | undefined) => {
		if (line === undefined || !Number.isSafeInteger(line) || line < 1) {
			view.dispatch({effects: setTargetLine.of(null)});
			return;
		}
		const target = clampLine(line, view.state.doc.lines);
		const info = view.state.doc.line(target);
		view.dispatch({
			effects: [
				setTargetLine.of(target),
				EditorView.scrollIntoView(info.from, {y: 'center'}),
			],
		});
	};
	saved = view.state.doc;
	const setSaved = (text: string) => {
		saved = EditorState.create({doc: text}).doc;
		if (!dirty && !view.state.doc.eq(saved))
			view.dispatch({
				changes: {from: 0, to: view.state.doc.length, insert: saved},
				annotations: Transaction.addToHistory.of(false),
			});
		report(view.state.doc);
	};
	if (options.line !== undefined) goToLine(options.line);
	return {
		goToLine,
		setSaved,
		save: () => options.onSave?.(view.state.doc.toString()),
		setWrap: wrap =>
			view.dispatch({
				effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []),
			}),
		destroy: () => view.destroy(),
	};
}
