
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS request_id UUID;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS request_hash TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS response_snapshot JSONB;
CREATE UNIQUE INDEX IF NOT EXISTS sales_operator_request_unique ON sales(operator_id, request_id) WHERE request_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS sale_payments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    method payment_method NOT NULL,
    amount NUMERIC(10,2) NOT NULL CHECK (amount > 0)
);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS fiscal_protocol TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS fiscal_xml_path TEXT;
