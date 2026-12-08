ALTER TABLE suppliers
    DROP CONSTRAINT suppliers_document_check,
    ADD CONSTRAINT suppliers_document_check CHECK (document ~ '^([0-9]{11}|[0-9]{14})$'),
    ADD COLUMN is_active boolean NOT NULL DEFAULT true;

ALTER TABLE financial_records
    ADD COLUMN supplier_id uuid REFERENCES suppliers(id) ON DELETE RESTRICT;

CREATE INDEX financial_records_supplier_idx ON financial_records (supplier_id) WHERE supplier_id IS NOT NULL;
