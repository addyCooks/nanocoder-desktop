import {IpcFailure} from '@/main/ipc/handle-request';
import type {SqlDatabase} from '@/main/store/contracts';
import {metadataSql} from '@/main/store/migrations/001-metadata';
import {uiStateSql} from '@/main/store/migrations/002-ui-state';
import {manualThreadTitlesSql} from '@/main/store/migrations/003-manual-thread-titles';
import {threadExecutionIdentitiesSql} from '@/main/store/migrations/004-thread-execution-identities';
import {browserProfilesSql} from '@/main/store/migrations/005-browser-profiles';
import {browserAgentSettingsSql} from '@/main/store/migrations/006-browser-agent-settings';
import {sessionRetentionSql} from '@/main/store/migrations/007-session-retention';
import {workspaceSettingsSql} from '@/main/store/migrations/008-workspace-settings';
import {threadRemovalSql} from '@/main/store/migrations/009-thread-removal';
import {typographySql} from '@/main/store/migrations/010-typography';
import {turnPromptProvenanceSql} from '@/main/store/migrations/011-turn-prompt-provenance';
import {clearLegacyPromptTagsSql} from '@/main/store/migrations/012-clear-legacy-prompt-tags';
import {scrubLegacyPromptPages} from '@/main/store/migrations/013-scrub-legacy-prompt-pages';
import {keyboardBindingsSql} from '@/main/store/migrations/014-keyboard-bindings';
import {showTokenUsageSql} from '@/main/store/migrations/015-show-token-usage';
import {replayInterruptionSql} from '@/main/store/migrations/016-replay-interruption';

export const migrations = [
	{version: 1, sql: metadataSql},
	{version: 2, sql: uiStateSql},
	{version: 3, sql: manualThreadTitlesSql},
	{version: 4, sql: threadExecutionIdentitiesSql},
	{version: 5, sql: browserProfilesSql},
	{version: 6, sql: browserAgentSettingsSql},
	{version: 7, sql: sessionRetentionSql},
	{version: 8, sql: workspaceSettingsSql},
	{version: 9, sql: threadRemovalSql},
	{version: 10, sql: typographySql},
	{version: 11, sql: turnPromptProvenanceSql},
	{version: 12, sql: clearLegacyPromptTagsSql},
	{version: 13, sql: '', before: scrubLegacyPromptPages},
	{version: 14, sql: keyboardBindingsSql},
	{version: 15, sql: showTokenUsageSql},
	{version: 16, sql: replayInterruptionSql},
] as const;

export function transaction<T>(
	database: SqlDatabase,
	action: () => T,
	kind: 'read' | 'write' = 'write',
): T {
	database.exec(kind === 'read' ? 'BEGIN' : 'BEGIN IMMEDIATE');
	try {
		const result = action();
		database.exec('COMMIT');
		return result;
	} catch (error) {
		// SQLite may already have ended the transaction; the first error is the one that matters.
		try {
			database.exec('ROLLBACK');
		} catch {}
		throw error;
	}
}

export function schemaVersion(database: SqlDatabase): number {
	const version = Number(
		database.prepare('PRAGMA user_version').get()?.user_version,
	);
	if (version > migrations.length) {
		throw new IpcFailure(
			'STORE_TOO_NEW',
			'This database needs a newer version of Nanocoder Desktop. Update the app to open it.',
		);
	}
	const hasRecord =
		database
			.prepare(
				"SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migration'",
			)
			.get() !== undefined;
	const recorded = hasRecord
		? database
				.prepare('SELECT version FROM schema_migration ORDER BY version')
				.all()
		: [];
	if (recorded.some(row => Number(row.version) > migrations.length)) {
		throw new IpcFailure(
			'STORE_TOO_NEW',
			'Update Nanocoder Desktop to open this database',
		);
	}
	if (
		version < 0 ||
		recorded.length !== version ||
		recorded.some((row, index) => row.version !== index + 1)
	) {
		throw new IpcFailure(
			'STORE_CORRUPT',
			'The database migration record is invalid',
		);
	}
	return version;
}

export function migrate(database: SqlDatabase): void {
	const previousVersion = schemaVersion(database);
	for (const migration of migrations) {
		if (previousVersion >= migration.version) continue;
		if ('before' in migration) migration.before(database, previousVersion);
		transaction(database, () => {
			if (schemaVersion(database) >= migration.version) return;
			if (migration.sql) database.exec(migration.sql);
			database
				.prepare(
					'INSERT INTO schema_migration (version, applied_at) VALUES (?, ?)',
				)
				.run(migration.version, new Date().toISOString());
			database.exec(`PRAGMA user_version = ${migration.version}`);
		});
	}
}
