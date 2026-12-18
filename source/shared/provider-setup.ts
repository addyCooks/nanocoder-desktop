import {z} from 'zod';

const fieldName = z.enum([
	'providerName',
	'baseUrl',
	'sdkProvider',
	'model',
	'apiKey',
	'serviceTier',
	'reasoningEffort',
	'sortBy',
	'providerOrder',
	'allowFallbacks',
	'zdr',
	'fallbackModels',
	'organizationId',
	'requestTimeout',
]);
const text = z
	.string()
	.max(4096)
	.regex(/^[^\p{Cc}]*$/u);
const templateId = z.string().regex(/^[a-z0-9-]{1,64}$/);
const template = z.strictObject({
	id: templateId,
	name: text,
	endpoint: text,
	login: z.boolean(),
	environment: z
		.string()
		.regex(/^[A-Z0-9_]{1,80}$/)
		.optional(),
	available: z.boolean().optional(),
	fields: z
		.array(
			z.strictObject({
				name: fieldName,
				prompt: text,
				required: z.boolean(),
				initial: text,
				type: z.enum(['string', 'array', 'boolean']),
			}),
		)
		.max(24),
});
export const providerSetupRequest = z.discriminatedUnion('action', [
	z.strictObject({action: z.literal('templates')}),
	z
		.strictObject({
			action: z.enum(['discover', 'save']),
			template: templateId,
			scope: z.enum(['project', 'user', 'session']),
			answers: z.partialRecord(
				fieldName,
				z
					.string()
					.max(20100)
					.regex(/^[^\p{Cc}]*$/u),
			),
		})
		.refine(
			({answers, scope, template}) =>
				(answers.sdkProvider === undefined ||
					(template === 'custom' &&
						['openai-compatible', 'anthropic', 'google'].includes(
							answers.sdkProvider,
						))) &&
				(!answers.baseUrl || validEndpoint(answers.baseUrl)) &&
				Object.entries(answers).every(
					([name, value]) => name === 'model' || value.length <= 4096,
				) &&
				(!answers.apiKey ||
					scope === 'session' ||
					/^\$[A-Z0-9_]{1,80}$/.test(answers.apiKey)),
		),
]);
export const modelId = /^[a-zA-Z0-9][a-zA-Z0-9._:+/@-]{0,199}$/;
export const providerSetupResult = z.union([
	z.strictObject({
		templates: z.array(template).max(100),
		keyVerification: z.literal(true).optional(),
	}),
	z.strictObject({
		verificationError: z.enum([
			'credentials',
			'permission',
			'quota',
			'model',
			'connection',
			'response',
		]),
	}),
	z.strictObject({
		models: z.array(z.string().regex(modelId)).max(2000),
		added: text.optional(),
	}),
]);
export type ProviderTemplate = z.infer<typeof template>;
export type ProviderSetupRequest = z.infer<typeof providerSetupRequest>;
export type ProviderSetupResult = z.infer<typeof providerSetupResult>;

export function validEndpoint(value: string) {
	try {
		const url = new URL(value);
		return (
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash &&
			!value.includes('$') &&
			(url.protocol === 'https:' ||
				(url.protocol === 'http:' &&
					['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
		);
	} catch {
		return false;
	}
}
