-- M8 cash over/short control account for audited cashier shift variance journals.
INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,
  is_system,is_active,version_no,created_at,updated_at)
SELECT lower(hex(randomblob(16))),b.id,'5150','فروقات الصندوق','expense','debit','cash_over_short',
  1,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM branches b
WHERE NOT EXISTS(
  SELECT 1 FROM accounts a WHERE a.branch_id=b.id AND a.control_key='cash_over_short'
);

-- The account-version trigger in migration 0017 records the initial immutable snapshot.
CREATE TRIGGER branches_seed_cash_over_short
AFTER INSERT ON branches
BEGIN
  INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,
    is_system,is_active,version_no,created_at,updated_at)
  VALUES(lower(hex(randomblob(16))),NEW.id,'5150','فروقات الصندوق','expense','debit','cash_over_short',
    1,1,1,NEW.created_at,NEW.created_at);
END;
