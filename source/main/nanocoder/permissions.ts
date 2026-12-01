import type {
	RequestPermissionRequest,
	RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import {permissionSource} from '@/main/nanocoder/subagent-display';
import type {PermissionRequestInfo, TurnEvent} from '@/shared/ipc';

interface Pending {
	optionIds: ReadonlySet<string>;
	resolve(response: RequestPermissionResponse): void;
	release(): void;
}

const CANCELLED: RequestPermissionResponse = {outcome: {outcome: 'cancelled'}};

// Holds each request until the user answers it. Nothing answers on the user's behalf (ACP-10).
export class PermissionBroker {
	private readonly pending = new Map<string, Pending>();
	private counter = 0;

	constructor(
		private readonly emit: (event: TurnEvent) => void,
		private readonly nextId = () => `permission-${++this.counter}`,
	) {}

	request(
		params: RequestPermissionRequest,
		question = false,
		signal?: AbortSignal,
	): Promise<RequestPermissionResponse> {
		if (signal?.aborted) return Promise.resolve(CANCELLED);
		const id = this.nextId();
		const source = permissionSource(params.toolCall);
		const info: PermissionRequestInfo = {
			id,
			title: params.toolCall.title ?? params.toolCall.toolCallId,
			options: params.options.map(option => ({
				id: option.optionId,
				name: option.name,
				kind: option.kind,
			})),
			...(source ? {source} : {}),
			...(question ? {question: true} : {}),
		};
		return new Promise(resolve => {
			// A desktop question the user interrupted is withdrawn, never answered for them.
			const withdraw = () => {
				if (!this.pending.delete(id)) return;
				resolve(CANCELLED);
				this.emit({type: 'permission-closed', id});
			};
			this.pending.set(id, {
				optionIds: new Set(info.options.map(option => option.id)),
				resolve,
				release: () => signal?.removeEventListener('abort', withdraw),
			});
			this.emit({type: 'permission', request: info});
			signal?.addEventListener('abort', withdraw, {once: true});
		});
	}

	// Only an option Nanocoder offered for a request that is still waiting counts.
	answer(id: string, optionId: string): boolean {
		const entry = this.pending.get(id);
		if (!entry?.optionIds.has(optionId)) return false;
		this.pending.delete(id);
		entry.release();
		entry.resolve({outcome: {outcome: 'selected', optionId}});
		this.emit({type: 'permission-closed', id});
		return true;
	}

	cancelAll(): void {
		for (const [id, entry] of this.pending) {
			entry.release();
			entry.resolve(CANCELLED);
			this.emit({type: 'permission-closed', id});
		}
		this.pending.clear();
	}
}
