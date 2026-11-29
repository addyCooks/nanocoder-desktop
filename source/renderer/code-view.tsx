import * as React from 'react';
import type {CodeViewHandle} from '@/renderer/code-editor';

// The editor is loaded only when a file is opened, so it never weighs on the
// start of the app. Until it is ready, and if it cannot load, the text is shown
// plainly, so a preview is never empty.
export function CodeView({
	text,
	path,
	highlight,
	label,
	line,
	revision,
}: {
	text: string;
	path: string;
	highlight: boolean;
	label: string;
	line?: number;
	revision?: number;
}): React.ReactElement {
	const host = React.useRef<HTMLDivElement>(null);
	const handleRef = React.useRef<CodeViewHandle | null>(null);
	const lineRef = React.useRef(line);
	lineRef.current = line;
	const [ready, setReady] = React.useState(false);
	React.useEffect(() => {
		let handle: CodeViewHandle | undefined;
		let cancelled = false;
		handleRef.current = null;
		setReady(false);
		void import('@/renderer/code-editor')
			.then(async ({mountCodeView}) => {
				if (cancelled || !host.current) return;
				const mounted = await mountCodeView(host.current, {
					text,
					path,
					highlight,
					label,
					line: lineRef.current,
				});
				if (cancelled) mounted.destroy();
				else {
					handle = mounted;
					handleRef.current = mounted;
					setReady(true);
				}
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
			handleRef.current = null;
			handle?.destroy();
		};
	}, [text, path, highlight, label]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: revision re-scrolls to the same line on explicit reopen
	React.useEffect(() => {
		if (!ready || !handleRef.current) return;
		handleRef.current.goToLine(line);
	}, [ready, line, revision]);
	return (
		<div
			className="code-view"
			data-ready={ready}
			data-target-line={line ?? undefined}
		>
			<div ref={host} className="code-view-host" hidden={!ready} />
			{!ready && (
				<pre className="code-view-plain" tabIndex={0} aria-label={label}>
					{text}
				</pre>
			)}
		</div>
	);
}
