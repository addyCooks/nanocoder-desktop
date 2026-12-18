import {
	ChevronLeft,
	ChevronRight,
	CornerDownLeft,
	ExternalLink,
	Paperclip,
} from 'lucide-react';
import * as React from 'react';
import type {BrowserState} from '@/renderer/browser-controller';
import {profileLabel, profileOptions} from '@/renderer/browser-profile-options';
import {Dropdown} from '@/renderer/dropdown';
import {FindBar} from '@/renderer/find-bar';
import {Icon} from '@/renderer/icons';
import {Button, LoadingMark} from '@/renderer/ui';
import {type BrowserActions, useBrowserView} from '@/renderer/use-browser';
import {
	BROWSER_FIND_MATCH_LIMIT,
	BROWSER_FIND_QUERY_LIMIT,
	type BrowserBounds,
	type BrowserDownload,
	type BrowserNavigation,
	type BrowserProfileList,
	type BrowserSnapshot,
} from '@/shared/browser';

export interface BrowserPanelProps {
	projectName: string;
	snapshot: BrowserSnapshot | null;
	find: BrowserState['find'];
	onFindQuery(query: string): void;
	onFindStep(action: 'next' | 'previous'): void;
	onFindClose(): void;
	publicSites: boolean;
	nanocoderBrowser: boolean;
	sites: string[];
	profiles: BrowserProfileList | null;
	loading: boolean;
	pending: boolean;
	error: string | null;
	suspended: boolean;
	onOpen(input: string): Promise<boolean>;
	onNavigate(action: BrowserNavigation): void;
	onBounds(bounds: BrowserBounds | null): void;
	onStill?(): Promise<string | null>;
	onAnnotate?(image: string): void;
	onPublicSites(enabled: boolean): void;
	onNanocoderBrowser(enabled: boolean): void;
	onAgentPaused(paused: boolean): void;
	onInterruptAgent(): void;
	onForgetSite(origin: string): void;
	onAllowAndOpen(url: string): void;
	onProfile(profile: string): void;
	onCreateProfile(name: string): Promise<boolean>;
	onDeleteProfile(id: string): void;
	onClearData(profile: string): void;
	onOpenExternal(): void;
	attachReason: string | null;
	pageAttached?: boolean;
	onSendToChat(url: string): void;
}

const ACTIVITY_WORDS = {
	running: 'running',
	done: 'done',
	refused: 'refused',
	interrupted: 'stopped by you',
} as const;

const SECURITY = {
	local: {glyph: '●', word: 'local', tone: 'ok'},
	secure: {glyph: '●', word: 'secure', tone: 'ok'},
	insecure: {glyph: '▲', word: 'not secure', tone: 'warn'},
} as const;

function downloadText(download: BrowserDownload): string {
	if (download.state === 'asking') return 'choose where to save it';
	if (download.state === 'progress')
		return download.total > 0
			? `${Math.min(100, Math.round((download.received / download.total) * 100))}%`
			: 'saving';
	if (download.state === 'done') return 'saved';
	return download.state === 'cancelled' ? 'cancelled' : 'failed';
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return 'that address';
	}
}

