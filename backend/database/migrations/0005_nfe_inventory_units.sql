ALTER TABLE products
    ALTER COLUMN unit DROP DEFAULT,
    ALTER COLUMN unit TYPE text USING unit::text,
    ALTER COLUMN unit SET DEFAULT 'UN';

ALTER TABLE kardex
    ALTER COLUMN quantity TYPE numeric(10,3),
    ALTER COLUMN balance_after TYPE numeric(10,3);
