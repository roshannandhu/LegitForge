/** Run locally: node --import ./tests/runtime.mjs --import tsx tests/generate-quotation-sample.ts */
import { mkdir,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { approveQuotation,createQuotationDraft,generateQuotationHtml,generateQuotationPdf } from '../lib/quotations';
import { quotationFixture,draftParams,TEST_NOW } from './quotation-fixtures';
async function main() {
  const {mf,db} = await quotationFixture();
  try {
    const q = await createQuotationDraft(db,draftParams({assumptions:['ISOLATED TEST DATA. No actual customer, production rate, approved business policy or live delivery is represented.','Customer supplies tour package content and confirms booking workflow.'],exclusions:['Online payments are excluded by the confirmed sample scope.','No recurring hosting or third-party cost has been approved in this sample.']}));
    const approved = await approveQuotation(db,q.id,'Isolated Test Owner','owner',{version:q.version,contentHash:q.content_hash!},TEST_NOW);
    if (!approved.quotation) throw new Error(approved.error);
    const s = JSON.parse(q.scope_snapshot); const pdf = await generateQuotationPdf(approved.quotation,s.customer,s.project);
    const out = join(tmpdir(),'legitforge-quotation-sample'); await mkdir(out,{recursive:true}); await writeFile(join(out,'isolated-travel-quotation.pdf'),pdf);
    await writeFile(join(out,'isolated-travel-quotation.html'),generateQuotationHtml(approved.quotation,s.customer,s.project));
    console.log(JSON.stringify({sample:join(out,'isolated-travel-quotation.pdf'),pages:(await PDFDocument.load(pdf)).getPageCount(),subtotalMinor:q.subtotal,taxMinor:q.tax_amount,totalMinor:q.total_amount,version:q.version,approvedHash:q.content_hash,liveOperations:false}));
  } finally { await mf.dispose(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
