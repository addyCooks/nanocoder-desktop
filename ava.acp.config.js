export default {
	extensions: ['ts'],
	nodeArguments: ['--import=tsx', '--no-warnings'],
	files: ['source/**/*.acp.ts'],
	workerThreads: false,
	serial: true,
	timeout: '60s',
	environmentVariables: {
		NODE_ENV: 'test',
	},
};
