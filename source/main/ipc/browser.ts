import {z} from 'zod';
import type {BrowserService} from '@/main/browser/browser-service';
import type {BrowserTabs} from '@/main/browser/browser-tabs';
import {IpcFailure} from '@/main/ipc/handle-request';
import type {registerHandler as registerIpcHandler} from '@/main/ipc/register';
import {
	BROWSER_BOUNDS_LIMIT,
	BROWSER_CHANNELS,
	BROWSER_FIND_QUERY_LIMIT,
	type BrowserRequests,
	type BrowserResults,
} from '@/shared/browser';

const methods = {
	get: 'get',
	open: 'open',
	navigate: 'navigate',
	setBounds: 'setBounds',
	still: 'still',
	find: 'find',
	close: 'closeView',
	profiles: 'profiles',
	setProfile: 'setProfile',
	createProfile: 'createProfile',
	deleteProfile: 'deleteProfile',
	clearData: 'clearData',
	openExternal: 'openExternal',
	setAgentPaused: 'setAgentPaused',
	interruptAgent: 'interruptAgent',
	forgetSite: 'forgetSite',
} as const satisfies Record<
	Exclude<keyof BrowserRequests, 'tab'>,
	keyof BrowserService
>;

export function registerBrowserHandlers(
	registerHandler: typeof registerIpcHandler,
	allowedOrigins: readonly string[],
	service?: Pick<BrowserTabs, 'current' | 'tab'>,
): void {
	const project = {projectId: z.uuid()};
	const edge = z.number().int().min(0).max(BROWSER_BOUNDS_LIMIT);
	const positiveInteger = z.int().positive();
	const find = {...project, target: positiveInteger};
	const schemas: {
		[K in keyof BrowserRequests]: z.ZodType<BrowserRequests[K]>;
	} = {
		get: z.strictObject(project),
		tab: z.strictObject({
			...project,
			id: z.string().regex(/^browser(?::[2-8])?$/),
			action: z.enum(['select', 'close']),
		}),
		open: z.strictObject({...project, url: z.string().min(1).max(2_048)}),
		navigate: z.strictObject({
			...project,
			action: z.enum(['back', 'forward', 'reload', 'stop']),
		}),
		setBounds: z.strictObject({
			...project,
			bounds: z
				.strictObject({x: edge, y: edge, width: edge, height: edge})
				.nullable(),
		}),
		still: z.strictObject(project),
		find: z.discriminatedUnion('action', [
			z.strictObject({
				...find,
				action: z.literal('start'),
				query: z.string().min(1).max(BROWSER_FIND_QUERY_LIMIT),
				requestId: positiveInteger,
			}),
			z.strictObject({
				...find,
				action: z.enum(['next', 'previous']),
				requestId: positiveInteger,
			}),
			z.strictObject({
				...find,
				action: z.literal('stop'),
				focusPage: z.boolean(),
			}),
		]),
		close: z.strictObject(project),
		profiles: z.strictObject(project),
		setProfile: z.strictObject({
			...project,
			profile: z.string().min(1).max(40),
		}),
		createProfile: z.strictObject({
			...project,
			name: z.string().min(1).max(40),
		}),
		deleteProfile: z.strictObject({...project, id: z.uuid()}),
		clearData: z.strictObject({...project, profile: z.string().min(1).max(40)}),
		openExternal: z.strictObject(project),
		setAgentPaused: z.strictObject({...project, paused: z.boolean()}),
		interruptAgent: z.strictObject(project),
		forgetSite: z.strictObject({
			...project,
			origin: z.string().min(1).max(2_048),
		}),
	};
	const register = <K extends keyof BrowserRequests>(key: K) => {
		registerHandler(
			BROWSER_CHANNELS[key],
			schemas[key],
			async (request): Promise<BrowserResults[K]> => {
				if (!service)
					throw new IpcFailure('UNAVAILABLE', 'The browser is unavailable');
				try {
					// Each schema and method share the same keyed contract.
					if (key === 'tab') {
						return service.tab(
							request as BrowserRequests['tab'],
						) as BrowserResults[K];
					}
					const target = service.current;
					const method = target[methods[key as keyof typeof methods]] as (
						input: BrowserRequests[K],
					) => BrowserResults[K] | Promise<BrowserResults[K]>;
					return await method.call(target, request);
				} catch (error) {
					if (error instanceof IpcFailure) throw error;
					throw new IpcFailure(
						'UNAVAILABLE',
						'The browser request could not finish',
					);
				}
			},
			allowedOrigins,
		);
	};
	for (const key of Object.keys(schemas) as Array<keyof BrowserRequests>)
		register(key);
}
