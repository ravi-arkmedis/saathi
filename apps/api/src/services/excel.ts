import { decryptColumn } from '@saathi/core';
import ExcelJS from 'exceljs';

export interface ExportWorkerRow {
  employeeCode: string;
  name: string;
  joiningDate: string;
  fatherNameEnc?: string | null;
  dobEnc?: string | null;
  gender?: string | null;
  panMasked?: string | null;
  bankName?: string | null;
  ifsc?: string | null;
  accountLast4?: string | null;
  nomineeEnc?: string | null;
  familyEnc?: string | null;
  esicIpNumber?: string | null;
  uan?: string | null;
  esicNumber?: string | null;
  confirmedOn: string;
}

function safeDecrypt(val: string | null | undefined): string {
  if (!val) return '';
  try {
    return decryptColumn(val);
  } catch {
    return val;
  }
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Generates an .xlsx Excel export matching SPEC Section 13.3 (C04 / US-805 / US-902).
 * Always uses masked PAN and bank account last 4 digits only — never full account or Aadhaar.
 */
export async function buildClientMonthExcel(
  sheets: Array<{ sheetName: string; rows: ExportWorkerRow[] }>,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Saathi';
  wb.created = new Date();

  for (const sheetDef of sheets) {
    const safeName = sheetDef.sheetName.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Workers';
    const ws = wb.addWorksheet(safeName);

    ws.columns = [
      { header: 'Employee code', key: 'employeeCode', width: 16 },
      { header: 'Name', key: 'name', width: 22 },
      { header: 'Joining date', key: 'joiningDate', width: 14 },
      { header: 'Father', key: 'father', width: 20 },
      { header: 'DOB', key: 'dob', width: 14 },
      { header: 'Gender', key: 'gender', width: 10 },
      { header: 'PAN (masked)', key: 'panMasked', width: 16 },
      { header: 'Bank name', key: 'bankName', width: 22 },
      { header: 'IFSC', key: 'ifsc', width: 15 },
      { header: 'Account last 4', key: 'accountLast4', width: 15 },
      { header: 'Nominee name', key: 'nomineeName', width: 20 },
      { header: 'Nominee relation', key: 'nomineeRelation', width: 16 },
      { header: 'Nominee DOB', key: 'nomineeDob', width: 14 },
      { header: 'Family count', key: 'familyCount', width: 14 },
      { header: 'ESIC IP (stated)', key: 'esicIpNumber', width: 16 },
      { header: 'UAN', key: 'uan', width: 16 },
      { header: 'ESIC number', key: 'esicNumber', width: 16 },
      { header: 'Confirmed on', key: 'confirmedOn', width: 14 },
    ];

    ws.getRow(1).font = { bold: true };

    for (const r of sheetDef.rows) {
      const nomineeRaw = safeDecrypt(r.nomineeEnc);
      const nominee = nomineeRaw
        ? parseJsonSafe<{ name?: string; relation?: string; dob?: string }>(nomineeRaw, {})
        : {};
      const familyRaw = safeDecrypt(r.familyEnc);
      const family = familyRaw ? parseJsonSafe<unknown[]>(familyRaw, []) : [];

      ws.addRow({
        employeeCode: r.employeeCode,
        name: r.name,
        joiningDate: r.joiningDate,
        father: safeDecrypt(r.fatherNameEnc),
        dob: safeDecrypt(r.dobEnc),
        gender: r.gender ?? '',
        panMasked: r.panMasked ?? '',
        bankName: r.bankName ?? '',
        ifsc: r.ifsc ?? '',
        accountLast4: r.accountLast4 ?? '',
        nomineeName: nominee.name ?? '',
        nomineeRelation: nominee.relation ?? '',
        nomineeDob: nominee.dob ?? '',
        familyCount: Array.isArray(family) ? family.length : 0,
        esicIpNumber: r.esicIpNumber ?? '',
        uan: r.uan ?? '',
        esicNumber: r.esicNumber ?? '',
        confirmedOn: r.confirmedOn,
      });
    }
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}
