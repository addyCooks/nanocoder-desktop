export const replayInterruptionSql = `
ALTER TABLE thread_history ADD COLUMN last_turn_interrupted INTEGER NOT NULL DEFAULT 0
	CHECK (last_turn_interrupted IN (0, 1));
`;
