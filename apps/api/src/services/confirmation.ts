import type { AdapterRegistry } from '@saathi/adapters';
import { renderTemplateBody } from '@saathi/bot';
import type { Lang, WhatsAppChannelAdapter } from '@saathi/channels';
import { decryptColumn, formatEmployeeCode, maskMobile } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import { writeAuditLog } from '../audit.js';
import { generateMergedFormPdf } from './pdf.js';

export const JOINING_SHEET_COLUMNS = [
  'Employee code',
  'Name',
  'Mobile (masked)',
  'Joined',
  'Position',
  'Salary',
  'Father',
  'DOB',
  'PAN (masked)',
  'Bank (last 4)',
  'IFSC',
  'UAN',
  'ESIC no.',
  'Confirmed',
];

function safeDecrypt(val: string | null | undefined): string {
  if (!val) return '';
  try {
    return decryptColumn(val);
  } catch {
    return val;
  }
}

/**
 * Atomically confirms a worker onboarding record after the worker taps "All correct" (S21):
 * 1. Atomic increment on Client.nextCodeNumber + lock codePrefix (Rule 10.2.14)
 * 2. Update OnboardingRecord -> status='confirmed', version=1, employeeCode, confirmedAt
 * 3. Send S23 confirmation email (masked fields, never Aadhaar image/number) to Client HR + Payroll head
 * 4. Send S24 onboarded WhatsApp message with employee code & reporting info
 * 5. Append row to Google Sheet tab if client.googleSheetEnabled (US-504, S26)
 * 6. Write append-only AuditLog
 */
