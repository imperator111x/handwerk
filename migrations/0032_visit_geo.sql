-- Geografische Herkunft der Besuche (Cloudflare request.cf).
ALTER TABLE page_views ADD COLUMN region TEXT;
ALTER TABLE page_views ADD COLUMN city TEXT;
