export const clearLegacyPromptTagsSql = `
UPDATE thread_turn_identity SET prompt_tag = NULL WHERE prompt_tag IS NOT NULL;
`;
