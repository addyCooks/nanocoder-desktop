export const typographySql = `
ALTER TABLE setting RENAME TO setting_before_typography;
CREATE TABLE setting (
	key TEXT PRIMARY KEY CHECK (key IN (
		'publicBrowsingEnabled', 'defaultMode', 'editor', 'nanocoderOverridePath',
		'theme', 'browserProfiles', 'browserAssignments', 'nanocoderBrowserEnabled',
		'browserAllowedSites', 'browserDefaultUrl', 'terminalAutoStart', 'bodyFont', 'codeFont'
	)),
	value TEXT NOT NULL CHECK (json_valid(value))
) STRICT;
INSERT INTO setting (key, value) SELECT key, value FROM setting_before_typography;
DROP TABLE setting_before_typography;
`;
