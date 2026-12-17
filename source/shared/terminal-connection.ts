import {z} from 'zod';

export const terminalConnection = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('ssh'),
		target: z
			.string()
			.max(255)
			.regex(/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u),
	}),
	z.strictObject({
		kind: z.literal('docker'),
		target: z
			.string()
			.max(255)
			.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u),
	}),
]);
export type TerminalConnection = z.infer<typeof terminalConnection>;

export function connectionArgs(connection: TerminalConnection): string[] {
	return connection.kind === 'ssh'
		? [connection.target]
		: ['exec', '-it', connection.target, 'sh'];
}
