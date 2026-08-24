-- Prospera's acquisition offer and default service catalog are specified in USD.
-- Existing client-specific currencies remain unchanged; this only corrects the
-- implicit default used when an operator does not provide a currency.
ALTER TABLE client_services ALTER COLUMN currency SET DEFAULT 'USD';
