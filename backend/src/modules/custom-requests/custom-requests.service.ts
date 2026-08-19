import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RequestTransitionService, TransitionActor } from './state-machine/request-transition.service';
import { CreateCustomRequestDto } from './dto/create-custom-request.dto';
import { SetPriceDto } from './dto/set-price.dto';
import { RespondToPriceDto } from './dto/respond-to-price.dto';
import { AssignInstructorDto } from './dto/assign-instructor.dto';
import { QualityReviewDto } from './dto/reason-note.dto';

@Injectable()
export class CustomRequestsService {
  constructor(
    private prisma: PrismaService,
    private transitions: RequestTransitionService,
  ) {}

  // ---------- المرحلة 1: الإنشاء والإرسال (الطالب) ----------

  async create(dto: CreateCustomRequestDto, studentId: string) {
    return this.prisma.customRequest.create({
      data: { studentId, title: dto.title, notes: dto.notes, status: 'draft' },
    });
  }

  async addFile(requestId: string, fileUrl: string, fileType: string, uploadedBy: string) {
    await this.assertOwnerOrForbidden(requestId, uploadedBy);
    return this.prisma.customRequestFile.create({
      data: { requestId, fileUrl, fileType, uploadedBy },
    });
  }

  async submit(requestId: string, actor: TransitionActor) {
    const request = await this.prisma.customRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: { files: true },
    });
    if (request.files.length === 0) {
      throw new BadRequestException('يجب رفع ملف واحد على الأقل قبل الإرسال');
    }
    if (!request.notes || request.notes.trim().length === 0) {
      throw new BadRequestException('يجب إضافة ملاحظات توضيحية قبل الإرسال');
    }
    return this.transitions.transition(requestId, 'submitted', actor);
  }

  // ---------- المرحلة 2: المراجعة (Staff) ----------

  async listForReview(status?: string) {
    return this.prisma.customRequest.findMany({
      where: status ? { status: status as any } : { status: { in: ['submitted', 'under_review'] } },
      include: { student: { select: { email: true, phone: true } }, files: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  async getDetails(requestId: string) {
    const request = await this.prisma.customRequest.findUnique({
      where: { id: requestId },
      include: {
        files: true,
        statusLogs: { orderBy: { createdAt: 'asc' } },
        student: { select: { id: true, email: true, phone: true } },
        assignedInstructor: { select: { id: true, email: true } },
      },
    });
    if (!request) throw new NotFoundException('الطلب غير موجود');
    return request;
  }

  async requestClarification(requestId: string, message: string, actor: TransitionActor) {
    await this.transitions.transition(requestId, 'under_review', actor); // يضمن أنه بدأ المراجعة
    return this.transitions.transition(requestId, 'clarification_needed', actor, message);
  }

  async setPrice(requestId: string, dto: SetPriceDto, actor: TransitionActor) {
    await this.prisma.customRequest.update({
      where: { id: requestId },
      data: {
        proposedPrice: dto.proposedPrice,
        estimatedDeliveryDays: dto.estimatedDeliveryDays,
        reviewedBy: actor.userId,
      },
    });
    await this.transitions.transition(requestId, 'priced', actor, dto.priceBreakdownNotes);
    return this.transitions.transition(requestId, 'awaiting_student_approval', actor);
  }

  async reject(requestId: string, reason: string, actor: TransitionActor) {
    return this.transitions.transition(requestId, 'rejected', actor, reason);
  }

  // ---------- المرحلة 3: موافقة الطالب والدفع ----------

  async respondToPrice(requestId: string, dto: RespondToPriceDto, actor: TransitionActor) {
    if (dto.decision === 'reject') {
      return this.transitions.transition(requestId, 'rejected', actor, 'الطالب رفض السعر المقترح');
    }

    const request = await this.prisma.customRequest.findUniqueOrThrow({ where: { id: requestId } });
    await this.prisma.customRequest.update({
      where: { id: requestId },
      data: { finalPrice: request.proposedPrice },
    });

    // TODO(production): إن paymentOption='installments' -> استدعاء
    // PaymentPlansService.createPlan({ relatedType: 'custom_request', relatedId: requestId, ... })

    return this.transitions.transition(requestId, 'awaiting_payment', actor);
  }

  /** يُستدعى من Webhook المدفوعات عند تأكيد نجاح أول دفعة/القسط الأول لهذا الطلب */
  async onPaymentConfirmed(requestId: string) {
    const request = await this.prisma.customRequest.findUniqueOrThrow({ where: { id: requestId } });
    if (request.status !== 'awaiting_payment') return; // منع تكرار التنفيذ
    return this.transitions.transition(
      requestId,
      'approved',
      { userId: 'system', roles: ['system'] },
      'تأكيد الدفع تلقائيًا عبر Webhook',
    );
  }

  // ---------- المرحلة 4: الإسناد والإنتاج ----------

  async assign(requestId: string, dto: AssignInstructorDto, actor: TransitionActor) {
    await this.prisma.customRequest.update({
      where: { id: requestId },
      data: { assignedInstructorId: dto.instructorId },
    });
    return this.transitions.transition(requestId, 'assigned', actor);
  }

  async startProduction(requestId: string, actor: TransitionActor) {
    await this.assertAssignedInstructorOrForbidden(requestId, actor.userId);
    return this.transitions.transition(requestId, 'in_production', actor);
  }

  async submitForReview(requestId: string, actor: TransitionActor) {
    await this.assertAssignedInstructorOrForbidden(requestId, actor.userId);
    return this.transitions.transition(requestId, 'in_internal_review', actor);
  }

  // ---------- المرحلة 5: المراجعة الداخلية والتسليم ----------

  async qualityReview(requestId: string, dto: QualityReviewDto, actor: TransitionActor) {
    if (dto.decision === 'approve') {
      return this.transitions.transition(requestId, 'delivered', actor, dto.feedback);
    }
    return this.transitions.transition(requestId, 'revision_requested', actor, dto.feedback);
  }

  async resubmit(requestId: string, actor: TransitionActor) {
    await this.assertAssignedInstructorOrForbidden(requestId, actor.userId);
    return this.transitions.transition(requestId, 'in_internal_review', actor);
  }

  // ---------- المرحلة 6: تأكيد الطالب أو النزاع ----------

  async confirmDelivery(requestId: string, actor: TransitionActor) {
    await this.assertOwnerOrForbidden(requestId, actor.userId);
    return this.transitions.transition(requestId, 'completed', actor);
    // TODO(production): بدء عدّاد clearance_date لأرباح المدرب المرتبطة بهذا الطلب
  }

  async dispute(requestId: string, reason: string, actor: TransitionActor) {
    await this.assertOwnerOrForbidden(requestId, actor.userId);
    return this.transitions.transition(requestId, 'disputed', actor, reason);
  }

  async resolveDispute(
    requestId: string,
    resolution: 'reopen_production' | 'partial_refund' | 'full_refund' | 'mark_completed',
    actor: TransitionActor,
  ) {
    const targetStatus =
      resolution === 'reopen_production' ? 'in_production' : 'completed';
    // TODO(production): عند partial_refund/full_refund -> استدعاء RefundsService فعليًا
    return this.transitions.transition(requestId, targetStatus, actor, `dispute resolution: ${resolution}`);
  }

  async cancel(requestId: string, actor: TransitionActor) {
    await this.assertOwnerOrForbidden(requestId, actor.userId);
    return this.transitions.transition(requestId, 'cancelled', actor);
  }

  async getTimeline(requestId: string) {
    return this.prisma.customRequestStatusLog.findMany({
      where: { requestId },
      orderBy: { createdAt: 'asc' },
    });
  }

  // ---------- Guards داخلية ----------

  private async assertOwnerOrForbidden(requestId: string, userId: string) {
    const request = await this.prisma.customRequest.findUniqueOrThrow({ where: { id: requestId } });
    if (request.studentId !== userId) {
      throw new ForbiddenException('هذا الطلب لا يخصك');
    }
  }

  private async assertAssignedInstructorOrForbidden(requestId: string, userId: string) {
    const request = await this.prisma.customRequest.findUniqueOrThrow({ where: { id: requestId } });
    if (request.assignedInstructorId !== userId) {
      throw new ForbiddenException('هذا الطلب غير مُسنَد إليك');
    }
  }
}
