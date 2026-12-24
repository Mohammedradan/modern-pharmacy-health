export class PartnerError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'PartnerError';
    this.code = code;
    this.status = status;
  }
}

export function requireApprovedPartner(db, userId) {
  const row = db.prepare(`SELECT p.*, u.phone AS user_phone, u.email AS user_email,
      u.display_name AS owner_name, u.is_active AS user_active
    FROM entity_profiles p JOIN users u ON u.id=p.user_id WHERE p.user_id=?`).get(userId);
  if (!row || row.user_active !== 1 || row.status !== 'approved' || row.category_code !== 'partner_pharmacist') {
    throw new PartnerError('PARTNER_NOT_APPROVED', 403, 'حساب الصيدلي الشريك غير معتمد أو غير متاح.');
  }
  return row;
}
