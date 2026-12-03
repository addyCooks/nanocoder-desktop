import {IpcFailure} from '@/main/ipc/handle-request';
import type {SqlDatabase} from '@/main/store/contracts';

export function scrubLegacyPromptPages(
	database: SqlDatabase,
	previousVersion: number,
) {
	if (previousVersion < 11) return;
	// Leaving WAL mode drains old frames before rebuilding the database pages.
	if (
		database.prepare('PRAGMA journal_mode = DELETE').get()?.journal_mode !==
		'delete'
	)
		throw new IpcFailure(
			'INTERNAL',
			'The desktop database could not be cleaned',
		);
	database.exec('VACUUM');
}
