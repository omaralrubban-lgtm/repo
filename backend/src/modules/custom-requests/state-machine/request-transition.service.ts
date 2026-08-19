import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CustomRequestStatus } from '@prisma/client';

export interface TransitionActor {
  userId: string;
  roles: string[];
}

/**
 * المحرك المركزي الوحيد لتغيير أي حالة custom_request.
 * كل الـ Endpoints (submit, set-price, assign, ...) تمر عبر هذه الدالة -
 * لا يوجد أي مسار آخر يُعدِّل status مباشرة.
 * القواعد نفسها تُقرأ من جدول request_status_transitions (مُدارة من DB، وليست Hardcoded)،
 * فإضافة حالة/انتقال جديد لاحقًا = سطر seed جديد، بدون لمس هذا الكود.
 */
@Injectable()
export class RequestTransitionService {
  constructor(private prisma: PrismaService) {}

  async transition(
    requestId: string,
    toStatus: CustomRequestStatus,
    actor: TransitionActor,
    note?: string,
  ) {
    const request = await this.prisma.customRequest.findUniqueOrThrow({
      where: { id: requestId },
    });

    const rule = await this.prisma.requestStatusTransition.findUnique({
      where: { fromStatus_toStatus: { fromStatus: request.status, toStatus } },
    });

    if (!rule) {
      throw new BadRequestException(
        `انتقال غير مسموح: من "${request.status}" إلى "${toStatus}"`,
      );
    }

    const allowedRoles = rule.allowedRoles as string[];
    const isOwner = request.studentId === actor.userId;
    const isAssignedInstructor = request.assignedInstructorId === actor.userId;

    // 'self' في allowed_roles تعني: صاحب الطلب نفسه (الطالب) أو المدرب المُسند تحديدًا
    const hasRoleAccess = allowedRoles.some((r) => actor.roles.includes(r));
    const hasSelfAccess =
      allowedRoles.includes('self') && (isOwner || isAssignedInstructor);

    if (!hasRoleAccess && !hasSelfAccess) {
      throw new ForbiddenException('لا تملك الصلاحية لتنفيذ هذا الانتقال');
    }

    // الشروط المسبقة الإضافية (مثال: 'payment_confirmed' قبل الانتقال لـ approved)
    if (rule.requiresCondition) {
      const conditionMet = await this.checkCondition(rule.requiresCondition, request);
      if (!conditionMet) {
        throw new BadRequestException(`الشرط المسبق غير مكتمل: ${rule.requiresCondition}`);
      }
    }

    const [updated] = await this.prisma.$transaction([
      this.prisma.customRequest.update({
        where: { id: requestId },
        data: { status: toStatus },
      }),
      this.prisma.customRequestStatusLog.create({
        data: {
          requestId,
          fromStatus: request.status,
          toStatus,
          changedBy: actor.userId,
          note,
        },
      }),
    ]);

    // TODO(production): استدعاء NotificationsService هنا بناءً على notification_triggers
    // (راجع production-notes.md - قسم الإشعارات الموحّدة لكل انتقال)

    return updated;
  }

  private async checkCondition(condition: string, request: { finalPrice: any }): Promise<boolean> {
    switch (condition) {
      case 'has_price_set':
        return request.finalPrice !== null;
      case 'payment_confirmed':
        // TODO(production): التحقق الفعلي من وجود Payment status='completed'
        // مرتبط بهذا الطلب عبر relatedType='custom_request' - راجع payments module
        return true;
      default:
        return true;
    }
  }
}
