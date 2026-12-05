import {useCallback, useLayoutEffect, useRef} from 'react';
import {
	FOCUS_REGIONS,
	type FocusRegion,
	focusRegionOrder,
	isRegionFocusKey,
} from '@/renderer/region-focus';
import type {RegionFocusDirection} from '@/shared/browser';

const REGION = 'data-focus-region';
const TARGET = '[data-region-focus-target]';
const RESTORE_TARGET = '[data-region-focus-restore]';
const TERMINAL_INPUT = 'textarea.xterm-helper-textarea';
const TABBABLE =
	'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';
const KEYBOARD_FOCUS = {focusVisible: true};

function parent(element: Element): Element | null {
	if (element.assignedSlot) return element.assignedSlot;
	if (element.parentElement) return element.parentElement;
	const root = element.getRootNode();
	return root instanceof ShadowRoot ? root.host : null;
}

function regionFor(element: Element | null): HTMLElement | null {
	for (let node = element; node; node = parent(node))
		if (node instanceof HTMLElement && node.hasAttribute(REGION)) return node;
	return null;
}

function activeElement(): Element | null {
	let element = document.activeElement;
	while (element?.shadowRoot?.activeElement)
		element = element.shadowRoot.activeElement;
	return element;
}

function visible(element: HTMLElement): boolean {
	if (
		!element.isConnected ||
		!element.checkVisibility({visibilityProperty: true})
	)
		return false;
	for (let node: Element | null = element; node; node = parent(node))
		if (node.matches(HIDDEN)) return false;
	return true;
}

function useful(element: HTMLElement, restoring = false): boolean {
	return (
		!element.matches(':disabled, [aria-disabled="true"]') &&
		(element.matches(`${TARGET}, ${TERMINAL_INPUT}`) ||
			(restoring && element.matches(RESTORE_TARGET)) ||
			(element.tabIndex >= 0 && element.matches(TABBABLE))) &&
		visible(element)
	);
}

function* descendants(root: Element | ShadowRoot): Generator<HTMLElement> {
	const children =
		root instanceof HTMLSlotElement
			? root.assignedElements({flatten: true})
			: (root instanceof Element ? (root.shadowRoot ?? root) : root).children;
	for (const child of children) {
		if (child instanceof HTMLElement) yield child;
		yield* descendants(child);
	}
}

function landingTarget(
	region: FocusRegion,
	root: HTMLElement,
	previous: HTMLElement | undefined,
): HTMLElement | undefined {
	const terminalInput =
		region === 'terminal' && root.querySelector<HTMLElement>(TERMINAL_INPUT);
	if (terminalInput && useful(terminalInput)) return terminalInput;
	if (previous && regionFor(previous) === root && useful(previous, true))
		return previous;
	if (root.matches(TARGET) && useful(root)) return root;
	for (const target of root.querySelectorAll<HTMLElement>(TARGET))
		if (useful(target) && regionFor(target) === root) return target;
	for (const target of descendants(root))
		if (useful(target) && regionFor(target) === root) return target;
}

export function useRegionFocus({
	projectId,
	modalOpen,
}: {
	projectId: string | null;
	modalOpen: boolean;
}): (event: KeyboardEvent) => boolean {
	const remembered = useRef({
		projectId,
		targets: new WeakMap<HTMLElement, HTMLElement>(),
	});
	const navigate = useCallback(
		(direction: RegionFocusDirection, native = false): boolean => {
			const blocked =
				modalOpen || document.querySelector('dialog:modal') !== null;
			const visibleRegions = new Map<FocusRegion, HTMLElement>();
			for (const region of FOCUS_REGIONS) {
				const root = document.querySelector<HTMLElement>(
					`[${REGION}="${region}"]`,
				);
				if (root && visible(root)) visibleRegions.set(region, root);
			}
			if (native && !visibleRegions.has('workbench')) return false;
			const origin = native
				? 'workbench'
				: regionFor(activeElement())?.getAttribute(REGION);
			const current = FOCUS_REGIONS.find(region => region === origin);
			const candidates = focusRegionOrder(
				[...visibleRegions.keys()],
				current ?? null,
				direction,
				blocked,
			);
			for (const next of candidates) {
				const root = visibleRegions.get(next);
				if (!root) continue;
				const target = landingTarget(
					next,
					root,
					remembered.current.targets.get(root),
				);
				if (!target) continue;
				target.focus({
					...KEYBOARD_FOCUS,
					preventScroll: target.matches(TERMINAL_INPUT),
				});
				if (activeElement() === target) return true;
			}
			return false;
		},
		[modalOpen],
	);

	useLayoutEffect(() => {
		if (remembered.current.projectId !== projectId)
			remembered.current = {projectId, targets: new WeakMap()};
		const {targets} = remembered.current;
		const remember = (event: FocusEvent) => {
			const target = event.composedPath()[0];
			if (!(target instanceof HTMLElement) || !useful(target, true)) return;
			const root = regionFor(target);
			if (root) targets.set(root, target);
		};
		document.addEventListener('focusin', remember, true);
		return () => document.removeEventListener('focusin', remember, true);
	}, [projectId]);

	useLayoutEffect(
		() =>
			window.desktop.browser.onRegionFocus(event => {
				if (event.projectId === projectId) navigate(event.direction, true);
			}),
		[navigate, projectId],
	);

	return useCallback(
		event => {
			if (
				event.defaultPrevented ||
				event.isComposing ||
				!isRegionFocusKey(event)
			)
				return false;
			if (!navigate(event.shiftKey ? 'backward' : 'forward')) return false;
			event.preventDefault();
			return true;
		},
		[navigate],
	);
}
