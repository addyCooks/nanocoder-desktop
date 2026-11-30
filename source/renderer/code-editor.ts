import {HighlightStyle, syntaxHighlighting} from '@codemirror/language';
import {EditorState, StateEffect, StateField} from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	EditorView,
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
			tags.definition(tags.variableName),
			tags.function(tags.variableName),
		],
		color: 'var(--colors-heading)',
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
	'.cm-content': {caretColor: 'transparent', padding: '6px 0'},
	'.cm-gutters': {
		backgroundColor: 'transparent',
		color: 'var(--colors-on-surface-muted)',
		border: 'none',
	},
	'&.cm-focused': {
		outline: '2px solid var(--colors-primary)',
		outlineOffset: '-2px',
	},
	'.cm-activeLine, .cm-activeLineGutter': {backgroundColor: 'transparent'},
	'.cm-target-line': {backgroundColor: 'var(--colors-primary-soft)'},
});

export interface CodeViewHandle {
	goToLine(line: number | undefined): void;
	destroy(): void;
}

// A read-only view (FILE-09: the desktop browses, it does not edit). It lives in
// a shadow root so CodeMirror's stylesheet is adopted rather than injected as a
// <style> element, which the app's Content Security Policy forbids.
export async function mountCodeView(
	host: HTMLElement,
	options: {
		text: string;
		path: string;
		highlight: boolean;
		label: string;
		line?: number;
	},
): Promise<CodeViewHandle> {
	const shadow = host.shadowRoot ?? host.attachShadow({mode: 'open'});
	shadow.replaceChildren();
	const parent = document.createElement('div');
	parent.style.height = '100%';
	shadow.append(parent);
	const key = options.highlight ? languageKey(options.path) : null;
	const language = key ? await loadLanguage(key).catch(() => null) : null;
	const view = new EditorView({
		parent,
		root: shadow,
		state: EditorState.create({
			doc: options.text,
			extensions: [
				lineNumbers(),
				theme,
				targetLineField,
				EditorState.readOnly.of(true),
				EditorView.editable.of(false),
				EditorView.contentAttributes.of({
					tabindex: '0',
					'aria-readonly': 'true',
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
	if (options.line !== undefined) goToLine(options.line);
	return {goToLine, destroy: () => view.destroy()};
}
