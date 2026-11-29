export const threadRemovalSql = `
ALTER TABLE thread ADD COLUMN removal_expires_at INTEGER
	CHECK (
		removal_expires_at IS NULL OR
		removal_expires_at BETWEEN 0 AND 9007199254740991
	);
CREATE INDEX thread_removal_expiry ON thread(removal_expires_at)
	WHERE removal_expires_at IS NOT NULL;
`;
