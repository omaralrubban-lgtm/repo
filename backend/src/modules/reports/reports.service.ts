import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { REPORT_QUERIES } from './definitions/report-query-registry';

export interface GenerateReportParams {
  reportKey: string;
  requesterId: string;
  requesterRoles: string[];
  filters: { dateFrom?: string; dateTo?: string; courseId?: string };
}

@Injectable()
export class ReportsService {
  constructor(private prisma: PrismaService) {}

  async getCatalogForRoles(roles: string[]) {
    return this.prisma.reportDefinition.findMany({
      where: { isActive: true },
    }).then((defs) =>
      defs.filter((d) => (d.applicableRoles as string[]).some((r) => roles.includes(r))),
    );
  }

  async generate(params: GenerateReportParams) {
    const definition = await this.prisma.reportDefinition.findUnique({
      where: { reportKey: params.reportKey },
    });
    if (!definition || !definition.isActive) {
      throw new BadRequestException('التقرير المطلوب غير متاح');
    }

    const allowedRoles = definition.applicableRoles as string[];
    if (!allowedRoles.some((r) => params.requesterRoles.includes(r))) {
      throw new ForbiddenException('لا تملك صلاحية الوصول لهذا التقرير');
    }

    const queryFn = REPORT_QUERIES[definition.dataSourceQuery];
    if (!queryFn) {
      throw new BadRequestException('استعلام التقرير غير مُعرَّف في السجل الآمن (Whitelisted)');
    }

    // النطاق الشخصي (studentId/instructorId) يُحقن دائمًا من requesterId المُستخرَج من JWT -
    // لا يُقرأ أبدًا من مدخلات الطلب، لمنع أي محاولة لطلب بيانات مستخدم آخر
    const result = await queryFn(this.prisma, {
      requesterId: params.requesterId,
      filters: {
        dateFrom: params.filters.dateFrom ? new Date(params.filters.dateFrom) : undefined,
        dateTo: params.filters.dateTo ? new Date(params.filters.dateTo) : undefined,
        courseId: params.filters.courseId,
      },
    });

    const generatedReport = await this.prisma.generatedReport.create({
      data: {
        reportKey: params.reportKey,
        requestedById: params.requesterId,
        filters: params.filters as any,
        scope: 'self',
        status: 'ready',
      },
    });

    // TODO(production): عند طلب exportFormat='pdf'/'xlsx' -> إنشاء Job في BullMQ يستدعي
    // Puppeteer لتوليد الملف من قالب Handlebars بحسب locale (RTL/LTR)، رفعه لـ S3/R2،
    // وتحديث fileUrl هنا بدل إرجاع JSON مباشرة - راجع production-notes.md

    return { reportId: generatedReport.id, data: result };
  }
}
