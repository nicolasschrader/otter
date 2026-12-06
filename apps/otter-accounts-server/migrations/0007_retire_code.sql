-- Otter Code is retired. Its sign-ins and the Accounts sessions derived from them end here.
-- suite_session stays (empty) until a later migration: the Worker deployed before this one
-- still reads it on every bearer session check.
DELETE FROM session WHERE id IN (SELECT session_id FROM suite_session);
DELETE FROM suite_session;
DELETE FROM oauth_access_token WHERE client_id IN
  ('otter-code-web', 'otter-code-desktop', 'otter-code-mobile', 'otter-code-cli');
DELETE FROM oauth_refresh_token WHERE client_id IN
  ('otter-code-web', 'otter-code-desktop', 'otter-code-mobile', 'otter-code-cli');
DELETE FROM oauth_consent WHERE client_id IN
  ('otter-code-web', 'otter-code-desktop', 'otter-code-mobile', 'otter-code-cli');
DELETE FROM oauth_client_resource WHERE client_id IN
  ('otter-code-web', 'otter-code-desktop', 'otter-code-mobile', 'otter-code-cli');
DELETE FROM oauth_resource WHERE identifier = 'https://relay.code.otterware.app';
DELETE FROM oauth_client WHERE client_id IN
  ('otter-code-web', 'otter-code-desktop', 'otter-code-mobile', 'otter-code-cli');
DELETE FROM identity_apps WHERE app_id = 'otter-code';
DROP TABLE device_code;
