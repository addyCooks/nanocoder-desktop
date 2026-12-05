import {ChevronDown, ChevronUp} from 'lucide-react';
import * as React from 'react';
import {findKeyAction, findStatus} from '@/renderer/find-model';
import {Icon} from '@/renderer/icons';
import {Button} from '@/renderer/ui';

export interface FindBarProps {
	open: boolean;
	query: string;
	activeIndex: number;
	total: number;
	totalIsCapped?: boolean;
	scopeLabel: string;
	hostLabel: string;
	inputRef: React.Ref<HTMLInputElement>;
	maxLength?: number;
	searchStatus?: 'searching' | 'unavailable' | null;
	onQueryChange(query: string): void;
	onNext(): void;
	onPrevious(): void;
	onClose(): void;
}

// Plain props only: the host owns the query, the results and focus return.
export function FindBar({
	open,
	query,
	activeIndex,
	total,
	totalIsCapped = false,
	scopeLabel,
	hostLabel,
	inputRef,
	maxLength,
	searchStatus,
	onQueryChange,
	onNext,
	onPrevious,
	onClose,
}: FindBarProps): React.ReactElement | null {
	if (!open) return null;
	const totalLabel = totalIsCapped ? `${total.toLocaleString('en')}+` : total;
	let count =
		activeIndex >= 0 || total === 0
			? `${Math.max(0, activeIndex + 1)}/${totalLabel}`
			: totalLabel;
	let status = findStatus(query, activeIndex, total, scopeLabel, totalIsCapped);
	if (searchStatus === 'searching') {
		status = `searching ${scopeLabel}`;
		count = '…';
	}
	if (searchStatus === 'unavailable') {
		status = 'search unavailable';
		count = status;
	}
	return (
		<div
			className="find-bar"
			role="search"
			onKeyDown={event => {
				if (
					event.key !== 'Escape' ||
					event.nativeEvent.isComposing ||
					event.keyCode === 229
				)
					return;
				event.preventDefault();
				event.stopPropagation();
				onClose();
			}}
		>
			<input
				ref={inputRef}
				type="search"
				value={query}
				placeholder={`find in ${scopeLabel}…`}
				aria-label={hostLabel}
				autoComplete="off"
				spellCheck={false}
				maxLength={maxLength}
				onChange={event => onQueryChange(event.currentTarget.value)}
				onKeyDown={event => {
					const action = findKeyAction(
						event.nativeEvent,
						navigator.platform.startsWith('Mac'),
					);
					if (action === 'none' || action === 'close') return;
					event.preventDefault();
					switch (action) {
						case 'next':
							onNext();
							break;
						case 'previous':
							onPrevious();
							break;
						case 'select-all':
							event.currentTarget.select();
							break;
					}
				}}
			/>
			{query && (
				<span className="find-bar-count" aria-hidden="true">
					{count}
				</span>
			)}
			<p className="find-bar-status sr-only" role="status" aria-live="polite">
				{status}
			</p>
			<Button
				aria-label="previous match"
				title="previous match"
				disabled={total === 0}
				onClick={onPrevious}
			>
				<ChevronUp className="ui-icon" size={16} aria-hidden="true" />
			</Button>
			<Button
				aria-label="next match"
				title="next match"
				disabled={total === 0}
				onClick={onNext}
			>
				<ChevronDown className="ui-icon" size={16} aria-hidden="true" />
			</Button>
			<Button aria-label="close find" title="close find" onClick={onClose}>
				<Icon name="close" />
			</Button>
		</div>
	);
}
