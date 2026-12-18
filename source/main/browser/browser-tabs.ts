import {BrowserService} from '@/main/browser/browser-service';
import type {BrowserRequests, BrowserSnapshot} from '@/shared/browser';

type Options = ConstructorParameters<typeof BrowserService>[0];

export class BrowserTabs {
	private readonly pages = new Map<string, BrowserService>();
	private projectId: string | null = null;
	private paused = false;
	current: BrowserService;

	constructor(private readonly options: Options) {
		this.current = this.create('browser');
	}

	private create(id: string) {
		const page = new BrowserService({
			...this.options,
			tabId: id,
			resetPeers: partition => {
				for (const peer of this.pages.values())
					if (peer !== page) peer.resetForProfile(partition);
			},
			partitionInUse: partition =>
				[...this.pages.values()].some(peer => peer.usesPartition(partition)),
		});
		this.pages.set(id, page);
		page.activate(this.projectId);
		return page;
	}

	activate(projectId: string | null) {
		if (this.projectId === projectId) return;
		if (this.projectId)
			this.paused =
				this.current.pageFor(this.projectId)?.agent.paused ?? this.paused;
		this.projectId = projectId;
		for (const page of this.pages.values()) void page.close();
		this.pages.clear();
		this.current = this.create('browser');
		if (projectId && this.paused && this.current.pageFor(projectId))
			this.current.setAgentPaused({projectId, paused: true});
	}

	tab({projectId, action, id}: BrowserRequests['tab']): BrowserSnapshot {
		const active = this.current.get({projectId});
		const existing = this.pages.get(id);
		if (action === 'close') {
			if (!existing) return active;
			this.pages.delete(id);
			void existing.close();
			if (existing === this.current) {
				this.current =
					this.pages.values().next().value ?? this.create('browser');
				this.current.setAgentPaused({projectId, paused: active.agent.paused});
			}
		} else if (existing !== this.current) {
			this.current.setBounds({projectId, bounds: null});
			this.current.interruptAgent({projectId});
			this.current = existing ?? this.create(id);
			this.current.setAgentPaused({projectId, paused: active.agent.paused});
		}
		return this.current.get({projectId});
	}

	async close() {
		await Promise.all([...this.pages.values()].map(page => page.close()));
		this.pages.clear();
	}

	get agentOpen() {
		return this.current.agentOpen.bind(this.current);
	}
	get agentNavigate() {
		return this.current.agentNavigate.bind(this.current);
	}
	get agentUse() {
		return this.current.agentUse.bind(this.current);
	}
	get agentRead() {
		return this.current.agentRead.bind(this.current);
	}
	pageFor(projectId: string) {
		return this.current.pageFor(projectId);
	}
	currentPage(input: {projectId: string}) {
		return this.current.currentPage(input);
	}
}
