-- M9.34: public storefront branding and safe contact controls.
ALTER TABLE branch_storefront_settings ADD COLUMN pharmacy_display_name TEXT NOT NULL DEFAULT '' CHECK(length(pharmacy_display_name)<=120);
ALTER TABLE branch_storefront_settings ADD COLUMN pharmacy_phone TEXT NOT NULL DEFAULT '' CHECK(length(pharmacy_phone)<=32);
ALTER TABLE branch_storefront_settings ADD COLUMN whatsapp_phone TEXT NOT NULL DEFAULT '' CHECK(length(whatsapp_phone)<=32);
ALTER TABLE branch_storefront_settings ADD COLUMN whatsapp_url TEXT NOT NULL DEFAULT '' CHECK(length(whatsapp_url)<=256);
ALTER TABLE branch_storefront_settings ADD COLUMN show_demo_banner INTEGER NOT NULL DEFAULT 1 CHECK(show_demo_banner IN (0,1));
