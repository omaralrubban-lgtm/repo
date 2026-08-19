import { Module } from '@nestjs/common';
import { AiGatewayController } from './ai-gateway.controller';
import { AiGatewayService } from './ai-gateway.service';
import { AiUsageGuardService } from './ai-usage-guard.service';
import { AiModelRouterService } from './ai-model-router.service';
import { CourseAssistantService } from './course-assistant.service';
import { QuestionBankReviewService } from './question-bank-review.service';

@Module({
  controllers: [AiGatewayController],
  providers: [
    AiGatewayService,
    AiUsageGuardService,
    AiModelRouterService,
    CourseAssistantService,
    QuestionBankReviewService,
  ],
  exports: [AiGatewayService],
})
export class AiGatewayModule {}
