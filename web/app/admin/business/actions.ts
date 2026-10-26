'use server';
import { requireAdmin } from '@/lib/admin/auth';
import { adminDb } from '@/lib/admin/db';
import { publishBusinessRate, publishBusinessTerms, assignTeamPermission, type ApprovedRateInput } from '@/lib/business-admin';
import { revalidatePath } from 'next/cache';
import type { FormState } from '../actions';

const value = (f: FormData, key: string) => String(f.get(key) || '').trim();

export async function publishRateAction(_: FormState, f: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    if (f.get('approved') !== 'on') throw new Error('Confirm that you approve this rate.');
    for (const key of ['amount','tax_percent']) if (!value(f,key)) throw new Error('Enter the amount and explicit tax percentage (zero when not applicable).');
    await publishBusinessRate(await adminDb(),actor,{service:value(f,'service'),component:value(f,'component'),name:value(f,'name'),amount:Number(value(f,'amount')),currency:value(f,'currency'),rateType:value(f,'rate_type') as ApprovedRateInput['rateType'],taxRate:Number(value(f,'tax_percent'))/100,source:value(f,'source'),effectiveFrom:`${value(f,'effective')}T00:00:00+05:30`,reviewAt:`${value(f,'review')}T23:59:59+05:30`});
    revalidatePath('/admin/business'); return {ok:'Approved rate version saved. The assistant reads current effective rates on its next quotation request.'};
  } catch (error) { return {error:error instanceof Error ? error.message : 'Rate could not be saved.'}; }
}
export async function publishTermsAction(_: FormState, f: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    if (f.get('approved') !== 'on') throw new Error('Confirm that you approve these commercial terms.');
    if (!value(f,'tax_percent') || !value(f,'validity')) throw new Error('Tax percentage and quote validity are required.');
    const warranty = value(f,'warranty');
    await publishBusinessTerms(await adminDb(),actor,value(f,'service'),{taxApplicable:value(f,'tax_applicable') === 'yes',taxRate:Number(value(f,'tax_percent'))/100,taxLabel:value(f,'tax_label'),validityDays:Number(value(f,'validity')), ...(warranty ? {warrantyDays:Number(warranty)} : {}),paymentMilestones:[],termsAndConditions:value(f,'terms').split('\n').map(s=>s.trim()).filter(Boolean),source:value(f,'source'),effectiveFrom:`${value(f,'effective')}T00:00:00+05:30`,reviewAt:`${value(f,'review')}T23:59:59+05:30`});
    revalidatePath('/admin/business'); return {ok:'Approved commercial terms version saved.'};
  } catch(error) { return {error:error instanceof Error ? error.message : 'Terms could not be saved.'}; }
}
export async function teamPermissionAction(_: FormState, f: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await assignTeamPermission(await adminDb(),actor,value(f,'phone').replace(/^\+/,''),value(f,'role'));
    revalidatePath('/admin/business');return {ok:'Team permission saved and audited.'};
  } catch(error) { return {error:error instanceof Error ? error.message : 'Permission could not be saved.'}; }
}
