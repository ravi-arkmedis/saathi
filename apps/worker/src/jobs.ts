import type { AdapterRegistry } from '@saathi/adapters';
import { renderTemplateBody } from '@saathi/bot';
import type { Lang, WhatsAppChannelAdapter } from '@saathi/channels';
import { isQuietHoursIst, maskMobile } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx, withPlatformTx } from '@saathi/db';

export interface JobContext {
  prisma: PrismaClient;
  channel: WhatsAppChannelAdapter;
  adapters: AdapterRegistry;
  now?: Date;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getIstParts(date: Date) {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const day = ist.getUTCDate();
  const hour = ist.getUTCHours();
  const minute = ist.getUTCMinutes();
  const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { year, month, day, hour, minute, lastDayOfMonth };
}

async function listActiveAgencies(prisma: PrismaClient) {
  return withPlatformTx(prisma, (tx) => tx.agency.findMany({ where: { status: 'active' } }));
}

async function getAgencyWaNumber(prisma: PrismaClient, agencyId: string) {
  return prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
}

// ---------------------------------------------------------------------------
// 1. alerts.recruiter (10:00 & 17:00 IST daily — US-505, S27)
// ---------------------------------------------------------------------------
export async function runRecruiterAlertsJob(ctx: JobContext): Promise<{ alertsSent: number }> {
  const now = ctx.now ?? new Date();
  const agencies = await listActiveAgencies(ctx.prisma);
  let alertsSent = 0;

  for (const agency of agencies) {
    const waNum = await getAgencyWaNumber(ctx.prisma, agency.id);
    if (!waNum) continue;

    const recruiters = await ctx.prisma.user.findMany({
      where: { agencyId: agency.id, status: 'active', roles: { has: 'recruiter' } },
    });

    const pendingRecords = await withAgencyTx(ctx.prisma, agency.id, (tx) =>
      tx.onboardingRecord.findMany({
        where: { status: { notIn: ['confirmed', 'closed'] }, recruiterId: { not: null } },
        include: {
          worker: { select: { phone: true } },
          personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
        },
        orderBy: { lastWorkerReplyAt: 'asc' },
      }),
    );

    for (const rec of recruiters) {
      const own = pendingRecords.filter((r) => r.recruiterId === rec.id);
      if (own.length === 0) continue; // Rule US-505: none if nothing pending

      const topTen = own.slice(0, 10).map((r, idx) => {
        const name = r.personalDetails[0]?.name ?? maskMobile(r.worker.phone);
        const days = r.lastWorkerReplyAt
          ? Math.floor((now.getTime() - r.lastWorkerReplyAt.getTime()) / (86400 * 1000))
          : 0;
        const flag = r.notReplyingSince ? ' ⚠️' : '';
        return `${idx + 1}. ${name} · ${r.currentStep} · ${days}d${flag}`;
      });
      if (own.length > 10) {
        topTen.push(`...and ${own.length - 10} more`);
      }

      const lang = (rec.language ?? 'hi') as Lang;
      const params = { recruiter: rec.name, count: String(own.length), list: topTen.join('\n') };
      await ctx.channel.send(
        rec.mobile,
        {
          kind: 'template',
          name: 'recruiter_pending',
          language: lang,
          params,
          renderedText: renderTemplateBody('recruiter_pending', lang, params),
        },
        { phoneNumberId: waNum.phoneNumberId, agencyId: agency.id },
      );
      alertsSent++;
    }
  }

  return { alertsSent };
}

// ---------------------------------------------------------------------------
// 2. alerts.manager (10:00 & 17:00 IST daily — US-506, S28)
// ---------------------------------------------------------------------------
export async function runManagerRollupJob(ctx: JobContext): Promise<{ rollupsSent: number }> {
  const agencies = await listActiveAgencies(ctx.prisma);
  let rollupsSent = 0;

  for (const agency of agencies) {
    const waNum = await getAgencyWaNumber(ctx.prisma, agency.id);
    if (!waNum) continue;

    const managers = await ctx.prisma.user.findMany({
      where: { agencyId: agency.id, status: 'active', managesTeam: true },
    });

    const records = await withAgencyTx(ctx.prisma, agency.id, (tx) =>
      tx.onboardingRecord.findMany({
        where: { status: { notIn: ['closed'] } },
        select: { recruiterId: true, status: true, notReplyingSince: true },
      }),
    );

    for (const mgr of managers) {
      const team = await ctx.prisma.user.findMany({
        where: { agencyId: agency.id, managerId: mgr.id, status: 'active' },
      });
      if (team.length === 0) continue;

      let totalPending = 0;
      let totalNotReplying = 0;
      const lines: string[] = [];

      for (const member of team) {
        const mRecs = records.filter((r) => r.recruiterId === member.id && r.status !== 'confirmed');
        const nr = mRecs.filter((r) => Boolean(r.notReplyingSince)).length;
        totalPending += mRecs.length;
        totalNotReplying += nr;
        lines.push(`• ${member.name}: ${mRecs.length} pending (${nr} ⚠️)`);
      }

      if (totalPending === 0) continue;

      const lang = (mgr.language ?? 'hi') as Lang;
      const params = {
        manager: mgr.name,
        lines: lines.join('\n'),
        totals: `${totalPending} pending · ${totalNotReplying} not replying`,
      };
      await ctx.channel.send(
        mgr.mobile,
        {
          kind: 'template',
          name: 'manager_rollup',
          language: lang,
          params,
          renderedText: renderTemplateBody('manager_rollup', lang, params),
        },
        { phoneNumberId: waNum.phoneNumberId, agencyId: agency.id },
      );
      rollupsSent++;
    }
  }

  return { rollupsSent };
}

// ---------------------------------------------------------------------------
// 3. alerts.approver (10:00 & 15:00 Mon-Sat IST — US-405)
// ---------------------------------------------------------------------------
export async function runApproverDigestJob(ctx: JobContext): Promise<{ digestsSent: number }> {
  const agencies = await listActiveAgencies(ctx.prisma);
  let digestsSent = 0;

  for (const agency of agencies) {
    const waNum = await getAgencyWaNumber(ctx.prisma, agency.id);
    if (!waNum) continue;

    const waiting = await withAgencyTx(ctx.prisma, agency.id, (tx) =>
      tx.onboardingRecord.findMany({
        where: { status: { in: ['awaiting_approval_1', 'awaiting_approval_2'] } },
        include: { client: { select: { approverStep1UserId: true, approverStep2UserId: true } } },
      }),
    );

    const counts = new Map<string, number>();
    for (const r of waiting) {
      const uid = r.status === 'awaiting_approval_1' ? r.client.approverStep1UserId : r.client.approverStep2UserId;
      counts.set(uid, (counts.get(uid) ?? 0) + 1);
    }

    for (const [userId, count] of counts.entries()) {
      const user = await ctx.prisma.user.findUnique({ where: { id: userId } });
      if (!user || user.status !== 'active') continue;
      const lang = (user.language ?? 'hi') as Lang;
      const params = { approver: user.name, count: String(count) };
      await ctx.channel.send(
        user.mobile,
        {
          kind: 'template',
          name: 'approver_digest',
          language: lang,
          params,
          renderedText: renderTemplateBody('approver_digest', lang, params),
        },
        { phoneNumberId: waNum.phoneNumberId, agencyId: agency.id },
      );
      digestsSent++;
    }
  }

  return { digestsSent };
}

// ---------------------------------------------------------------------------
// 4. reminders.worker (every 15 min within 08:00–21:00 IST — Rule 10.2.16 & 10.2.17)
// ---------------------------------------------------------------------------
export async function runWorkerRemindersJob(ctx: JobContext): Promise<{ reminded: number; flaggedNotReplying: number }> {
  const now = ctx.now ?? new Date();
  if (isQuietHoursIst(now)) {
    return { reminded: 0, flaggedNotReplying: 0 }; // Rule 10.2.20: no messages 21:00-08:00 IST
  }

  const agencies = await listActiveAgencies(ctx.prisma);
  let reminded = 0;
  let flaggedNotReplying = 0;

  for (const agency of agencies) {
    const waNum = await getAgencyWaNumber(ctx.prisma, agency.id);
    if (!waNum) continue;

    const openRecs = await withAgencyTx(ctx.prisma, agency.id, (tx) =>
      tx.onboardingRecord.findMany({
        where: {
          status: { in: ['started', 'identity_confirmed', 'collecting_documents', 'forms_pending', 'sent_back', 'awaiting_worker_confirmation'] },
          lastWorkerReplyAt: { not: null },
        },
        include: {
          worker: true,
          personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
        },
      }),
    );

    for (const r of openRecs) {
      if (!r.lastWorkerReplyAt) continue;
      const silentHours = (now.getTime() - r.lastWorkerReplyAt.getTime()) / (3600 * 1000);

      // Flag notReplyingSince at >= 72h (Rule 10.2.16)
      if (silentHours >= 72 && !r.notReplyingSince) {
        await withAgencyTx(ctx.prisma, agency.id, (tx) =>
          tx.onboardingRecord.update({ where: { id: r.id }, data: { notReplyingSince: now } }),
        );
        flaggedNotReplying++;
      }

      // Send reminder at 4h / 24h / 72h marks
      if (silentHours >= 4) {
        const lang = (r.worker.language ?? 'hi') as Lang;
        const params = {
          name: r.personalDetails[0]?.name ?? 'जी',
          pending_item: r.currentStep,
        };
        await ctx.channel.send(
          r.worker.phone,
          {
            kind: 'template',
            name: 'resume_reminder',
            language: lang,
            params,
            renderedText: renderTemplateBody('resume_reminder', lang, params),
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId: agency.id },
        );
        reminded++;
      }
    }
  }

  return { reminded, flaggedNotReplying };
}

// ---------------------------------------------------------------------------
// 5. records.monthEndClose (acts at 23:59 IST on client's month-end day — US-508)
// ---------------------------------------------------------------------------
export async function runMonthEndCloseJob(
  ctx: JobContext,
  opts: { forceRun?: boolean } = {},
): Promise<{ closedCount: number }> {
  const now = ctx.now ?? new Date();
  const ist = getIstParts(now);
  const agencies = await listActiveAgencies(ctx.prisma);
  let closedCount = 0;

  for (const agency of agencies) {
    const waNum = await getAgencyWaNumber(ctx.prisma, agency.id);

    const clients = await withAgencyTx(ctx.prisma, agency.id, (tx) =>
      tx.client.findMany({ where: { status: 'active' } }),
    );

    for (const client of clients) {
      const effectiveCloseDay = Math.min(client.monthEndDay, ist.lastDayOfMonth);
      const isCloseMoment = ist.day === effectiveCloseDay && ist.hour === 23 && ist.minute >= 55;
      if (!opts.forceRun && !isCloseMoment) continue;

      const toClose = await withAgencyTx(ctx.prisma, agency.id, async (tx) => {
        const stale = await tx.onboardingRecord.findMany({
          where: {
            clientId: client.id,
            status: { notIn: ['confirmed', 'closed'] },
            notReplyingSince: { not: null },
          },
          include: {
            worker: true,
            personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
          },
        });
        for (const r of stale) {
          await tx.onboardingRecord.update({
            where: { id: r.id },
            data: { status: 'closed', closedReason: 'no_reply_month_end', currentStep: 'closed' },
          });
        }
        return stale;
      });

      for (const r of toClose) {
        closedCount++;
        if (waNum) {
          const lang = (r.worker.language ?? 'hi') as Lang;
          const params = { name: r.personalDetails[0]?.name ?? 'जी', client: client.name };
          await ctx.channel.send(
            r.worker.phone,
            {
              kind: 'template',
              name: 'month_end_closed',
              language: lang,
              params,
              renderedText: renderTemplateBody('month_end_closed', lang, params),
            },
            { phoneNumberId: waNum.phoneNumberId, agencyId: agency.id },
          );
        }
      }
    }
  }

  return { closedCount };
}

// ---------------------------------------------------------------------------
// 6. payslips.send (acts at 09:00 IST on client's payslipDay — US-510)
// ---------------------------------------------------------------------------
export async function runPayslipsSendJob(ctx: JobContext): Promise<{ sentCount: number }> {
  const now = ctx.now ?? new Date();
  const agencies = await listActiveAgencies(ctx.prisma);
  let sentCount = 0;

  for (const agency of agencies) {
    const waNum = await getAgencyWaNumber(ctx.prisma, agency.id);
    if (!waNum) continue;

    const due = await withAgencyTx(ctx.prisma, agency.id, (tx) =>
      tx.payslip.findMany({
        where: {
          matchStatus: 'matched', // Rule 10.2.18: unmatched NEVER sent
          sentAt: null,
          sendAt: { lte: now },
          recordId: { not: null },
        },
        include: { record: { include: { worker: true } } },
      }),
    );

    for (const ps of due) {
      if (!ps.record) continue;
      const lang = (ps.record.worker.language ?? 'hi') as Lang;
      const params = {
        month: ps.month,
        employee_code: ps.record.employeeCode ?? '',
        net_pay: ps.netPayText ?? 'See PDF',
      };
      await ctx.channel.send(
        ps.record.worker.phone,
        {
          kind: 'template',
          name: 'payslip',
          language: lang,
          params,
          documentKey: ps.fileKey,
          renderedText: renderTemplateBody('payslip', lang, params),
        },
        { phoneNumberId: waNum.phoneNumberId, agencyId: agency.id },
      );
      await withAgencyTx(ctx.prisma, agency.id, (tx) =>
        tx.payslip.update({ where: { id: ps.id }, data: { sentAt: now, deliveryStatus: 'sent' } }),
      );
      sentCount++;
    }
  }

  return { sentCount };
}

// ---------------------------------------------------------------------------
// 7. purge.photos (hourly: delete doc photos 24h after confirm unless review case open — SPEC 9.3 & 17)
// ---------------------------------------------------------------------------
export async function runPurgePhotosJob(ctx: JobContext): Promise<{ purgedCount: number }> {
  const now = ctx.now ?? new Date();
  const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const agencies = await listActiveAgencies(ctx.prisma);
  let purgedCount = 0;

  for (const agency of agencies) {
    const items = await withAgencyTx(ctx.prisma, agency.id, (tx) =>
      tx.documentItem.findMany({
        where: {
          photoKey: { not: null },
          confirmedAt: { lte: cutoff },
        },
        include: {
          record: {
            include: { reviewCases: { where: { decidedAt: null }, select: { id: true } } },
          },
        },
      }),
    );

    for (const item of items) {
      if (item.record.reviewCases.length > 0) continue; // Keep photo while review case is open
      if (item.photoKey) {
        await ctx.adapters.storage.delete(item.photoKey);
        await withAgencyTx(ctx.prisma, agency.id, (tx) =>
          tx.documentItem.update({ where: { id: item.id }, data: { photoKey: null } }),
        );
        purgedCount++;
      }
    }
  }

  return { purgedCount };
}

// ---------------------------------------------------------------------------
// 8. purge.data (02:00 IST daily: DPDP retention deletions — SPEC 9.4 & Rule 10.2.22)
// ---------------------------------------------------------------------------
export async function runRetentionPurgeJob(ctx: JobContext): Promise<{ withdrawnPurged: number; closedPurged: number }> {
  const now = ctx.now ?? new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const agencies = await listActiveAgencies(ctx.prisma);

  let withdrawnPurged = 0;
  let closedPurged = 0;

  for (const agency of agencies) {
    await withAgencyTx(ctx.prisma, agency.id, async (tx) => {
      // 1) Pre-confirmation consent withdrawal -> purge personal & bank data within 7 days (keep ConsentRecord!)
      const withdrawn = await tx.onboardingRecord.findMany({
        where: {
          status: 'closed',
          closedReason: 'consent_withdrawn',
          updatedAt: { lte: sevenDaysAgo },
        },
        select: { id: true },
      });
      for (const r of withdrawn) {
        const pdCount = await tx.personalDetails.deleteMany({ where: { recordId: r.id } });
        const bdCount = await tx.bankDetails.deleteMany({ where: { recordId: r.id } });
        if (pdCount.count > 0 || bdCount.count > 0) withdrawnPurged++;
      }

      // 2) Closed without joining -> purge personal & bank data after 90 days
      const oldClosed = await tx.onboardingRecord.findMany({
        where: {
          status: 'closed',
          closedReason: { not: 'consent_withdrawn' },
          updatedAt: { lte: ninetyDaysAgo },
        },
        select: { id: true },
      });
      for (const r of oldClosed) {
        const pdCount = await tx.personalDetails.deleteMany({ where: { recordId: r.id } });
        const bdCount = await tx.bankDetails.deleteMany({ where: { recordId: r.id } });
        if (pdCount.count > 0 || bdCount.count > 0) closedPurged++;
      }
    });
  }

  return { withdrawnPurged, closedPurged };
}

// ---------------------------------------------------------------------------
// 9. outbox.dispatch & quiet.release (dispatch pending outbox items)
// ---------------------------------------------------------------------------
export async function runOutboxDispatchJob(ctx: JobContext): Promise<{ dispatched: number }> {
  const now = ctx.now ?? new Date();
  const pending = await ctx.prisma.outboxEvent.findMany({
    where: { status: 'pending', nextAttemptAt: { lte: now } },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });

  let dispatched = 0;
  for (const ev of pending) {
    try {
      await ctx.prisma.outboxEvent.update({
        where: { id: ev.id },
        data: { status: 'dispatched', dispatchedAt: now, attempts: ev.attempts + 1 },
      });
      dispatched++;
    } catch (err) {
      await ctx.prisma.outboxEvent.update({
        where: { id: ev.id },
        data: {
          attempts: ev.attempts + 1,
          lastError: (err as Error).message.slice(0, 200),
          nextAttemptAt: new Date(now.getTime() + 60_000 * Math.pow(2, ev.attempts)),
        },
      });
    }
  }
  return { dispatched };
}
