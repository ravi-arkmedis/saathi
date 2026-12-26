import { createAdaptersFromEnv } from '@saathi/adapters';
import { MetaCloudApiAdapter, SimulatorChannelAdapter } from '@saathi/channels';
import { createRuntimePrismaClient } from '@saathi/db';
import PgBoss from 'pg-boss';
import {
  runApproverDigestJob,
  runManagerRollupJob,
  runMonthEndCloseJob,
  runOutboxDispatchJob,
  runPayslipsSendJob,
  runPurgePhotosJob,
  runRecruiterAlertsJob,
  runRetentionPurgeJob,
  runWorkerRemindersJob,
} from './jobs.js';

export {
  runApproverDigestJob,
  runManagerRollupJob,
  runMonthEndCloseJob,
  runOutboxDispatchJob,
  runPayslipsSendJob,
  runPurgePhotosJob,
  runRecruiterAlertsJob,
  runRetentionPurgeJob,
  runWorkerRemindersJob,
} from './jobs.js';
export type { JobContext } from './jobs.js';

// Scheduled job names & IST cron expressions per SPEC Section 15
export const SAATHI_JOBS = {
  alertsRecruiter: 'alerts.recruiter',
  alertsManager: 'alerts.manager',
  alertsApprover: 'alerts.approver',
  remindersWorker: 'reminders.worker',
  quietRelease: 'quiet.release',
  monthEndClose: 'records.monthEndClose',
  payslipsSend: 'payslips.send',
  payslipsRetry: 'payslips.retry',
  sheetsSync: 'sheets.sync',
  purgePhotos: 'purge.photos',
  purgeData: 'purge.data',
  outboxDispatch: 'outbox.dispatch',
} as const;

export async function startWorker(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to start pg-boss worker.');
  }

  const prisma = createRuntimePrismaClient(process.env.DATABASE_APP_URL ?? connectionString);
  const adapters = createAdaptersFromEnv(process.env);
  const channel =
    process.env.WA_PROVIDER === 'cloud_api'
      ? new MetaCloudApiAdapter()
      : new SimulatorChannelAdapter();

  const boss = new PgBoss({ connectionString });
  await boss.start();

  const ctx = () => ({ prisma, adapters, channel });

  // Register queues & IST schedules (SPEC Section 15)
  const schedules: Array<{ name: string; cron: string; handler: () => Promise<unknown> }> = [
    { name: SAATHI_JOBS.alertsRecruiter, cron: '0 10,17 * * *', handler: () => runRecruiterAlertsJob(ctx()) },
    { name: SAATHI_JOBS.alertsManager, cron: '0 10,17 * * *', handler: () => runManagerRollupJob(ctx()) },
    { name: SAATHI_JOBS.alertsApprover, cron: '0 10,15 * * 1-6', handler: () => runApproverDigestJob(ctx()) },
    { name: SAATHI_JOBS.remindersWorker, cron: '*/15 * * * *', handler: () => runWorkerRemindersJob(ctx()) },
    { name: SAATHI_JOBS.quietRelease, cron: '0 8 * * *', handler: () => runOutboxDispatchJob(ctx()) },
    { name: SAATHI_JOBS.monthEndClose, cron: '55 23 * * *', handler: () => runMonthEndCloseJob(ctx()) },
    { name: SAATHI_JOBS.payslipsSend, cron: '*/15 * * * *', handler: () => runPayslipsSendJob(ctx()) },
    { name: SAATHI_JOBS.payslipsRetry, cron: '0 */2 * * *', handler: () => runPayslipsSendJob(ctx()) },
    { name: SAATHI_JOBS.purgePhotos, cron: '0 * * * *', handler: () => runPurgePhotosJob(ctx()) },
    { name: SAATHI_JOBS.purgeData, cron: '0 2 * * *', handler: () => runRetentionPurgeJob(ctx()) },
    { name: SAATHI_JOBS.outboxDispatch, cron: '* * * * *', handler: () => runOutboxDispatchJob(ctx()) },
  ];

  for (const job of schedules) {
    await boss.createQueue(job.name);
    await boss.schedule(job.name, job.cron, {}, { tz: 'Asia/Kolkata' });
    await boss.work(job.name, async () => {
      await job.handler();
    });
  }

  return { boss, prisma };
}
