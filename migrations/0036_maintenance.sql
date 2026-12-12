-- Wartungsmodus: öffentliche Website sperren, Admin/Login bleiben erreichbar.

ALTER TABLE business_profile ADD COLUMN maintenance_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE business_profile ADD COLUMN maintenance_message TEXT NOT NULL DEFAULT '';