export async function confirmOnboardingRecord(opts: {
  prisma: PrismaClient;
  agencyId: string;
  recordId: string;
  adapters: AdapterRegistry;
  channel: WhatsAppChannelAdapter;
  actorType?: 'worker' | 'user' | 'system';
  actorId?: string | null;
}) {
  const { prisma, agencyId, recordId, adapters, channel } = opts;
  const now = new Date();

  const confirmed = await withAgencyTx(prisma, agencyId, async (tx) => {
    const record = await tx.onboardingRecord.findUnique({
      where: { id: recordId },
      include: {
        worker: true,
        client: true,
        personalDetails: { orderBy: { version: 'desc' }, take: 1 },
        bankDetails: { orderBy: { version: 'desc' }, take: 1 },
        approvals: { orderBy: { decidedAt: 'desc' }, take: 4 },
        formAcceptances: { where: { status: 'accepted' } },
      },
    });
    if (!record) throw new Error('Record not found.');
    if (record.status === 'confirmed' && record.employeeCode) {
      return { record, employeeCode: record.employeeCode, alreadyConfirmed: true };
    }
    if (record.status !== 'awaiting_worker_confirmation') {
      throw new Error(`Cannot confirm record in status "${record.status}".`);
    }

    // Atomic sequence increment inside the same DB transaction (Rule 10.2.14)
    const rows = await tx.$queryRaw<Array<{ code_prefix: string; issued_num: number }>>`
      UPDATE clients
      SET next_code_number = next_code_number + 1,
          code_prefix_locked = true,
          updated_at = NOW()
      WHERE id = ${record.clientId}
        AND agency_id = ${agencyId}
      RETURNING code_prefix, (next_code_number - 1) AS issued_num
    `;
    const seq = rows[0];
    if (!seq) throw new Error('Failed to issue employee code atomically.');

    const employeeCode = formatEmployeeCode(seq.code_prefix, Number(seq.issued_num));

    const updatedRecord = await tx.onboardingRecord.update({
      where: { id: record.id },
      data: {
        status: 'confirmed',
        version: Math.max(1, record.version + 1),
        employeeCode,
        confirmedAt: now,
        joiningDate: record.joiningDate ?? now,
        currentStep: 'onboarded',
      },
    });

    // Stamp PersonalDetails & BankDetails version=1 if still at draft version 0
    const pd = record.personalDetails[0];
    if (pd && pd.version === 0) {
      await tx.personalDetails.update({ where: { id: pd.id }, data: { version: 1 } });
    }
    const bd = record.bankDetails[0];
    if (bd && bd.version === 0) {
      await tx.bankDetails.update({ where: { id: bd.id }, data: { version: 1 } });
    }

    return { record: { ...record, ...updatedRecord }, employeeCode, alreadyConfirmed: false };
  });

  if (confirmed.alreadyConfirmed) {
    return { employeeCode: confirmed.employeeCode, alreadyConfirmed: true };
  }

  const { record, employeeCode } = confirmed;
  const pd = record.personalDetails[0];
  const bd = record.bankDetails[0];
  const workerName = pd?.name ?? 'Worker';
  const fatherName = safeDecrypt(pd?.fatherName);
  const dob = safeDecrypt(pd?.dob);
  const mobileMasked = maskMobile(record.worker.phone);
  const agency = await prisma.agency.findUnique({ where: { id: agencyId } });
  const payrollHead = await prisma.user.findUnique({ where: { id: record.client.payrollHeadUserId } });

  // S23 Confirmation Email (masked fields, never Aadhaar image or full number)
  const recipients = new Set<string>(record.client.clientHrEmails);
  if (payrollHead?.email) recipients.add(payrollHead.email);

  const summaryPdf = await generateMergedFormPdf({
    agencyName: agency?.name ?? 'OM Group',
    clientName: record.client.name,
    formName: `Signed Onboarding Packet (${employeeCode})`,
    formVersion: 1,
    workerName,
    fatherName,
    dob,
    mobileMasked,
    joiningDate: now.toISOString().slice(0, 10),
  });

  const emailHtml = `
    <h2>Joining confirmed: ${workerName} · ${employeeCode}</h2>
    <p>Client: <b>${record.client.name}</b> (${record.client.location})</p>
    <table border="1" cellpadding="6" cellspacing="0">
      <tr><td>Employee Code</td><td><b>${employeeCode}</b></td></tr>
      <tr><td>Name</td><td>${workerName}</td></tr>
      <tr><td>Father's Name</td><td>${fatherName || '—'}</td></tr>
      <tr><td>DOB</td><td>${dob || '—'}</td></tr>
      <tr><td>Mobile</td><td>${mobileMasked}</td></tr>
      <tr><td>PAN</td><td>${pd?.panMasked ?? '—'}</td></tr>
      <tr><td>Bank</td><td>${bd ? `${bd.bankName} (${bd.ifsc}) ••••${bd.last4}` : '—'}</td></tr>
      <tr><td>Confirmed On</td><td>${now.toISOString().slice(0, 10)}</td></tr>
    </table>
    <p><small>No Aadhaar image or full Aadhaar number is ever sent or stored.</small></p>
  `;

  if (recipients.size > 0) {
    await adapters.email.send({
      to: [...recipients],
      subject: `Joining confirmed: ${workerName} · ${employeeCode}`,
      html: emailHtml,
      attachments: [{ filename: `${employeeCode}-signed-forms.pdf`, content: summaryPdf.pdf, contentType: 'application/pdf' }],
    });
  }

  // S24 Onboarded WhatsApp message to worker
  const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
  if (waNum) {
    const lang = (record.worker.language ?? 'hi') as Lang;
    const rep = (record.client.reportingInfo ?? {}) as Record<string, string>;
    const reportInfo = `${rep.gate ?? record.client.location} · ${rep.time ?? '08:30 AM'}`;
    const supervisor = rep.supervisor ?? 'Site Supervisor';
    const params = { name: workerName, employee_code: employeeCode, report_info: reportInfo, supervisor };
    await channel.send(
      record.worker.phone,
      {
        kind: 'template',
        name: 'onboarded',
        language: lang,
        params,
        renderedText: renderTemplateBody('onboarded', lang, params),
      },
      { phoneNumberId: waNum.phoneNumberId, agencyId },
    );
  }

  // S26 Optional Google Sheet sync (only confirmed rows, masked fields!)
  if (record.client.googleSheetEnabled && record.client.sheetTabName) {
    await adapters.sheets.ensureTab(record.client.companyId, record.client.sheetTabName, JOINING_SHEET_COLUMNS);
    await adapters.sheets.appendRow(record.client.companyId, record.client.sheetTabName, {
      'Employee code': employeeCode,
      Name: workerName,
      'Mobile (masked)': mobileMasked,
      Joined: now.toISOString().slice(0, 10),
      Position: record.position ?? '',
      Salary: record.monthlySalary ?? '',
      Father: fatherName,
      DOB: dob,
      'PAN (masked)': pd?.panMasked ?? '',
      'Bank (last 4)': bd?.last4 ?? '',
      IFSC: bd?.ifsc ?? '',
      UAN: pd?.uan ?? '',
      'ESIC no.': pd?.esicNumber ?? '',
      Confirmed: now.toISOString().slice(0, 10),
    });
  }

  await writeAuditLog(prisma, {
    agencyId,
    actorType: opts.actorType ?? 'worker',
    actorId: opts.actorId ?? record.workerId,
    action: 'record.confirmed',
    entity: 'OnboardingRecord',
    entityId: record.id,
    after: { employeeCode, status: 'confirmed', version: 1 },
  });

  return { employeeCode, alreadyConfirmed: false };
}
