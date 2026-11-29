export const workspaceSettingsSql = `
ALTER TABLE setting RENAME TO setting_before_workspace_settings;
CREATE TABLE setting (
	key TEXT PRIMARY KEY CHECK (key IN (
		'publicBrowsingEnabled', 'defaultMode', 'editor', 'nanocoderOverridePath',
		'theme', 'browserProfiles', 'browserAssignments', 'nanocoderBrowserEnabled',
		'browserAllowedSites', 'browserDefaultUrl', 'terminalAutoStart'
	)),
	value TEXT NOT NULL CHECK (json_valid(value))
) STRICT;
INSERT INTO setting (key, value) SELECT key, value FROM setting_before_workspace_settings;
DROP TABLE setting_before_workspace_settings;
`;
