import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { migrateDatabase } from './src/platform/data/migrations.js';
import { expireOrderReservations } from './src/platform/orders/service.js';

const dbPath=resolve(process.env.PHARMACY_V1_DB||'./data/modern-pharmacy-v1.sqlite');
const actorUserId=process.env.PHARMACY_ORDER_WORKER_USER_ID;
if(!actorUserId) {
  console.error('PHARMACY_ORDER_WORKER_USER_ID is required and must identify a branch member with orders.reservation.manage.');
  process.exitCode=1;
} else {
  migrateDatabase({dbPath});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  try {
    const branches=db.prepare('SELECT branch_id FROM branch_users WHERE user_id=? ORDER BY branch_id').all(actorUserId);
    if(!branches.length) throw new Error('The configured order worker has no branch memberships.');
    const now=new Date().toISOString();
    const summary=[];
    for(const row of branches) {
      const results=expireOrderReservations(db,{actorUserId,branchId:row.branch_id,now});
      summary.push({branchId:row.branch_id,ordersMovedToRevalidation:results.filter(x=>x.changed).length});
    }
    console.log(JSON.stringify({ok:true,ranAt:now,summary}));
  } catch(error) {
    console.error(error.stack||error.message);
    process.exitCode=1;
  } finally {
    db.close();
  }
}
