import PgBoss from 'pg-boss';

// Scheduled job names per SPEC Section 15 (IST schedules registered as milestones land)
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
  const boss = new PgBoss({ connectionString });
  await boss.start();
  return boss;
}