function useViewportBounds(
	node: React.RefObject<HTMLDivElement | null>,
	active: boolean,
	onBounds: (bounds: BrowserBounds | null) => void,
	still?: () => Promise<string | null>,
): void {
	React.useEffect(() => {
		const element = node.current;
		if (!element || !active) {
			onBounds(null);
			return;
		}
		let frame = 0;
		let disposed = false;
		let wanted = false;
		let asking = false;
		let frozen = false;
		let thaw: ReturnType<typeof setTimeout> | undefined;
		// The native page draws above the app, so a still image stands in for it while the sidebar tab covers it.
		const image = document.createElement('img');
		image.className = 'browser-still';
		image.alt = '';
		image.hidden = true;
		element.append(image);
		const freeze = () => {
			if (asking || !still) return;
			asking = true;
			void still()
				.catch(() => null)
				.then(source => {
					asking = false;
					if (disposed || !wanted || !source) return;
					clearTimeout(thaw);
					image.src = source;
					image.hidden = false;
					frozen = true;
					schedule();
				});
		};
		const pane = element.closest('.shell-workbench');
		const report = () => {
			frame = 0;
			const rect = element.getBoundingClientRect();
			const clip = pane?.getBoundingClientRect();
			const left = Math.ceil(Math.max(0, rect.left, clip?.left ?? 0));
			const y = Math.ceil(Math.max(0, rect.top, clip?.top ?? 0));
			const width =
				Math.floor(
					Math.min(window.innerWidth, rect.right, clip?.right ?? Infinity),
				) - left;
			const height =
				Math.floor(
					Math.min(window.innerHeight, rect.bottom, clip?.bottom ?? Infinity),
				) - y;
			const tab = document.querySelector<HTMLElement>(
				'.app-shell[data-rail-reveal="true"] > .shell-rail-toggle',
			);
			const shown =
				width >= 1 &&
				height >= 1 &&
				!pane?.querySelector('.dropdown[data-open]');
			wanted = shown && tab !== null && tab.offsetLeft + tab.offsetWidth > left;
			if (wanted && !frozen) freeze();
			if (!wanted && frozen) {
				frozen = false;
				clearTimeout(thaw);
				thaw = setTimeout(() => {
					image.hidden = true;
					image.removeAttribute('src');
				}, 200);
			}
			Object.assign(image.style, {
				left: `${left}px`,
				top: `${y}px`,
				width: `${width}px`,
				height: `${height}px`,
			});
			onBounds(shown && !frozen ? {x: left, y, width, height} : null);
		};
		const schedule = () => {
			if (frame === 0) frame = requestAnimationFrame(report);
		};
		const observer = new ResizeObserver(schedule);
		const parent = element.parentElement;
		const watchSiblings = () => {
			if (!parent) return;
			observer.observe(parent);
			for (const child of parent.children) observer.observe(child);
		};
		observer.observe(element);
		observer.observe(document.body);
		if (pane) observer.observe(pane);
		watchSiblings();
		const mutations = new MutationObserver(() => {
			watchSiblings();
			schedule();
		});
		const shell = element.closest('.app-shell');
		if (shell)
			mutations.observe(shell, {
				attributes: true,
				attributeFilter: ['data-rail-reveal'],
			});
		if (parent)
			mutations.observe(parent, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ['open', 'data-open'],
			});
		document.addEventListener('scroll', schedule, true);
		window.addEventListener('resize', schedule);
		schedule();
		return () => {
			disposed = true;
			clearTimeout(thaw);
			image.remove();
			if (frame !== 0) cancelAnimationFrame(frame);
			document.removeEventListener('scroll', schedule, true);
			observer.disconnect();
			mutations.disconnect();
			window.removeEventListener('resize', schedule);
			onBounds(null);
		};
	}, [node, active, onBounds, still]);
}

