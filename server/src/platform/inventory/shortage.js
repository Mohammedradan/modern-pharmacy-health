/**
 * Name the short item and express both quantities in the document's own unit,
 * or in the base unit when that is not exact. `units` lists the distinct units
 * the document uses for the product: `{name, numerator, denominator}`.
 */
export function describeStockShortage(db,shortage,units=[]) {
  if(!shortage) return {};
  const name=db.prepare('SELECT name FROM products WHERE id=?').get(shortage.productId)?.name;
  if(!name) return {};
  const quantities=[shortage.availableBase,shortage.requestedBase].map(BigInt);
  let unit=units.length===1?units[0]:null;
  if(unit&&quantities.some(value=>value*BigInt(unit.denominator)%BigInt(unit.numerator)!==0n)) unit=null;
  const [available,requested]=quantities.map(value=>String(unit?value*BigInt(unit.denominator)/BigInt(unit.numerator):value));
  const unitName=unit?.name??db.prepare('SELECT u.name FROM product_units pu JOIN units u ON u.id=pu.unit_id WHERE pu.product_id=? AND pu.is_base=1 AND pu.valid_to IS NULL')
    .get(shortage.productId)?.name??'وحدة أساس';
  return {
    message:'المخزون غير كافٍ من «'+name+'»: المتاح '+available+' '+unitName+' والمطلوب '+requested+' '+unitName+'.',
    shortage:{productId:shortage.productId,productName:name,unitName,availableQuantity:available,requestedQuantity:requested}
  };
}
