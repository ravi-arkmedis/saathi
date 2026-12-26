import type { AdapterRegistry } from '@saathi/adapters';
import { handleBotTurn } from '@saathi/bot';
import type { BotSessionState, JoinCodeResolution } from '@saathi/bot';
import type { Lang, NormalizedInboundMessage, WhatsAppChannelAdapter } from '@saathi/channels';
import { uuidv7 } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';

const DOC_LABELS_HI: Record<string, string> = {
  aadhaar: 'आधार',
  pan: 'PAN',
  marksheet_10: '10वीं मार्कशीट',
  marksheet_12: '12वीं मार्कशीट',
  bank: 'बैंक खाता',
  photo: 'फ़ोटो',
  driving_licence: 'ड्राइविंग लाइसेंस',
};

const NUMBER_EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣'];

export interface InboundProcessorDeps {
  prisma: PrismaClient;
  channel: WhatsAppChannelAdapter;
  adapters: AdapterRegistry;
  uidaiCertPem?: string;
}

/**
 * Shared inbound message processor for BOTH real Meta WhatsApp Cloud API webhooks
 * and the WhatsApp Simulator (SPEC Section 0, 7.1, 12.2, 12.9).
 */
export async function processInboundWhatsAppMessage(
  msg: NormalizedInboundMessage,
  deps: InboundProcessorDeps,
): Promise<{ duplicate: boolean; agencyId?: string; step?: string }> {
  const { prisma, channel } = deps;

  // 1. Deduplicate by waMessageId (7-day window per SPEC 7.1)
  const existing = await prisma.processedWebhookMessage.findUnique({
    where: { id: msg.waMessageId },
  });
  if (existing) {
    return { duplicate: true };
  }

  // 2. Route phone_number_id -> WhatsAppNumber -> Agency (SPEC Section 5)
  const waNum = await prisma.whatsAppNumber.findUnique({
    where: { phoneNumberId: msg.phoneNumberId },
    include: { agency: true },
  });
  if (!waNum || !waNum.agencyId || !waNum.agency) {
    return { duplicate: false };
  }

  const agencyId = waNum.agencyId;
  const agencyName = waNum.agency.name;

  await prisma.processedWebhookMessage.create({
    data: { id: msg.waMessageId, agencyId },
  });

  // 3. Upsert global Worker row (phone is global per SPEC Section 5)
  const worker = await prisma.worker.upsert({
    where: { phone: msg.fromPhone },
    update: {},
    create: {
      id: uuidv7(),
      phone: msg.fromPhone,
      language: waNum.agency.defaultLanguage,
    },
  });

  // 4. Inside an RLS-enforced agency transaction, load Conversation and run bot engine
  const result = await withAgencyTx(prisma, agencyId, async (tx) => {
    await tx.workerAgencyLink.upsert({
      where: { agencyId_workerId: { agencyId, workerId: worker.id } },
      update: { lastInboundAt: msg.timestamp },
      create: {
        id: uuidv7(),
        agencyId,
        workerId: worker.id,
        displayName: msg.fromPhone,
        lastInboundAt: msg.timestamp,
      },
    });

    const conv = await tx.conversation.findUnique({
      where: {
        agencyId_workerId_numberId: {
          agencyId,
          workerId: worker.id,
          numberId: waNum.id,
        },
      },
    });

    const currentState: BotSessionState = {
      agencyId,
      agencyName,
      workerPhone: msg.fromPhone,
      lang: (worker.language ?? waNum.agency!.defaultLanguage) as Lang,
      replyMode: worker.replyMode ?? undefined,
      step: conv?.step ?? 'idle',
      stepData: (conv?.stepData as Record<string, unknown>) ?? {},
    };

    const resolveJoinCode = async (_aid: string, code: string): Promise<JoinCodeResolution | null> => {
      const [prefix, shortCode] = code.split('-');
      if (!prefix || !shortCode) return null;
      const client = await tx.client.findFirst({
        where: { agencyId, codePrefix: prefix, status: 'active' },
        include: {
          documentRules: { where: { required: true }, orderBy: { order: 'asc' } },
        },
      });
      if (!client) return null;
      const rc = await tx.recruiterClient.findFirst({
        where: { agencyId, clientId: client.id, shortCode, active: true },
        include: { recruiter: true },
      });
      if (!rc) return null;

      return {
        clientId: client.id,
        clientName: client.name,
        location: client.location,
        recruiterId: rc.recruiterId,
        recruiterName: rc.recruiter.name,
        requiredDocs: client.documentRules.map(
          (r, i) => `${NUMBER_EMOJIS[i] ?? `${i + 1}.`} ${DOC_LABELS_HI[r.docType] ?? r.docType}`,
        ),
      };
    };

    const turn = await handleBotTurn(currentState, msg.content, {
      resolveJoinCode,
      downloadMedia: (mediaId) =>
        channel.downloadMedia(mediaId, { phoneNumberId: msg.phoneNumberId, agencyId }),
      uidaiCertPem: deps.uidaiCertPem,
    });

    // Persist updated conversation state
    if (conv) {
      await tx.conversation.update({
        where: { id: conv.id },
        data: { step: turn.nextState.step, stepData: turn.nextState.stepData as object },
      });
    } else {
      await tx.conversation.create({
        data: {
          id: uuidv7(),
          agencyId,
          workerId: worker.id,
          numberId: waNum.id,
          step: turn.nextState.step,
          stepData: turn.nextState.stepData as object,
        },
      });
    }

    // Update worker language/replyMode preference if changed
    if (turn.nextState.lang !== worker.language || turn.nextState.replyMode !== worker.replyMode) {
      await prisma.worker.update({
        where: { id: worker.id },
        data: {
          language: turn.nextState.lang,
          replyMode: turn.nextState.replyMode ?? worker.replyMode,
        },
      });
    }

    // Record MessageLog (no PII bodies stored per SPEC 9.2)
    await prisma.messageLog.create({
      data: {
        id: uuidv7(),
        agencyId,
        direction: 'inbound',
        kind: msg.content.kind,
        waMessageId: msg.waMessageId,
        status: 'received',
      },
    });

    return turn;
  });

  // 5. Dispatch outbound replies through channel adapter (Cloud API or Simulator)
  for (const outbound of result.outbound) {
    const sent = await channel.send(msg.fromPhone, outbound, {
      phoneNumberId: msg.phoneNumberId,
      agencyId,
    });
    await prisma.messageLog.create({
      data: {
        id: uuidv7(),
        agencyId,
        direction: 'outbound',
        kind: outbound.kind,
        templateName: outbound.kind === 'template' ? outbound.name : null,
        waMessageId: sent.waMessageId,
        status: sent.status,
      },
    });
  }

  return { duplicate: false, agencyId, step: result.nextState.step };
}
