import { BadRequestException, Injectable } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { PrismaService } from '../prisma/prisma.service';
import { AiUsageGuardService } from './ai-usage-guard.service';
import { AiModelRouterService } from './ai-model-router.service';
import { AiUserRole } from '@prisma/client';

export interface AiCallParams {
  userId: string;
  userRole: AiUserRole;
  featureType: string;
  systemPrompt: string;
  userMessage: string;
  relatedResourceType?: string;
  relatedResourceId?: string;
}

/**
 * نقطة الدخول المركزية الوحيدة لأي استدعاء Claude API عبر المنصة.
 * كل ميزة (Q&A الطالب، توليد بنك الأسئلة، صياغة حملات...) تمر من هنا -
 * لا يوجد أي موديول آخر يستدعي Anthropic API مباشرة.
 * يفرض: حدود الاستخدام المرنة + التوجيه متعدد النماذج + تسجيل شامل لكل تفاعل.
 */
@Injectable()
export class AiGatewayService {
  private anthropic: Anthropic;

  constructor(
    private prisma: PrismaService,
    private usageGuard: AiUsageGuardService,
    private modelRouter: AiModelRouterService,
  ) {
    this.anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }

  async call(params: AiCallParams): Promise<{ text: string; interactionId: string }> {
    await this.usageGuard.checkAndIncrement(params.userId, params.userRole, params.featureType);

    const routing = await this.modelRouter.getRoutingConfig(params.featureType);

    let response: Anthropic.Message;
    let modelUsed = routing.modelId;
    try {
      response = await this.anthropic.messages.create({
        model: routing.modelId,
        max_tokens: routing.maxTokens,
        temperature: Number(routing.temperature),
        system: params.systemPrompt,
        messages: [{ role: 'user', content: params.userMessage }],
      });
    } catch (error) {
      if (routing.fallbackModelId) {
        modelUsed = routing.fallbackModelId;
        response = await this.anthropic.messages.create({
          model: routing.fallbackModelId,
          max_tokens: routing.maxTokens,
          temperature: Number(routing.temperature),
          system: params.systemPrompt,
          messages: [{ role: 'user', content: params.userMessage }],
        });
      } else {
        throw new BadRequestException('تعذَّر معالجة طلب الذكاء الاصطناعي حاليًا، حاول لاحقًا');
      }
    }

    const textBlock = response.content.find((b) => b.type === 'text');
    const text = textBlock && 'text' in textBlock ? textBlock.text : '';

    await this.usageGuard.recordTokenUsage(
      params.userId,
      response.usage.input_tokens + response.usage.output_tokens,
    );

    const interaction = await this.prisma.aiInteraction.create({
      data: {
        userId: params.userId,
        userRole: params.userRole,
        featureType: params.featureType,
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
        // TODO(production): حساب التكلفة الفعلية بضرب التوكنز بسعر النموذج المُستخدَم
        costUsd: 0,
        modelUsed,
        status: 'success',
        relatedResourceType: params.relatedResourceType,
        relatedResourceId: params.relatedResourceId,
      },
    });

    return { text, interactionId: interaction.id };
  }
}
