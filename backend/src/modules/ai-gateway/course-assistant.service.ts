import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AiGatewayService } from './ai-gateway.service';

@Injectable()
export class CourseAssistantService {
  constructor(
    private prisma: PrismaService,
    private aiGateway: AiGatewayService,
  ) {}

  /**
   * مساعد شرح المحتوى للطالب - محصور صرامةً بمحتوى الدورة المسجَّل بها فقط (RAG).
   * كما اتُّفق عليه: لا يُجيب من معرفته العامة، ويُوضِّح للطالب إن كان السؤال خارج النطاق.
   */
  async askLessonQuestion(studentId: string, courseId: string, question: string) {
    const enrollment = await this.prisma.enrollment.findUnique({
      where: { studentId_courseId: { studentId, courseId } },
    });
    if (!enrollment) {
      throw new ForbiddenException('يجب أن تكون مسجَّلًا في هذه الدورة لاستخدام المساعد');
    }

    // TODO(production): توليد embedding للسؤال + بحث تشابه في course_content_embeddings
    // محصور بـ WHERE lesson.course_id = courseId (يتطلب تفعيل pgvector - راجع production-notes.md)
    const retrievedContext = await this.retrieveContextStub(courseId);

    const systemPrompt = `أجب فقط بناءً على المحتوى المرفق أدناه من الدورة. إن لم تجد إجابة في هذا المحتوى، وضّح للطالب أن هذا خارج نطاق الدورة الحالية ولا تُجب من معرفتك العامة.\n\nالمحتوى:\n${retrievedContext}`;

    const result = await this.aiGateway.call({
      userId: studentId,
      userRole: 'student',
      featureType: 'lesson_qa',
      systemPrompt,
      userMessage: question,
      relatedResourceType: 'course',
      relatedResourceId: courseId,
    });

    return { answer: result.text };
  }

  /**
   * توليد بنك أسئلة للمدرب - يدخل بحالة draft إلزاميًا، لا يظهر للطلاب
   * حتى مراجعة المدرب وموافقته الصريحة (كما اتُّفق عليه).
   */
  async generateQuestionBank(instructorId: string, lessonId: string, count: number) {
    const lesson = await this.prisma.lesson.findUniqueOrThrow({
      where: { id: lessonId },
      include: { chapter: { include: { course: true } } },
    });
    if (lesson.chapter.course.instructorId !== instructorId) {
      throw new ForbiddenException('هذا الدرس ليس ضمن دوراتك');
    }

    const retrievedContext = await this.retrieveContextStub(lesson.chapter.course.id);

    const systemPrompt = `ولِّد ${count} سؤال اختيار من متعدد بناءً حصرًا على المحتوى المرفق. أجب فقط بصيغة JSON: [{"question": "...", "options": ["...","...","...","..."], "correctAnswer": "...", "difficulty": "easy|medium|hard"}]\n\nالمحتوى:\n${retrievedContext}`;

    const result = await this.aiGateway.call({
      userId: instructorId,
      userRole: 'instructor',
      featureType: 'question_bank_gen',
      systemPrompt,
      userMessage: `ولِّد الأسئلة الآن بصيغة JSON فقط`,
      relatedResourceType: 'lesson',
      relatedResourceId: lessonId,
    });

    let parsedQuestions: any[] = [];
    try {
      parsedQuestions = JSON.parse(result.text);
    } catch {
      throw new Error('تعذَّر تحليل استجابة الذكاء الاصطناعي - حاول مجددًا');
    }

    // كل سؤال يدخل كـ draft غير معتمد - لن يظهر للطلاب حتى موافقة المدرب الصريحة
    await this.prisma.questionBankItem.createMany({
      data: parsedQuestions.map((q) => ({
        lessonId,
        questionType: 'mcq' as const,
        questionText: q.question,
        options: q.options,
        correctAnswer: q.correctAnswer,
        difficulty: q.difficulty,
        generatedBy: 'ai',
        reviewedByInstructor: false,
        status: 'draft' as const,
        locale: 'ar' as const,
      })),
    });

    return { generatedCount: parsedQuestions.length, status: 'draft_pending_review' };
  }

  private async retrieveContextStub(courseId: string): Promise<string> {
    // Stub مؤقت - يُستبدل بالبحث الفعلي في course_content_embeddings
    return '[محتوى الدورة - يتطلب تفعيل pgvector وخط أنابيب RAG الفعلي، راجع production-notes.md]';
  }
}