function BrowserPanel({
	projectName,
	snapshot,
	find,
	onFindQuery,
	onFindStep,
	onFindClose,
	publicSites,
	nanocoderBrowser,
	sites,
	profiles,
	loading,
	pending,
	error,
	suspended,
	onOpen,
	onNavigate,
	onBounds,
	onStill,
	onAnnotate,
	onPublicSites,
	onNanocoderBrowser,
	onAgentPaused,
	onInterruptAgent,
	onForgetSite,
	onAllowAndOpen,
	onProfile,
	onCreateProfile,
	onDeleteProfile,
	onClearData,
	onOpenExternal,
	attachReason,
	pageAttached = false,
	onSendToChat,
}: BrowserPanelProps): React.ReactElement {
	const nanocoderNote = React.useId();
	const optionsId = React.useId();
	const [captureFailed, setCaptureFailed] = React.useState(false);
	const [optionsOpen, setOptionsOpen] = React.useState(false);
	const viewport = React.useRef<HTMLDivElement>(null);
	const address = React.useRef<HTMLInputElement>(null);
	const findInput = React.useRef<HTMLInputElement>(null);
	const findFocusRequest = suspended ? null : find?.focusRequest;
	React.useLayoutEffect(() => {
		if (!findFocusRequest || document.querySelector('dialog:modal')) return;
		findInput.current?.focus();
		findInput.current?.select();
	}, [findFocusRequest]);
	const [draft, setDraft] = React.useState<string | null>(null);
	const [dismissed, setDismissed] = React.useState<number | null>(null);
	const [confirming, setConfirming] = React.useState<'clear' | 'remove' | null>(
		null,
	);
	const [newName, setNewName] = React.useState('');
	const current = profiles?.current ?? 'project';
	const named = profiles?.profiles.some(entry => entry.id === current) ?? false;
	useViewportBounds(viewport, !suspended, onBounds, onStill);
	const shownUrl = snapshot?.url ?? null;
	React.useEffect(() => {
		if (shownUrl !== undefined && document.activeElement !== address.current)
			setDraft(null);
	}, [shownUrl]);
	const open = snapshot !== null && snapshot.status !== 'closed';
	const busy = snapshot?.status === 'loading';
	const blocked =
		snapshot?.blocked && snapshot.blocked.id !== dismissed
			? snapshot.blocked
			: null;
	const security = snapshot?.security ? SECURITY[snapshot.security] : null;
	const submit = async (event: React.FormEvent) => {
		event.preventDefault();
		setDismissed(null);
		const input = draft ?? snapshot?.url ?? '';
		if (await onOpen(input)) setDraft(null);
	};
	const agentActive = Boolean(snapshot?.agent.busy || snapshot?.agent.paused);
	const agentSection = snapshot && (
		<section className="browser-agent" aria-label="agent in the browser">
			<div className="browser-manage-row">
				<span role="status">
					{snapshot.agent.paused
						? 'agent control paused'
						: snapshot.agent.busy
							? 'agent is acting…'
							: 'agent control on'}
				</span>
				{snapshot.agent.busy && !snapshot.agent.paused && (
					<Button onClick={onInterruptAgent}>stop agent action</Button>
				)}
				<Button onClick={() => onAgentPaused(!snapshot.agent.paused)}>
					{snapshot.agent.paused ? 'let the agent continue' : 'take control'}
				</Button>
			</div>
			{snapshot.agent.activity.length > 0 && (
				<details className="browser-manage">
					<summary>agent activity ({snapshot.agent.activity.length})</summary>
					<ol className="browser-downloads" aria-label="agent activity">
						{snapshot.agent.activity.map(entry => (
							<li key={entry.id}>
								<span className="browser-download-name">{entry.text}</span>{' '}
								<span>· {ACTIVITY_WORDS[entry.outcome]}</span>
							</li>
						))}
					</ol>
				</details>
			)}
			{sites.length > 0 && (
				<details className="browser-manage">
					<summary>always allowed sites ({sites.length})</summary>
					<ul className="browser-downloads" aria-label="always allowed sites">
						{sites.map(origin => (
							<li key={origin} className="browser-manage-row">
								<span className="browser-download-name">{origin}</span>
								<Button
									onClick={() => onForgetSite(origin)}
									aria-label={`forget ${origin}`}
								>
									forget
								</Button>
							</li>
						))}
					</ul>
				</details>
			)}
		</section>
	);
	return (
		<div className="browser-panel">
			<form
				className="browser-toolbar"
				onSubmit={event => void submit(event)}
				aria-label={`browser for ${projectName}`}
			>
				<Button
					aria-label="back"
					title="back"
					disabled={!snapshot?.canGoBack}
					onClick={() => onNavigate('back')}
				>
					<ChevronLeft size={16} aria-hidden="true" />
				</Button>
				<Button
					aria-label="forward"
					title="forward"
					disabled={!snapshot?.canGoForward}
					onClick={() => onNavigate('forward')}
				>
					<ChevronRight size={16} aria-hidden="true" />
				</Button>
				<Button
					aria-label={busy ? 'stop loading' : 'reload'}
					title={busy ? 'stop loading' : 'reload'}
					disabled={!open}
					onClick={() => onNavigate(busy ? 'stop' : 'reload')}
				>
					<Icon name={busy ? 'close' : 'reload'} />
				</Button>
				{security?.tone === 'warn' && snapshot?.origin && (
					<span
						className="browser-dot browser-security--warn"
						title={`${security.word} ${snapshot.origin}`}
						role="img"
						aria-label={security.word}
					/>
				)}
				<input
					className="browser-address"
					type="text"
					aria-label="address"
					placeholder="localhost:5173"
					spellCheck={false}
					autoComplete="off"
					ref={address}
					value={draft ?? snapshot?.url ?? ''}
					onChange={event => setDraft(event.target.value)}
					onKeyDown={event => {
						if (event.key === 'Escape') setDraft(null);
					}}
					disabled={loading}
				/>
				{draft !== null && (
					<Button
						type="submit"
						aria-label="go"
						title="go to address"
						disabled={(pending && !busy) || loading}
					>
						<CornerDownLeft size={16} aria-hidden="true" />
					</Button>
				)}
				<Button
					aria-label="browser options"
					title="browser options"
					aria-controls={optionsId}
					aria-expanded={optionsOpen}
					onClick={() => setOptionsOpen(!optionsOpen)}
				>
					<Icon name="more" />
				</Button>
			</form>
			<div
				id={optionsId}
				className="browser-options"
				hidden={!optionsOpen}
				inert={!optionsOpen}
			>
				<div className="browser-options-inner">
					<div className="browser-meta">
						<span className="browser-origin" role="status">
							{security && snapshot?.origin ? (
								<>
									<span
										className={`browser-security browser-security--${security.tone}`}
									>
										<span aria-hidden="true">{security.glyph}</span>{' '}
										{security.word}
									</span>{' '}
									<span>{snapshot.origin}</span>
								</>
							) : (
								'no page open'
							)}
							{busy && (
								<>
									{' · '}
									<LoadingMark /> loading…
								</>
							)}
						</span>
						{captureFailed && (
							<span role="alert">
								Could not capture the page. Try again when it is visible.
							</span>
						)}
						{onAnnotate && onStill && (
							<Button
								disabled={snapshot?.status !== 'ready' || !!attachReason}
								title={attachReason ?? 'Capture the visible page for review'}
								onClick={async () => {
									const image = await onStill().catch(() => null);
									setCaptureFailed(!image);
									if (image) {
										setOptionsOpen(false);
										onAnnotate(image);
									}
								}}
							>
								Annotate
							</Button>
						)}
						<Button
							aria-label="send page to chat"
							title={
								attachReason ??
								'add this page address and title to your next message'
							}
							disabled={
								snapshot?.status !== 'ready' ||
								!snapshot.url ||
								attachReason !== null
							}
							onClick={() => snapshot?.url && onSendToChat(snapshot.url)}
						>
							<Paperclip size={16} aria-hidden="true" />
						</Button>
						<Button
							title="open this page in your system browser"
							disabled={!open || !snapshot?.url}
							onClick={onOpenExternal}
						>
							<ExternalLink size={14} aria-hidden="true" /> open in system
							browser
						</Button>
						{pageAttached && (
							<span className="browser-attachment-state">page in draft</span>
						)}
					</div>
					<div className="browser-preferences">
						<div
							className="browser-policies"
							role="group"
							aria-label="Site access"
						>
							<h3>Site access</h3>
							<label
								className="browser-public"
								title="lets this browser open public websites. localhost always works."
							>
								<input
									type="checkbox"
									checked={publicSites}
									onChange={event => onPublicSites(event.target.checked)}
								/>{' '}
								allow public sites
							</label>
							<label
								className="browser-public"
								title="turns on the browser tool built into Nanocoder. it is separate from this panel and has its own approvals."
							>
								<input
									type="checkbox"
									checked={nanocoderBrowser}
									aria-describedby={
										nanocoderBrowser ? nanocoderNote : undefined
									}
									onChange={event => onNanocoderBrowser(event.target.checked)}
								/>{' '}
								Nanocoder's own browser
							</label>
							{nanocoderBrowser && (
								<p id={nanocoderNote} className="browser-policy-note">
									Nanocoder's own browser is on. It can reach public sites
									independently of this panel and uses its own approvals.
									Changes apply when you start or reopen a chat.
								</p>
							)}
						</div>
						<div
							className="browser-profile"
							role="group"
							aria-label="Browser profile"
						>
							<h3>Browser profile</h3>
							<Dropdown
								aria-label="browser profile"
								value={current}
								disabled={!profiles || pending}
								options={profileOptions(profiles)}
								onChange={value => {
									setConfirming(null);
									onProfile(value);
								}}
							/>

							<details className="browser-manage">
								<summary>manage profiles and data</summary>
								<form
									className="browser-manage-row"
									aria-label="new browser profile"
									onSubmit={event => {
										event.preventDefault();
										void onCreateProfile(newName).then(done => {
											if (done) setNewName('');
										});
									}}
								>
									<input
										className="browser-address"
										aria-label="new profile name"
										placeholder="new profile name"
										maxLength={40}
										value={newName}
										onChange={event => setNewName(event.target.value)}
									/>
									<Button
										type="submit"
										disabled={newName.trim() === '' || pending}
									>
										add profile
									</Button>
								</form>
								{confirming ? (
									<div className="browser-manage-row" role="alert">
										<span>
											{confirming === 'clear'
												? `clear cookies, sign-ins and site data for ${profileLabel(current, profiles)}? this cannot be undone.`
												: `remove ${profileLabel(current, profiles)} and its data? projects using it go back to their own profile.`}
										</span>
										<Button
											onClick={() => {
												if (confirming === 'clear') onClearData(current);
												else onDeleteProfile(current);
												setConfirming(null);
											}}
										>
											{confirming === 'clear'
												? 'yes, clear it'
												: 'yes, remove it'}
										</Button>
										<Button onClick={() => setConfirming(null)}>keep it</Button>
									</div>
								) : (
									<div className="browser-manage-row">
										<Button
											onClick={() => setConfirming('clear')}
											disabled={!profiles}
										>
											clear data for this profile
										</Button>
										{named && (
											<Button onClick={() => setConfirming('remove')}>
												remove this profile
											</Button>
										)}
									</div>
								)}
							</details>
						</div>
					</div>
					{!agentActive && agentSection}
				</div>
			</div>
			{agentActive && agentSection}
			{snapshot && snapshot.downloads.length > 0 && (
				<ul className="browser-downloads" aria-label="downloads">
					{snapshot.downloads.map(download => (
						<li key={download.id}>
							<span className="browser-download-name">{download.name}</span>{' '}
							<span>{downloadText(download)}</span>
						</li>
					))}
				</ul>
			)}
			{blocked && (
				<div className="browser-notice" role="alert">
					<p>
						{blocked.reason === 'public-off'
							? `${hostOf(blocked.url)} is a public site, and public sites are off. only localhost pages open.`
							: blocked.reason === 'popup'
								? 'a page tried to open a new window. it was blocked, so nothing else opened.'
								: 'only http and https pages open here.'}
					</p>
					<div className="browser-notice-actions">
						{blocked.reason === 'public-off' && (
							<Button onClick={() => onAllowAndOpen(blocked.url)}>
								turn on public sites and open it
							</Button>
						)}
						<Button
							onClick={() => {
								setDismissed(blocked.id);
								address.current?.focus();
							}}
						>
							{blocked.reason === 'public-off'
								? 'stay on localhost'
								: 'dismiss'}
						</Button>
					</div>
				</div>
			)}
			{!snapshot?.blocked && error && (
				<p className="browser-notice" role="alert">
					{error}
				</p>
			)}
			{!snapshot?.blocked && !error && snapshot?.status === 'failed' && (
				<p className="browser-notice" role="alert">
					{snapshot.reason ?? 'the page could not load'}
				</p>
			)}
			{find && !suspended && (
				<FindBar
					open
					query={find.query}
					activeIndex={
						find.activeMatch < BROWSER_FIND_MATCH_LIMIT
							? find.activeMatch - 1
							: -1
					}
					total={find.matches}
					totalIsCapped={find.matches === BROWSER_FIND_MATCH_LIMIT}
					scopeLabel="page"
					hostLabel="find in page"
					inputRef={findInput}
					maxLength={BROWSER_FIND_QUERY_LIMIT}
					searchStatus={find.status}
					onQueryChange={onFindQuery}
					onNext={() => onFindStep('next')}
					onPrevious={() => onFindStep('previous')}
					onClose={onFindClose}
				/>
			)}
			<div
				ref={viewport}
				className="browser-viewport"
				role="region"
				aria-label="web page"
			>
				{!open && (
					<p className="browser-empty">
						enter an address to preview a page. localhost opens by default.
					</p>
				)}
			</div>
		</div>
	);
}

