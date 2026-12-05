export const keyboardBindingsSql = `
ALTER TABLE setting RENAME TO setting_before_keyboard_bindings;
CREATE TABLE setting (
	key TEXT PRIMARY KEY CHECK (key IN (
		'publicBrowsingEnabled', 'defaultMode', 'editor', 'nanocoderOverridePath',
		'theme', 'browserProfiles', 'browserAssignments', 'nanocoderBrowserEnabled',
		'browserAllowedSites', 'browserDefaultUrl', 'terminalAutoStart', 'bodyFont', 'codeFont',
		'keyboardBindings'
	)),
	value TEXT NOT NULL CHECK (json_valid(value))
) STRICT;
INSERT INTO setting (key, value) SELECT key, value FROM setting_before_keyboard_bindings;
DROP TABLE setting_before_keyboard_bindings;
`;
