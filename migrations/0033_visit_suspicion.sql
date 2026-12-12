-- Verdächtige Besuche: ASN/Netz und Flags (abroad, datacenter).
ALTER TABLE page_views ADD COLUMN asn INTEGER;
ALTER TABLE page_views ADD COLUMN as_org TEXT;
ALTER TABLE page_views ADD COLUMN flags TEXT;