// Follows the browser itself, so the app does not re-render for its changes.
export function ConnectedBrowserPanel({
	projectId,
	browser,
	pageAttached,
	onSendToChat,
	...panel
}: Pick<
	BrowserPanelProps,
	| 'projectName'
	| 'suspended'
	| 'onProfile'
	| 'onDeleteProfile'
	| 'onClearData'
	| 'attachReason'
	| 'onAnnotate'
> & {
	projectId: string | null;
	browser: BrowserActions;
	pageAttached(snapshot: BrowserSnapshot | null): boolean;
	onSendToChat(url: string, title: string): void;
}): React.ReactElement {
	const view = useBrowserView(browser.controller, projectId);
	return (
		<BrowserPanel
			{...panel}
			{...view}
			onFindQuery={query => browser.controller?.setFindQuery(query)}
			onFindStep={action => browser.controller?.stepFind(action)}
			onFindClose={() => browser.controller?.closeFind()}
			sites={view.snapshot?.agent.sites ?? []}
			onOpen={browser.open}
			onNavigate={browser.navigate}
			onBounds={browser.setBounds}
			onStill={browser.still}
			onPublicSites={browser.setPublicSites}
			onNanocoderBrowser={browser.setNanocoderBrowser}
			onAgentPaused={browser.setAgentPaused}
			onInterruptAgent={browser.interruptAgent}
			onForgetSite={browser.forgetSite}
			onAllowAndOpen={browser.allowAndOpen}
			onCreateProfile={browser.createProfile}
			onOpenExternal={browser.openExternal}
			pageAttached={pageAttached(view.snapshot)}
			onSendToChat={url => onSendToChat(url, view.snapshot?.title ?? '')}
		/>
	);
}
