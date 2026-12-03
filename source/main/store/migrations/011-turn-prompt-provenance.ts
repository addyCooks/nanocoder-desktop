export const turnPromptProvenanceSql = `
ALTER TABLE thread_turn_identity ADD COLUMN prompt_tag TEXT
	CHECK (prompt_tag IS NULL OR (
		length(prompt_tag) = 64 AND prompt_tag NOT GLOB '*[^0-9a-f]*'
	));
`;
