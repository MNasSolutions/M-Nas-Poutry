import {db,ensureSchema} from '../_lib/db.js';
import {getSession,sendError} from '../_lib/session.js';

export default async function handler(req,res){
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  try{
    await ensureSchema();
    const actor=await getSession(req);
    if(!actor)return sendError(res,401,'Please sign in.');
    if(actor.role!=='super_admin')return sendError(res,403,'Only the platform Super Admin can view migration status.');
    const result=await db().query(`
      SELECT
        (SELECT COUNT(*)::int FROM poultry_users) AS users,
        (SELECT COUNT(*)::int FROM poultry_user_data) AS legacy_data_records,
        (SELECT COUNT(*)::int FROM poultry_organisations) AS organisations,
        (SELECT COUNT(*)::int FROM poultry_organisation_members) AS memberships,
        (SELECT COUNT(*)::int FROM poultry_farms) AS farms,
        (SELECT COUNT(*)::int FROM poultry_users u
          WHERE NOT EXISTS (SELECT 1 FROM poultry_organisation_members m WHERE m.user_id=u.id AND m.is_default=TRUE)
        ) AS users_missing_default_organisation,
        (SELECT COUNT(*)::int FROM poultry_organisations o
          WHERE NOT EXISTS (SELECT 1 FROM poultry_farms f WHERE f.organisation_id=o.id AND f.is_default=TRUE)
        ) AS organisations_missing_default_farm
    `);
    const row=result.rows[0];
    return res.status(200).json({
      migration:'additive_organisation_foundation',
      safeToProceed:row.users_missing_default_organisation===0&&row.organisations_missing_default_farm===0,
      legacyDataPreserved:true,
      ...row
    });
  }catch(error){
    console.error('enterprise migration status error',error);
    return sendError(res,500,'Could not read enterprise migration status.');
  }
}
