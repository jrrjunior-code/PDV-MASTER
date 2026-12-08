CREATE TABLE IF NOT EXISTS suppliers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(200) NOT NULL,
    document VARCHAR(14) NOT NULL UNIQUE CHECK (document ~ '^[0-9]{14}$'),
    email VARCHAR(255),
    phone VARCHAR(30),
    address TEXT,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
