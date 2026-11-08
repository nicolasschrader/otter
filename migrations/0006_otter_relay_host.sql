-- Otter's relay host signs Mail in on its own callback, beside relay.mail.otterware.app.
UPDATE oauth_client
SET redirect_uris = json_insert(redirect_uris, '$[#]', 'https://relay.otterware.app/v1/auth/callback/otter')
WHERE client_id = 'otter-mail'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(redirect_uris) WHERE value = 'https://relay.otterware.app/v1/auth/callback/otter'
  );
