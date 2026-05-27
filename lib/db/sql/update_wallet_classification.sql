UPDATE wallets SET
  classification        = @classification,
  classification_reason = @reason,
  classified_at_ts      = @classified_at_ts
WHERE proxy_wallet = @proxy_wallet;
