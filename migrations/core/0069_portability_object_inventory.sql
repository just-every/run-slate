-- rer 0.2.153 keeps large archive object inventories in chunks. Base creates
-- this private bookkeeping table the first time a portability service is
-- constructed; installing it here keeps that DDL out of erasure and transfer
-- requests. Exact Base definition (object-inventory.mjs).
CREATE TABLE IF NOT EXISTS rer_portability_object_inventory(job TEXT NOT NULL REFERENCES rer_portability_jobs(id) ON DELETE CASCADE, chunk INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(job,chunk));
