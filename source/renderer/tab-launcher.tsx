import {
	FileDiff,
	Folder,
	Globe,
	MessageSquarePlus,
	SquareTerminal,
} from 'lucide-react';
import * as React from 'react';
import {FileSearch} from '@/renderer/file-search';
import type {WorkbenchTab} from '@/renderer/workbench-tabs';

export function TabLauncher({
	projectId,
	onTab,
	onOpenUrl,
	chatNumber,
}: {
	projectId: string | null;
	onTab(tab: WorkbenchTab): void;
	onOpenUrl(url: string): void;
	chatNumber: number;
}) {
	const input = React.useRef<HTMLInputElement>(null);
	React.useEffect(() => {
		input.current?.focus();
	}, []);
	return (
		<div className="tab-launcher">
			<FileSearch
				projectId={projectId}
				inputRef={input}
				onSelect={path => onTab(`file:${path}`)}
				onEscape={() => input.current?.focus()}
				onBlur={() => {}}
				onOpenUrl={onOpenUrl}
			>
				<div className="launch-actions">
					{(
						[
							['terminal', 'Terminal', SquareTerminal],
							['chat', 'Side chat', MessageSquarePlus],
							['review', 'Changes', FileDiff],
							['browser', 'Page', Globe],
							['files', 'Files', Folder],
						] as const
					).map(([id, label, Icon]) => (
						<button
							type="button"
							key={id}
							disabled={!projectId && id !== 'browser'}
							onClick={() => onTab(id === 'chat' ? `chat:${chatNumber}` : id)}
						>
							<Icon size={17} aria-hidden="true" />
							{label}
						</button>
					))}
				</div>
			</FileSearch>
		</div>
	);
}
