-- Align entity category accents with the Bahbah emerald brand. Only rows still
-- holding the previous seeded default are updated; custom category accents are
-- preserved. The column DEFAULT stays unchanged (SQLite cannot alter it without
-- a table rebuild); the service layer default is already #00594c.
UPDATE entity_categories SET theme_accent='#00594c' WHERE theme_accent='#087c68';
