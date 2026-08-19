import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SecurityReviewService } from '../security-review/security-review.service';
import { SendMessageDto } from './dto/send-message.dto';
import { runRegexDetection, maskDetectedContent } from './detection/regex-detector';

// تصعيد تراكمي (Progressive Enforcement) كما اتُّفق عليه - لا عقاب على مخالفة واحدة بريئة
const WARNING_THRESHOLD = 3;
const ESCALATION_THRESHOLD = 5;
const VIOLATION_WINDOW_DAYS = 30;

export type SendMessageResult =
  | { status: 'sent'; message: unknown }
  | { status: 'sent_flagged'; message: unknown }
  | { status: 'blocked'; reason: string };

@Injectable()
export class MessagesService {
  constructor(
    private prisma: PrismaService,
    private securityReview: SecurityReviewService,
  ) {}

  async send(dto: SendMessageDto, senderId: string, senderIsStaff: boolean): Promise<SendMessageResult> {
    // قناة الدعم لموظف موثَّق: فحص أخف (الدعم قد يشارك روابط رسمية شرعيًا)
    if (dto.contextType === 'support_ticket' && senderIsStaff) {
      const message = await this.prisma.message.create({
        data: {
          threadId: dto.threadId,
          senderId,
          contextType: dto.contextType,
          contextId: dto.contextId,
          rawContent: dto.content,
          moderationStatus: 'clean',
          senderIsStaff: true,
        },
      });
      return { status: 'sent', message };
    }

    const detection = runRegexDetection(dto.content);

    // Layer 1: ثقة عالية (رقم/بريد صريح) → حظر فوري بدون استدعاء AI
    if (detection.matched && detection.confidence === 'high') {
      await this.recordViolation(senderId, detection.patterns.join(','), 'high', 'message_blocked');
      return {
        status: 'blocked',
        reason: 'رسالتك تحتوي معلومات تواصل خارجية وهذا مخالف لسياسة المنصة',
      };
    }

    // ثقة متوسطة: إخفاء الجزء المشبوه + تصعيد للمراجعة البشرية
    if (detection.matched && detection.confidence === 'medium') {
      const sanitized = maskDetectedContent(dto.content);
      const message = await this.prisma.message.create({
        data: {
          threadId: dto.threadId,
          senderId,
          contextType: dto.contextType,
          contextId: dto.contextId,
          rawContent: dto.content,
          sanitizedContent: sanitized,
          moderationStatus: 'flagged',
          detectionLayer: 'regex',
          detectedPatterns: detection.patterns,
        },
      });
      await this.recordViolation(senderId, detection.patterns.join(','), 'medium', 'content_masked');
      return { status: 'sent_flagged', message };
    }

    // ثقة منخفضة (كلمات سياقية فقط): TODO(production) استدعاء Layer 2 AI (Haiku)
    // للتصنيف السياقي الدقيق قبل القرار. حاليًا: تمرّ مع تسجيل صامت للمراقبة الإحصائية.
    const message = await this.prisma.message.create({
      data: {
        threadId: dto.threadId,
        senderId,
        contextType: dto.contextType,
        contextId: dto.contextId,
        rawContent: dto.content,
        moderationStatus: detection.matched ? 'flagged' : 'clean',
        detectionLayer: detection.matched ? 'regex' : undefined,
        detectedPatterns: detection.matched ? detection.patterns : undefined,
      },
    });

    return { status: 'sent', message };
  }

  /** يُسجِّل المخالفة ويفحص التصعيد التراكمي (تحذير عند 3، تصعيد لمراجعة بشرية عند 5) */
  private async recordViolation(
    userId: string,
    violationType: string,
    severity: 'low' | 'medium' | 'high',
    actionTaken: 'content_masked' | 'message_blocked',
  ) {
    const message = await this.prisma.message.findFirst({
      where: { senderId: userId },
      orderBy: { createdAt: 'desc' },
    });

    await this.prisma.communicationViolation.create({
      data: {
        userId,
        messageId: message?.id ?? '',
        violationType,
        severity,
        actionTaken,
      },
    });

    const recentCount = await this.prisma.communicationViolation.count({
      where: {
        userId,
        createdAt: { gte: new Date(Date.now() - VIOLATION_WINDOW_DAYS * 24 * 60 * 60 * 1000) },
      },
    });

    if (recentCount >= ESCALATION_THRESHOLD) {
      await this.securityReview.createCase({
        userId,
        caseType: 'contact_leak_attempt',
        severity: 'high',
        relatedEvents: { violationCount: recentCount },
      });
    }
    // TODO(production): عند recentCount بين 3-4 → إرسال warning_sent تلقائي عبر
    // NotificationsService (بريد/إشعار داخلي) دون تصعيد للمراجعة البشرية بعد
  }
}
